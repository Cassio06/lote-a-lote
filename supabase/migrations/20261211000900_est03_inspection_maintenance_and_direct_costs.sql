-- EST-03: Inspeção, avarias, abertura física, testes, manutenção e custos diretos pré-venda (D-05).
-- Migration estritamente aditiva sobre FND-02, FND-03, EST-01 e EST-02 (20261211000100 a 20261211000800).
-- Preserva integralmente allocated_cost_cents como custo atribuído da compra, mantém lançamentos
-- de caixa, fretes, despesas compartilhadas e pós-venda fora de escopo e não antecipa EST-04/NEG/FIN-01.

-- ---------------------------------------------------------------------------
-- 1. Chave composta em public.inventory_item_events para FKs por empresa
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'inventory_item_events_company_id_id_unique'
      and conrelid = 'public.inventory_item_events'::regclass
  ) then
    alter table public.inventory_item_events
      add constraint inventory_item_events_company_id_id_unique unique (company_id, id);
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. public.item_cost_entries — custos diretos pré-venda vinculados ao evento (append-only)
--    Fonte autoritativa única por evento (UNIQUE (company_id, source_event_id)).
--    Não altera allocated_cost_cents nem cria lançamentos de caixa.
-- ---------------------------------------------------------------------------
create table if not exists public.item_cost_entries (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  item_id uuid not null,
  source_event_id uuid not null,
  cost_origin text not null check (cost_origin in ('pre_sale_testing', 'pre_sale_maintenance')),
  currency_code char(3) not null default 'BRL' check (currency_code = 'BRL'),
  amount_cents bigint not null check (amount_cents >= 0 and amount_cents <= 9007199254740991),
  business_date date not null,
  description text not null check (pg_catalog.char_length(pg_catalog.btrim(description)) between 1 and 240),
  actor_user_id uuid,
  actor_source text not null default 'user' check (actor_source in ('user', 'system', 'migration')),
  command_execution_id uuid,
  recorded_at timestamptz not null default pg_catalog.now(),
  constraint item_cost_entries_unique_source_event unique (company_id, source_event_id),
  constraint item_cost_entries_item_fk
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  constraint item_cost_entries_event_fk
    foreign key (company_id, source_event_id)
    references public.inventory_item_events (company_id, id)
    on delete restrict,
  constraint item_cost_entries_actor_fk
    foreign key (company_id, actor_user_id)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint item_cost_entries_command_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint item_cost_entries_actor_consistency_check check (
    (actor_source = 'user' and actor_user_id is not null)
    or (actor_source <> 'user')
  )
);

create index if not exists idx_item_cost_entries_company_item
  on public.item_cost_entries (company_id, item_id, business_date desc, recorded_at desc);

create index if not exists idx_item_cost_entries_company_command
  on public.item_cost_entries (company_id, command_execution_id)
  where command_execution_id is not null;

drop trigger if exists trg_item_cost_entries_append_only on public.item_cost_entries;
create trigger trg_item_cost_entries_append_only
  before update or delete on public.item_cost_entries
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.item_cost_entries enable row level security;
alter table public.item_cost_entries force row level security;

revoke all on table public.item_cost_entries from public, anon, authenticated;
grant select on table public.item_cost_entries to authenticated;

drop policy if exists "item_cost_entries_select_authorized_member" on public.item_cost_entries;
create policy "item_cost_entries_select_authorized_member"
  on public.item_cost_entries
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = item_cost_entries.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Atualiza public.query_company_inventory para expor custos diretos pré-venda e
--    custo total quando houver base de aquisição completa (preserva assinatura e RLS).
-- ---------------------------------------------------------------------------
create or replace function public.query_company_inventory(
  p_company_id uuid,
  p_search text default null,
  p_origin_acquisition_id uuid default null,
  p_origin_missing boolean default false,
  p_condition text default null,
  p_status text default null,
  p_age_mode text default 'any',
  p_age_min_days integer default null,
  p_age_max_days integer default null,
  p_price_mode text default 'any',
  p_price_min_cents bigint default null,
  p_price_max_cents bigint default null,
  p_sort text default 'entry_desc',
  p_item_id uuid default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant bigint := 9007199254740991;
  c_max_age_days constant integer := 36500;
  v_actor_user_id uuid;
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
  v_limit integer;
  v_offset integer;
  v_sort text;
  v_age_mode text;
  v_price_mode text;
  v_timezone text;
  v_today date;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for inventory query'
      using errcode = '42501';
  end if;

  v_limit := coalesce(p_limit, 25);
  v_offset := coalesce(p_offset, 0);
  if v_limit < 1 or v_limit > 100 then
    raise exception 'p_limit must be between 1 and 100'
      using errcode = '22023';
  end if;
  if v_offset < 0 or v_offset > 100000000 then
    raise exception 'p_offset must be between 0 and 100000000'
      using errcode = '22023';
  end if;

  v_search := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 120 then
      raise exception 'search cannot exceed 120 characters'
        using errcode = '22023';
    end if;
    v_terms := pg_catalog.regexp_split_to_array(v_search, '\s+');
    if pg_catalog.array_length(v_terms, 1) > 8 then
      raise exception 'search cannot contain more than 8 terms'
        using errcode = '22023';
    end if;
    foreach v_term in array v_terms loop
      v_patterns := pg_catalog.array_append(
        v_patterns,
        '%' || pg_catalog.replace(
          pg_catalog.replace(pg_catalog.replace(v_term, '\', '\\'), '%', '\%'),
          '_',
          '\_'
        ) || '%'
      );
    end loop;
  end if;

  if p_origin_acquisition_id is not null and coalesce(p_origin_missing, false) then
    raise exception 'origin filter accepts either an acquisition or the missing-origin option, not both'
      using errcode = '22023';
  end if;

  if p_condition is not null
    and p_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  then
    raise exception 'invalid condition filter: %', p_condition
      using errcode = '22023';
  end if;

  if p_status is not null
    and p_status not in (
      'physical',
      'pending_inspection',
      'available',
      'reserved',
      'in_maintenance',
      'sold',
      'returned_for_inspection',
      'traded',
      'discarded'
    )
  then
    raise exception 'invalid status filter: %', p_status
      using errcode = '22023';
  end if;

  v_age_mode := coalesce(p_age_mode, 'any');
  if v_age_mode not in ('any', 'range', 'unavailable') then
    raise exception 'invalid age_mode: %', v_age_mode
      using errcode = '22023';
  end if;
  if v_age_mode = 'range' then
    if p_age_min_days is null and p_age_max_days is null then
      raise exception 'age range requires at least one bound'
        using errcode = '22023';
    end if;
    if p_age_min_days is not null and (p_age_min_days < 0 or p_age_min_days > c_max_age_days) then
      raise exception 'age_min_days must be between 0 and %', c_max_age_days
        using errcode = '22023';
    end if;
    if p_age_max_days is not null and (p_age_max_days < 0 or p_age_max_days > c_max_age_days) then
      raise exception 'age_max_days must be between 0 and %', c_max_age_days
        using errcode = '22023';
    end if;
    if p_age_min_days is not null and p_age_max_days is not null and p_age_min_days > p_age_max_days then
      raise exception 'age_min_days cannot exceed age_max_days'
        using errcode = '22023';
    end if;
  elsif p_age_min_days is not null or p_age_max_days is not null then
    raise exception 'age bounds require age_mode range'
      using errcode = '22023';
  end if;

  v_price_mode := coalesce(p_price_mode, 'any');
  if v_price_mode not in ('any', 'range', 'missing', 'zero') then
    raise exception 'invalid price_mode: %', v_price_mode
      using errcode = '22023';
  end if;
  if v_price_mode = 'range' then
    if p_price_min_cents is null and p_price_max_cents is null then
      raise exception 'price range requires at least one bound'
        using errcode = '22023';
    end if;
    if p_price_min_cents is not null and (p_price_min_cents < 0 or p_price_min_cents > c_max_safe_cents) then
      raise exception 'price_min_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if p_price_max_cents is not null and (p_price_max_cents < 0 or p_price_max_cents > c_max_safe_cents) then
      raise exception 'price_max_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if p_price_min_cents is not null and p_price_max_cents is not null and p_price_min_cents > p_price_max_cents then
      raise exception 'price_min_cents cannot exceed price_max_cents'
        using errcode = '22023';
    end if;
  elsif p_price_min_cents is not null or p_price_max_cents is not null then
    raise exception 'price bounds require price_mode range'
      using errcode = '22023';
  end if;

  v_sort := coalesce(p_sort, 'entry_desc');
  if v_sort not in ('entry_desc', 'entry_asc', 'sku_asc', 'sku_desc', 'price_asc', 'price_desc', 'title_asc') then
    raise exception 'invalid sort: %', v_sort
      using errcode = '22023';
  end if;

  select c.timezone
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with direct_costs as (
    select
      ce.item_id,
      pg_catalog.count(*)::integer as entry_count,
      pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
    group by ce.item_id
  ),
  derived as (
    select
      i.id,
      i.company_id,
      i.origin_acquisition_id,
      i.sku,
      i.category,
      i.title,
      i.brand,
      i.model,
      i.serial_number,
      i.condition,
      i.operational_status,
      i.entry_date,
      i.currency_code,
      i.allocated_cost_cents,
      i.listed_price_cents,
      i.notes,
      i.recorded_by_source,
      i.created_by,
      i.recorded_at,
      i.updated_at,
      i.version,
      a.title as origin_title,
      a.acquisition_type as origin_type,
      a.competence_date as origin_competence_date,
      a.contracted_amount_cents as origin_contracted_amount_cents,
      coalesce(dc.entry_count, 0) as direct_cost_entry_count,
      dc.direct_cost_cents as direct_cost_cents,
      case
        when i.allocated_cost_cents is not null
          then i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0)
        else null
      end as total_cost_cents,
      (i.operational_status in (
        'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection'
      )) as is_physical,
      (i.operational_status = 'available') as is_available,
      (i.operational_status in ('sold', 'traded', 'discarded')) as is_exited,
      ex.exit_date,
      case
        when i.allocated_cost_cents is not null then 'declared'
        when a.contracted_amount_cents is not null then 'pending'
        else 'unknown'
      end as cost_state
    from public.inventory_items i
    left join public.acquisitions a
      on a.company_id = i.company_id
     and a.id = i.origin_acquisition_id
    left join direct_costs dc
      on dc.item_id = i.id
    left join lateral (
      select pg_catalog.max(e.business_date) as exit_date
      from public.inventory_item_events e
      where e.company_id = i.company_id
        and e.item_id = i.id
        and e.new_status = i.operational_status
        and e.previous_status is distinct from e.new_status
    ) ex on i.operational_status in ('sold', 'traded', 'discarded')
    where i.company_id = p_company_id
  ),
  base as (
    select
      d.*,
      case
        when d.entry_date is null then 'no_entry_date'
        when d.entry_date > v_today then 'future_entry_date'
        when d.is_exited and d.exit_date is null then 'exit_not_recorded'
        when d.is_exited and d.exit_date < d.entry_date then 'invalid_exit_date'
        when d.is_exited and d.exit_date > v_today then 'future_exit_date'
        else 'known'
      end as age_state
    from derived d
  ),
  measured as (
    select
      b.*,
      case
        when b.age_state = 'known'
          then (case when b.is_exited then b.exit_date else v_today end) - b.entry_date
        else null
      end as age_days
    from base b
  ),
  filtered as (
    select m.*
    from measured m
    where (p_item_id is null or m.id = p_item_id)
      and (p_origin_acquisition_id is null or m.origin_acquisition_id = p_origin_acquisition_id)
      and (not coalesce(p_origin_missing, false) or m.origin_acquisition_id is null)
      and (p_condition is null or m.condition = p_condition)
      and (
        p_status is null
        or (p_status = 'physical' and m.is_physical)
        or (p_status <> 'physical' and m.operational_status = p_status)
      )
      and (
        v_age_mode = 'any'
        or (v_age_mode = 'unavailable' and m.age_days is null)
        or (
          v_age_mode = 'range'
          and m.age_days is not null
          and (p_age_min_days is null or m.age_days >= p_age_min_days)
          and (p_age_max_days is null or m.age_days <= p_age_max_days)
        )
      )
      and (
        v_price_mode = 'any'
        or (v_price_mode = 'missing' and m.listed_price_cents is null)
        or (v_price_mode = 'zero' and m.listed_price_cents = 0)
        or (
          v_price_mode = 'range'
          and m.listed_price_cents is not null
          and (p_price_min_cents is null or m.listed_price_cents >= p_price_min_cents)
          and (p_price_max_cents is null or m.listed_price_cents <= p_price_max_cents)
        )
      )
      and (
        v_search is null
        or not exists (
          select 1
          from pg_catalog.unnest(v_patterns) as t(pat)
          where not (
            m.sku ilike t.pat escape '\'
            or m.category ilike t.pat escape '\'
            or m.title ilike t.pat escape '\'
            or coalesce(m.brand, '') ilike t.pat escape '\'
            or coalesce(m.model, '') ilike t.pat escape '\'
          )
        )
      )
  ),
  paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when v_sort = 'entry_asc' then f.entry_date end asc nulls last,
          case when v_sort = 'entry_desc' then f.entry_date end desc nulls last,
          case when v_sort = 'price_asc' then f.listed_price_cents end asc nulls last,
          case when v_sort = 'price_desc' then f.listed_price_cents end desc nulls last,
          case when v_sort = 'sku_desc' then f.sku end desc,
          case when v_sort = 'title_asc' then f.title end asc,
          f.sku asc,
          f.id asc
      ) as rn
    from filtered f
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'sort', v_sort,
    'limit', v_limit,
    'offset', v_offset,
    'filtered', (
      select pg_catalog.jsonb_build_object(
        'total', pg_catalog.count(*),
        'physical', pg_catalog.count(*) filter (where f.is_physical),
        'available', pg_catalog.count(*) filter (where f.is_available),
        'cost_missing', pg_catalog.count(*) filter (where f.allocated_cost_cents is null),
        'price_missing', pg_catalog.count(*) filter (where f.listed_price_cents is null),
        'age_unavailable', pg_catalog.count(*) filter (where f.age_days is null)
      )
      from filtered f
    ),
    'company', (
      select pg_catalog.jsonb_build_object(
        'total', pg_catalog.count(*),
        'physical', pg_catalog.count(*) filter (where m.is_physical),
        'available', pg_catalog.count(*) filter (where m.is_available),
        'cost_missing', pg_catalog.count(*) filter (where m.allocated_cost_cents is null),
        'price_missing', pg_catalog.count(*) filter (where m.listed_price_cents is null),
        'age_unavailable', pg_catalog.count(*) filter (where m.age_days is null)
      )
      from measured m
    ),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'origin_acquisition_id', p.origin_acquisition_id,
            'sku', p.sku,
            'category', p.category,
            'title', p.title,
            'brand', p.brand,
            'model', p.model,
            'serial_number', p.serial_number,
            'condition', p.condition,
            'operational_status', p.operational_status,
            'entry_date', p.entry_date,
            'currency_code', p.currency_code,
            'allocated_cost_cents', p.allocated_cost_cents,
            'direct_cost_cents', p.direct_cost_cents,
            'direct_cost_entry_count', p.direct_cost_entry_count,
            'total_cost_cents', p.total_cost_cents,
            'listed_price_cents', p.listed_price_cents,
            'notes', p.notes,
            'recorded_by_source', p.recorded_by_source,
            'created_by', p.created_by,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at,
            'version', p.version,
            'origin_title', p.origin_title,
            'origin_type', p.origin_type,
            'origin_competence_date', p.origin_competence_date,
            'origin_contracted_amount_cents', p.origin_contracted_amount_cents,
            'cost_state', p.cost_state,
            'is_physical', p.is_physical,
            'is_available', p.is_available,
            'age_state', p.age_state,
            'age_days', p.age_days
          )
          order by p.rn
        )
        from paged p
        where p.rn > v_offset
          and p.rn <= v_offset + v_limit
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_company_inventory(
  uuid, text, uuid, boolean, text, text, text, integer, integer, text, bigint, bigint, text, uuid, integer, integer
) from public, anon, authenticated;

grant execute on function public.query_company_inventory(
  uuid, text, uuid, boolean, text, text, text, integer, integer, text, bigint, bigint, text, uuid, integer, integer
) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. public.record_inventory_item_technical_event — comando transacional e idempotente (EST-03)
--    Registra inspeção, avaria, resolução/reclassificação de avaria, abertura física,
--    testes, início/conclusão de manutenção e custo direto pré-venda (D-05) na mesma transação.
--    Preserva allocated_cost_cents, deriva ator de auth.uid(), protege concorrência (P0411).
-- ---------------------------------------------------------------------------
create or replace function public.record_inventory_item_technical_event(
  p_company_id uuid,
  p_idempotency_key text,
  p_item_id uuid,
  p_expected_version integer,
  p_record_kind text,
  p_business_date date,
  p_summary text,
  p_target_status text default null,
  p_new_condition text default null,
  p_related_event_id uuid default null,
  p_direct_cost_cents bigint default null,
  p_cost_description text default null,
  p_details jsonb default '{}'::jsonb
)
returns table (
  replayed boolean,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant bigint := 9007199254740991;
  v_actor_user_id uuid;
  v_record_kind text;
  v_summary text;
  v_cost_description text;
  v_details jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_item record;
  v_timezone text;
  v_today date;
  v_event_type text;
  v_new_status text;
  v_new_condition text;
  v_new_version integer;
  v_cost_origin text;
  v_cost_entry_id uuid;
  v_event_id uuid;
  v_recorded_at timestamptz;
  v_event_details jsonb;
  v_existing_direct_sum bigint;
  v_direct_cost_sum bigint;
  v_total_cost_cents bigint;
  v_tested_status text;
  v_inspection_result text;
  v_physical_opening text;
  v_defect_category text;
  v_defect_severity text;
  v_resolution_action text;
  v_test_result text;
  v_duration_num numeric;
  v_temp_num numeric;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for technical event'
      using errcode = '42501';
  end if;

  if p_item_id is null then
    raise exception 'item_id is required'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer'
      using errcode = '22023';
  end if;

  v_record_kind := pg_catalog.btrim(coalesce(p_record_kind, ''));
  if v_record_kind not in (
    'inspection',
    'defect_reported',
    'defect_update',
    'maintenance_start',
    'maintenance_complete'
  ) then
    raise exception 'invalid record_kind: %', v_record_kind
      using errcode = '22023';
  end if;

  v_summary := pg_catalog.btrim(coalesce(p_summary, ''));
  if pg_catalog.char_length(v_summary) not between 1 and 240 then
    raise exception 'summary must have between 1 and 240 non-blank characters'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'business_date is required'
      using errcode = '22023';
  end if;

  select c.timezone
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_business_date < date '1970-01-01' or p_business_date > v_today then
    raise exception 'business_date cannot be before 1970-01-01 or in the future'
      using errcode = '22023';
  end if;

  if p_target_status is not null
    and p_target_status not in ('pending_inspection', 'available', 'in_maintenance')
  then
    raise exception 'target_status % is not allowed in EST-03 technical workflow', p_target_status
      using errcode = '22023';
  end if;

  if p_new_condition is not null
    and p_new_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  then
    raise exception 'invalid new_condition: %', p_new_condition
      using errcode = '22023';
  end if;

  if p_direct_cost_cents is not null then
    if p_direct_cost_cents < 0 or p_direct_cost_cents > c_max_safe_cents then
      raise exception 'direct_cost_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if v_record_kind not in ('inspection', 'maintenance_start', 'maintenance_complete') then
      raise exception 'direct_cost_cents is only allowed for pre-sale testing or maintenance events'
        using errcode = '22023';
    end if;
  end if;

  v_cost_description := nullif(pg_catalog.btrim(coalesce(p_cost_description, '')), '');
  if v_cost_description is not null and pg_catalog.char_length(v_cost_description) > 240 then
    raise exception 'cost_description cannot exceed 240 characters'
      using errcode = '22023';
  end if;

  v_details := coalesce(p_details, '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_details) <> 'object' then
    raise exception 'details must be a JSON object'
      using errcode = '22023';
  end if;

  -- Valida metadados estruturados por tipo de registro
  v_physical_opening := nullif(pg_catalog.btrim(coalesce(v_details->>'physical_opening', '')), '');
  if v_physical_opening is not null and v_physical_opening not in ('yes', 'no', 'not_evaluated') then
    raise exception 'invalid physical_opening: %', v_physical_opening
      using errcode = '22023';
  end if;

  v_tested_status := nullif(pg_catalog.btrim(coalesce(v_details->>'tested_status', '')), '');
  if v_tested_status is not null and v_tested_status not in ('tested', 'not_tested', 'not_evaluated') then
    raise exception 'invalid tested_status: %', v_tested_status
      using errcode = '22023';
  end if;

  v_inspection_result := nullif(pg_catalog.btrim(coalesce(v_details->>'inspection_result', '')), '');
  if v_inspection_result is not null and v_inspection_result not in ('approved', 'rejected', 'inconclusive') then
    raise exception 'invalid inspection_result: %', v_inspection_result
      using errcode = '22023';
  end if;

  if v_details ? 'test' and v_details->'test' is not null and pg_catalog.jsonb_typeof(v_details->'test') <> 'null' then
    if pg_catalog.jsonb_typeof(v_details->'test') <> 'object' then
      raise exception 'details.test must be a JSON object'
        using errcode = '22023';
    end if;
    v_test_result := nullif(pg_catalog.btrim(coalesce(v_details->'test'->>'result', '')), '');
    if v_test_result is not null and v_test_result not in ('approved', 'rejected', 'inconclusive') then
      raise exception 'invalid details.test.result: %', v_test_result
        using errcode = '22023';
    end if;
    if (v_details->'test') ? 'duration_minutes'
      and pg_catalog.jsonb_typeof(v_details->'test'->'duration_minutes') <> 'null'
    then
      if pg_catalog.jsonb_typeof(v_details->'test'->'duration_minutes') <> 'number' then
        raise exception 'details.test.duration_minutes must be numeric'
          using errcode = '22023';
      end if;
      v_duration_num := (v_details->'test'->>'duration_minutes')::numeric;
      if v_duration_num < 0 or v_duration_num > 10080 then
        raise exception 'details.test.duration_minutes out of range (0..10080)'
          using errcode = '22023';
      end if;
    end if;
    if (v_details->'test') ? 'temperature_celsius'
      and pg_catalog.jsonb_typeof(v_details->'test'->'temperature_celsius') <> 'null'
    then
      if pg_catalog.jsonb_typeof(v_details->'test'->'temperature_celsius') <> 'number' then
        raise exception 'details.test.temperature_celsius must be numeric'
          using errcode = '22023';
      end if;
      v_temp_num := (v_details->'test'->>'temperature_celsius')::numeric;
      if v_temp_num < -50 or v_temp_num > 200 then
        raise exception 'details.test.temperature_celsius out of range (-50..200)'
          using errcode = '22023';
      end if;
    end if;
  end if;

  if v_record_kind = 'defect_reported' then
    if p_related_event_id is not null then
      raise exception 'defect_reported cannot set related_event_id'
        using errcode = '22023';
    end if;
    v_defect_category := nullif(pg_catalog.btrim(coalesce(v_details->>'defect_category', '')), '');
    v_defect_severity := nullif(pg_catalog.btrim(coalesce(v_details->>'defect_severity', '')), '');
    if v_defect_category not in ('aesthetic', 'functional', 'both') then
      raise exception 'defect_reported requires valid defect_category'
        using errcode = '22023';
    end if;
    if v_defect_severity not in ('low', 'medium', 'high', 'critical') then
      raise exception 'defect_reported requires valid defect_severity'
        using errcode = '22023';
    end if;
    if nullif(pg_catalog.btrim(coalesce(v_details->>'defect_description', '')), '') is null then
      raise exception 'defect_reported requires non-empty defect_description'
        using errcode = '22023';
    end if;
  elsif v_record_kind = 'defect_update' then
    if p_related_event_id is null then
      raise exception 'defect_update requires related_event_id'
        using errcode = '22023';
    end if;
    v_resolution_action := nullif(pg_catalog.btrim(coalesce(v_details->>'resolution_action', '')), '');
    if v_resolution_action not in ('resolved', 'reclassified') then
      raise exception 'defect_update requires resolution_action resolved or reclassified'
        using errcode = '22023';
    end if;
    if v_resolution_action = 'reclassified' then
      v_defect_category := nullif(pg_catalog.btrim(coalesce(v_details->>'defect_category', '')), '');
      v_defect_severity := nullif(pg_catalog.btrim(coalesce(v_details->>'defect_severity', '')), '');
      if v_defect_category not in ('aesthetic', 'functional', 'both') then
        raise exception 'reclassified defect requires valid defect_category'
          using errcode = '22023';
      end if;
      if v_defect_severity not in ('low', 'medium', 'high', 'critical') then
        raise exception 'reclassified defect requires valid defect_severity'
          using errcode = '22023';
      end if;
    end if;
  elsif p_related_event_id is not null then
    raise exception 'related_event_id is only accepted for defect_update'
      using errcode = '22023';
  end if;

  if v_record_kind = 'maintenance_start' then
    if p_target_status is not null and p_target_status <> 'in_maintenance' then
      raise exception 'maintenance_start must transition to in_maintenance'
        using errcode = '22023';
    end if;
  elsif v_record_kind = 'maintenance_complete' then
    if p_target_status is null or p_target_status not in ('available', 'pending_inspection') then
      raise exception 'maintenance_complete requires explicit target_status available or pending_inspection'
        using errcode = '22023';
    end if;
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'expected_version', p_expected_version,
    'record_kind', v_record_kind,
    'business_date', p_business_date,
    'summary', v_summary,
    'target_status', p_target_status,
    'new_condition', p_new_condition,
    'related_event_id', p_related_event_id,
    'direct_cost_cents', p_direct_cost_cents,
    'cost_description', v_cost_description,
    'details', v_details
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_inventory_item_technical_event',
    p_idempotency_key,
    v_request_payload,
    v_actor_user_id,
    'user'
  ) b;

  if v_begin.status = 'replayed' then
    return query
      select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  select
    i.id,
    i.sku,
    i.origin_acquisition_id,
    i.condition,
    i.operational_status,
    i.allocated_cost_cents,
    i.version
  into v_item
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = p_item_id
  for update;

  if not found then
    raise exception 'inventory_item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
  end if;

  if v_item.version <> p_expected_version then
    raise exception 'version_conflict: inventory_item % is at version % but version % was expected',
      p_item_id, v_item.version, p_expected_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_item.version::text;
  end if;

  if v_item.operational_status in ('sold', 'traded', 'discarded', 'reserved') then
    raise exception 'technical workflow is not permitted for unit in status %', v_item.operational_status
      using errcode = '22023';
  end if;

  if v_record_kind = 'maintenance_start' and v_item.operational_status = 'in_maintenance' then
    raise exception 'unit is already in_maintenance'
      using errcode = '22023';
  end if;

  if v_record_kind = 'defect_update' then
    if not exists (
      select 1
      from public.inventory_item_events e
      where e.company_id = p_company_id
        and e.item_id = p_item_id
        and e.id = p_related_event_id
        and e.details->>'kind' = 'defect_reported'
    ) then
      raise exception 'related defect event % not found for item % in company %',
        p_related_event_id, p_item_id, p_company_id
        using errcode = '23503';
    end if;
  end if;

  v_new_status := case
    when v_record_kind = 'maintenance_start' then 'in_maintenance'
    when p_target_status is not null then p_target_status
    else v_item.operational_status
  end;

  v_new_condition := coalesce(p_new_condition, v_item.condition);

  v_event_type := case v_record_kind
    when 'inspection' then 'inspected'
    when 'defect_reported' then 'inspected'
    when 'defect_update' then 'adjustment_note'
    when 'maintenance_start' then 'maintenance_started'
    when 'maintenance_complete' then 'maintenance_completed'
  end;

  v_cost_origin := case
    when p_direct_cost_cents is null then null
    when v_record_kind = 'inspection' then 'pre_sale_testing'
    else 'pre_sale_maintenance'
  end;

  if p_direct_cost_cents is not null then
    select coalesce(pg_catalog.sum(ce.amount_cents), 0)::bigint
    into v_existing_direct_sum
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
      and ce.item_id = p_item_id;

    if (v_existing_direct_sum::numeric + p_direct_cost_cents::numeric) > c_max_safe_cents::numeric
      or (
        v_item.allocated_cost_cents is not null
        and (
          v_item.allocated_cost_cents::numeric
          + v_existing_direct_sum::numeric
          + p_direct_cost_cents::numeric
        ) > c_max_safe_cents::numeric
      )
    then
      raise exception 'accumulated unit cost exceeds safe integer range'
        using errcode = '22023';
    end if;

    v_cost_entry_id := pg_catalog.gen_random_uuid();
  else
    v_cost_entry_id := null;
  end if;

  -- Atualiza somente situação, condição e versão; allocated_cost_cents permanece intacto.
  update public.inventory_items
  set operational_status = v_new_status,
      condition = v_new_condition,
      version = version + 1
  where company_id = p_company_id
    and id = p_item_id
  returning version into v_new_version;

  v_event_details := v_details || pg_catalog.jsonb_build_object(
    'kind', v_record_kind,
    'previous_condition', v_item.condition,
    'new_condition', v_new_condition,
    'previous_version', v_item.version,
    'new_version', v_new_version,
    'related_event_id', p_related_event_id,
    'direct_cost_cents', p_direct_cost_cents,
    'cost_origin', v_cost_origin,
    'cost_entry_id', v_cost_entry_id
  );

  insert into public.inventory_item_events (
    company_id,
    item_id,
    acquisition_id,
    event_type,
    previous_status,
    new_status,
    business_date,
    actor_user_id,
    actor_source,
    command_execution_id,
    summary,
    details
  )
  values (
    p_company_id,
    p_item_id,
    v_item.origin_acquisition_id,
    v_event_type,
    v_item.operational_status,
    v_new_status,
    p_business_date,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_summary,
    v_event_details
  )
  returning id, recorded_at into v_event_id, v_recorded_at;

  if p_direct_cost_cents is not null then
    insert into public.item_cost_entries (
      id,
      company_id,
      item_id,
      source_event_id,
      cost_origin,
      currency_code,
      amount_cents,
      business_date,
      description,
      actor_user_id,
      actor_source,
      command_execution_id
    )
    values (
      v_cost_entry_id,
      p_company_id,
      p_item_id,
      v_event_id,
      v_cost_origin,
      'BRL',
      p_direct_cost_cents,
      p_business_date,
      coalesce(v_cost_description, v_summary),
      v_actor_user_id,
      'user',
      v_begin.execution_id
    );
  end if;

  select pg_catalog.sum(ce.amount_cents)::bigint
  into v_direct_cost_sum
  from public.item_cost_entries ce
  where ce.company_id = p_company_id
    and ce.item_id = p_item_id;

  if v_item.allocated_cost_cents is not null then
    v_total_cost_cents := v_item.allocated_cost_cents + coalesce(v_direct_cost_sum, 0);
  else
    v_total_cost_cents := null;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'company_id', p_company_id,
    'sku', v_item.sku,
    'record_kind', v_record_kind,
    'event_type', v_event_type,
    'event_id', v_event_id,
    'cost_entry_id', v_cost_entry_id,
    'direct_cost_cents', p_direct_cost_cents,
    'allocated_cost_cents', v_item.allocated_cost_cents,
    'direct_cost_total_cents', v_direct_cost_sum,
    'total_cost_cents', v_total_cost_cents,
    'previous_status', v_item.operational_status,
    'new_status', v_new_status,
    'previous_condition', v_item.condition,
    'new_condition', v_new_condition,
    'previous_version', v_item.version,
    'version', v_new_version,
    'actor_user_id', v_actor_user_id,
    'business_date', p_business_date,
    'recorded_at', v_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_inventory_item_technical_event',
    p_idempotency_key,
    v_request_payload,
    v_begin.request_hash,
    v_response,
    v_actor_user_id,
    'user'
  );

  return query
    select false, v_begin.execution_id, v_response;
end;
$$;

revoke all on function public.record_inventory_item_technical_event(
  uuid, text, uuid, integer, text, date, text, text, text, uuid, bigint, text, jsonb
) from public, anon, authenticated;

grant execute on function public.record_inventory_item_technical_event(
  uuid, text, uuid, integer, text, date, text, text, text, uuid, bigint, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Estende reconciliação e abandono seguro para o comando da EST-03.
--    Preserva integralmente contratos e retornos da EST-01 e EST-02.
-- ---------------------------------------------------------------------------
create or replace function public.get_idempotent_command_result(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  found boolean,
  command_status text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_got_lock boolean;
  v_row record;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for command reconciliation'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event'
  ) then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  v_got_lock := pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  if not v_got_lock then
    return query
      select false, 'in_progress'::text, null::uuid, null::jsonb;
    return;
  end if;

  select
    ce.id,
    ce.status,
    ce.response_payload
  into v_row
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor_user_id;

  if found then
    if v_row.status = 'completed' then
      return query
        select true, 'completed'::text, v_row.id, v_row.response_payload;
      return;
    end if;

    return query
      select false, 'abandoned'::text, v_row.id, null::jsonb;
    return;
  end if;

  return query
    select false, 'not_found'::text, null::uuid, null::jsonb;
end;
$$;

revoke all on function public.get_idempotent_command_result(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.get_idempotent_command_result(uuid, text, text)
  to authenticated;

create or replace function public.abandon_idempotent_command(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  outcome text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_existing record;
  v_tombstone_id uuid;
  v_tombstone_payload jsonb;
  v_tombstone_hash text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to abandon command'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event'
  ) then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.status,
    ce.actor_source,
    ce.actor_user_id,
    ce.response_payload
  into v_existing
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key;

  if found then
    if v_existing.actor_source <> 'user' or v_existing.actor_user_id is distinct from v_actor_user_id then
      raise exception 'cannot abandon command registered by another actor'
        using errcode = '42501';
    end if;

    if v_existing.status = 'completed' then
      return query
        select 'completed'::text, v_existing.id, v_existing.response_payload;
      return;
    end if;

    return query
      select 'abandoned'::text, v_existing.id, null::jsonb;
    return;
  end if;

  v_tombstone_id := pg_catalog.gen_random_uuid();
  v_tombstone_payload := pg_catalog.jsonb_build_object(
    'abandoned', true,
    'command_type', v_command_type,
    'idempotency_key', v_idempotency_key
  );
  v_tombstone_hash := internal.compute_command_request_hash(v_tombstone_payload);

  insert into internal.command_executions (
    id,
    company_id,
    command_type,
    idempotency_key,
    actor_user_id,
    actor_source,
    request_hash,
    request_payload,
    status,
    response_payload
  )
  values (
    v_tombstone_id,
    p_company_id,
    v_command_type,
    v_idempotency_key,
    v_actor_user_id,
    'user',
    v_tombstone_hash,
    v_tombstone_payload,
    'abandoned',
    pg_catalog.jsonb_build_object('abandoned', true)
  );

  return query
    select 'abandoned'::text, v_tombstone_id, null::jsonb;
end;
$$;

revoke all on function public.abandon_idempotent_command(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.abandon_idempotent_command(uuid, text, text)
  to authenticated;
