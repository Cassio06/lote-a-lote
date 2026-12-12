-- BI-04: selagem da prova de fontes e vínculos na confirmação v4 com opt-in.
-- O recibo e as aberturas anteriores conservam a sua forma. Não há backfill.
create table public.opening_monthly_history_evidence (
  company_id uuid not null,
  opening_id uuid not null,
  bound_review_version text not null check (bound_review_version ~ '^[0-9a-f]{64}\.[0-9a-f]{64}$'),
  source_months_digest text not null check (source_months_digest ~ '^[0-9a-f]{64}$'),
  sealed_months_digest text not null check (sealed_months_digest ~ '^[0-9a-f]{64}$'),
  source_context jsonb not null check (pg_catalog.jsonb_typeof(source_context) = 'object'),
  overlap_months jsonb not null check (pg_catalog.jsonb_typeof(overlap_months) = 'array'),
  primary key (company_id, opening_id),
  foreign key (company_id, opening_id)
    references public.company_openings (company_id, id) on delete restrict
);

create trigger trg_opening_monthly_history_evidence_append_only
  before update or delete on public.opening_monthly_history_evidence
  for each row execute function internal.prevent_append_only_mutation();

create trigger trg_opening_monthly_history_evidence_sealed
  before insert on public.opening_monthly_history_evidence
  for each row execute function internal.assert_opening_child_in_opening_transaction();

alter table public.opening_monthly_history_evidence enable row level security;
alter table public.opening_monthly_history_evidence force row level security;
revoke all on table public.opening_monthly_history_evidence from public, anon, authenticated, service_role;
grant select on table public.opening_monthly_history_evidence to authenticated;

create policy opening_monthly_history_evidence_select_active_owner
on public.opening_monthly_history_evidence for select to authenticated
using (exists (
  select 1 from public.company_memberships m
  where m.company_id = opening_monthly_history_evidence.company_id
    and m.user_id = (select auth.uid()) and m.role = 'owner' and m.status = 'active'
));

create function internal.compute_bi04_overlap_months(p_company_id uuid, p_opening_id uuid, p_source jsonb)
returns jsonb
language sql
stable
set search_path = pg_catalog
as $$
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'competenceKey', m.value ->> 'competenceKey',
    'evidence', internal.compute_bi04_monthly_overlap_evidence(p_company_id, p_opening_id,
      pg_catalog.split_part(m.value ->> 'competenceKey', '-', 1)::integer,
      pg_catalog.split_part(m.value ->> 'competenceKey', '-', 2)::integer)
  ) order by m.ordinality)
  from pg_catalog.jsonb_array_elements(p_source -> 'months') with ordinality as m(value, ordinality);
$$;

revoke all on function internal.compute_bi04_overlap_months(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function internal.seal_bi04_monthly_history_evidence(
  p_company_id uuid, p_opening_id uuid, p_review_version text, p_reference_date date, p_monthly_proof jsonb
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_source jsonb;
  v_source_digest text;
  v_overlaps jsonb;
begin
  if p_monthly_proof ->> 'status' is distinct from 'available' then
    return;
  end if;

  -- As duas funções são STABLE e veem o mesmo snapshot deste comando.
  with captured as materialized (
    select internal.compute_bi04_review_monthly_inputs(p_company_id, p_reference_date) as source
  )
  select source, case when source ->> 'status' = 'available'
      and source ->> 'sourceMonthsDigest' = p_monthly_proof ->> 'sourceMonthsDigest'
    then internal.compute_bi04_overlap_months(p_company_id, p_opening_id, source) end
  into v_source, v_overlaps
  from captured;
  v_source_digest := v_source ->> 'sourceMonthsDigest';
  if v_source ->> 'status' is distinct from 'available'
    or v_source_digest is distinct from p_monthly_proof ->> 'sourceMonthsDigest' then
    raise exception 'concurrent_conflict: a base mensal mudou antes da selagem' using errcode = 'P0412';
  end if;

  insert into public.opening_monthly_history_evidence (
    company_id, opening_id, bound_review_version, source_months_digest, sealed_months_digest,
    source_context, overlap_months
  ) values (
    p_company_id, p_opening_id, p_review_version, v_source_digest,
    internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
      'bi04-monthly-seal.v1', p_review_version, v_source_digest, v_overlaps
    )::text), v_source, v_overlaps
  );
end;
$$;

revoke all on function internal.seal_bi04_monthly_history_evidence(uuid, uuid, text, date, jsonb)
  from public, anon, authenticated, service_role;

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
  if v_has_cash_balance and pg_catalog.jsonb_typeof(v_cash_cutoff) is distinct from 'object' then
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

  -- A base mensal precisa continuar idêntica à que passou no guard de review_version.
  perform internal.seal_bi04_monthly_history_evidence(
    p_company_id, v_opening_id, v_current_version, v_reference, v_context -> 'monthlyHistoryProof'
  );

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
