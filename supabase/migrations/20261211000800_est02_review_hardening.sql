-- EST-02 (revisão): Trata data de saída futura como idade indisponível (CA-14).
-- Migration estritamente aditiva sobre 20261211000700_est02_inventory_query_and_price_change.sql.
-- Preserva assinatura, privilégios, isolamento RLS, paginação e o cálculo válido de saída passada.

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

  with derived as (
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
    left join lateral (
      -- Data de saída: último evento que levou a unidade ao status terminal atual.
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
