-- BI-04: lê a prova selada e as fontes vivas em um snapshot, sem calcular totais conciliados.
create function public.query_opening_monthly_history_evidence(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_opening record;
  v_attested public.opening_monthly_history_evidence%rowtype;
  v_live_source jsonb;
  v_live_overlaps jsonb;
  v_recomputed_source_digest text;
  v_recomputed_seal text;
begin
  perform internal.assert_opening_owner(p_company_id);
  select id, reference_date, review_version into v_opening
  from public.company_openings o where o.company_id = p_company_id;
  if not found then
    return pg_catalog.jsonb_build_object('status', 'opening_unavailable', 'companyId', p_company_id);
  end if;

  select e.* into v_attested
  from public.opening_monthly_history_evidence e
  where e.company_id = p_company_id and e.opening_id = v_opening.id;
  if not found then
    return pg_catalog.jsonb_build_object('status', 'opening_without_monthly_proof', 'companyId', p_company_id);
  end if;

  v_recomputed_source_digest := internal.compute_migration_sha256_hex(
    (v_attested.source_context - array['status', 'sourceMonthsDigest'])::text
  );
  v_recomputed_seal := internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
    'bi04-monthly-seal.v1', v_opening.review_version, v_recomputed_source_digest, v_attested.overlap_months
  )::text);
  if v_attested.bound_review_version <> v_opening.review_version
     or v_attested.source_context ->> 'companyId' is distinct from p_company_id::text
     or v_attested.source_context ->> 'referenceDate' is distinct from pg_catalog.to_char(v_opening.reference_date, 'YYYY-MM-DD')
     or v_attested.source_context ->> 'status' is distinct from 'available'
     or v_attested.source_context ->> 'sourceMonthsDigest' is distinct from v_recomputed_source_digest
     or v_attested.source_months_digest <> v_recomputed_source_digest
     or v_attested.sealed_months_digest <> v_recomputed_seal then
    return pg_catalog.jsonb_build_object('status', 'attested_rows_digest_mismatch', 'companyId', p_company_id);
  end if;

  v_live_source := internal.compute_bi04_review_monthly_inputs(p_company_id, v_opening.reference_date);
  if v_live_source ->> 'status' is distinct from 'available' then
    return pg_catalog.jsonb_build_object('status', 'live_read_unavailable', 'companyId', p_company_id,
      'liveSource', v_live_source);
  end if;
  v_live_overlaps := internal.compute_bi04_overlap_months(p_company_id, v_opening.id, v_live_source);

  return pg_catalog.jsonb_build_object(
    'status', case when v_attested.source_months_digest = v_live_source ->> 'sourceMonthsDigest'
        and v_attested.overlap_months = v_live_overlaps then 'unchanged' else 'changed' end,
    'companyId', p_company_id, 'openingId', v_opening.id, 'referenceDate', v_opening.reference_date,
    'boundReviewVersion', v_attested.bound_review_version,
    'singleSnapshotGuaranteed', true,
    'attestedSource', v_attested.source_context, 'attestedOverlapMonths', v_attested.overlap_months,
    'liveSource', v_live_source, 'liveOverlapMonths', v_live_overlaps
  );
end;
$$;

revoke all on function public.query_opening_monthly_history_evidence(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.query_opening_monthly_history_evidence(uuid) to authenticated;
