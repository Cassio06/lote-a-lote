-- MIG-03 · Fallback defensivo para fuso legado inválido em `public.review_migration_opening`.
--
-- A coluna `public.companies.timezone` (FND-02) garante apenas texto não vazio. Quando um
-- cadastro legado traz um identificador de fuso inválido, o PostgreSQL lança SQLSTATE 22023
-- (`invalid_parameter_value`) na conversão `at time zone`. Este ajuste repete a convenção de
-- FIN/NEG: trata exclusivamente `invalid_parameter_value` na resolução do fuso, volta a
-- `America/Sao_Paulo`, expõe o fuso efetivamente resolvido em `serverTimezone` e recalcula
-- `serverBusinessDate` com ele, sem ocultar outras falhas e mantendo o caráter somente leitura.

create or replace function public.review_migration_opening(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_business_date date;
  v_reference_text text;
  v_reference_date date;
  v_history jsonb;
  v_context jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  perform internal.assert_opening_review_request(p_company_id, p_review);

  select coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo')
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(nullif(pg_catalog.btrim(v_timezone), ''), 'America/Sao_Paulo');
  begin
    v_business_date := (pg_catalog.now() at time zone v_timezone)::date;
  exception when invalid_parameter_value then
    v_timezone := 'America/Sao_Paulo';
    v_business_date := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  -- Data inválida não é exceção: segue nula e a avaliação devolve `invalid_reference_date`.
  v_reference_text := p_review #>> '{cutoff,referenceDate}';
  if v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
    and v_reference_text between '1970-01-01' and '2100-12-31'
  then
    v_reference_date := v_reference_text::date;
  end if;

  v_history := internal.build_opening_history_context(p_company_id, v_reference_date);
  v_context := internal.build_opening_stock_context(p_company_id, p_review -> 'stockUnits')
    || (v_history - 'legacyCoverage')
    || pg_catalog.jsonb_build_object(
      'serverBusinessDate', v_business_date,
      'serverTimezone', v_timezone,
      'existingOpening', null,
      'lookupCoverage', pg_catalog.jsonb_build_object(
        'stock', 'complete',
        'legacy', v_history -> 'legacyCoverage',
        'operational', 'complete'
      )
    );

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'contentHash', internal.compute_migration_sha256_hex(
      internal.canonical_opening_json(internal.canonicalize_opening_content(p_review))
    ),
    'reviewContextHash', internal.compute_opening_review_context_hash(v_context),
    'context', v_context
  );
end;
$$;

revoke all on function public.review_migration_opening(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.review_migration_opening(uuid, jsonb) to authenticated;
