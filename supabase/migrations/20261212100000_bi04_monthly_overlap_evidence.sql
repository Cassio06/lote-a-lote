-- BI-04 · Evidência mensal de pareamento da abertura (CA-43), somente leitura.
--
-- Entrega UMA função interna, STABLE e SECURITY INVOKER, sem tabela, sem gatilho, sem RPC pública
-- e sem integração com `review_migration_opening` / `confirm_migration_opening`:
--
--   internal.compute_bi04_monthly_overlap_evidence(p_company_id, p_opening_id, p_year, p_month)
--
-- Devolve, para UM mês de competência e UMA abertura, o `linkDigest` e o `linkCounts` do contrato
-- `bi04-monthly-reconciliation-proof.v2` (src/analytics/bi04MonthlyReconciliationProof.ts), mais a
-- cobertura declarada e contadores de diagnóstico. Nenhum valor monetário é lido ou devolvido.
--
-- Fontes (sempre com escopo composto `company_id`):
--   - public.opening_overlap_decisions (pares decididos, selados na abertura);
--   - public.company_openings.summary (`legacyReviews`, `lookupCoverage`) e `confirmed_at`;
--   - public.legacy_sales_records (competência do registro legado e `imported_at`);
--   - public.sales (competência da venda, só para detectar vínculo cruzando meses).
--
-- Resultado por registro legado do mês (exatamente um; a soma fecha com `legacyRecordCount`):
--   linked | pendingValueDecision | distinct | unreconciled | verifiedNoCandidate | notReviewed
--
-- Regras de prova (ausência de prova nunca vira ausência de candidatos):
--   1. `verifiedNoCandidate` exige cobertura `complete` do legado E do operacional na abertura e que
--      o registro não conste em `legacyReviews`. Sem isso, `notReviewed`.
--   2. Registro importado em ou após `confirmed_at` não foi revisado: `notReviewed`.
--   0. `summary.legacyReviews` precisa ser um array genuíno de objetos com `legacyRecordId` UUID.
--      Ausente, nulo, objeto, texto ou com qualquer entrada malformada: fonte não confiável, todos
--      os registros ficam `notReviewed` (nada é provado vazio nem promovido a linked/distinct).
--      Array genuinamente vazio com cobertura completa continua provando ausência.
--   3. Entrada de revisão duplicada, malformada, truncada (`candidates_truncated`, cobertura
--      `partial_bounded`, contagem inexata, mais de 20 candidatos), com `states` que não fecha com a
--      contagem de candidatos ou que diverge das decisões persistidas, ou decisão persistida sem
--      entrada de revisão: `notReviewed`.
--   4. Um candidato: o registro assume o estado do par (sem decisão persistida = `unreconciled`).
--   5. Vários candidatos (bolsão de múltiplos pares): só é `distinct` se TODOS os pares são
--      `distinct`; qualquer outra combinação fica `unreconciled`. Nenhuma precedência promove um
--      par entre vários (MIG03-OVERLAP-CARDINALITY segue em aberto).
--   6. `linkedCrossMonth` conta pares `linked` do conjunto do mês (registro legado no mês OU venda
--      no mês) cujo mês legado difere do mês da venda (venda ausente também conta).
--
-- `linkDigest` = SHA-256 (hex) do texto JSONB de
--   [[pair_key, decision, state, values_diverge, operational_sale_id], ...] ordenado por `pair_key`,
-- sobre o mesmo conjunto de pares da regra 6, o mesmo método da BI-01 (sha256 do texto UTF-8).
--
-- Recusas: empresa, abertura ou competência nulas/inválidas (22023) e abertura que não pertence à
-- empresa (P0002). A função é interna: sem EXECUTE para clientes (public, anon, authenticated,
-- service_role); só dono/definer chamam.

create function internal.compute_bi04_monthly_overlap_evidence(
  p_company_id uuid,
  p_opening_id uuid,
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
  v_confirmed_at timestamptz;
  v_summary jsonb;
  v_reviews jsonb;
  v_reviews_raw jsonb;
  v_review_source_ok boolean;
  v_cov_legacy text;
  v_cov_operational text;
  v_coverage_proves_absence boolean;
  v_result jsonb;
begin
  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;
  if p_opening_id is null then
    raise exception 'opening_id is required'
      using errcode = '22023';
  end if;
  if p_year is null or p_year not between 1970 and 2100 then
    raise exception 'year must be between 1970 and 2100'
      using errcode = '22023';
  end if;
  if p_month is null or p_month not between 1 and 12 then
    raise exception 'month must be between 1 and 12'
      using errcode = '22023';
  end if;

  select o.confirmed_at, o.summary
    into v_confirmed_at, v_summary
  from public.company_openings o
  where o.company_id = p_company_id
    and o.id = p_opening_id;

  if not found then
    raise exception 'opening does not belong to company'
      using errcode = 'P0002';
  end if;

  -- A fonte da revisão precisa ser um ARRAY genuíno cujas entradas sejam todas objetos com
  -- `legacyRecordId` UUID em texto. Ausente, nulo, objeto, texto, ou qualquer entrada malformada
  -- torna a fonte não confiável: nada é provado vazio nem promovido (todos `notReviewed`).
  -- Um array genuinamente vazio com cobertura completa continua sendo prova de ausência.
  v_reviews_raw := v_summary -> 'legacyReviews';
  v_review_source_ok := coalesce(
    pg_catalog.jsonb_typeof(v_reviews_raw) = 'array'
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_reviews_raw) as e(value)
      where pg_catalog.jsonb_typeof(e.value) is distinct from 'object'
        or pg_catalog.jsonb_typeof(e.value -> 'legacyRecordId') is distinct from 'string'
        or (e.value ->> 'legacyRecordId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),
    false
  );
  v_reviews := case when v_review_source_ok then v_reviews_raw else '[]'::jsonb end;
  v_cov_legacy := v_summary #>> '{lookupCoverage,legacy}';
  v_cov_operational := v_summary #>> '{lookupCoverage,operational}';
  v_coverage_proves_absence := v_review_source_ok
    and coalesce(v_cov_legacy = 'complete' and v_cov_operational = 'complete', false);

  with
  month_legacy as (
    select ls.id, ls.imported_at
    from public.legacy_sales_records ls
    where ls.company_id = p_company_id
      and ls.competence_year = p_year
      and ls.competence_month = p_month
  ),
  -- Pares do mês: registro legado no mês OU venda no mês (o vínculo cruzando competência aparece
  -- nos dois meses). Junções sempre pelo par composto (company_id, id).
  pairs as (
    select
      d.pair_key,
      d.legacy_record_id,
      d.operational_sale_id,
      d.decision,
      d.state,
      d.values_diverge,
      ls.competence_year as leg_year,
      ls.competence_month as leg_month,
      s.competence_year as sale_year,
      s.competence_month as sale_month
    from public.opening_overlap_decisions d
    left join public.legacy_sales_records ls
      on ls.company_id = d.company_id and ls.id = d.legacy_record_id
    left join public.sales s
      on s.company_id = d.company_id and s.id = d.operational_sale_id
    where d.company_id = p_company_id
      and d.opening_id = p_opening_id
      and (
        (ls.competence_year = p_year and ls.competence_month = p_month)
        or (s.competence_year = p_year and s.competence_month = p_month)
      )
  ),
  decided as (
    select
      pr.legacy_record_id,
      count(*) as decided_count,
      count(*) filter (where pr.state = 'linked') as d_linked,
      count(*) filter (where pr.state = 'pending_value_decision') as d_pending,
      count(*) filter (where pr.state = 'distinct') as d_distinct,
      count(*) filter (where pr.state = 'unreconciled') as d_unreconciled
    from pairs pr
    group by pr.legacy_record_id
  ),
  review_entries as (
    select
      e.value as r,
      pg_catalog.lower(e.value ->> 'legacyRecordId') as legacy_id,
      count(*) over (partition by pg_catalog.lower(e.value ->> 'legacyRecordId')) as entry_count
    from pg_catalog.jsonb_array_elements(v_reviews) as e(value)
    where pg_catalog.jsonb_typeof(e.value) = 'object'
  ),
  -- Uma linha por registro legado, mesmo com entradas duplicadas (que ficam sem coerência): a
  -- duplicidade nunca multiplica o registro na contagem.
  review_facts as (
    select distinct on (re.legacy_id)
      re.legacy_id,
      re.entry_count,
      re.r,
      case
        when pg_catalog.jsonb_typeof(re.r -> 'totalCandidateCount') = 'number'
          and (re.r ->> 'totalCandidateCount') ~ '^[0-9]{1,4}$'
          then (re.r ->> 'totalCandidateCount')::integer
      end as total,
      case
        when pg_catalog.jsonb_typeof(re.r -> 'shownCandidateCount') = 'number'
          and (re.r ->> 'shownCandidateCount') ~ '^[0-9]{1,4}$'
          then (re.r ->> 'shownCandidateCount')::integer
      end as shown,
      pg_catalog.jsonb_typeof(re.r -> 'states') = 'array' as states_is_array,
      st.s_total,
      st.s_linked,
      st.s_pending,
      st.s_distinct,
      st.s_unreconciled
    from review_entries re
    left join lateral (
      select
        count(*) as s_total,
        count(*) filter (where x.value = '"linked"'::jsonb) as s_linked,
        count(*) filter (where x.value = '"pending_value_decision"'::jsonb) as s_pending,
        count(*) filter (where x.value = '"distinct"'::jsonb) as s_distinct,
        count(*) filter (where x.value = '"unreconciled"'::jsonb) as s_unreconciled
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(re.r -> 'states') = 'array' then re.r -> 'states' else '[]'::jsonb end
      ) as x(value)
    ) st on true
    order by re.legacy_id
  ),
  classified as (
    select
      l.id,
      l.imported_at,
      rf.legacy_id is not null as has_review,
      coalesce(rf.entry_count, 0) as entry_count,
      coalesce(dc.decided_count, 0) as decided_count,
      rf.total,
      rf.s_linked, rf.s_pending, rf.s_distinct, rf.s_unreconciled,
      -- Entrada de revisão estruturalmente inequívoca e coerente com o que está persistido.
      coalesce(
        rf.legacy_id is not null
        and rf.entry_count = 1
        and rf.r ->> 'coverage' = 'complete'
        and rf.r ->> 'status' = 'has_candidates'
        and rf.r ->> 'countKind' = 'exact'
        and rf.total between 1 and 20
        and rf.shown = rf.total
        and rf.states_is_array
        and rf.s_total = rf.total
        and rf.s_total = rf.s_linked + rf.s_pending + rf.s_distinct + rf.s_unreconciled
        and coalesce(dc.decided_count, 0) <= rf.total
        and rf.s_linked = coalesce(dc.d_linked, 0)
        and rf.s_pending = coalesce(dc.d_pending, 0)
        and rf.s_distinct = coalesce(dc.d_distinct, 0)
        and rf.s_unreconciled = coalesce(dc.d_unreconciled, 0) + (rf.total - coalesce(dc.decided_count, 0)),
        false
      ) as review_is_coherent
    from month_legacy l
    left join review_facts rf on rf.legacy_id = l.id::text
    left join decided dc on dc.legacy_record_id = l.id
  ),
  outcomes as (
    select
      c.*,
      case
        when not v_review_source_ok then 'not_reviewed'
        when c.imported_at >= v_confirmed_at then 'not_reviewed'
        when not c.has_review then
          case
            when c.decided_count > 0 then 'not_reviewed'
            when v_coverage_proves_absence then 'verified_no_candidate'
            else 'not_reviewed'
          end
        when not c.review_is_coherent then 'not_reviewed'
        when c.total = 1 then
          case
            when c.s_linked = 1 then 'linked'
            when c.s_pending = 1 then 'pending_value_decision'
            when c.s_distinct = 1 then 'distinct'
            else 'unreconciled'
          end
        when c.s_distinct = c.total then 'distinct'
        else 'unreconciled'
      end as outcome
    from classified c
  )
  select pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-monthly-overlap-evidence.v1',
    'companyId', p_company_id,
    'openingId', p_opening_id,
    'competenceYear', p_year,
    'competenceMonth', p_month,
    'legacyRecordCount', (select count(*) from outcomes),
    'linkDigest', pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to(
          (
            select coalesce(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(pr.pair_key, pr.decision, pr.state, pr.values_diverge, pr.operational_sale_id)
                order by pr.pair_key
              ),
              '[]'::jsonb
            )
            from pairs pr
          )::text,
          'UTF8'
        )
      ),
      'hex'
    ),
    'linkCounts', pg_catalog.jsonb_build_object(
      'linked', (select count(*) from outcomes where outcome = 'linked'),
      'pendingValueDecision', (select count(*) from outcomes where outcome = 'pending_value_decision'),
      'distinct', (select count(*) from outcomes where outcome = 'distinct'),
      'unreconciled', (select count(*) from outcomes where outcome = 'unreconciled'),
      'verifiedNoCandidate', (select count(*) from outcomes where outcome = 'verified_no_candidate'),
      'notReviewed', (select count(*) from outcomes where outcome = 'not_reviewed'),
      'linkedCrossMonth', (
        select count(*)
        from pairs pr
        where pr.state = 'linked'
          and (pr.leg_year is distinct from pr.sale_year or pr.leg_month is distinct from pr.sale_month)
      )
    ),
    'coverage', pg_catalog.jsonb_build_object(
      'legacy', v_cov_legacy,
      'operational', v_cov_operational
    ),
    'diagnostics', pg_catalog.jsonb_build_object(
      'reviewSourceWellFormed', v_review_source_ok,
      'multiPairPocketCount', (select count(*) from outcomes where review_is_coherent and total > 1),
      'recordsAfterConfirmationCount', (select count(*) from outcomes where imported_at >= v_confirmed_at),
      'structuralAmbiguityCount', (
        select count(*) from outcomes
        where not v_review_source_ok
          or (
            imported_at < v_confirmed_at
            and ((has_review and not review_is_coherent) or (not has_review and decided_count > 0))
          )
      )
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function internal.compute_bi04_monthly_overlap_evidence(uuid, uuid, integer, integer)
  from public, anon, authenticated, service_role;

comment on function internal.compute_bi04_monthly_overlap_evidence(uuid, uuid, integer, integer) is
  'BI-04 CA-43: linkDigest e linkCounts de um mês para uma abertura (somente leitura, interna, sem valores).';
