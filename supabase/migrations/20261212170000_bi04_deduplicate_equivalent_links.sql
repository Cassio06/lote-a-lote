-- Só desconta do legado pares inequivocamente equivalentes à base operacional da BI-01.
create function internal.bi04_mig03_labels_match(p_title text, p_label text)
returns boolean
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select pg_catalog.char_length(p_title) >= 4 and pg_catalog.char_length(p_label) >= 4 and (
    pg_catalog.strpos(p_title collate "C", p_label collate "C") > 0
    or pg_catalog.strpos(p_label collate "C", p_title collate "C") > 0
  );
$$;

revoke all on function internal.bi04_mig03_labels_match(text, text)
  from public, anon, authenticated, service_role;

create function internal.compute_bi04_equal_linked_sales(
  p_company_id uuid, p_opening_id uuid, p_year integer, p_month integer
)
returns table (pair_count bigint, equivalent_count bigint, duplicate_revenue numeric, duplicate_cost numeric)
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  with linked as materialized (
    select d.legacy_record_id, d.operational_sale_id, d.values_diverge, d.field_comparisons
    from public.opening_overlap_decisions d
    join public.legacy_sales_records l on l.company_id = d.company_id and l.id = d.legacy_record_id
    where d.company_id = p_company_id and d.opening_id = p_opening_id
      and d.decision = 'link_same_fact' and d.state = 'linked'
      and l.competence_year = p_year and l.competence_month = p_month
  ), equivalent as (
    select l.total_revenue_cents, l.total_cost_cents
    from linked d
    join public.legacy_sales_records l on l.company_id = p_company_id and l.id = d.legacy_record_id
    join public.sales s on s.company_id = p_company_id and s.id = d.operational_sale_id
    cross join lateral (
      select count(*) as line_count,
        bool_and(sl.competence_year = p_year and sl.competence_month = p_month
          and sl.cost_state = 'known' and sl.total_cost_cents is not null
          and sl.profit_cents is not null and sl.allocated_charges_cents = 0) as lines_eligible,
        sum(sl.charged_amount_cents) as charged,
        sum(sl.net_revenue_amount_cents) as net_revenue,
        sum(sl.total_cost_cents) as cost
      from public.sale_lines sl where sl.company_id = s.company_id and sl.sale_id = s.id
    ) lines
    where not d.values_diverge
      and case when pg_catalog.jsonb_typeof(d.field_comparisons) = 'array'
        then pg_catalog.jsonb_array_length(d.field_comparisons) = 2 else false end
      and d.field_comparisons @> '[{"field":"totalRevenueCents","comparison":"equal"},{"field":"totalCostCents","comparison":"equal"}]'::jsonb
      and s.competence_year = p_year and s.competence_month = p_month
      and s.cost_completeness = 'complete' and s.total_charges_cents = 0
      and lines.line_count > 0 and lines.lines_eligible is true
      and s.charged_amount_cents = lines.charged and s.net_revenue_amount_cents = lines.net_revenue
      and s.total_cost_cents = lines.cost
      and l.total_revenue_cents = lines.net_revenue and l.total_cost_cents = lines.cost
      and (l.total_revenue_cents <> 0 or l.unit_sale_price_zero_confirmed)
      and (l.total_cost_cents <> 0 or l.unit_cost_zero_confirmed)
      and not exists (select 1 from public.sale_adjustments a where a.company_id = s.company_id and a.sale_id = s.id)
      and not exists (select 1 from public.sale_charge_recoveries r where r.company_id = s.company_id and r.sale_id = s.id)
      and not exists (
        select 1 from public.opening_overlap_decisions other
        where other.company_id = p_company_id and other.opening_id = p_opening_id
          and ((other.legacy_record_id = l.id and other.operational_sale_id <> s.id)
            or (other.operational_sale_id = s.id and other.legacy_record_id <> l.id))
      )
      -- Replica o critério de candidato da MIG-03 mesmo para pares ainda sem decisão.
      and not exists (
        select 1 from public.sales other
        where other.company_id = p_company_id and other.id <> s.id
          and other.competence_year = p_year and other.competence_month = p_month
          and (other.charged_amount_cents = l.total_revenue_cents or exists (
            select 1 from public.sale_lines ol
            cross join lateral (select internal.normalize_migration_text_token(ol.title) as title) n
            where ol.company_id = other.company_id and ol.sale_id = other.id
              and internal.bi04_mig03_labels_match(n.title, l.normalized_product_name)
          ))
      )
      and not exists (
        select 1 from public.legacy_sales_records other
        where other.company_id = p_company_id and other.id <> l.id
          and other.competence_year = p_year and other.competence_month = p_month
          and (other.total_revenue_cents = s.charged_amount_cents or exists (
            select 1 from public.sale_lines sl
            cross join lateral (select internal.normalize_migration_text_token(sl.title) as title) n
            where sl.company_id = s.company_id and sl.sale_id = s.id
              and internal.bi04_mig03_labels_match(n.title, other.normalized_product_name)
          ))
      )
  )
  select (select count(*) from linked), count(*), sum(total_revenue_cents), sum(total_cost_cents)
  from equivalent;
$$;

revoke all on function internal.compute_bi04_equal_linked_sales(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;

create or replace function internal.compute_bi04_unambiguous_month_values_from_proof(p_company_id uuid, p_year integer, p_month integer, p_proof jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_key text;
  v_overlap jsonb;
  v_links jsonb;
  v_operational jsonb;
  v_legacy jsonb;
  v_equivalent record;
  v_duplicate_revenue numeric := 0;
  v_duplicate_cost numeric := 0;
  v_revenue numeric;
  v_cost numeric;
begin
  if p_year is null or p_year not between 1970 and 2100
    or p_month is null or p_month not between 1 and 12 then
    raise exception 'invalid competence' using errcode = '22023';
  end if;
  v_key := pg_catalog.to_char(pg_catalog.make_date(p_year, p_month, 1), 'YYYY-MM');
  if p_proof ->> 'status' is distinct from 'unchanged' then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'history_proof_unverified');
  end if;

  select m.value -> 'evidence' into v_overlap
  from pg_catalog.jsonb_array_elements(p_proof -> 'liveOverlapMonths') as m(value)
  where m.value ->> 'competenceKey' = v_key;

  if not found then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'month_outside_attested_window');
  end if;

  v_links := v_overlap -> 'linkCounts';
  if v_overlap #>> '{coverage,legacy}' is distinct from 'complete'
    or v_overlap #>> '{coverage,operational}' is distinct from 'complete'
    or v_overlap #> '{diagnostics,reviewSourceWellFormed}' is distinct from 'true'::jsonb
    or v_links ->> 'notReviewed' is distinct from '0'
    or v_links ->> 'unreconciled' is distinct from '0'
    or v_links ->> 'pendingValueDecision' is distinct from '0'
    or v_links ->> 'linkedCrossMonth' is distinct from '0' then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'overlap_unresolved');
  end if;
  if v_links ->> 'linked' is distinct from '0' then
    select e.* into v_equivalent from internal.compute_bi04_equal_linked_sales(
      p_company_id, (p_proof ->> 'openingId')::uuid, p_year, p_month
    ) e;
    if v_equivalent.pair_count::text is distinct from v_links ->> 'linked'
      or v_equivalent.equivalent_count <> v_equivalent.pair_count then
      return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'linked_values_pending');
    end if;
    v_duplicate_revenue := v_equivalent.duplicate_revenue;
    v_duplicate_cost := v_equivalent.duplicate_cost;
  end if;

  v_operational := internal.compute_bi01_period_evidence(p_company_id, 'operational', p_year, p_month) -> 'snapshot_summary';
  v_legacy := internal.compute_bi01_period_evidence(p_company_id, 'legacy', p_year, p_month) -> 'snapshot_summary';
  if v_operational ->> 'adjustment_count' is distinct from '0'
    or v_operational ->> 'charge_recovery_count' is distinct from '0'
    or v_operational ->> 'disposal_count' is distinct from '0'
    or exists (
      select 1 from public.sales s
      where s.company_id = p_company_id and s.competence_year = p_year and s.competence_month = p_month
        and s.total_charges_cents <> 0
    ) or exists (
      select 1 from public.sale_lines l
      where l.company_id = p_company_id and l.competence_year = p_year and l.competence_month = p_month
        and l.allocated_charges_cents <> 0
    ) then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'operational_value_basis_pending');
  end if;
  if v_operational ->> 'unknown_cost_unit_count' is distinct from '0'
    or v_legacy ->> 'incomplete_record_count' is distinct from '0' then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'incomplete_cost_or_revenue');
  end if;
  if v_operational ->> 'sale_unit_count' = '0' and v_legacy ->> 'legacy_sale_record_count' = '0' then
    return pg_catalog.jsonb_build_object('status', 'no_data');
  end if;

  v_revenue := (v_operational ->> 'net_revenue_cents')::numeric + (v_legacy ->> 'known_revenue_cents')::numeric - v_duplicate_revenue;
  v_cost := (v_operational ->> 'recognized_known_cost_cents')::numeric + (v_legacy ->> 'known_cost_cents')::numeric - v_duplicate_cost;
  return pg_catalog.jsonb_build_object('status', 'candidate', 'competenceKey', v_key,
    'netRevenueCents', v_revenue::text, 'recognizedCostCents', v_cost::text,
    'salesProfitCents', (v_revenue - v_cost)::text);
end;
$$;
