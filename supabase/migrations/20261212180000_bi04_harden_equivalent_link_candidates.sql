-- Reutiliza os títulos normalizados da competência e recusa trilha de ajustes incompleta.
create or replace function internal.compute_bi04_equal_linked_sales(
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
  ), month_sales as materialized (
    select s.id, s.charged_amount_cents
    from public.sales s
    where s.company_id = p_company_id and s.competence_year = p_year and s.competence_month = p_month
  ), month_titles as materialized (
    select distinct sl.sale_id, internal.normalize_migration_text_token(sl.title) as title
    from month_sales s
    join public.sale_lines sl on sl.company_id = p_company_id and sl.sale_id = s.id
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
      and s.adjusted_revenue_total_cents = 0 and s.returned_item_count = 0
      and s.cancelled_receivable_cents = 0 and s.charge_recovered_total_cents = 0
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
        select 1 from month_sales other
        where other.id <> s.id and other.charged_amount_cents = l.total_revenue_cents
      )
      and not exists (
        select 1 from month_titles other
        where other.sale_id <> s.id and internal.bi04_mig03_labels_match(other.title, l.normalized_product_name)
      )
      and not exists (
        select 1 from public.legacy_sales_records other
        where other.company_id = p_company_id and other.id <> l.id
          and other.competence_year = p_year and other.competence_month = p_month
          and (other.total_revenue_cents = s.charged_amount_cents or exists (
            select 1 from month_titles title
            where title.sale_id = s.id and internal.bi04_mig03_labels_match(title.title, other.normalized_product_name)
          ))
      )
  )
  select (select count(*) from linked), count(*), sum(total_revenue_cents), sum(total_cost_cents)
  from equivalent;
$$;

revoke all on function internal.compute_bi04_equal_linked_sales(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;
