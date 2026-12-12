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
        s.id, s.delivery_date, s.charged_amount_cents, s.total_cost_cents,
        coalesce(titles.normalized_titles, '[]'::jsonb)
      ) order by s.id
    )
    into v_overlap_basis
    from public.sales s
    left join lateral (
      select pg_catalog.jsonb_agg(t.title order by t.title collate "C") as normalized_titles
      from (
        select distinct internal.normalize_migration_text_token(l.title) as title
        from public.sale_lines l
        where l.company_id = s.company_id and l.sale_id = s.id
      ) t
    ) titles on true
    where s.company_id = p_company_id
      and s.competence_year = p_year and s.competence_month = p_month;
  else
    select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(
        r.id, r.normalized_product_name, r.total_revenue_cents, r.total_cost_cents,
        r.date_precision, r.business_date
      ) order by r.id
    )
    into v_overlap_basis
    from public.legacy_sales_records r
    where r.company_id = p_company_id
      and r.competence_year = p_year and r.competence_month = p_month;
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'available',
    'activityFactCount', (v_activity ->> 'activity_fact_count')::integer,
    'activityFingerprint', internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
      'bi04-monthly-source.v1', p_company_id, p_source, p_year, p_month,
      v_activity ->> 'activity_fingerprint', coalesce(v_overlap_basis, '[]'::jsonb)
    )::text)
  );
end;
$$;

revoke all on function internal.compute_bi04_monthly_source_evidence(uuid, text, integer, integer)
  from public, anon, authenticated;
