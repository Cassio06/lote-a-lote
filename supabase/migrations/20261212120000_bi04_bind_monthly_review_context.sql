-- BI-04: opt-in de prova mensal na revisão da abertura v4. Pedidos v4 existentes
-- conservam forma e hash. O fluxo de confirmação já recalcula este contexto.
alter function internal.assert_opening_review_request(uuid, jsonb)
  rename to assert_opening_review_request_base_v4;

create function internal.assert_opening_review_request(p_company_id uuid, p_review jsonb)
returns void
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if p_review ? 'includeMonthlyHistoryProof' then
    if p_review -> 'includeMonthlyHistoryProof' is distinct from 'true'::jsonb then
      raise exception 'invalid_payload: includeMonthlyHistoryProof exige true quando presente'
        using errcode = '22023';
    end if;
    perform internal.assert_opening_review_request_base_v4(p_company_id, p_review - 'includeMonthlyHistoryProof');
  else
    perform internal.assert_opening_review_request_base_v4(p_company_id, p_review);
  end if;
end;
$$;

alter function internal.canonicalize_opening_content(jsonb)
  rename to canonicalize_opening_content_base_v4;

create function internal.canonicalize_opening_content(p_review jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select internal.canonicalize_opening_content_base_v4(p_review - 'includeMonthlyHistoryProof');
$$;

alter function internal.build_opening_server_context(uuid, jsonb)
  rename to build_opening_server_context_base_v4;

create function internal.build_opening_server_context(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_context jsonb;
  v_reference_text text;
  v_source jsonb;
  v_monthly_history_proof jsonb;
begin
  v_context := internal.build_opening_server_context_base_v4(p_company_id, p_review);
  if p_review -> 'includeMonthlyHistoryProof' is distinct from 'true'::jsonb then
    return v_context;
  end if;

  v_reference_text := p_review #>> '{cutoff,referenceDate}';
  if v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
    and v_reference_text between '1970-01-01' and '2100-12-31' then
    v_source := internal.compute_bi04_review_monthly_inputs(p_company_id, v_reference_text::date);
  end if;
  v_monthly_history_proof := case v_source ->> 'status'
    when 'available' then pg_catalog.jsonb_build_object('status', 'available',
      'sourceMonthsDigest', v_source ->> 'sourceMonthsDigest', 'windowFromMonth', v_source ->> 'windowFromMonth',
      'monthCount', pg_catalog.jsonb_array_length(v_source -> 'months'))
    when 'empty' then '{"status":"empty"}'::jsonb
    else '{"status":"unavailable"}'::jsonb
  end;
  return v_context || pg_catalog.jsonb_build_object('monthlyHistoryProof', v_monthly_history_proof);
end;
$$;

alter function internal.compute_opening_review_context_hash(jsonb)
  rename to compute_opening_review_context_hash_base_v4;

create function internal.compute_opening_review_context_hash(p_context jsonb)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case when p_context ? 'monthlyHistoryProof' then internal.compute_migration_sha256_hex(
    internal.canonical_opening_json(pg_catalog.jsonb_build_object(
      'baseReviewContextHash', v.base_hash, 'monthlyHistoryProof', p_context -> 'monthlyHistoryProof'
    ))
  ) else v.base_hash end
  from (select internal.compute_opening_review_context_hash_base_v4(p_context - 'monthlyHistoryProof') as base_hash) v;
$$;

revoke all on function internal.assert_opening_review_request(uuid, jsonb), internal.canonicalize_opening_content(jsonb),
  internal.build_opening_server_context(uuid, jsonb), internal.compute_opening_review_context_hash(jsonb)
  from public, anon, authenticated, service_role;
