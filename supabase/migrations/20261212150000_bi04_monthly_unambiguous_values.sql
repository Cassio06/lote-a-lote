-- Primeiro recorte de valores do pré-corte. Mantém a apuração interna enquanto
-- as regras para vínculos, ajustes, encargos e despesas legadas estão em aberto.
create function internal.compute_bi04_unambiguous_month_values(p_company_id uuid, p_year integer, p_month integer)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_key text;
  v_proof jsonb;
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
  v_proof := public.query_opening_monthly_history_evidence(p_company_id);
  if v_proof ->> 'status' is distinct from 'unchanged' then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'reason', 'history_proof_unverified');
  end if;

  select m.value -> 'evidence' into v_overlap
  from pg_catalog.jsonb_array_elements(v_proof -> 'liveOverlapMonths') as m(value)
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

revoke all on function internal.compute_bi04_unambiguous_month_values(uuid, integer, integer)
  from public, anon, authenticated, service_role;
