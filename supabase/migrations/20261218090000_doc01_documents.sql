-- Private attachment objects are immutable. Archiving only adds an event.
create function public.document_path_is_valid(p_path text, p_mime text)
returns boolean language sql immutable strict set search_path = pg_catalog
as $$
  select p_path ~ '^[0-9a-f-]{36}/[0-9]{4}/(0[1-9]|1[0-2])/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(pdf|jpe?g|png|webp|xml|txt)$'
    and (p_mime = '' or case split_part(p_path, '.', 2)
      when 'pdf' then p_mime = 'application/pdf'
      when 'jpg' then p_mime = 'image/jpeg'
      when 'jpeg' then p_mime = 'image/jpeg'
      when 'png' then p_mime = 'image/png'
      when 'webp' then p_mime = 'image/webp'
      when 'xml' then p_mime in ('application/xml', 'text/xml')
      when 'txt' then p_mime = 'text/plain'
      else false end);
$$;
revoke all on function public.document_path_is_valid from public, anon, authenticated;
grant execute on function public.document_path_is_valid to authenticated;

-- O bucket e as policies só existem onde há o schema do Storage (projeto hospedado e stack local
-- completa). Bancos de teste montados só com as migrations pulam esta parte.
do $doc01_storage$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'DOC-01: schema storage ausente; bucket e policies não foram criados';
    return;
  end if;
  execute $sql$
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 10485760, array[
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/xml', 'text/xml', 'text/plain'
])
  $sql$;
  execute $sql$
create policy documents_storage_read on storage.objects for select to authenticated using (
  bucket_id = 'documents' and public.document_path_is_valid(name, '')
  and exists (
    select 1 from public.company_memberships m where m.company_id::text = split_part(objects.name, '/', 1)
      and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active'
  )
)
  $sql$;
  -- Storage first probes the insert with no object metadata. The bucket validates
  -- MIME and size during upload, and the final row must also match its extension.
  execute $sql$
create policy documents_storage_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'documents'
  and public.document_path_is_valid(name, coalesce(metadata->>'mimetype', ''))
  and (metadata->>'size' is null or case when metadata->>'size' ~ '^[0-9]{1,8}$'
    then (metadata->>'size')::integer between 1 and 10485760 else false end)
  and exists (
    select 1 from public.company_memberships m where m.company_id::text = split_part(objects.name, '/', 1)
      and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active'
  )
)
  $sql$;
end
$doc01_storage$;

create unique index cash_entries_company_document_fk on public.cash_entries (company_id, id);
create unique index warranty_cases_company_document_fk on public.warranty_cases (company_id, id);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  storage_path text not null unique check (split_part(storage_path, '/', 1) = company_id::text
    and public.document_path_is_valid(storage_path, mime)),
  original_name text not null check (char_length(btrim(original_name)) between 1 and 255),
  mime text not null check (mime <> ''),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  document_type text not null check (document_type in (
    'purchase_invoice', 'sales_invoice', 'xml', 'purchase_receipt', 'sale_receipt',
    'payment_receipt', 'bank_statement', 'provenance', 'cnpj', 'tax_receipt', 'warranty', 'contract', 'other'
  )),
  reference_month date not null check (isfinite(reference_month) and extract(day from reference_month) = 1
    and reference_month between date '0001-01-01' and date '9999-12-01'),
  description text check (char_length(description) <= 1000),
  link_type text check (link_type in ('acquisition', 'sale', 'inventory_item', 'obligation', 'cash_entry', 'supplier', 'warranty_case')),
  link_id uuid,
  acquisition_id uuid generated always as (case when link_type = 'acquisition' then link_id end) stored,
  sale_id uuid generated always as (case when link_type = 'sale' then link_id end) stored,
  inventory_item_id uuid generated always as (case when link_type = 'inventory_item' then link_id end) stored,
  obligation_id uuid generated always as (case when link_type = 'obligation' then link_id end) stored,
  cash_entry_id uuid generated always as (case when link_type = 'cash_entry' then link_id end) stored,
  supplier_id uuid generated always as (case when link_type = 'supplier' then link_id end) stored,
  warranty_case_id uuid generated always as (case when link_type = 'warranty_case' then link_id end) stored,
  created_at timestamptz not null default now(),
  check ((link_type is null) = (link_id is null)),
  unique (company_id, id),
  unique nulls not distinct (company_id, link_type, link_id, sha256),
  foreign key (company_id, acquisition_id) references public.acquisitions(company_id, id),
  foreign key (company_id, sale_id) references public.sales(company_id, id),
  foreign key (company_id, inventory_item_id) references public.inventory_items(company_id, id),
  foreign key (company_id, obligation_id) references public.financial_obligations(company_id, id),
  foreign key (company_id, cash_entry_id) references public.cash_entries(company_id, id),
  foreign key (company_id, supplier_id) references public.suppliers(company_id, id),
  foreign key (company_id, warranty_case_id) references public.warranty_cases(company_id, id)
);

create index documents_company_page on public.documents (company_id, reference_month desc, created_at desc, id desc);

create table public.document_archives (
  company_id uuid not null,
  document_id uuid not null,
  archived_at timestamptz not null default now(),
  primary key (company_id, document_id),
  foreign key (company_id, document_id) references public.documents(company_id, id)
);

do $$
declare
  table_name text;
begin
  foreach table_name in array array['documents', 'document_archives'] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('alter table public.%I force row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
    execute format('create policy documents_owner_read on public.%1$I for select to authenticated using (
      exists (select 1 from public.company_memberships m where m.company_id = %1$I.company_id
        and m.user_id = (select auth.uid()) and m.role = ''owner'' and m.status = ''active'')
    )', table_name);
    execute format('create trigger documents_append_only before update or delete on public.%I
      for each row execute function internal.prevent_append_only_mutation()', table_name);
  end loop;
end $$;

create function public.register_document(
  p_company_id uuid, p_idempotency_key text, p_storage_path text, p_original_name text,
  p_mime text, p_size_bytes integer, p_sha256 text, p_document_type text, p_reference_month date,
  p_description text default null, p_link_type text default null, p_link_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  request jsonb;
  attempt record;
  existing_id uuid;
  inserted_id uuid;
  response jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_mime is null or p_mime = '' or p_storage_path is null
    or split_part(p_storage_path, '/', 1) <> p_company_id::text
    or not public.document_path_is_valid(p_storage_path, p_mime)
    or p_size_bytes is null or p_size_bytes not between 1 and 10485760
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'document_metadata_invalid' using errcode = '22023';
  end if;

  request := jsonb_build_object(
    'path', p_storage_path, 'name', p_original_name, 'mime', p_mime, 'size', p_size_bytes,
    'sha256', p_sha256, 'type', p_document_type, 'month', p_reference_month,
    'description', p_description, 'link_type', p_link_type, 'link_id', p_link_id
  );
  select * into attempt from internal.begin_idempotent_command(
    p_company_id, 'register_document', p_idempotency_key, request, auth.uid());
  if attempt.status = 'replayed' then return attempt.response_payload; end if;

  select d.id into existing_id from public.documents d
    where d.company_id = p_company_id and d.link_type is not distinct from p_link_type
      and d.link_id is not distinct from p_link_id and d.sha256 = p_sha256;

  if existing_id is null then
    if not exists (
      select 1 from storage.objects o where o.bucket_id = 'documents' and o.name = p_storage_path
        and o.metadata->>'mimetype' = p_mime and o.metadata->>'size' = p_size_bytes::text
    ) then
      raise exception 'document_object_missing_or_invalid' using errcode = '22023';
    end if;
    -- A concurrent upload can win on the hash or reuse the same object path.
    insert into public.documents (company_id, storage_path, original_name, mime, size_bytes, sha256,
      document_type, reference_month, description, link_type, link_id)
    values (p_company_id, p_storage_path, p_original_name, p_mime, p_size_bytes, p_sha256,
      p_document_type, p_reference_month, nullif(btrim(p_description), ''), p_link_type, p_link_id)
    on conflict do nothing returning id into inserted_id;
    if inserted_id is null then
      select d.id into existing_id from public.documents d
        where d.company_id = p_company_id and d.link_type is not distinct from p_link_type
          and d.link_id is not distinct from p_link_id and d.sha256 = p_sha256;
      if existing_id is null then
        raise exception 'document_path_in_use' using errcode = '23505';
      end if;
    end if;
  end if;

  response := jsonb_build_object('id', coalesce(inserted_id, existing_id), 'duplicate', inserted_id is null);
  perform internal.complete_idempotent_command(attempt.execution_id, p_company_id, 'register_document',
    p_idempotency_key, request, attempt.request_hash, response, auth.uid());
  return response;
end $$;

create function public.archive_document(p_company_id uuid, p_idempotency_key text, p_document_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  request jsonb := jsonb_build_object('document_id', p_document_id);
  attempt record;
  response jsonb;
  archived timestamptz;
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id, 'archive_document', p_idempotency_key, request, auth.uid());
  if attempt.status = 'replayed' then return attempt.response_payload; end if;

  insert into public.document_archives (company_id, document_id) values (p_company_id, p_document_id)
    on conflict do nothing;
  select a.archived_at into strict archived from public.document_archives a
    where a.company_id = p_company_id and a.document_id = p_document_id;
  response := jsonb_build_object('id', p_document_id, 'archived_at', archived);
  perform internal.complete_idempotent_command(attempt.execution_id, p_company_id, 'archive_document',
    p_idempotency_key, request, attempt.request_hash, response, auth.uid());
  return response;
end $$;

create function public.query_documents(
  p_company_id uuid, p_month integer default null, p_year integer default null,
  p_document_type text default null, p_link_type text default null, p_link_id uuid default null,
  p_supplier_id uuid default null, p_text text default null, p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb language plpgsql stable security invoker set search_path = pg_catalog
as $$
declare
  page jsonb;
begin
  -- The invoker also remains subject to forced RLS on documents and archives.
  if not exists (
    select 1 from public.company_memberships m where m.company_id = p_company_id
      and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active'
  ) then raise exception 'active owner required' using errcode = '42501'; end if;
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0
    or p_month not between 1 and 12 or p_year not between 1 and 9999 or char_length(p_text) > 255 then
    raise exception 'document_filters_invalid' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.reference_month desc, rows.created_at desc, rows.id desc), '[]')
    into page
    from (
      select d.id, d.storage_path, d.original_name, d.mime, d.size_bytes, d.sha256, d.document_type,
        d.reference_month, d.description, d.link_type, d.link_id, d.created_at
      from public.documents d
      where d.company_id = p_company_id
        and not exists (select 1 from public.document_archives a where a.company_id = d.company_id and a.document_id = d.id)
        and (p_month is null or extract(month from d.reference_month) = p_month)
        and (p_year is null or extract(year from d.reference_month) = p_year)
        and (p_document_type is null or d.document_type = p_document_type)
        and (p_link_type is null or d.link_type = p_link_type)
        and (p_link_id is null or d.link_id = p_link_id)
        and (nullif(btrim(p_text), '') is null
          or strpos(lower(d.original_name), lower(btrim(p_text))) > 0
          or strpos(lower(d.description), lower(btrim(p_text))) > 0)
        and (p_supplier_id is null or d.supplier_id = p_supplier_id or exists (
          select 1 from public.acquisitions a
          where a.company_id = d.company_id and a.supplier_id = p_supplier_id
            and (a.id in (d.acquisition_id,
              (select i.origin_acquisition_id from public.inventory_items i
                where i.company_id = d.company_id and i.id = d.inventory_item_id),
              (select o.origin_acquisition_id from public.financial_obligations o
                where o.company_id = d.company_id and o.id = d.obligation_id),
              (select c.origin_acquisition_id from public.cash_entries c
                where c.company_id = d.company_id and c.id = d.cash_entry_id))
              or exists (
                select 1 from public.sale_lines l
                join public.inventory_items i on i.company_id = l.company_id and i.id = l.item_id
                where l.company_id = d.company_id and i.origin_acquisition_id = a.id
                  and (l.sale_id = d.sale_id or l.id = (
                    select w.sale_line_id from public.warranty_cases w
                    where w.company_id = d.company_id and w.id = d.warranty_case_id
                  ))
              )
            )
        ))
      order by d.reference_month desc, d.created_at desc, d.id desc
      limit p_limit + 1 offset p_offset
    ) rows;
  return jsonb_build_object('rows', case when jsonb_array_length(page) > p_limit then page - p_limit else page end,
    'has_more', jsonb_array_length(page) > p_limit);
end $$;

revoke all on function public.register_document, public.archive_document, public.query_documents
  from public, anon, authenticated;
grant execute on function public.register_document, public.archive_document, public.query_documents to authenticated;
