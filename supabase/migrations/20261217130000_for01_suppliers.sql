create function internal.valid_supplier_document(kind text, digits text)
returns boolean language plpgsql immutable set search_path = pg_catalog as $$
declare
  weights integer[];
  digit_count integer;
  total integer;
  check_digit integer;
begin
  if digits is null then return true; end if;
  if kind = 'person' and digits ~ '^[0-9]{11}$' then
    weights := array[11,10,9,8,7,6,5,4,3,2];
  elsif kind = 'company' and digits ~ '^[0-9]{14}$' then
    weights := array[6,5,4,3,2,9,8,7,6,5,4,3,2];
  else
    return false;
  end if;
  if digits = repeat(left(digits,1),length(digits)) then return false; end if;
  digit_count := cardinality(weights);
  for pass in 0..1 loop
    total := 0;
    for i in 1..(digit_count - 1 + pass) loop
      total := total + substr(digits,i,1)::integer * weights[i + 1 - pass];
    end loop;
    check_digit := case when total % 11 < 2 then 0 else 11 - total % 11 end;
    if check_digit <> substr(digits,digit_count + pass,1)::integer then return false; end if;
  end loop;
  return true;
end $$;

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (char_length(btrim(name)) between 1 and 160),
  kind text not null check (kind in ('person','company')),
  tax_document text check (internal.valid_supplier_document(kind,tax_document)),
  masked_document text generated always as (case kind
    when 'person' then '***.' || substr(tax_document,4,3) || '.' || substr(tax_document,7,3) || '-**'
    when 'company' then '**.' || substr(tax_document,3,3) || '.' || substr(tax_document,6,3) || '/****-**'
  end) stored,
  phone text check (char_length(phone) <= 30),
  city text check (char_length(city) <= 80),
  note text check (char_length(note) <= 500),
  archived boolean not null default false,
  version integer not null default 1 check (version >= 1),
  unique (company_id,id),
  constraint suppliers_company_document_key unique (company_id,tax_document)
);

alter table public.suppliers enable row level security;
alter table public.suppliers force row level security;
revoke all on public.suppliers from public, anon, authenticated, service_role;
grant select (id,company_id,name,kind,masked_document,archived) on public.suppliers to authenticated;
create policy suppliers_select_owner on public.suppliers for select to authenticated using (exists (
  select from public.company_memberships m where m.company_id = suppliers.company_id
    and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active'
));

alter table public.acquisitions
  add column supplier_id uuid,
  add column provenance_note text check (char_length(provenance_note) <= 1000),
  add foreign key (company_id,supplier_id) references public.suppliers(company_id,id);
create index acquisitions_supplier_idx on public.acquisitions(company_id,supplier_id,competence_date desc,id)
  where supplier_id is not null;

-- Locks the supplier through new links so archive and selection have a defined order.
create function internal.assert_active_supplier(p_company_id uuid,p_supplier_id uuid)
returns void language plpgsql set search_path = pg_catalog as $$
begin
  if p_supplier_id is not null then
    perform 1 from public.suppliers s
    where s.company_id = p_company_id and s.id = p_supplier_id and not s.archived for share;
    if not found then raise exception 'supplier_unavailable' using errcode = '22023'; end if;
  end if;
end $$;

create function public.manage_suppliers(p_company_id uuid,p_idempotency_key text,p_action text,
  p_supplier_id uuid default null,p_expected_version integer default null,p_name text default null,
  p_kind text default null,p_tax_document text default null,p_phone text default null,
  p_city text default null,p_note text default null,p_legacy_name text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid;
  attempt record;
  request jsonb;
  result jsonb;
  saved public.suppliers%rowtype;
  v_name text := nullif(btrim(p_name),'');
  v_phone text := nullif(btrim(p_phone),'');
  v_city text := nullif(btrim(p_city),'');
  v_note text := nullif(btrim(p_note),'');
  linked_count integer := 0;
  violated_constraint text;
  existing uuid;
begin
  perform internal.assert_opening_owner(p_company_id);
  actor := auth.uid();
  if p_action is null or p_action not in ('create','edit','archive','reactivate','link_history') then
    raise exception 'invalid_supplier_action' using errcode = '22023';
  end if;
  if p_action in ('create','edit') then
    if v_name is null or v_name !~ '[^[:space:]]' or char_length(v_name) > 160 or
       p_kind is null or p_kind not in ('person','company') or
       not internal.valid_supplier_document(p_kind,p_tax_document) or
       char_length(v_phone) > 30 or char_length(v_city) > 80 or char_length(v_note) > 500 then
      raise exception 'invalid_supplier_fields' using errcode = '22023';
    end if;
  end if;
  if p_action in ('edit','archive','reactivate') and (p_supplier_id is null or p_expected_version is null) or
     p_action = 'create' and p_supplier_id is not null or
     p_action = 'link_history' and (p_supplier_id is null or p_legacy_name is null) or
     p_legacy_name is not null and (p_action not in ('create','link_history') or char_length(p_legacy_name) not between 1 and 160) then
    raise exception 'invalid_supplier_target' using errcode = '22023';
  end if;

  -- Store a fingerprint of the request instead of copying the supplier's personal data to command history.
  request := jsonb_build_object('action',p_action,'fingerprint',encode(sha256(convert_to(jsonb_build_object(
    'key',p_idempotency_key,'company_id',p_company_id,'supplier_id',p_supplier_id,'expected_version',p_expected_version,
    'name',v_name,'kind',p_kind,'tax_document',p_tax_document,'phone',v_phone,'city',v_city,'note',v_note,
    'legacy_name',p_legacy_name)::text,'UTF8')),'hex'));
  select * into attempt from internal.begin_idempotent_command(p_company_id,'manage_suppliers',
    p_idempotency_key,request,actor,'user');
  if attempt.status = 'replayed' then return attempt.response_payload; end if;

  if p_action = 'create' then
    insert into public.suppliers(company_id,name,kind,tax_document,phone,city,note)
    values (p_company_id,v_name,p_kind,p_tax_document,v_phone,v_city,v_note) returning * into saved;
  elsif p_action = 'link_history' then
    perform internal.assert_active_supplier(p_company_id,p_supplier_id);
    select * into strict saved from public.suppliers s where s.company_id = p_company_id and s.id = p_supplier_id;
  else
    update public.suppliers s set
      name = case when p_action = 'edit' then v_name else s.name end,
      kind = case when p_action = 'edit' then p_kind else s.kind end,
      tax_document = case when p_action = 'edit' then p_tax_document else s.tax_document end,
      phone = case when p_action = 'edit' then v_phone else s.phone end,
      city = case when p_action = 'edit' then v_city else s.city end,
      note = case when p_action = 'edit' then v_note else s.note end,
      archived = case when p_action = 'edit' then s.archived else p_action = 'archive' end,
      version = s.version + 1
    where s.company_id = p_company_id and s.id = p_supplier_id and s.version = p_expected_version returning * into saved;
    if not found then raise exception 'supplier_version_conflict' using errcode = 'P0409'; end if;
  end if;

  if p_legacy_name is not null then
    update public.acquisitions a set supplier_id = saved.id
    where a.company_id = p_company_id and a.supplier_id is null and exists (
      select from public.financial_obligations o where o.company_id = a.company_id and o.origin_acquisition_id = a.id
        and o.obligation_origin = 'acquisition_supplier' and o.counterparty_name = p_legacy_name
    );
    get diagnostics linked_count = row_count;
    if linked_count = 0 then raise exception 'supplier_history_unavailable' using errcode = '22023'; end if;
  end if;

  result := jsonb_build_object('supplierId',saved.id,'version',saved.version,'linkedCount',linked_count);
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'manage_suppliers',
    p_idempotency_key,request,attempt.request_hash,result,actor,'user');
  return result;
exception when unique_violation then
  get stacked diagnostics violated_constraint = constraint_name;
  if violated_constraint <> 'suppliers_company_document_key' then raise; end if;
  select s.id into existing from public.suppliers s where s.company_id = p_company_id and s.tax_document = p_tax_document;
  raise exception 'supplier_document_duplicate' using errcode = '23505', detail = coalesce(existing::text,'');
end $$;

create function public.update_acquisition_provenance(p_company_id uuid,p_idempotency_key text,
  p_acquisition_id uuid,p_supplier_id uuid,p_provenance_note text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid;
  attempt record;
  request jsonb;
  result jsonb;
  previous uuid;
  note text := nullif(btrim(p_provenance_note),'');
begin
  perform internal.assert_opening_owner(p_company_id);
  actor := auth.uid();
  if char_length(note) > 1000 then raise exception 'invalid_provenance' using errcode = '22023'; end if;
  request := jsonb_build_object('acquisition_id',p_acquisition_id,'supplier_id',p_supplier_id,'provenance_note',note);
  select * into attempt from internal.begin_idempotent_command(p_company_id,'update_acquisition_provenance',
    p_idempotency_key,request,actor,'user');
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  -- Lock suppliers before acquisitions, in the same order as history linking.
  perform 1 from public.suppliers s where s.company_id = p_company_id and s.id = p_supplier_id for share;
  select a.supplier_id into previous from public.acquisitions a
    where a.company_id = p_company_id and a.id = p_acquisition_id for update;
  if not found then raise exception 'acquisition_not_found' using errcode = '22023'; end if;
  if previous is distinct from p_supplier_id then
    perform internal.assert_active_supplier(p_company_id,p_supplier_id);
  end if;
  update public.acquisitions a set supplier_id = p_supplier_id,provenance_note = note
    where a.company_id = p_company_id and a.id = p_acquisition_id;
  result := jsonb_build_object('acquisitionId',p_acquisition_id,'supplierId',p_supplier_id,'provenanceNote',note);
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'update_acquisition_provenance',
    p_idempotency_key,request,attempt.request_hash,result,actor,'user');
  return result;
end $$;

create function public.query_supplier_history(p_company_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform internal.assert_opening_owner(p_company_id);
  return (select coalesce(jsonb_agg(name order by name),'[]'::jsonb) from (
    select distinct o.counterparty_name as name
    from public.financial_obligations o join public.acquisitions a
      on a.company_id = o.company_id and a.id = o.origin_acquisition_id
    where o.company_id = p_company_id and o.obligation_origin = 'acquisition_supplier'
      and o.counterparty_name is not null and a.supplier_id is null
  ) history);
end $$;

create function public.query_supplier_detail(p_company_id uuid,p_supplier_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  detail jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  select jsonb_build_object('id',s.id,'name',s.name,'kind',s.kind,'taxDocument',s.tax_document,'phone',s.phone,
    'city',s.city,'note',s.note,'archived',s.archived,'version',s.version,'purchases',p.purchases,
    'totalCents',p.total_cents,'unknownCount',p.unknown_count,'purchaseCount',p.purchase_count,'lastPurchase',p.last_purchase)
  into detail from public.suppliers s cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,'date',a.competence_date,
      'amountCents',a.contracted_amount_cents::text) order by a.competence_date desc,a.id),'[]'::jsonb) as purchases,
      coalesce(sum(a.contracted_amount_cents),0)::text as total_cents,
      count(*) filter (where a.contracted_amount_cents is null) as unknown_count,
      count(*) as purchase_count,max(a.competence_date) as last_purchase
    from public.acquisitions a where a.company_id = s.company_id and a.supplier_id = s.id
  ) p where s.company_id = p_company_id and s.id = p_supplier_id;
  if not found then raise exception 'supplier_unavailable' using errcode = '22023'; end if;
  return detail;
end $$;

-- Extend the existing creation flow without changing the old RPC signature or payload hash.
do $$
declare
  ddl text := replace(pg_get_functiondef('public.create_acquisition_with_items(uuid,text,text,text,date,bigint,text,jsonb,text,bigint,text,jsonb)'::regprocedure),E'\r\n',E'\n');
  signature_anchor constant text := 'public.create_acquisition_with_items(';
  request_anchor constant text := E'  select b.status, b.execution_id, b.request_hash, b.response_payload\n  into v_begin';
  insert_anchor constant text := '  insert into public.acquisitions (';
  created_anchor constant text := '  returning id into v_acquisition_id;';
begin
  if strpos(ddl,signature_anchor) = 0 or strpos(ddl,request_anchor) = 0 or
     strpos(ddl,insert_anchor) = 0 or strpos(ddl,created_anchor) = 0 then
    raise exception 'Review FOR-01 acquisition creation anchors';
  end if;
  ddl := replace(ddl,signature_anchor,'public.create_acquisition_with_provenance(p_supplier_id uuid, p_provenance_note text, ');
  ddl := replace(ddl,request_anchor,$patch$  p_provenance_note := nullif(btrim(p_provenance_note),'');
  if char_length(p_provenance_note) > 1000 then
    raise exception 'invalid_provenance' using errcode = '22023';
  end if;
  if p_supplier_id is not null or p_provenance_note is not null then
    perform internal.assert_opening_owner(p_company_id);
    v_request_payload := v_request_payload || jsonb_build_object(
      'supplier_id',p_supplier_id,'provenance_note',p_provenance_note);
  end if;

$patch$ || request_anchor);
  ddl := replace(ddl,insert_anchor,$patch$  perform internal.assert_active_supplier(p_company_id,p_supplier_id);
$patch$ || insert_anchor);
  ddl := replace(ddl,created_anchor,created_anchor || $patch$
  if p_supplier_id is not null or p_provenance_note is not null then
    update public.acquisitions set supplier_id = p_supplier_id,provenance_note = p_provenance_note
    where id = v_acquisition_id and company_id = p_company_id;
  end if;
$patch$);
  execute ddl;
end $$;

create or replace function public.create_acquisition_with_items(
  p_company_id uuid,p_idempotency_key text,p_acquisition_type text,p_title text,p_competence_date date,
  p_contracted_amount_cents bigint,p_allocation_mode text,p_items jsonb,p_notes text default null,
  p_direct_freight_cents bigint default null,p_freight_mode text default 'not_declared',p_payment_setup jsonb default null
)
returns table(replayed boolean,execution_id uuid,response_payload jsonb)
language sql security definer set search_path = pg_catalog as $$
  select * from public.create_acquisition_with_provenance(null,null,p_company_id,p_idempotency_key,p_acquisition_type,
    p_title,p_competence_date,p_contracted_amount_cents,p_allocation_mode,p_items,p_notes,p_direct_freight_cents,
    p_freight_mode,p_payment_setup)
$$;

revoke all on function internal.valid_supplier_document, internal.assert_active_supplier from public, anon, authenticated, service_role;
revoke all on function public.manage_suppliers, public.update_acquisition_provenance, public.query_supplier_detail,
  public.query_supplier_history, public.create_acquisition_with_provenance from public, anon, authenticated, service_role;
grant execute on function public.manage_suppliers, public.update_acquisition_provenance, public.query_supplier_detail,
  public.query_supplier_history, public.create_acquisition_with_provenance to authenticated;

do $$
declare
  fn regprocedure;
  ddl text;
  anchor constant text := '''manage_mei_obligations'', ''correct_sale_invoice'', ''manage_fiscal_settings'',';
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn),E'\r\n',E'\n');
    if (length(ddl) - length(replace(ddl,anchor,''))) / length(anchor) <> 2 then
      raise exception 'Review FOR-01 reconciliation for %', fn;
    end if;
    execute replace(ddl,anchor,'''manage_suppliers'', ''update_acquisition_provenance'', ' || anchor);
  end loop;
end $$;
