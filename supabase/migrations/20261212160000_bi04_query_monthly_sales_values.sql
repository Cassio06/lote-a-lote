-- BI-04: apuração de vendas pré-corte no recorte mensal comprovado.
create function internal.compute_bi04_unambiguous_month_values_from_proof(p_company_id uuid, p_year integer, p_month integer, p_proof jsonb)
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
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'linked_values_pending');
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

  v_revenue := (v_operational ->> 'net_revenue_cents')::numeric + (v_legacy ->> 'known_revenue_cents')::numeric;
  v_cost := (v_operational ->> 'recognized_known_cost_cents')::numeric + (v_legacy ->> 'known_cost_cents')::numeric;
  return pg_catalog.jsonb_build_object('status', 'candidate', 'competenceKey', v_key,
    'netRevenueCents', v_revenue::text, 'recognizedCostCents', v_cost::text,
    'salesProfitCents', (v_revenue - v_cost)::text);
end;
$$;

revoke all on function internal.compute_bi04_unambiguous_month_values_from_proof(uuid, integer, integer, jsonb)
  from public, anon, authenticated, service_role;

create or replace function internal.compute_bi04_unambiguous_month_values(p_company_id uuid, p_year integer, p_month integer)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select internal.compute_bi04_unambiguous_month_values_from_proof(
    p_company_id, p_year, p_month, public.query_opening_monthly_history_evidence(p_company_id)
  );
$$;

create function public.query_opening_monthly_sales_values(p_company_id uuid, p_from_month text, p_to_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_from date;
  v_to date;
  v_reference date;
  v_cutoff_month date;
  v_last_complete_month date;
  v_proof jsonb;
  v_months jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_from_month is null or p_to_month is null
     or p_from_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or p_to_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or p_from_month < '1970-01' or p_to_month > '2100-12' or p_from_month > p_to_month then
    raise exception 'invalid competence window' using errcode = '22023';
  end if;
  v_from := (p_from_month || '-01')::date;
  v_to := (p_to_month || '-01')::date;
  if v_to >= (v_from + interval '120 months')::date then
    raise exception 'month span cannot exceed 120 months' using errcode = '22023';
  end if;

  -- Uma prova para todo o pedido. A função STABLE e as chamadas abaixo compartilham o snapshot.
  v_proof := public.query_opening_monthly_history_evidence(p_company_id);
  if v_proof ->> 'status' is distinct from 'unchanged' then
    return pg_catalog.jsonb_build_object('status', 'proof_unverified', 'companyId', p_company_id);
  end if;

  v_reference := (v_proof ->> 'referenceDate')::date;
  v_cutoff_month := pg_catalog.date_trunc('month', v_reference::timestamp)::date;
  v_last_complete_month := case when v_reference = (v_cutoff_month + interval '1 month')::date - 1
    then v_cutoff_month else (v_cutoff_month - interval '1 month')::date end;

  select coalesce(pg_catalog.jsonb_agg(
    internal.compute_bi04_unambiguous_month_values_from_proof(p_company_id,
      extract(year from m.month_start)::integer, extract(month from m.month_start)::integer, v_proof)
    || pg_catalog.jsonb_build_object('competenceKey', pg_catalog.to_char(m.month_start, 'YYYY-MM'))
    order by m.month_start
  ), '[]'::jsonb)
  into v_months
  from pg_catalog.generate_series(v_from::timestamp, least(v_to, v_last_complete_month)::timestamp,
    interval '1 month') as m(month_start);

  return pg_catalog.jsonb_build_object('status', 'ready', 'companyId', p_company_id,
    'openingId', v_proof ->> 'openingId', 'referenceDate', v_proof ->> 'referenceDate',
    'boundReviewVersion', v_proof ->> 'boundReviewVersion', 'months', v_months);
end;
$$;

revoke all on function public.query_opening_monthly_sales_values(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.query_opening_monthly_sales_values(uuid, text, text) to authenticated;
