-- BI-04 / CA-43: captura somente a base pré-corte atestável da revisão.
-- O digest daqui cobre entradas por fonte. As decisões de pares têm prova própria na confirmação.
create function internal.compute_bi04_review_monthly_inputs(p_company_id uuid, p_reference_date date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  -- Mesmo limite das consultas de competências da BI-01.
  c_max_month_span constant integer := 120;
  v_cutoff_month date;
  v_last_month date;
  v_oldest_supported_month date;
  v_start_month date;
  v_month date;
  v_older_operational bigint;
  v_older_legacy bigint;
  v_year integer;
  v_month_number integer;
  v_operational jsonb;
  v_legacy jsonb;
  v_months jsonb := '[]'::jsonb;
  v_context jsonb;
begin
  if p_company_id is null or p_reference_date is null
     or p_reference_date not between date '1970-01-01' and date '2100-12-31' then
    raise exception 'company and reference date in supported range are required' using errcode = '22023';
  end if;

  v_cutoff_month := pg_catalog.date_trunc('month', p_reference_date::timestamp)::date;
  v_last_month := case
    when p_reference_date = (v_cutoff_month + interval '1 month')::date - 1 then v_cutoff_month
    else (v_cutoff_month - interval '1 month')::date
  end;
  v_oldest_supported_month := greatest(date '1970-01-01',
    (v_last_month - pg_catalog.make_interval(months => c_max_month_span - 1))::date);

  -- A união inclui as competências dos cabeçalhos (pareamento) e das linhas (atividade).
  with dates as (
    select competence_year as y, competence_month as m, true as operational
    from public.sales where company_id = p_company_id
    union all
    select competence_year, competence_month, true
    from public.sale_lines where company_id = p_company_id
    union all
    select competence_year, competence_month, true
    from public.sale_adjustments where company_id = p_company_id
    union all
    select competence_year, competence_month, true
    from public.sale_charge_recoveries where company_id = p_company_id
    union all
    select competence_year, competence_month, true
    from public.inventory_item_disposals where company_id = p_company_id
    union all
    select competence_year, competence_month, false
    from public.legacy_sales_records where company_id = p_company_id
  ), evidence_months as (
    select pg_catalog.make_date(y, m, 1) as competence, operational from dates
  )
  select min(competence),
    count(*) filter (where operational and competence < v_oldest_supported_month),
    count(*) filter (where not operational and competence < v_oldest_supported_month)
  into v_start_month, v_older_operational, v_older_legacy
  from evidence_months
  where competence <= v_last_month;

  if v_start_month is null then
    return pg_catalog.jsonb_build_object('status', 'empty');
  end if;
  if v_older_operational > 0 or v_older_legacy > 0 then
    return pg_catalog.jsonb_build_object('status', 'unavailable', 'reason', 'rows_before_attested_window',
      'rowsBeforeWindow', pg_catalog.jsonb_build_object('operational', v_older_operational, 'legacy', v_older_legacy));
  end if;

  for v_month in
    select month_start::date
    from pg_catalog.generate_series(v_start_month::timestamp, v_last_month::timestamp, interval '1 month') as m(month_start)
    order by month_start
  loop
    v_year := extract(year from v_month)::integer;
    v_month_number := extract(month from v_month)::integer;
    v_operational := internal.compute_bi04_monthly_source_evidence(p_company_id, 'operational', v_year, v_month_number);
    v_legacy := internal.compute_bi04_monthly_source_evidence(p_company_id, 'legacy', v_year, v_month_number);
    if v_operational ->> 'status' is distinct from 'available' or v_legacy ->> 'status' is distinct from 'available' then
      return pg_catalog.jsonb_build_object('status', 'unavailable', 'reason', 'month_unreadable',
        'competenceKey', pg_catalog.to_char(v_month, 'YYYY-MM'),
        'operationalStatus', v_operational ->> 'status', 'legacyStatus', v_legacy ->> 'status');
    end if;
    v_months := v_months || pg_catalog.jsonb_build_object('competenceKey', pg_catalog.to_char(v_month, 'YYYY-MM'),
      'operational', v_operational - 'status', 'legacy', v_legacy - 'status');
  end loop;

  v_context := pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-monthly-review-inputs.v1', 'companyId', p_company_id,
    'referenceDate', pg_catalog.to_char(p_reference_date, 'YYYY-MM-DD'), 'cutoffSemantics', 'end_of_day_inclusive',
    'windowFromMonth', pg_catalog.to_char(v_start_month, 'YYYY-MM'),
    'rowsBeforeWindow', pg_catalog.jsonb_build_object('operational', 0, 'legacy', 0),
    'months', v_months
  );

  return v_context || pg_catalog.jsonb_build_object('status', 'available',
    'sourceMonthsDigest', internal.compute_migration_sha256_hex(v_context::text));
end;
$$;

revoke all on function internal.compute_bi04_review_monthly_inputs(uuid, date)
  from public, anon, authenticated, service_role;
