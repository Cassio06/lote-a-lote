-- BI-04 / MIG-03 · Prova técnica de cobertura do caixa de abertura (Opção D).
--
-- Migration estritamente aditiva sobre 20261211002400/20261211002500 e 20261212060000.
-- Decisões implementadas:
--   * D-CAIXA-01: vincula `cashCutoffContext` (`referenceDate`, `cutoffSemantics`, `entryCount`,
--     `inflowsCents`, `outflowsCents`) ao contexto de revisão e ao `reviewContextHash` em paridade
--     TS+SQL sob `mig-03-contract.v4`, sem trava nova em `public.cash_entries` e sem alterar
--     timestamps `recorded_at`. Aberturas `mig-03-contract.v3` já confirmadas permanecem intactas,
--     consultáveis e com repetição idempotente preservada, sem backfill presumido e sem promoção
--     para saldo `available`.
--   * D-CAIXA-02: entrega o estado explícito `openingCashAmountState` (`declared` | `confirmed_zero`)
--     e os agregados do corte e pós-corte no mesmo snapshot MVCC (`public.query_opening_cash_position`),
--     permitindo distinguir zero confirmado da abertura com líquido pós-corte zero de saldo não zero
--     anulado por movimento compensatório.

-- ---------------------------------------------------------------------------
-- 1. Evolução aditiva do contrato em public.company_openings (v3 preservado + v4)
-- ---------------------------------------------------------------------------

alter table public.company_openings
  drop constraint company_openings_contract_version_check;

alter table public.company_openings
  add constraint company_openings_contract_version_check check (
    contract_version in ('mig-03-contract.v3', 'mig-03-contract.v4')
  );

-- ---------------------------------------------------------------------------
-- 2. public.opening_cash_coverage_evidence — evidência imutável e selada
-- ---------------------------------------------------------------------------
-- Só nasce dentro da transação que cria `public.company_openings` (mesmo `confirmed_at = now()`).
-- Aberturas v3 confirmadas antes desta migration ficam sem linha aqui e seguem sempre `partial`.
-- Nenhum gatilho ou trava é adicionado em `public.cash_entries`.

create table public.opening_cash_coverage_evidence (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  contract_version text not null default 'bi04-opening-cash-proof.v1'
    check (contract_version = 'bi04-opening-cash-proof.v1'),
  reference_date date not null check (reference_date between date '1970-01-01' and date '2100-12-31'),
  cutoff_semantics text not null default 'end_of_day_inclusive'
    check (cutoff_semantics = 'end_of_day_inclusive'),
  server_timezone text not null check (pg_catalog.char_length(pg_catalog.btrim(server_timezone)) between 1 and 64),
  bound_review_version text not null check (bound_review_version ~ '^[0-9a-f]{64}\.[0-9a-f]{64}$'),
  cutoff_entry_count bigint not null check (cutoff_entry_count >= 0),
  cutoff_inflows_cents numeric not null check (
    cutoff_inflows_cents >= 0
    and pg_catalog.scale(cutoff_inflows_cents) = 0
    and cutoff_inflows_cents = pg_catalog.trunc(cutoff_inflows_cents)
  ),
  cutoff_outflows_cents numeric not null check (
    cutoff_outflows_cents >= 0
    and pg_catalog.scale(cutoff_outflows_cents) = 0
    and cutoff_outflows_cents = pg_catalog.trunc(cutoff_outflows_cents)
  ),
  constraint opening_cash_coverage_evidence_zero_count_check check (
    cutoff_entry_count > 0 or (cutoff_inflows_cents = 0 and cutoff_outflows_cents = 0)
  ),
  constraint opening_cash_coverage_evidence_one_per_company unique (company_id),
  constraint opening_cash_coverage_evidence_company_opening_unique unique (company_id, opening_id),
  constraint opening_cash_coverage_evidence_opening_fk
    foreign key (company_id, opening_id)
    references public.company_openings (company_id, id)
    on delete restrict
);

create trigger trg_opening_cash_coverage_evidence_append_only
  before update or delete on public.opening_cash_coverage_evidence
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_cash_coverage_evidence_sealed
  before insert on public.opening_cash_coverage_evidence
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

alter table public.opening_cash_coverage_evidence enable row level security;
alter table public.opening_cash_coverage_evidence force row level security;

revoke all on table public.opening_cash_coverage_evidence from public, anon, authenticated;
grant select on table public.opening_cash_coverage_evidence to authenticated;

create policy opening_cash_coverage_evidence_select_active_owner
  on public.opening_cash_coverage_evidence
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = opening_cash_coverage_evidence.company_id
        and m.user_id = (select auth.uid())
        and m.role = 'owner'
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Conteúdo canônico e contexto do servidor sob mig-03-contract.v4
-- ---------------------------------------------------------------------------

create or replace function internal.canonicalize_opening_content(p_review jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select p_review || pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v4',
    'auditFiles', (
      select coalesce(pg_catalog.jsonb_agg(f order by internal.canonical_opening_json(f) collate "C"), '[]'::jsonb)
      from (
        select file || pg_catalog.jsonb_build_object(
          'contentSha256', pg_catalog.lower(pg_catalog.btrim(file ->> 'contentSha256'))
        ) as f
        from pg_catalog.jsonb_array_elements(p_review -> 'auditFiles') as t(file)
      ) as files
    ),
    'stockUnits', (
      select coalesce(pg_catalog.jsonb_agg(
        u || pg_catalog.jsonb_build_object(
          'origin', case when u #>> '{origin,kind}' = 'spreadsheet_row'
            then (u -> 'origin') || pg_catalog.jsonb_build_object(
              'contentSha256', pg_catalog.lower(u #>> '{origin,contentSha256}'))
            else u -> 'origin' end,
          'provenance', case when pg_catalog.jsonb_typeof(u -> 'provenance') = 'object'
            then ((u -> 'provenance') - array['importedByUserId', 'importedAt']) || pg_catalog.jsonb_build_object(
              'contentSha256', pg_catalog.lower(u #>> '{provenance,contentSha256}'))
            else 'null'::jsonb end,
          'acknowledgedSuggestionItemIds', case
            when u -> 'acknowledgedSuggestionItemIds' = '[]'::jsonb then '[]'::jsonb
            else internal.sorted_opening_text_array(u -> 'acknowledgedSuggestionItemIds') end
        )
        order by (u ->> 'unitKey') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'stockUnits') with ordinality as t(u, ord)
    ),
    'balances', (
      select coalesce(pg_catalog.jsonb_agg(
        b || pg_catalog.jsonb_build_object('breakdown', case
          when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array' then (
            select coalesce(pg_catalog.jsonb_agg(i order by (i ->> 'itemKey') collate "C", item_ord), '[]'::jsonb)
            from pg_catalog.jsonb_array_elements(b -> 'breakdown') with ordinality as x(i, item_ord)
          )
          else 'null'::jsonb end)
        order by (b ->> 'nature') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'balances') with ordinality as t(b, ord)
    ),
    'overlapDecisions', (
      select coalesce(pg_catalog.jsonb_agg(
        d || pg_catalog.jsonb_build_object(
          'acknowledgedPairKeys', internal.sorted_opening_text_array(d -> 'acknowledgedPairKeys'))
        order by (d ->> 'pairKey') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'overlapDecisions') with ordinality as t(d, ord)
    ),
    'straddlingMonthDecisions', (
      select coalesce(pg_catalog.jsonb_agg(
        m order by ((m ->> 'competenceYear') || '-' || case
          when pg_catalog.length(m ->> 'competenceMonth') < 2 then '0' || (m ->> 'competenceMonth')
          else m ->> 'competenceMonth' end) collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'straddlingMonthDecisions') with ordinality as t(m, ord)
    )
  );
$$;

revoke all on function internal.canonicalize_opening_content(jsonb) from public, anon, authenticated;

-- Indica se o payload da abertura seleciona saldo de caixa declarado ou zero confirmado.
-- Quando falso (ex.: abertura só de estoque/recebíveis ou caixa desconhecido), o contexto
-- de caixa fica nulo e mudanças em `cash_entries` não invalidam a revisão.
create or replace function internal.opening_review_has_cash_balance(p_review jsonb)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(p_review -> 'balances') = 'array'
        then p_review -> 'balances' else '[]'::jsonb end
    ) b
    where pg_catalog.jsonb_typeof(b) = 'object'
      and pg_catalog.jsonb_typeof(b -> 'amount') = 'object'
      and b ->> 'nature' = 'cash'
      and (
        b #>> '{amount,kind}' = 'declared'
        or (
          b #>> '{amount,kind}' = 'confirmed_zero'
          and b #> '{amount,confirmedByUser}' = 'true'::jsonb
        )
      )
  );
$$;

revoke all on function internal.opening_review_has_cash_balance(jsonb) from public, anon, authenticated;

-- Contexto do servidor compartilhado entre prévia e confirmação, acrescido de `cashCutoffContext`
-- calculado diretamente sobre `public.cash_entries` append-only (`effective_date <= referenceDate`)
-- apenas quando há saldo de caixa declarado ou zero confirmado no payload, sem qualquer trava em
-- gravadores de caixa e mantendo somas em `numeric` inteiro exato (sem estouro de `bigint`).
create or replace function internal.build_opening_server_context(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_business_date date;
  v_reference_text text;
  v_reference_date date;
  v_history jsonb;
  v_stock jsonb;
  v_cash_cutoff jsonb := null;
begin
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

  v_reference_text := p_review #>> '{cutoff,referenceDate}';
  if v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
    and v_reference_text between '1970-01-01' and '2100-12-31'
  then
    v_reference_date := v_reference_text::date;
  end if;

  if v_reference_date is not null and internal.opening_review_has_cash_balance(p_review) then
    select pg_catalog.jsonb_build_object(
      'referenceDate', pg_catalog.to_char(v_reference_date, 'YYYY-MM-DD'),
      'cutoffSemantics', 'end_of_day_inclusive',
      'entryCount', pg_catalog.count(*)::bigint,
      'inflowsCents', pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (where e.entry_direction = 'inflow'), 0::numeric), 0)::text,
      'outflowsCents', pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (where e.entry_direction = 'outflow'), 0::numeric), 0)::text
    )
    into v_cash_cutoff
    from public.cash_entries e
    where e.company_id = p_company_id
      and e.effective_date <= v_reference_date;
  end if;

  v_history := internal.build_opening_history_context(p_company_id, v_reference_date);
  v_stock := internal.build_opening_stock_context(p_company_id, p_review -> 'stockUnits');

  v_stock := pg_catalog.jsonb_set(v_stock, '{existingStockUnits}', (
    select coalesce(pg_catalog.jsonb_agg(
      case when s.unit_origin_key is null then t.e
        else t.e || pg_catalog.jsonb_build_object('openingUnitOriginKey', s.unit_origin_key) end
      order by t.ord
    ), '[]'::jsonb)
    from pg_catalog.jsonb_array_elements(v_stock -> 'existingStockUnits') with ordinality as t(e, ord)
    left join public.opening_stock_units s
      on s.company_id = p_company_id and s.item_id = (t.e ->> 'itemId')::uuid
  ));

  return v_stock
    || (v_history - 'legacyCoverage')
    || pg_catalog.jsonb_build_object(
      'serverBusinessDate', v_business_date,
      'serverTimezone', v_timezone,
      'cashCutoffContext', v_cash_cutoff,
      'existingOpening', (
        select pg_catalog.jsonb_build_object(
          'openingId', o.id, 'companyId', o.company_id, 'referenceDate', o.reference_date)
        from public.company_openings o
        where o.company_id = p_company_id
      ),
      'lookupCoverage', pg_catalog.jsonb_build_object(
        'stock', 'complete',
        'legacy', v_history -> 'legacyCoverage',
        'operational', 'complete'
      )
    );
end;
$$;

revoke all on function internal.build_opening_server_context(uuid, jsonb) from public, anon, authenticated;

-- Hash canônico do contexto de revisão (paridade com `computeOpeningReviewContextHash` sob v4).
create or replace function internal.compute_opening_review_context_hash(p_context jsonb)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select internal.compute_migration_sha256_hex(internal.canonical_opening_json(pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v4',
    'detectionCriteriaVersion', 'mig-03-detection.v1',
    'serverBusinessDate', p_context -> 'serverBusinessDate',
    'serverTimezone', p_context -> 'serverTimezone',
    'cashCutoffContext', coalesce(p_context -> 'cashCutoffContext', 'null'::jsonb),
    'existingOpening', p_context -> 'existingOpening',
    'coverage', p_context -> 'lookupCoverage',
    'limits', pg_catalog.jsonb_build_object(
      'maxSuggestionsPerUnit', 20,
      'maxOverlapPairsPerLegacyRecord', 20,
      'maxOverlapLegacyReviews', 500,
      'maxAcknowledgedCandidatesPerPair', 50,
      'maxStraddlingRecordIds', 200,
      'maxAfterCutoffRecordIds', 50
    ),
    'unitLookups', (
      select coalesce(pg_catalog.jsonb_agg(
        l || pg_catalog.jsonb_build_object('suggestions', (
          select coalesce(
            pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(s -> 'existingItemId', s -> 'basis') order by s_ord),
            '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(l -> 'suggestions') with ordinality as x(s, s_ord)
        )) order by ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_context -> 'unitLookups') with ordinality as t(l, ord)
    ),
    'referencedUnits', p_context -> 'existingStockUnits',
    'legacyRecords', '[]'::jsonb,
    'operationalSales', '[]'::jsonb,
    'overlapPairs', (
      select coalesce(pg_catalog.jsonb_agg(
        p - array['legacyRecordId', 'operationalSaleId'] order by ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_context #> '{overlapDetection,pairs}') with ordinality as t(p, ord)
    ),
    'legacyReviews', p_context #> '{overlapDetection,legacyReviews}',
    'historyFingerprints', pg_catalog.jsonb_build_array(
      p_context #> '{historyContext,legacyFingerprint}', p_context #> '{historyContext,operationalFingerprint}'
    ),
    'historyDigest', p_context #> '{historyContext,digest}'
  )));
$$;

revoke all on function internal.compute_opening_review_context_hash(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. RPC pública: public.review_migration_opening (v4)
-- ---------------------------------------------------------------------------

create or replace function public.review_migration_opening(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_context jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  perform internal.assert_opening_review_request(p_company_id, p_review);

  v_context := internal.build_opening_server_context(p_company_id, p_review);

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v4',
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

-- ---------------------------------------------------------------------------
-- 5. RPC pública: public.confirm_migration_opening (v4 + replay v3 preservado)
-- ---------------------------------------------------------------------------

create or replace function public.confirm_migration_opening(
  p_company_id uuid,
  p_idempotency_key text,
  p_expected_review_version text,
  p_user_confirmed_effect boolean,
  p_review jsonb
)
returns table (replayed boolean, execution_id uuid, response_payload jsonb)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_nature_order constant text[] := array['cash', 'receivable', 'payable'];
  v_actor uuid := auth.uid();
  v_key text;
  v_content jsonb;
  v_content_hash text;
  v_request jsonb;
  v_legacy_request_hash text;
  v_legacy_exec record;
  v_begin record;
  v_context jsonb;
  v_context_hash text;
  v_current_version text;
  v_eval jsonb;
  v_errors jsonb;
  v_plan jsonb;
  v_opening_id uuid := pg_catalog.gen_random_uuid();
  v_reference date;
  v_server_date date;
  v_timezone text;
  v_confirmed_at timestamptz := pg_catalog.now();
  v_has_cash_balance boolean := false;
  v_cash_cutoff jsonb := null;
  v_cash_evidence_receipt jsonb := null;
  v_row record;
  v_balance_id uuid;
  v_nature text;
  v_balance jsonb;
  v_counters jsonb;
  v_summary jsonb;
  v_receipt jsonb;
  v_units_receipt jsonb;
  v_balances_receipt jsonb;
  v_pairs_receipt jsonb;
  v_months_receipt jsonb;
  v_legacy_reviews jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);

  if p_user_confirmed_effect is distinct from true then
    raise exception 'effect_not_confirmed: a pessoa precisa confirmar o efeito da abertura' using errcode = '22023';
  end if;
  v_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters' using errcode = '22023';
  end if;
  if p_expected_review_version is null or p_expected_review_version !~ '^[0-9a-f]{64}\.[0-9a-f]{64}$' then
    raise exception 'review_version_mismatch: versão de revisão ausente ou malformada' using errcode = 'P0413';
  end if;

  perform internal.assert_opening_review_request(p_company_id, p_review);
  if not internal.opening_is_int(p_review -> 'unselectedCandidateUnitsCount', 0, 1000000) then
    raise exception 'invalid_payload: unselectedCandidateUnitsCount inválido' using errcode = '22023';
  end if;

  v_content := internal.canonicalize_opening_content(p_review);
  v_content_hash := internal.compute_migration_sha256_hex(internal.canonical_opening_json(v_content));
  v_request := pg_catalog.jsonb_build_object(
    'commandType', 'confirm_opening',
    'expectedReviewVersion', p_expected_review_version,
    'userConfirmedEffect', true,
    'content', v_content
  );

  -- Repetição idempotente v3: se a mesma chave já concluiu antes desta migration sob
  -- `mig-03-contract.v3` pelo mesmo ator e conteúdo canônico v3, devolve exatamente o recibo v3.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_company_id::text || ':confirm_opening:' || v_key, 0)
  );
  v_legacy_request_hash := internal.compute_command_request_hash(
    pg_catalog.jsonb_build_object(
      'commandType', 'confirm_opening',
      'expectedReviewVersion', p_expected_review_version,
      'userConfirmedEffect', true,
      'content', v_content || '{"contractVersion":"mig-03-contract.v3"}'::jsonb
    )
  );
  select ce.id, ce.response_payload
  into v_legacy_exec
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = 'confirm_opening'
    and ce.idempotency_key = v_key
    and ce.status = 'completed'
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor
    and ce.request_hash = v_legacy_request_hash;
  if found then
    return query select true, v_legacy_exec.id, v_legacy_exec.response_payload;
    return;
  end if;

  select b.* into v_begin
  from internal.begin_idempotent_command(p_company_id, 'confirm_opening', v_key, v_request, v_actor, 'user') as b;

  -- Replay v4: devolve o recibo gravado sem reler estoque, histórico nem caixa.
  if v_begin.status = 'replayed' then
    return query select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  -- R1: exclusão por empresa, sem espera (estoque, histórico e fuso; nenhuma trava em `cash_entries`).
  if not pg_catalog.pg_try_advisory_xact_lock(internal.opening_inputs_lock_key(p_company_id)) then
    raise exception 'opening_busy: há uma gravação de estoque ou histórico em andamento nesta empresa; repita em instantes'
      using errcode = 'P0432';
  end if;

  if exists (select 1 from public.company_openings o where o.company_id = p_company_id) then
    raise exception 'opening_already_confirmed: esta empresa já tem abertura confirmada (MIG03-REOPENING)'
      using errcode = 'P0431';
  end if;

  v_context := internal.build_opening_server_context(p_company_id, p_review);
  v_context_hash := internal.compute_opening_review_context_hash(v_context);
  v_current_version := v_content_hash || '.' || v_context_hash;

  if pg_catalog.split_part(p_expected_review_version, '.', 1) <> v_content_hash then
    raise exception 'review_version_mismatch: o conteúdo enviado difere do conteúdo revisado'
      using errcode = 'P0413';
  end if;
  if p_expected_review_version <> v_current_version then
    raise exception 'concurrent_conflict: estoque, histórico ou lançamentos de caixa até o corte mudaram depois da revisão'
      using errcode = 'P0412', detail = pg_catalog.jsonb_build_object('currentReviewVersion', v_current_version)::text;
  end if;

  v_eval := internal.evaluate_opening_confirmation(p_company_id, v_content, v_context);
  if not (v_eval ->> 'canConfirm')::boolean then
    v_errors := v_eval -> 'errors';
    raise exception 'opening_not_confirmable: % recusas', pg_catalog.jsonb_array_length(v_errors)
      using errcode = case when exists (
          select 1 from pg_catalog.jsonb_array_elements(v_errors) e where e ? 'pendingDecisionId')
        then 'P0428' else 'P0422' end,
        hint = pg_catalog.left((
          select pg_catalog.jsonb_agg(e) from (
            select e from pg_catalog.jsonb_array_elements(v_errors) as t(e) limit 50) as limited
        )::text, 8000);
  end if;
  v_plan := v_eval -> 'plan';

  v_reference := (v_content #>> '{cutoff,referenceDate}')::date;
  v_server_date := (v_context ->> 'serverBusinessDate')::date;
  v_timezone := v_context ->> 'serverTimezone';
  v_has_cash_balance := internal.opening_review_has_cash_balance(v_content);
  v_cash_cutoff := v_context -> 'cashCutoffContext';
  if v_has_cash_balance and pg_catalog.jsonb_typeof(v_cash_cutoff) <> 'object' then
    raise exception 'cash_cutoff_context_missing: contexto de caixa até o corte ausente na confirmação'
      using errcode = 'P0422';
  end if;

  drop table if exists pg_temp._mig03_units;
  create temp table _mig03_units on commit drop as
  select e.ord, e.unit_key, e.origin_key, e.action, t.j,
    case when e.action = 'create' then pg_catalog.gen_random_uuid() end as new_item_id,
    case when e.action = 'link' then (internal.opening_trim(t.j ->> 'linkTargetItemId'))::uuid end as link_item_id
  from pg_temp._mig03_eval_units e
  join pg_catalog.jsonb_array_elements(v_content -> 'stockUnits') with ordinality as t(j, ord) on t.ord = e.ord
  where e.action in ('create', 'link', 'keep', 'ignore');

  select pg_catalog.jsonb_build_object(
    'selectedUnits', pg_catalog.count(*),
    'createdUnits', pg_catalog.count(*) filter (where action = 'create'),
    'linkedUnits', pg_catalog.count(*) filter (where action = 'link'),
    'keptInReviewUnits', pg_catalog.count(*) filter (where action = 'keep'),
    'ignoredUnits', pg_catalog.count(*) filter (where action = 'ignore'),
    'reservedKeptOrIgnoredUnits', pg_catalog.count(*) filter (
      where action in ('keep', 'ignore') and j ->> 'status' = 'reserved')
  ) into v_counters
  from pg_temp._mig03_units;

  v_counters := v_counters || pg_catalog.jsonb_build_object(
    'balances', pg_catalog.jsonb_array_length(v_content -> 'balances'),
    'balanceItems', (
      select coalesce(pg_catalog.sum(case when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array'
        then pg_catalog.jsonb_array_length(b -> 'breakdown') else 0 end), 0)
      from pg_catalog.jsonb_array_elements(v_content -> 'balances') b),
    'overlapDecisions', pg_catalog.jsonb_array_length(v_plan -> 'pairs'),
    'overlapLinked', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'linked'),
    'overlapPendingValue', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'pending_value_decision'),
    'overlapDistinct', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'distinct'),
    'overlapUnreconciled', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'unreconciled'),
    'straddlingMonths', pg_catalog.jsonb_array_length(v_plan -> 'months'),
    'unselectedCandidateUnits', (v_content -> 'unselectedCandidateUnitsCount')
  );

  select coalesce(pg_catalog.jsonb_agg(
    r || pg_catalog.jsonb_build_object('states', (
      select coalesce(pg_catalog.jsonb_agg(coalesce(pl.p ->> 'state', 'unreconciled') order by cp.ord), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(v_context #> '{overlapDetection,pairs}') with ordinality as cp(p, ord)
      left join pg_catalog.jsonb_array_elements(v_plan -> 'pairs') as pl(p) on pl.p ->> 'pairKey' = cp.p ->> 'pairKey'
      where cp.p ->> 'legacyRecordId' = r ->> 'legacyRecordId'
    )) order by lr.ord), '[]'::jsonb)
  into v_legacy_reviews
  from pg_catalog.jsonb_array_elements(v_context #> '{overlapDetection,legacyReviews}') with ordinality as lr(r, ord);

  if v_has_cash_balance then
    v_cash_evidence_receipt := pg_catalog.jsonb_build_object(
      'contractVersion', 'bi04-opening-cash-proof.v1',
      'referenceDate', pg_catalog.to_char(v_reference, 'YYYY-MM-DD'),
      'cutoffSemantics', 'end_of_day_inclusive',
      'serverTimezone', v_timezone,
      'boundReviewVersion', v_current_version,
      'cutoffEntryCount', (v_cash_cutoff ->> 'entryCount')::bigint,
      'cutoffInflowsCents', v_cash_cutoff ->> 'inflowsCents',
      'cutoffOutflowsCents', v_cash_cutoff ->> 'outflowsCents'
    );
  else
    v_cash_evidence_receipt := null;
  end if;

  v_summary := pg_catalog.jsonb_build_object(
    'counters', v_counters,
    'historyDigest', v_context #> '{historyContext,digest}',
    'lookupCoverage', v_context -> 'lookupCoverage',
    'legacyReviews', v_legacy_reviews,
    'cashCutoffEvidence', v_cash_evidence_receipt,
    'nonEffects', pg_catalog.jsonb_build_object(
      'cashEntries', 0, 'financialObligations', 0, 'financialSettlements', 0, 'sales', 0,
      'legacyRecords', 0, 'reservations', 0, 'deposits', 0, 'acquisitions', 0, 'existingItemsChanged', 0)
  );

  -- 8.1 Abertura (v4) --------------------------------------------------------
  begin
    insert into public.company_openings (
      id, company_id, command_execution_id, idempotency_key, contract_version, defaults_version,
      content_hash, review_context_hash, review_version, reference_date,
      server_timezone, server_business_date, source_kind, source_description, audit_files,
      unselected_candidate_units_count, confirmed_by, confirmed_at, summary
    ) values (
      v_opening_id, p_company_id, v_begin.execution_id, v_key, 'mig-03-contract.v4', 'mig-03-initial-defaults.v1',
      v_content_hash, v_context_hash, v_current_version, v_reference,
      v_timezone, v_server_date, v_content #>> '{cutoff,sourceKind}',
      internal.opening_trim(v_content #>> '{cutoff,sourceDescription}'), v_content -> 'auditFiles',
      (v_content ->> 'unselectedCandidateUnitsCount')::integer, v_actor, v_confirmed_at, v_summary
    );
  exception when unique_violation then
    raise exception 'opening_already_confirmed: esta empresa já tem abertura confirmada (MIG03-REOPENING)'
      using errcode = 'P0431';
  end;

  -- 8.1-A Evidência de cobertura de caixa até o corte (somente quando há saldo de caixa) -
  if v_has_cash_balance then
    insert into public.opening_cash_coverage_evidence (
      company_id, opening_id, contract_version, reference_date, cutoff_semantics,
      server_timezone, bound_review_version, cutoff_entry_count, cutoff_inflows_cents, cutoff_outflows_cents
    ) values (
      p_company_id,
      v_opening_id,
      'bi04-opening-cash-proof.v1',
      v_reference,
      'end_of_day_inclusive',
      v_timezone,
      v_current_version,
      (v_cash_cutoff ->> 'entryCount')::bigint,
      pg_catalog.trunc((v_cash_cutoff ->> 'inflowsCents')::numeric, 0),
      pg_catalog.trunc((v_cash_cutoff ->> 'outflowsCents')::numeric, 0)
    );
  end if;

  -- 8.2 Unidades criadas: SKU pelo mesmo contador das demais entradas ----------
  drop table if exists pg_temp._mig03_skus;
  create temp table _mig03_skus (ord bigint primary key, sku text not null) on commit drop;
  for v_row in
    select u.ord, u.j ->> 'category' as category from pg_temp._mig03_units u where u.action = 'create' order by u.ord
  loop
    insert into pg_temp._mig03_skus (ord, sku)
    values (v_row.ord, internal.next_inventory_sku(p_company_id, internal.opening_trim(v_row.category)));
  end loop;

  insert into public.inventory_items (
    id, company_id, sku, category, title, serial_number, condition, operational_status, entry_date,
    allocated_cost_cents, listed_price_cents, notes, recorded_by_source, created_by
  )
  select u.new_item_id, p_company_id, k.sku,
    internal.opening_trim(u.j ->> 'category'), internal.opening_trim(u.j ->> 'title'),
    nullif(internal.opening_trim(u.j ->> 'serialNumber'), ''),
    u.j ->> 'condition', u.j ->> 'status',
    case when u.j #>> '{entryDate,precision}' = 'exact_date' then (u.j #>> '{entryDate,businessDate}')::date end,
    case u.j #>> '{unitCost,kind}'
      when 'declared' then (u.j #>> '{unitCost,cents}')::bigint
      when 'confirmed_zero' then 0 end,
    case when pg_catalog.jsonb_typeof(u.j -> 'listedPriceCents') = 'number' then (u.j ->> 'listedPriceCents')::bigint end,
    u.j ->> 'notes', 'migration', v_actor
  from pg_temp._mig03_units u
  join pg_temp._mig03_skus k on k.ord = u.ord
  where u.action = 'create'
  order by u.ord;

  if (v_counters ->> 'createdUnits')::integer >= 200 then
    analyze public.inventory_items;
  end if;

  insert into public.inventory_item_events (
    company_id, item_id, event_type, previous_status, new_status, business_date,
    actor_user_id, actor_source, command_execution_id, summary, details
  )
  select p_company_id, u.new_item_id, 'opening_recorded', null, u.j ->> 'status', v_reference,
    v_actor, 'user', v_begin.execution_id, 'Entrada por abertura',
    pg_catalog.jsonb_build_object(
      'openingId', v_opening_id,
      'unitKey', u.unit_key,
      'unitOriginKey', u.origin_key,
      'referenceDate', v_reference,
      'sku', k.sku,
      'costKind', u.j #>> '{unitCost,kind}',
      'entryDatePrecision', u.j #>> '{entryDate,precision}'
    )
  from pg_temp._mig03_units u
  join pg_temp._mig03_skus k on k.ord = u.ord
  where u.action = 'create'
  order by u.ord;

  -- 8.3 Destino de cada unidade selecionada ------------------------------------
  insert into public.opening_stock_units (
    company_id, opening_id, unit_key, unit_origin_key, origin_kind, content_sha256, sheet_index, row_number,
    entry_id, unit_ordinal, declared_row_quantity, provenance, original, outcome, item_id, reviewed,
    declared_title, declared_category, declared_condition, declared_status,
    cost_kind, declared_cost_cents,
    entry_date_precision, entry_business_date, entry_competence_year, entry_competence_month,
    listed_price_cents, serial_number, notes, acknowledged_suggestion_item_ids
  )
  select p_company_id, v_opening_id, u.unit_key, u.origin_key,
    u.j #>> '{origin,kind}',
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then pg_catalog.lower(u.j #>> '{origin,contentSha256}') end,
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then (u.j #>> '{origin,sheetIndex}')::integer end,
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then (u.j #>> '{origin,rowNumber}')::integer end,
    case when u.j #>> '{origin,kind}' = 'manual_entry' then u.j #>> '{origin,entryId}' end,
    (u.j #>> '{origin,unitOrdinal}')::integer,
    case when internal.opening_is_int(u.j -> 'declaredRowQuantity', 1, 2147483647)
      then (u.j ->> 'declaredRowQuantity')::integer end,
    case when pg_catalog.jsonb_typeof(u.j -> 'provenance') = 'object'
      then (u.j -> 'provenance') || pg_catalog.jsonb_build_object(
        'importedByUserId', v_actor, 'importedAt', v_confirmed_at) end,
    u.j -> 'original',
    case u.action when 'create' then 'created' when 'link' then 'linked'
      when 'keep' then 'kept_in_review' else 'ignored' end,
    coalesce(u.new_item_id, u.link_item_id),
    u.j - 'provenance',
    case when pg_catalog.char_length(internal.opening_trim(u.j ->> 'title')) between 1 and 2000
      then internal.opening_trim(u.j ->> 'title') end,
    case when pg_catalog.char_length(internal.opening_trim(u.j ->> 'category')) between 1 and 2000
      then internal.opening_trim(u.j ->> 'category') end,
    case when u.j ->> 'condition' in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
      then u.j ->> 'condition' end,
    case when u.j ->> 'status' in ('available', 'reserved', 'pending_inspection') then u.j ->> 'status' end,
    case
      when u.j #>> '{unitCost,kind}' = 'declared' and internal.opening_is_int(u.j #> '{unitCost,cents}', 1, 9007199254740991) then 'declared'
      when u.j #>> '{unitCost,kind}' = 'confirmed_zero' and (u.j #>> '{unitCost,confirmedByUser}')::boolean is true then 'confirmed_zero'
      when u.j #>> '{unitCost,kind}' = 'unknown' then 'unknown'
    end,
    case when u.j #>> '{unitCost,kind}' = 'declared' and internal.opening_is_int(u.j #> '{unitCost,cents}', 1, 9007199254740991)
      then (u.j #>> '{unitCost,cents}')::bigint end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') then u.j #>> '{entryDate,precision}' end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'exact_date'
      then (u.j #>> '{entryDate,businessDate}')::date end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'month_only'
      then (u.j #>> '{entryDate,competenceYear}')::integer end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'month_only'
      then (u.j #>> '{entryDate,competenceMonth}')::integer end,
    case when internal.opening_is_int(u.j -> 'listedPriceCents', 0, 9007199254740991) then (u.j ->> 'listedPriceCents')::bigint end,
    nullif(internal.opening_trim(u.j ->> 'serialNumber'), ''),
    u.j ->> 'notes',
    u.j -> 'acknowledgedSuggestionItemIds'
  from pg_temp._mig03_units u
  order by u.ord;

  -- 8.4 Saldos por natureza ----------------------------------------------------
  foreach v_nature in array c_nature_order loop
    select b into v_balance
    from pg_catalog.jsonb_array_elements(v_content -> 'balances') b where b ->> 'nature' = v_nature;
    if v_balance is null then
      continue;
    end if;

    insert into public.opening_balances (
      company_id, opening_id, nature, amount_state, amount_cents, conferred_by_user, conference_note, breakdown_item_count
    ) values (
      p_company_id, v_opening_id, v_nature,
      case v_balance #>> '{amount,kind}' when 'declared' then 'declared' else 'confirmed_zero' end,
      case v_balance #>> '{amount,kind}' when 'declared' then (v_balance #>> '{amount,cents}')::bigint else 0 end,
      true,
      nullif(internal.opening_trim(v_balance ->> 'conferenceNote'), ''),
      case when pg_catalog.jsonb_typeof(v_balance -> 'breakdown') = 'array'
        then pg_catalog.jsonb_array_length(v_balance -> 'breakdown') else 0 end
    ) returning id into v_balance_id;

    if pg_catalog.jsonb_typeof(v_balance -> 'breakdown') = 'array' then
      insert into public.opening_balance_items (
        company_id, opening_id, balance_id, nature, item_key, label, counterparty_label, amount_cents,
        due_date_precision, due_business_date, due_competence_year, due_competence_month
      )
      select p_company_id, v_opening_id, v_balance_id, v_nature,
        internal.opening_trim(i ->> 'itemKey'), internal.opening_trim(i ->> 'label'),
        nullif(internal.opening_trim(i ->> 'counterpartyLabel'), ''),
        (i ->> 'amountCents')::bigint,
        i #>> '{dueDate,precision}',
        case when i #>> '{dueDate,precision}' = 'exact_date' then (i #>> '{dueDate,businessDate}')::date end,
        case when i #>> '{dueDate,precision}' = 'month_only' then (i #>> '{dueDate,competenceYear}')::integer end,
        case when i #>> '{dueDate,precision}' = 'month_only' then (i #>> '{dueDate,competenceMonth}')::integer end
      from pg_catalog.jsonb_array_elements(v_balance -> 'breakdown') with ordinality as t(i, ord)
      order by t.ord;
    end if;
  end loop;

  -- 8.5 Sobreposição e mês atravessado -----------------------------------------
  insert into public.opening_overlap_decisions (
    company_id, opening_id, pair_key, legacy_record_id, operational_sale_id, decision, state, basis,
    values_diverge, field_comparisons, acknowledged_pair_keys, note
  )
  select p_company_id, v_opening_id, p ->> 'pairKey', (p ->> 'legacyRecordId')::uuid, (p ->> 'operationalSaleId')::uuid,
    p ->> 'decision', p ->> 'state', p -> 'basis', (p ->> 'valuesDiverge')::boolean,
    p -> 'fieldComparisons', p -> 'acknowledgedPairKeys', nullif(internal.opening_trim(p ->> 'note'), '')
  from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') with ordinality as t(p, ord)
  order by t.ord;

  insert into public.opening_straddling_months (
    company_id, opening_id, competence_year, competence_month, status, user_confirmed, reconciliation_note, legacy_record_count
  )
  select p_company_id, v_opening_id, (m ->> 'competenceYear')::integer, (m ->> 'competenceMonth')::integer,
    m ->> 'status', (m ->> 'userConfirmed')::boolean, m ->> 'reconciliationNote', (m ->> 'legacyRecordCount')::integer
  from pg_catalog.jsonb_array_elements(v_plan -> 'months') as t(m);

  -- 8.6 Recibo persistido (v4, inclui cashCutoffEvidence) ----------------------
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'unitKey', u.unit_key, 'unitOriginKey', u.origin_key,
    'outcome', case u.action when 'create' then 'created' when 'link' then 'linked'
      when 'keep' then 'kept_in_review' else 'ignored' end,
    'itemId', coalesce(u.new_item_id, u.link_item_id), 'sku', k.sku
  ) order by u.unit_key collate "C"), '[]'::jsonb)
  into v_units_receipt
  from pg_temp._mig03_units u
  left join pg_temp._mig03_skus k on k.ord = u.ord;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'balanceId', b.id, 'nature', b.nature, 'amountState', b.amount_state,
    'amountCents', b.amount_cents, 'breakdownItemCount', b.breakdown_item_count
  ) order by b.nature), '[]'::jsonb)
  into v_balances_receipt
  from public.opening_balances b where b.company_id = p_company_id and b.opening_id = v_opening_id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'decisionId', d.id, 'pairKey', d.pair_key, 'decision', d.decision, 'state', d.state
  ) order by d.pair_key), '[]'::jsonb)
  into v_pairs_receipt
  from public.opening_overlap_decisions d where d.company_id = p_company_id and d.opening_id = v_opening_id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'monthId', m.id, 'competenceYear', m.competence_year, 'competenceMonth', m.competence_month, 'status', m.status
  ) order by m.competence_year, m.competence_month), '[]'::jsonb)
  into v_months_receipt
  from public.opening_straddling_months m where m.company_id = p_company_id and m.opening_id = v_opening_id;

  v_receipt := pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v4',
    'defaultsVersion', 'mig-03-initial-defaults.v1',
    'openingId', v_opening_id,
    'executionId', v_begin.execution_id,
    'companyId', p_company_id,
    'referenceDate', v_reference,
    'cutoffSemantics', 'end_of_day_inclusive',
    'serverTimezone', v_timezone,
    'serverBusinessDate', v_server_date,
    'confirmedAt', v_confirmed_at,
    'reviewVersion', v_current_version,
    'counters', v_counters,
    'nonEffects', v_summary -> 'nonEffects',
    'units', v_units_receipt,
    'balances', v_balances_receipt,
    'overlapDecisions', v_pairs_receipt,
    'straddlingMonths', v_months_receipt
  ) || case
    when v_cash_evidence_receipt is not null
      then pg_catalog.jsonb_build_object('cashCutoffEvidence', v_cash_evidence_receipt)
    else '{}'::jsonb
  end;

  perform internal.complete_idempotent_command(
    v_begin.execution_id, p_company_id, 'confirm_opening', v_key, v_request,
    v_begin.request_hash, v_receipt, v_actor, 'user');

  return query select false, v_begin.execution_id, v_receipt;
end;
$$;

revoke all on function public.confirm_migration_opening(uuid, text, text, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_migration_opening(uuid, text, text, boolean, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Estado confirmado: inclui `cashCutoffEvidence` (nulo em aberturas v3)
-- ---------------------------------------------------------------------------

create or replace function public.get_migration_opening_state(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_opening public.company_openings%rowtype;
begin
  perform internal.assert_opening_owner(p_company_id);

  select o.* into v_opening from public.company_openings o where o.company_id = p_company_id;
  if not found then
    return pg_catalog.jsonb_build_object(
      'contractVersion', 'mig-03-contract.v4',
      'companyId', p_company_id,
      'opening', null
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v4',
    'companyId', p_company_id,
    'opening', pg_catalog.jsonb_build_object(
      'contractVersion', v_opening.contract_version,
      'openingId', v_opening.id,
      'executionId', v_opening.command_execution_id,
      'defaultsVersion', v_opening.defaults_version,
      'referenceDate', v_opening.reference_date,
      'cutoffSemantics', v_opening.cutoff_semantics,
      'serverTimezone', v_opening.server_timezone,
      'serverBusinessDate', v_opening.server_business_date,
      'sourceKind', v_opening.source_kind,
      'sourceDescription', v_opening.source_description,
      'auditFiles', v_opening.audit_files,
      'confirmedBy', v_opening.confirmed_by,
      'confirmedAt', v_opening.confirmed_at,
      'reviewVersion', v_opening.review_version,
      'unselectedCandidateUnitsCount', v_opening.unselected_candidate_units_count,
      'summary', v_opening.summary,
      'cashCutoffEvidence', (
        select pg_catalog.jsonb_build_object(
          'contractVersion', e.contract_version,
          'companyId', e.company_id,
          'openingId', e.opening_id,
          'referenceDate', pg_catalog.to_char(e.reference_date, 'YYYY-MM-DD'),
          'cutoffSemantics', e.cutoff_semantics,
          'serverTimezone', e.server_timezone,
          'boundReviewVersion', e.bound_review_version,
          'cutoffEntryCount', e.cutoff_entry_count,
          'cutoffInflowsCents', pg_catalog.trunc(e.cutoff_inflows_cents, 0)::text,
          'cutoffOutflowsCents', pg_catalog.trunc(e.cutoff_outflows_cents, 0)::text
        )
        from public.opening_cash_coverage_evidence e
        where e.company_id = v_opening.company_id
          and e.opening_id = v_opening.id
      ),
      'balances', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'balanceId', b.id, 'nature', b.nature, 'amountState', b.amount_state,
          'amountCents', b.amount_cents, 'conferenceNote', b.conference_note,
          'breakdownItemCount', b.breakdown_item_count,
          'breakdown', (
            select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'itemKey', i.item_key, 'label', i.label, 'counterpartyLabel', i.counterparty_label,
              'amountCents', i.amount_cents, 'dueDatePrecision', i.due_date_precision,
              'dueBusinessDate', i.due_business_date, 'dueCompetenceYear', i.due_competence_year,
              'dueCompetenceMonth', i.due_competence_month) order by i.item_key collate "C"), '[]'::jsonb)
            from public.opening_balance_items i where i.company_id = b.company_id and i.balance_id = b.id)
        ) order by b.nature), '[]'::jsonb)
        from public.opening_balances b where b.company_id = v_opening.company_id and b.opening_id = v_opening.id),
      'overlapDecisions', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'decisionId', d.id, 'pairKey', d.pair_key, 'legacyRecordId', d.legacy_record_id,
          'operationalSaleId', d.operational_sale_id, 'decision', d.decision, 'state', d.state,
          'basis', d.basis, 'valuesDiverge', d.values_diverge, 'fieldComparisons', d.field_comparisons,
          'note', d.note) order by d.pair_key), '[]'::jsonb)
        from public.opening_overlap_decisions d where d.company_id = v_opening.company_id and d.opening_id = v_opening.id),
      'straddlingMonths', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'monthId', m.id, 'competenceYear', m.competence_year, 'competenceMonth', m.competence_month,
          'status', m.status, 'userConfirmed', m.user_confirmed, 'reconciliationNote', m.reconciliation_note,
          'legacyRecordCount', m.legacy_record_count) order by m.competence_year, m.competence_month), '[]'::jsonb)
        from public.opening_straddling_months m where m.company_id = v_opening.company_id and m.opening_id = v_opening.id),
      'receipt', (
        select ce.response_payload from internal.command_executions ce
        where ce.company_id = v_opening.company_id and ce.id = v_opening.command_execution_id)
    )
  );
end;
$$;

revoke all on function public.get_migration_opening_state(uuid) from public, anon, authenticated;
grant execute on function public.get_migration_opening_state(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Leitor somente leitura em snapshot MVCC único: public.query_opening_cash_position
-- ---------------------------------------------------------------------------
-- Mesma guarda de autenticação/isolamento da MIG-03 (`owner` ativo da empresa).
-- Executa uma única instrução `SELECT ... FILTER` sobre `companies`, `company_openings`,
-- `opening_balances`, `opening_cash_coverage_evidence` e `cash_entries`, impedindo leitura
-- partida entre a revalidação até o corte e a soma estritamente posterior ao corte.

create or replace function public.query_opening_cash_position(
  p_company_id uuid,
  p_position_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);

  with company_ctx as (
    select
      c.id as company_id,
      coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo') as raw_timezone
    from public.companies c
    where c.id = p_company_id
  ),
  resolved_ctx as (
    select
      ctx.company_id,
      case
        when exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name = ctx.raw_timezone)
          then ctx.raw_timezone
        else 'America/Sao_Paulo'
      end as current_timezone
    from company_ctx ctx
  ),
  date_ctx as (
    select
      r.company_id,
      r.current_timezone,
      (pg_catalog.now() at time zone r.current_timezone)::date as server_business_date,
      coalesce(p_position_date, (pg_catalog.now() at time zone r.current_timezone)::date) as requested_position_date
    from resolved_ctx r
  ),
  opening_ctx as (
    select
      o.id as opening_id,
      o.company_id,
      o.contract_version as opening_contract_version,
      o.reference_date,
      o.cutoff_semantics,
      o.server_timezone as opening_timezone,
      o.review_version,
      b.amount_cents as opening_cash_cents,
      b.amount_state as opening_cash_state
    from public.company_openings o
    join public.opening_balances b
      on b.company_id = o.company_id
     and b.opening_id = o.id
     and b.nature = 'cash'
    where o.company_id = p_company_id
  ),
  evidence_ctx as (
    select
      ev.contract_version,
      ev.company_id,
      ev.opening_id,
      ev.reference_date,
      ev.cutoff_semantics,
      ev.server_timezone,
      ev.bound_review_version,
      ev.cutoff_entry_count,
      ev.cutoff_inflows_cents,
      ev.cutoff_outflows_cents
    from public.opening_cash_coverage_evidence ev
    join opening_ctx o
      on o.company_id = ev.company_id
     and o.opening_id = ev.opening_id
  ),
  ledger as (
    select
      pg_catalog.count(*) filter (
        where o.reference_date is not null and e.effective_date <= o.reference_date
      )::bigint as cutoff_entry_count,
      pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (
        where o.reference_date is not null
          and e.effective_date <= o.reference_date
          and e.entry_direction = 'inflow'
      ), 0::numeric), 0) as cutoff_inflows_cents,
      pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (
        where o.reference_date is not null
          and e.effective_date <= o.reference_date
          and e.entry_direction = 'outflow'
      ), 0::numeric), 0) as cutoff_outflows_cents,
      pg_catalog.count(*) filter (
        where o.reference_date is not null
          and e.effective_date > o.reference_date
          and e.effective_date <= d.requested_position_date
      )::bigint as post_entry_count,
      pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (
        where o.reference_date is not null
          and e.effective_date > o.reference_date
          and e.effective_date <= d.requested_position_date
          and e.entry_direction = 'inflow'
      ), 0::numeric), 0) as post_inflows_cents,
      pg_catalog.trunc(coalesce(pg_catalog.sum(e.amount_cents) filter (
        where o.reference_date is not null
          and e.effective_date > o.reference_date
          and e.effective_date <= d.requested_position_date
          and e.entry_direction = 'outflow'
      ), 0::numeric), 0) as post_outflows_cents,
      pg_catalog.trunc(coalesce(pg_catalog.sum(
        case when e.entry_direction = 'inflow' then e.amount_cents::numeric else -(e.amount_cents::numeric) end
      ), 0::numeric), 0) as company_net_cents
    from date_ctx d
    left join opening_ctx o on o.company_id = d.company_id
    left join public.cash_entries e on e.company_id = d.company_id
  )
  select pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-opening-cash-proof.v1',
    'singleSnapshot', true,
    'companyId', d.company_id,
    'currentTimezone', d.current_timezone,
    'serverBusinessDate', pg_catalog.to_char(d.server_business_date, 'YYYY-MM-DD'),
    'requestedPositionDate', pg_catalog.to_char(d.requested_position_date, 'YYYY-MM-DD'),
    'opening', case when o.opening_id is null then null else pg_catalog.jsonb_build_object(
      'openingId', o.opening_id,
      'companyId', o.company_id,
      'contractVersion', o.opening_contract_version,
      'referenceDate', pg_catalog.to_char(o.reference_date, 'YYYY-MM-DD'),
      'cutoffSemantics', o.cutoff_semantics,
      'serverTimezone', o.opening_timezone,
      'reviewVersion', o.review_version,
      'openingCashBalanceCents', o.opening_cash_cents::text,
      'openingCashAmountState', o.opening_cash_state
    ) end,
    'attestedEvidence', case when ev.opening_id is null then null else pg_catalog.jsonb_build_object(
      'contractVersion', ev.contract_version,
      'companyId', ev.company_id,
      'openingId', ev.opening_id,
      'referenceDate', pg_catalog.to_char(ev.reference_date, 'YYYY-MM-DD'),
      'cutoffSemantics', ev.cutoff_semantics,
      'serverTimezone', ev.server_timezone,
      'boundReviewVersion', ev.bound_review_version,
      'cutoffEntryCount', ev.cutoff_entry_count,
      'cutoffInflowsCents', pg_catalog.trunc(ev.cutoff_inflows_cents, 0)::text,
      'cutoffOutflowsCents', pg_catalog.trunc(ev.cutoff_outflows_cents, 0)::text
    ) end,
    'liveCutoffLedger', case when o.opening_id is null then null else pg_catalog.jsonb_build_object(
      'entryCount', l.cutoff_entry_count,
      'inflowsCents', pg_catalog.trunc(l.cutoff_inflows_cents, 0)::text,
      'outflowsCents', pg_catalog.trunc(l.cutoff_outflows_cents, 0)::text
    ) end,
    'postCutoffLedger', case
      when o.opening_id is null or d.requested_position_date <= o.reference_date then null
      else pg_catalog.jsonb_build_object(
        'windowStartDate', pg_catalog.to_char(o.reference_date + 1, 'YYYY-MM-DD'),
        'windowEndDate', pg_catalog.to_char(d.requested_position_date, 'YYYY-MM-DD'),
        'entryCount', l.post_entry_count,
        'inflowsCents', pg_catalog.trunc(l.post_inflows_cents, 0)::text,
        'outflowsCents', pg_catalog.trunc(l.post_outflows_cents, 0)::text,
        'netCents', pg_catalog.trunc(l.post_inflows_cents - l.post_outflows_cents, 0)::text
      )
    end,
    'registeredCompanyNetCents', pg_catalog.trunc(l.company_net_cents, 0)::text
  )
  into v_result
  from date_ctx d
  left join opening_ctx o on o.company_id = d.company_id
  left join evidence_ctx ev on ev.company_id = d.company_id
  cross join ledger l;

  if v_result is null then
    raise exception 'company_not_found: empresa % não encontrada', p_company_id using errcode = '42501';
  end if;

  return v_result;
end;
$$;

revoke all on function public.query_opening_cash_position(uuid, date) from public, anon, authenticated;
grant execute on function public.query_opening_cash_position(uuid, date) to authenticated;
