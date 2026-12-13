-- FIN-01 (revisão P1.2): Acesso paginado e pesquisável a TODOS os custos diretos
-- pré-venda elegíveis (EST-03) além do recorte dos 100 mais recentes, sem baixar
-- toda a lista para o cliente e preservando integralmente RLS, isolamento por
-- empresa, unicidade custo/obrigação e contratos existentes.
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001100.

-- ---------------------------------------------------------------------------
-- 1. Índice parcial para paginação determinística dos custos diretos positivos
-- ---------------------------------------------------------------------------
create index if not exists idx_item_cost_entries_company_positive_date
  on public.item_cost_entries (company_id, business_date desc, recorded_at desc, id desc)
  where amount_cents > 0;

-- ---------------------------------------------------------------------------
-- 2. Nova RPC somente leitura (SECURITY INVOKER, RLS nativo):
--    public.query_unlinked_direct_costs
--    Entrega paginação (limit/offset) e busca por SKU, título da peça ou
--    descrição do custo, sempre devolvendo contagem total real da empresa e
--    contagem filtrada para continuação explícita.
-- ---------------------------------------------------------------------------
create or replace function public.query_unlinked_direct_costs(
  p_company_id uuid,
  p_search text default null,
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
  v_actor_user_id uuid;
  v_limit integer;
  v_offset integer;
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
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
    raise exception 'active company membership required for unlinked direct costs query'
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

  with eligible as (
    select
      ice.id as cost_entry_id,
      ice.item_id,
      i.sku as item_sku,
      i.title as item_title,
      ice.cost_origin,
      ice.amount_cents,
      ice.business_date,
      ice.description,
      ice.recorded_at
    from public.item_cost_entries ice
    join public.inventory_items i
      on i.company_id = ice.company_id and i.id = ice.item_id
    where ice.company_id = p_company_id
      and ice.amount_cents > 0
      and not exists (
        select 1
        from public.financial_obligations o
        where o.company_id = ice.company_id
          and o.origin_cost_entry_id = ice.id
          and o.status <> 'cancelled'
      )
  ),
  filtered as (
    select e.*
    from eligible e
    where v_search is null
      or not exists (
        select 1
        from pg_catalog.unnest(v_patterns) as pat(p)
        where not (
          e.item_sku ilike pat.p escape '\'
          or e.item_title ilike pat.p escape '\'
          or e.description ilike pat.p escape '\'
        )
      )
  ),
  paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.business_date desc, f.recorded_at desc, f.cost_entry_id desc
      ) as rn
    from filtered f
  ),
  totals as (
    select
      (select pg_catalog.count(*)::integer from eligible) as total_unlinked_count,
      (select pg_catalog.count(*)::integer from filtered) as filtered_total_count
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'total_unlinked_count', t.total_unlinked_count,
    'filtered_total_count', t.filtered_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + v_limit) < t.filtered_total_count,
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'cost_entry_id', p.cost_entry_id,
            'item_id', p.item_id,
            'item_sku', p.item_sku,
            'item_title', p.item_title,
            'cost_origin', p.cost_origin,
            'amount_cents', p.amount_cents,
            'business_date', p.business_date,
            'description', p.description,
            'recorded_at', p.recorded_at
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
  into v_result
  from totals t;

  return v_result;
end;
$$;

revoke all on function public.query_unlinked_direct_costs(uuid, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.query_unlinked_direct_costs(uuid, text, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Estende public.query_company_financial_overview (preservando assinatura
--    exata) para expor `unlinked_direct_costs_total` (contagem total real dos
--    custos diretos elegíveis sem truncamento).
-- ---------------------------------------------------------------------------
create or replace function public.query_company_financial_overview(
  p_company_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_origin text default null,
  p_obligation_status text default null,
  p_acquisition_id uuid default null,
  p_obligations_limit integer default 100,
  p_obligations_offset integer default 0,
  p_cash_limit integer default 100,
  p_cash_offset integer default 0
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_origin text;
  v_ob_status text;
  v_ob_limit integer;
  v_ob_offset integer;
  v_cash_limit integer;
  v_cash_offset integer;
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
    raise exception 'active company membership required for financial query'
      using errcode = '42501';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
      using errcode = '22023';
  end if;

  v_origin := nullif(pg_catalog.btrim(coalesce(p_origin, '')), '');
  if v_origin is not null and v_origin not in (
    'acquisition_supplier',
    'acquisition_freight',
    'direct_item_cost',
    'general_expense'
  ) then
    raise exception 'invalid origin filter: %', v_origin
      using errcode = '22023';
  end if;

  v_ob_status := nullif(pg_catalog.btrim(coalesce(p_obligation_status, '')), '');
  if v_ob_status is not null and v_ob_status not in ('open_or_partial', 'open', 'partially_paid', 'paid', 'cancelled') then
    raise exception 'invalid obligation_status filter: %', v_ob_status
      using errcode = '22023';
  end if;

  v_ob_limit := coalesce(p_obligations_limit, 100);
  v_ob_offset := coalesce(p_obligations_offset, 0);
  v_cash_limit := coalesce(p_cash_limit, 100);
  v_cash_offset := coalesce(p_cash_offset, 0);

  if v_ob_limit < 1 or v_ob_limit > 200 or v_cash_limit < 1 or v_cash_limit > 200 then
    raise exception 'limits must be between 1 and 200'
      using errcode = '22023';
  end if;
  if v_ob_offset < 0 or v_cash_offset < 0 then
    raise exception 'offsets must be >= 0'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with ob_base as (
    select
      o.id,
      o.company_id,
      o.direction,
      o.obligation_origin,
      o.origin_acquisition_id,
      o.origin_item_id,
      o.origin_cost_entry_id,
      o.counterparty_name,
      o.description,
      o.competence_date,
      o.due_date,
      o.currency_code,
      o.original_amount_cents,
      o.paid_amount_cents,
      (o.original_amount_cents - o.paid_amount_cents)::bigint as remaining_amount_cents,
      o.status,
      o.notes,
      o.recorded_at,
      o.updated_at,
      o.version,
      a.title as acquisition_title,
      a.competence_date as acquisition_competence_date,
      i.sku as item_sku,
      i.title as item_title,
      coalesce(sc.settlement_count, 0)::integer as settlement_count,
      (o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_today) as is_overdue
    from public.financial_obligations o
    left join public.acquisitions a
      on a.company_id = o.company_id and a.id = o.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = o.company_id and i.id = o.origin_item_id
    left join lateral (
      select pg_catalog.count(*)::integer as settlement_count
      from public.financial_settlements s
      where s.company_id = o.company_id and s.obligation_id = o.id
    ) sc on true
    where o.company_id = p_company_id
  ),
  ob_filtered as (
    select b.*
    from ob_base b
    where (v_origin is null or b.obligation_origin = v_origin)
      and (p_acquisition_id is null or b.origin_acquisition_id = p_acquisition_id)
      and (
        v_ob_status is null
        or (v_ob_status = 'open_or_partial' and b.status in ('open', 'partially_paid'))
        or (v_ob_status <> 'open_or_partial' and b.status = v_ob_status)
      )
  ),
  ob_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when f.status in ('open', 'partially_paid') then 0 else 1 end asc,
          f.due_date asc nulls last,
          f.competence_date desc,
          f.recorded_at desc,
          f.id desc
      ) as rn
    from ob_filtered f
  ),
  ce_base as (
    select
      ce.id,
      ce.company_id,
      ce.entry_direction,
      ce.entry_origin,
      ce.settlement_id,
      ce.obligation_id,
      ce.origin_acquisition_id,
      ce.origin_item_id,
      ce.origin_cost_entry_id,
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      o.counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title
    from public.cash_entries ce
    join public.financial_obligations o
      on o.company_id = ce.company_id and o.id = ce.obligation_id
    left join public.acquisitions a
      on a.company_id = ce.company_id and a.id = ce.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = ce.company_id and i.id = ce.origin_item_id
    where ce.company_id = p_company_id
  ),
  ce_filtered as (
    select c.*
    from ce_base c
    where (p_date_from is null or c.effective_date >= p_date_from)
      and (p_date_to is null or c.effective_date <= p_date_to)
      and (v_origin is null or c.entry_origin = v_origin)
      and (p_acquisition_id is null or c.origin_acquisition_id = p_acquisition_id)
  ),
  ce_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.effective_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from ce_filtered f
  ),
  unlinked_costs_all as (
    select
      ice.id as cost_entry_id,
      ice.item_id,
      i.sku as item_sku,
      i.title as item_title,
      ice.cost_origin,
      ice.amount_cents,
      ice.business_date,
      ice.description,
      ice.recorded_at,
      pg_catalog.row_number() over (
        order by ice.business_date desc, ice.recorded_at desc, ice.id desc
      ) as rn
    from public.item_cost_entries ice
    join public.inventory_items i
      on i.company_id = ice.company_id and i.id = ice.item_id
    where ice.company_id = p_company_id
      and ice.amount_cents > 0
      and not exists (
        select 1
        from public.financial_obligations o
        where o.company_id = ice.company_id
          and o.origin_cost_entry_id = ice.id
          and o.status <> 'cancelled'
      )
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'has_opening_balance', false,
    'acquisition_coverage', case
      when p_acquisition_id is null then null::jsonb
      else (
        select pg_catalog.jsonb_build_object(
          'acquisition_id', a.id,
          'contracted_amount_cents', a.contracted_amount_cents,
          'direct_freight_cents', a.direct_freight_cents,
          'freight_mode', a.freight_mode,
          'distributable_base_cents', case
            when a.contracted_amount_cents is null then null::bigint
            when a.freight_mode = 'additional' and a.direct_freight_cents is not null
              then a.contracted_amount_cents + a.direct_freight_cents
            else a.contracted_amount_cents
          end,
          'active_obligation_count', coalesce(cov.active_count, 0),
          'covered_total_cents', coalesce(cov.covered_total, 0::numeric)::text,
          'covered_supplier_cents', coalesce(cov.covered_supplier, 0::numeric)::text,
          'covered_freight_cents', coalesce(cov.covered_freight, 0::numeric)::text,
          'has_active_freight_obligation', coalesce(cov.has_active_freight, false),
          'uncovered_total_cents', case
            when a.contracted_amount_cents is null then null::bigint
            else greatest(
              0::numeric,
              (
                case
                  when a.freight_mode = 'additional' and a.direct_freight_cents is not null
                    then a.contracted_amount_cents::numeric + a.direct_freight_cents::numeric
                  else a.contracted_amount_cents::numeric
                end
              ) - coalesce(cov.covered_total, 0::numeric)
            )::bigint
          end
        )
        from public.acquisitions a
        left join lateral (
          select
            pg_catalog.count(*)::integer as active_count,
            coalesce(pg_catalog.sum(o.original_amount_cents), 0::numeric) as covered_total,
            coalesce(
              pg_catalog.sum(o.original_amount_cents) filter (where o.obligation_origin = 'acquisition_supplier'),
              0::numeric
            ) as covered_supplier,
            coalesce(
              pg_catalog.sum(o.original_amount_cents) filter (where o.obligation_origin = 'acquisition_freight'),
              0::numeric
            ) as covered_freight,
            pg_catalog.bool_or(o.obligation_origin = 'acquisition_freight') as has_active_freight
          from public.financial_obligations o
          where o.company_id = a.company_id
            and o.origin_acquisition_id = a.id
            and o.status <> 'cancelled'
        ) cov on true
        where a.company_id = p_company_id
          and a.id = p_acquisition_id
      )
    end,
    'cash_company', (
      select pg_catalog.jsonb_build_object(
        'entry_count', pg_catalog.count(*),
        'total_inflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)::text,
        'total_outflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)::text,
        'net_registered_movements_cents', (
          coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)
          - coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)
        )::text
      )
      from ce_base c
    ),
    'cash_filtered', (
      select pg_catalog.jsonb_build_object(
        'entry_count', pg_catalog.count(*),
        'total_inflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)::text,
        'total_outflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)::text,
        'net_registered_movements_cents', (
          coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)
          - coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)
        )::text,
        'by_origin', pg_catalog.jsonb_build_object(
          'acquisition_supplier', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'acquisition_supplier' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'acquisition_freight', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'acquisition_freight' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'direct_item_cost', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'direct_item_cost' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'general_expense', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'general_expense' and c.entry_direction = 'outflow'), 0::numeric)::text
        )
      )
      from ce_filtered c
    ),
    'obligations_summary', (
      select pg_catalog.jsonb_build_object(
        'total_count', pg_catalog.count(*),
        'open_count', pg_catalog.count(*) filter (where b.status = 'open'),
        'partially_paid_count', pg_catalog.count(*) filter (where b.status = 'partially_paid'),
        'paid_count', pg_catalog.count(*) filter (where b.status = 'paid'),
        'total_expected_remaining_cents', coalesce(pg_catalog.sum(b.remaining_amount_cents) filter (where b.status in ('open', 'partially_paid')), 0::numeric)::text,
        'overdue_count', pg_catalog.count(*) filter (where b.is_overdue),
        'overdue_remaining_cents', coalesce(pg_catalog.sum(b.remaining_amount_cents) filter (where b.is_overdue), 0::numeric)::text,
        'no_due_date_open_count', pg_catalog.count(*) filter (where b.status in ('open', 'partially_paid') and b.due_date is null)
      )
      from ob_base b
    ),
    'obligations_filtered_total', (select pg_catalog.count(*) from ob_filtered),
    'obligations', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'direction', p.direction,
            'obligation_origin', p.obligation_origin,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_item_id', p.origin_item_id,
            'origin_cost_entry_id', p.origin_cost_entry_id,
            'counterparty_name', p.counterparty_name,
            'description', p.description,
            'competence_date', p.competence_date,
            'due_date', p.due_date,
            'currency_code', p.currency_code,
            'original_amount_cents', p.original_amount_cents,
            'paid_amount_cents', p.paid_amount_cents,
            'remaining_amount_cents', p.remaining_amount_cents,
            'status', p.status,
            'notes', p.notes,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at,
            'version', p.version,
            'acquisition_title', p.acquisition_title,
            'acquisition_competence_date', p.acquisition_competence_date,
            'item_sku', p.item_sku,
            'item_title', p.item_title,
            'settlement_count', p.settlement_count,
            'is_overdue', p.is_overdue
          )
          order by p.rn
        )
        from ob_paged p
        where p.rn > v_ob_offset
          and p.rn <= v_ob_offset + v_ob_limit
      ),
      '[]'::jsonb
    ),
    'cash_entries', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'entry_direction', p.entry_direction,
            'entry_origin', p.entry_origin,
            'settlement_id', p.settlement_id,
            'obligation_id', p.obligation_id,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_item_id', p.origin_item_id,
            'origin_cost_entry_id', p.origin_cost_entry_id,
            'effective_date', p.effective_date,
            'currency_code', p.currency_code,
            'amount_cents', p.amount_cents,
            'description', p.description,
            'payment_method', p.payment_method,
            'reconciliation_status', p.reconciliation_status,
            'actor_user_id', p.actor_user_id,
            'actor_source', p.actor_source,
            'recorded_at', p.recorded_at,
            'counterparty_name', p.counterparty_name,
            'obligation_competence_date', p.obligation_competence_date,
            'obligation_due_date', p.obligation_due_date,
            'acquisition_title', p.acquisition_title,
            'item_sku', p.item_sku,
            'item_title', p.item_title
          )
          order by p.rn
        )
        from ce_paged p
        where p.rn > v_cash_offset
          and p.rn <= v_cash_offset + v_cash_limit
      ),
      '[]'::jsonb
    ),
    'unlinked_direct_costs_total', (select pg_catalog.count(*)::integer from unlinked_costs_all),
    'unlinked_direct_costs', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'cost_entry_id', u.cost_entry_id,
            'item_id', u.item_id,
            'item_sku', u.item_sku,
            'item_title', u.item_title,
            'cost_origin', u.cost_origin,
            'amount_cents', u.amount_cents,
            'business_date', u.business_date,
            'description', u.description,
            'recorded_at', u.recorded_at
          )
          order by u.rn
        )
        from unlinked_costs_all u
        where u.rn <= 25
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_company_financial_overview(
  uuid, date, date, text, text, uuid, integer, integer, integer, integer
) from public, anon, authenticated;

grant execute on function public.query_company_financial_overview(
  uuid, date, date, text, text, uuid, integer, integer, integer, integer
) to authenticated;
