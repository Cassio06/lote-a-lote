-- BI-04 / CA-43: base privada da prova mensal. Nenhum mês é liberado por esta migração.
-- A revisão e a confirmação ainda precisam vincular e selar a evidência.
create function internal.compute_bi04_monthly_source_evidence(
  p_company_id uuid,
  p_source text,
  p_year integer,
  p_month integer
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_activity jsonb;
  v_overlap_basis jsonb;
  v_activity_fingerprint text;
  v_pairing_fingerprint text;
begin
  if p_source is null then
    raise exception 'source must be operational or legacy' using errcode = '22023';
  end if;

  begin
    v_activity := internal.compute_bi01_period_evidence(p_company_id, p_source, p_year, p_month);
  exception when numeric_value_out_of_range then
    -- A BI-01 usa bigint para os totais. Uma soma sem representação não é ausência de atividade.
    return pg_catalog.jsonb_build_object('status', 'numeric_overflow');
  end;

  if p_source = 'operational' then
    select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(
        s.id, s.delivery_date, s.charged_amount_cents, s.total_cost_cents, s.version,
        coalesce(titles.normalized_titles, '[]'::jsonb),
        coalesce(adjustments.entries, '[]'::jsonb)
      ) order by s.id
    )
    into v_overlap_basis
    from public.sales s
    left join lateral (
      select pg_catalog.jsonb_agg(internal.normalize_migration_text_token(l.title) order by l.line_order) as normalized_titles
      from public.sale_lines l
      where l.company_id = s.company_id and l.sale_id = s.id
    ) titles on true
    left join lateral (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
        a.id, a.adjustment_kind, a.effective_date, a.revenue_adjustment_cents, a.reintegrated_cost_cents
      ) order by a.id) as entries
      from public.sale_adjustments a
      where a.company_id = s.company_id and a.sale_id = s.id
    ) adjustments on true
    where s.company_id = p_company_id
      and s.competence_year = p_year and s.competence_month = p_month;
  else
    select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(
        r.id, r.canonical_origin_key, r.content_sha256, r.file_name, r.sheet_name, r.row_number,
        r.mapping_version, r.product_name, r.date_precision, r.business_date, r.competence_year,
        r.competence_month, r.quantity, r.unit_cost_cents, r.unit_sale_price_cents,
        r.total_cost_cents, r.total_revenue_cents, r.normalized_product_name
      ) order by r.id
    )
    into v_overlap_basis
    from public.legacy_sales_records r
    where r.company_id = p_company_id
      and r.competence_year = p_year and r.competence_month = p_month;
  end if;

  v_activity_fingerprint := v_activity ->> 'activity_fingerprint';
  v_pairing_fingerprint := internal.compute_migration_sha256_hex(coalesce(v_overlap_basis, '[]'::jsonb)::text);

  return pg_catalog.jsonb_build_object(
    'status', 'available',
    'activityFactCount', (v_activity ->> 'activity_fact_count')::integer,
    'activityFingerprint', v_activity_fingerprint,
    'pairingInputsFingerprint', v_pairing_fingerprint,
    'combinedFingerprint', internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_object(
      'policy_tag', 'bi04_monthly_proof_v2', 'source', p_source,
      'competence_year', p_year, 'competence_month', p_month,
      'activity_fingerprint', v_activity_fingerprint,
      'pairing_inputs_fingerprint', v_pairing_fingerprint
    )::text)
  );
end;
$$;

revoke all on function internal.compute_bi04_monthly_source_evidence(uuid, text, integer, integer)
  from public, anon, authenticated;
