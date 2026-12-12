-- BI-01 (Fechamento mensal explícito e política v1 de resultado após despesas gerais):
-- Fonte persistida, append-only e revalidável por fingerprint auditável para competências
-- fechadas por empresa e por fonte ('operational' | 'legacy'), atendendo CA-37 e D-19 v1.
--
-- Migration estritamente aditiva e posterior a 20261212013000_bi01_monthly_analytics_readers.sql,
-- separada das migrations da MIG-03 (não depende de objetos da MIG-03):
-- - Cria `public.monthly_period_closings` (append-only, RLS + FORCE RLS, grants restritos).
-- - Nunca fecha mês pela data, nem permite fechar o mês em curso ou futuro no fuso da empresa.
-- - Exige atestação expressa e prova de conjunto efetivamente vazio para zero de atividade.
-- - Revalida `activity_fingerprint`, `general_expenses_fingerprint` e `evidence_fingerprint` em
--   leitura e na conferência; qualquer alteração retroativa relevante invalida a elegibilidade
--   até nova conferência sem sobrescrever o histórico.
-- - Política v1 de resultado após despesas gerais (somente fonte operacional): deduz uma vez por
--   competência despesas gerais operacionais confirmadas e não canceladas (`general_expense`),
--   somente com cobertura das despesas atestada e lucro completo. Liquidações em caixa, principal
--   da compra, sinal e custos/encargos já reconhecidos ficam fora da dedução.
-- - No legado: sem dedução automática de despesas e sem visão consolidada até MIG-03 e D-11/D-18.
-- - Usa `internal.begin_idempotent_command` / `internal.complete_idempotent_command`, advisory lock
--   por competência e verificação de owner ativo (`role = 'owner' and status = 'active'`).

-- =============================================================================
-- 1. Tabela append-only: public.monthly_period_closings
-- =============================================================================

create table public.monthly_period_closings (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  source text not null check (source in ('operational', 'legacy')),
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  closing_sequence integer not null check (closing_sequence >= 1),
  command_execution_id uuid not null,
  idempotency_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(idempotency_key)) between 1 and 128
    and idempotency_key = pg_catalog.btrim(idempotency_key)
  ),
  contract_version text not null default 'bi-01-closing.v1' check (
    contract_version = 'bi-01-closing.v1'
  ),
  closing_status text not null default 'closed' check (closing_status = 'closed'),
  declared_coverage text not null default 'complete' check (declared_coverage = 'complete'),
  zero_activity_verified boolean not null,
  empty_activity_set_verified boolean not null,
  general_expenses_coverage_attested boolean not null default false,
  general_expenses_policy_version text not null check (
    general_expenses_policy_version in (
      'operational_v1_attested_once_per_competence',
      'operational_v1_unattested_reference_only',
      'legacy_disabled_pending_mig03_d11_d18'
    )
  ),
  company_timezone text not null check (
    pg_catalog.char_length(pg_catalog.btrim(company_timezone)) between 1 and 120
  ),
  business_date_at_closing date not null check (business_date_at_closing >= date '1970-01-01'),
  activity_fingerprint text not null check (activity_fingerprint ~ '^[0-9a-f]{64}$'),
  general_expenses_fingerprint text not null check (general_expenses_fingerprint ~ '^[0-9a-f]{64}$'),
  evidence_fingerprint text not null check (evidence_fingerprint ~ '^[0-9a-f]{64}$'),
  activity_fact_count integer not null check (activity_fact_count >= 0),
  incomplete_cost_fact_count integer not null check (incomplete_cost_fact_count >= 0),
  realized_profit_cents bigint null,
  general_expenses_count integer not null check (general_expenses_count >= 0),
  general_expenses_total_cents bigint not null check (general_expenses_total_cents >= 0),
  result_after_general_expenses_cents bigint null,
  snapshot_summary jsonb not null check (pg_catalog.jsonb_typeof(snapshot_summary) = 'object'),
  note text null check (
    note is null
    or (
      pg_catalog.char_length(pg_catalog.btrim(note)) between 1 and 1000
      and note = pg_catalog.btrim(note)
    )
  ),
  closed_by uuid not null,
  closed_at timestamptz not null default pg_catalog.now(),

  constraint monthly_period_closings_company_id_id_unique unique (company_id, id),
  constraint monthly_period_closings_company_execution_unique unique (company_id, command_execution_id),
  constraint monthly_period_closings_company_idempotency_unique unique (company_id, idempotency_key),
  constraint monthly_period_closings_period_sequence_unique unique (
    company_id, source, competence_year, competence_month, closing_sequence
  ),
  constraint monthly_period_closings_command_execution_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint monthly_period_closings_closed_by_fk
    foreign key (company_id, closed_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  -- Impede fechar mês em curso ou futuro em relação à data de negócio no fuso da empresa.
  constraint monthly_period_closings_past_competence_check check (
    (competence_year * 12 + (competence_month - 1))
    < (
      extract(year from business_date_at_closing)::integer * 12
      + (extract(month from business_date_at_closing)::integer - 1)
    )
  ),
  -- Zero de atividade exige atestação expressa E conjunto efetivamente vazio; vice-versa.
  constraint monthly_period_closings_zero_activity_coherence_check check (
    (
      zero_activity_verified = true
      and empty_activity_set_verified = true
      and activity_fact_count = 0
      and incomplete_cost_fact_count = 0
      and realized_profit_cents = 0
    )
    or (
      zero_activity_verified = false
      and empty_activity_set_verified = false
      and activity_fact_count > 0
    )
  ),
  -- Política de despesas gerais por fonte: legado nunca deduz automaticamente.
  constraint monthly_period_closings_expense_policy_check check (
    (
      source = 'legacy'
      and general_expenses_coverage_attested = false
      and general_expenses_policy_version = 'legacy_disabled_pending_mig03_d11_d18'
      and result_after_general_expenses_cents is null
    )
    or (
      source = 'operational'
      and (
        (
          general_expenses_coverage_attested = true
          and general_expenses_policy_version = 'operational_v1_attested_once_per_competence'
        )
        or (
          general_expenses_coverage_attested = false
          and general_expenses_policy_version = 'operational_v1_unattested_reference_only'
          and result_after_general_expenses_cents is null
        )
      )
    )
  ),
  -- Resultado após despesas gerais só é gravado com lucro completo e cobertura de despesas atestada.
  constraint monthly_period_closings_result_after_expenses_coherence_check check (
    (
      incomplete_cost_fact_count > 0
      and realized_profit_cents is null
      and result_after_general_expenses_cents is null
    )
    or (
      incomplete_cost_fact_count = 0
      and realized_profit_cents is not null
      and (
        (
          source = 'operational'
          and general_expenses_coverage_attested = true
          and result_after_general_expenses_cents = (realized_profit_cents - general_expenses_total_cents)
        )
        or (
          (source <> 'operational' or general_expenses_coverage_attested = false)
          and result_after_general_expenses_cents is null
        )
      )
    )
  )
);

create index idx_monthly_period_closings_company_source_period
  on public.monthly_period_closings (
    company_id, source, competence_year desc, competence_month desc, closing_sequence desc
  );

create trigger trg_monthly_period_closings_append_only
  before update or delete on public.monthly_period_closings
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.monthly_period_closings enable row level security;
alter table public.monthly_period_closings force row level security;

revoke all on table public.monthly_period_closings from public, anon, authenticated;
grant select on table public.monthly_period_closings to authenticated;

create policy monthly_period_closings_select_active_member
  on public.monthly_period_closings
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = monthly_period_closings.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- =============================================================================
-- 2. Helpers internos de fuso, competência passada e fingerprint auditável
-- =============================================================================

create or replace function internal.resolve_company_business_date(
  p_timezone text,
  p_reference_now timestamptz default pg_catalog.now()
)
returns table (
  resolved_timezone text,
  business_date date
)
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_tz text;
  v_now timestamptz;
  v_today date;
begin
  v_now := coalesce(p_reference_now, pg_catalog.now());
  v_tz := nullif(pg_catalog.btrim(coalesce(p_timezone, '')), '');
  if v_tz is null then
    v_tz := 'America/Sao_Paulo';
  end if;

  begin
    v_today := (v_now at time zone v_tz)::date;
  exception when others then
    v_tz := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_tz)::date;
  end;

  return query select v_tz, v_today;
end;
$$;

revoke all on function internal.resolve_company_business_date(text, timestamptz)
  from public, anon, authenticated;

create or replace function internal.is_competence_past_in_timezone(
  p_competence_year integer,
  p_competence_month integer,
  p_timezone text,
  p_reference_now timestamptz default pg_catalog.now()
)
returns boolean
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_resolved record;
  v_target_idx integer;
  v_current_idx integer;
begin
  if p_competence_year is null or p_competence_year not between 1970 and 2100 then
    raise exception 'competence_year must be between 1970 and 2100'
      using errcode = '22023';
  end if;
  if p_competence_month is null or p_competence_month not between 1 and 12 then
    raise exception 'competence_month must be between 1 and 12'
      using errcode = '22023';
  end if;

  select r.resolved_timezone, r.business_date
    into v_resolved
  from internal.resolve_company_business_date(p_timezone, p_reference_now) r;

  v_target_idx := p_competence_year * 12 + (p_competence_month - 1);
  v_current_idx := extract(year from v_resolved.business_date)::integer * 12
    + (extract(month from v_resolved.business_date)::integer - 1);

  return v_target_idx < v_current_idx;
end;
$$;

revoke all on function internal.is_competence_past_in_timezone(integer, integer, text, timestamptz)
  from public, anon, authenticated;

-- Calcula fotografia determinística e fingerprints SHA-256 de uma competência (empresa + fonte).
-- NOTA: O formato JSONB de `v_activity_payload` e `v_expenses_payload` é espelhado literalmente
-- nas RPCs SECURITY INVOKER `query_bi01_operational_dataset` e `query_bi01_legacy_dataset`.
create or replace function internal.compute_bi01_period_evidence(
  p_company_id uuid,
  p_source text,
  p_competence_year integer,
  p_competence_month integer
)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_start_date date;
  v_end_date date;
  v_activity_payload jsonb;
  v_expenses_payload jsonb;
  v_activity_fingerprint text;
  v_general_expenses_fingerprint text;
  v_evidence_fingerprint text;

  v_sale_unit_count integer := 0;
  v_known_cost_unit_count integer := 0;
  v_unknown_cost_unit_count integer := 0;
  v_sales_net_revenue_cents bigint := 0;
  v_sales_known_cost_cents bigint := 0;
  v_sales_known_profit_cents bigint := 0;

  v_adjustment_count integer := 0;
  v_incomplete_cost_adjustment_count integer := 0;
  v_adjustments_revenue_impact_cents bigint := 0;
  v_adjustments_reintegrated_cost_cents bigint := 0;
  v_adjustments_known_profit_impact_cents bigint := 0;

  v_charge_recovery_count integer := 0;
  v_charge_recoveries_total_cents bigint := 0;

  v_disposal_count integer := 0;
  v_known_cost_disposal_count integer := 0;
  v_unknown_cost_disposal_count integer := 0;
  v_disposal_known_loss_cents bigint := 0;

  v_legacy_sale_count integer := 0;
  v_legacy_known_revenue_cents bigint := 0;
  v_legacy_known_cost_cents bigint := 0;
  v_legacy_known_profit_cents bigint := 0;
  v_legacy_incomplete_count integer := 0;

  v_general_expenses_count integer := 0;
  v_general_expenses_total_cents bigint := 0;

  v_activity_fact_count integer := 0;
  v_incomplete_cost_fact_count integer := 0;
  v_known_managerial_result_cents bigint := 0;
  v_realized_profit_cents bigint := null;
  v_snapshot_summary jsonb;
begin
  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;
  if p_source not in ('operational', 'legacy') then
    raise exception 'source must be operational or legacy'
      using errcode = '22023';
  end if;
  if p_competence_year is null or p_competence_year not between 1970 and 2100 then
    raise exception 'competence_year must be between 1970 and 2100'
      using errcode = '22023';
  end if;
  if p_competence_month is null or p_competence_month not between 1 and 12 then
    raise exception 'competence_month must be between 1 and 12'
      using errcode = '22023';
  end if;

  v_start_date := pg_catalog.make_date(p_competence_year, p_competence_month, 1);
  v_end_date := (v_start_date + interval '1 month' - interval '1 day')::date;

  if p_source = 'operational' then
    -- 1. Vendas (sale_lines)
    select
      count(*)::integer,
      count(*) filter (where sl.cost_state = 'known' and sl.total_cost_cents is not null and sl.profit_cents is not null)::integer,
      count(*) filter (where sl.cost_state <> 'known' or sl.total_cost_cents is null or sl.profit_cents is null)::integer,
      coalesce(sum(sl.net_revenue_amount_cents), 0)::bigint,
      coalesce(sum(sl.total_cost_cents) filter (where sl.cost_state = 'known' and sl.total_cost_cents is not null and sl.profit_cents is not null), 0)::bigint,
      coalesce(sum(sl.profit_cents) filter (where sl.cost_state = 'known' and sl.total_cost_cents is not null and sl.profit_cents is not null), 0)::bigint
      into
        v_sale_unit_count,
        v_known_cost_unit_count,
        v_unknown_cost_unit_count,
        v_sales_net_revenue_cents,
        v_sales_known_cost_cents,
        v_sales_known_profit_cents
    from public.sale_lines sl
    where sl.company_id = p_company_id
      and sl.competence_year = p_competence_year
      and sl.competence_month = p_competence_month;

    -- 2. Ajustes NEG-04 (sale_adjustments)
    select
      count(*)::integer,
      count(*) filter (where sa.profit_impact_cents is null or sa.cost_completeness in ('partial', 'unknown'))::integer,
      coalesce(-sum(sa.revenue_adjustment_cents), 0)::bigint,
      coalesce(sum(sa.reintegrated_cost_cents) filter (where sa.reintegrated_cost_cents is not null), 0)::bigint,
      coalesce(sum(sa.profit_impact_cents) filter (where sa.profit_impact_cents is not null and sa.cost_completeness not in ('partial', 'unknown')), 0)::bigint
      into
        v_adjustment_count,
        v_incomplete_cost_adjustment_count,
        v_adjustments_revenue_impact_cents,
        v_adjustments_reintegrated_cost_cents,
        v_adjustments_known_profit_impact_cents
    from public.sale_adjustments sa
    where sa.company_id = p_company_id
      and sa.competence_year = p_competence_year
      and sa.competence_month = p_competence_month;

    -- 3. Recuperações documentadas de encargo (sale_charge_recoveries)
    select
      count(*)::integer,
      coalesce(sum(r.amount_cents), 0)::bigint
      into
        v_charge_recovery_count,
        v_charge_recoveries_total_cents
    from public.sale_charge_recoveries r
    where r.company_id = p_company_id
      and r.competence_year = p_competence_year
      and r.competence_month = p_competence_month;

    -- 4. Descartes gerenciais NEG-04 (inventory_item_disposals)
    select
      count(*)::integer,
      count(*) filter (where d.cost_state = 'known' and d.management_loss_cents is not null)::integer,
      count(*) filter (where d.cost_state <> 'known' or d.management_loss_cents is null)::integer,
      coalesce(sum(d.management_loss_cents) filter (where d.cost_state = 'known' and d.management_loss_cents is not null), 0)::bigint
      into
        v_disposal_count,
        v_known_cost_disposal_count,
        v_unknown_cost_disposal_count,
        v_disposal_known_loss_cents
    from public.inventory_item_disposals d
    where d.company_id = p_company_id
      and d.competence_year = p_competence_year
      and d.competence_month = p_competence_month;

    -- 5. Despesas gerais operacionais confirmadas e não canceladas (FIN-01 general_expense).
    -- Liquidações em caixa (`paid_amount_cents`, `financial_settlements`, `cash_entries`),
    -- principal da compra (`acquisition_supplier`), frete de compra (`acquisition_freight`),
    -- custo direto (`direct_item_cost`), sinais e encargos de venda ficam estritamente fora.
    select
      count(*)::integer,
      coalesce(sum(o.original_amount_cents), 0)::bigint
      into
        v_general_expenses_count,
        v_general_expenses_total_cents
    from public.financial_obligations o
    where o.company_id = p_company_id
      and o.obligation_origin = 'general_expense'
      and o.status <> 'cancelled'
      and o.competence_date between v_start_date and v_end_date;

    v_activity_payload := pg_catalog.jsonb_build_object(
      'sale_lines', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', sl.id,
              'sale_id', sl.sale_id,
              'item_id', sl.item_id,
              'item_cycle_number', sl.item_cycle_number,
              'delivery_date', pg_catalog.to_char(sl.delivery_date, 'YYYY-MM-DD'),
              'gross_amount_cents', sl.gross_amount_cents::text,
              'discount_amount_cents', sl.discount_amount_cents::text,
              'charged_amount_cents', sl.charged_amount_cents::text,
              'fee_amount_cents', sl.fee_amount_cents::text,
              'seller_freight_amount_cents', sl.seller_freight_amount_cents::text,
              'net_revenue_amount_cents', sl.net_revenue_amount_cents::text,
              'cost_state', sl.cost_state,
              'cost_origin', sl.cost_origin,
              'allocated_cost_cents', sl.allocated_cost_cents::text,
              'direct_cost_cents', sl.direct_cost_cents::text,
              'total_cost_cents', sl.total_cost_cents::text,
              'profit_cents', sl.profit_cents::text
            )
            order by sl.id asc
          )
          from public.sale_lines sl
          where sl.company_id = p_company_id
            and sl.competence_year = p_competence_year
            and sl.competence_month = p_competence_month
        ),
        '[]'::jsonb
      ),
      'adjustments', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', sa.id,
              'sale_id', sa.sale_id,
              'adjustment_kind', sa.adjustment_kind,
              'effective_date', pg_catalog.to_char(sa.effective_date, 'YYYY-MM-DD'),
              'revenue_adjustment_cents', sa.revenue_adjustment_cents::text,
              'cancelled_receivable_cents', sa.cancelled_receivable_cents::text,
              'cost_completeness', sa.cost_completeness,
              'reintegrated_cost_cents', sa.reintegrated_cost_cents::text,
              'profit_impact_cents', sa.profit_impact_cents::text,
              'lines', coalesce(
                (
                  select pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'sale_line_id', sal.sale_line_id,
                      'item_id', sal.item_id,
                      'physical_return', sal.physical_return,
                      'revenue_adjustment_cents', sal.revenue_adjustment_cents::text,
                      'reintegrated_cost_cents', sal.reintegrated_cost_cents::text,
                      'profit_impact_cents', sal.profit_impact_cents::text
                    )
                    order by sal.sale_line_id asc
                  )
                  from public.sale_adjustment_lines sal
                  where sal.company_id = p_company_id
                    and sal.adjustment_id = sa.id
                ),
                '[]'::jsonb
              )
            )
            order by sa.id asc
          )
          from public.sale_adjustments sa
          where sa.company_id = p_company_id
            and sa.competence_year = p_competence_year
            and sa.competence_month = p_competence_month
        ),
        '[]'::jsonb
      ),
      'charge_recoveries', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', r.id,
              'sale_id', r.sale_id,
              'charge_id', r.charge_id,
              'charge_kind', r.charge_kind,
              'effective_date', pg_catalog.to_char(r.effective_date, 'YYYY-MM-DD'),
              'amount_cents', r.amount_cents::text
            )
            order by r.id asc
          )
          from public.sale_charge_recoveries r
          where r.company_id = p_company_id
            and r.competence_year = p_competence_year
            and r.competence_month = p_competence_month
        ),
        '[]'::jsonb
      ),
      'disposals', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'event_id', d.event_id,
              'item_id', d.item_id,
              'cycle_number', d.cycle_number,
              'disposal_date', pg_catalog.to_char(d.disposal_date, 'YYYY-MM-DD'),
              'cost_state', d.cost_state,
              'management_loss_cents', d.management_loss_cents::text
            )
            order by d.event_id asc
          )
          from public.inventory_item_disposals d
          where d.company_id = p_company_id
            and d.competence_year = p_competence_year
            and d.competence_month = p_competence_month
        ),
        '[]'::jsonb
      )
    );

    -- Hash somente de competência e valor original de despesas gerais ativas (não canceladas):
    -- liquidações em caixa posteriores não invalidam o fechamento gerencial da competência.
    v_expenses_payload := pg_catalog.jsonb_build_object(
      'general_expenses', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', o.id,
              'competence_date', pg_catalog.to_char(o.competence_date, 'YYYY-MM-DD'),
              'original_amount_cents', o.original_amount_cents::text
            )
            order by o.id asc
          )
          from public.financial_obligations o
          where o.company_id = p_company_id
            and o.obligation_origin = 'general_expense'
            and o.status <> 'cancelled'
            and o.competence_date between v_start_date and v_end_date
        ),
        '[]'::jsonb
      )
    );

    v_activity_fact_count := v_sale_unit_count + v_adjustment_count + v_charge_recovery_count + v_disposal_count;
    v_incomplete_cost_fact_count := v_unknown_cost_unit_count + v_incomplete_cost_adjustment_count + v_unknown_cost_disposal_count;
    v_known_managerial_result_cents :=
      v_sales_known_profit_cents
      + v_adjustments_known_profit_impact_cents
      + v_charge_recoveries_total_cents
      - v_disposal_known_loss_cents;

    if v_activity_fact_count = 0 then
      v_realized_profit_cents := 0;
    elsif v_incomplete_cost_fact_count = 0 then
      v_realized_profit_cents := v_known_managerial_result_cents;
    else
      v_realized_profit_cents := null;
    end if;

    v_snapshot_summary := pg_catalog.jsonb_build_object(
      'sale_unit_count', v_sale_unit_count,
      'known_cost_unit_count', v_known_cost_unit_count,
      'unknown_cost_unit_count', v_unknown_cost_unit_count,
      'adjustment_count', v_adjustment_count,
      'incomplete_cost_adjustment_count', v_incomplete_cost_adjustment_count,
      'charge_recovery_count', v_charge_recovery_count,
      'disposal_count', v_disposal_count,
      'known_cost_disposal_count', v_known_cost_disposal_count,
      'unknown_cost_disposal_count', v_unknown_cost_disposal_count,
      'net_revenue_cents', (v_sales_net_revenue_cents + v_adjustments_revenue_impact_cents)::text,
      'recognized_known_cost_cents', (v_sales_known_cost_cents - v_adjustments_reintegrated_cost_cents + v_disposal_known_loss_cents)::text,
      'known_managerial_result_cents', v_known_managerial_result_cents::text,
      'realized_profit_cents', v_realized_profit_cents::text,
      'general_expenses_count', v_general_expenses_count,
      'general_expenses_total_cents', v_general_expenses_total_cents::text
    );
  else
    -- Fonte legada (MIG-02)
    with leg_eval as (
      select
        ls.id,
        case
          when ls.total_revenue_cents is null then null
          when ls.total_revenue_cents = 0 and not ls.unit_sale_price_zero_confirmed then null
          else ls.total_revenue_cents
        end as eff_rev,
        case
          when ls.total_cost_cents is null then null
          when ls.total_cost_cents = 0 and not ls.unit_cost_zero_confirmed then null
          else ls.total_cost_cents
        end as eff_cost
      from public.legacy_sales_records ls
      where ls.company_id = p_company_id
        and ls.competence_year = p_competence_year
        and ls.competence_month = p_competence_month
    )
    select
      count(*)::integer,
      count(*) filter (where eff_rev is null or eff_cost is null)::integer,
      coalesce(sum(eff_rev) filter (where eff_rev is not null), 0)::bigint,
      coalesce(sum(eff_cost) filter (where eff_cost is not null), 0)::bigint,
      coalesce(sum(eff_rev - eff_cost) filter (where eff_rev is not null and eff_cost is not null), 0)::bigint
      into
        v_legacy_sale_count,
        v_legacy_incomplete_count,
        v_legacy_known_revenue_cents,
        v_legacy_known_cost_cents,
        v_legacy_known_profit_cents
    from leg_eval;

    select
      count(*)::integer,
      coalesce(sum(le.resolved_amount_cents), 0)::bigint
      into
        v_general_expenses_count,
        v_general_expenses_total_cents
    from public.legacy_period_expenses le
    where le.company_id = p_company_id
      and le.competence_year = p_competence_year
      and le.competence_month = p_competence_month;

    v_activity_payload := pg_catalog.jsonb_build_object(
      'legacy_sales', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', ls.id,
              'canonical_origin_key', ls.canonical_origin_key,
              'date_precision', ls.date_precision,
              'business_date', case when ls.business_date is null then null else pg_catalog.to_char(ls.business_date, 'YYYY-MM-DD') end,
              'quantity', ls.quantity,
              'unit_cost_cents', ls.unit_cost_cents::text,
              'unit_sale_price_cents', ls.unit_sale_price_cents::text,
              'total_cost_cents', ls.total_cost_cents::text,
              'total_revenue_cents', ls.total_revenue_cents::text,
              'unit_cost_zero_confirmed', ls.unit_cost_zero_confirmed,
              'unit_sale_price_zero_confirmed', ls.unit_sale_price_zero_confirmed
            )
            order by ls.id asc
          )
          from public.legacy_sales_records ls
          where ls.company_id = p_company_id
            and ls.competence_year = p_competence_year
            and ls.competence_month = p_competence_month
        ),
        '[]'::jsonb
      )
    );

    v_expenses_payload := pg_catalog.jsonb_build_object(
      'legacy_expenses', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', le.id,
              'canonical_origin_key', le.canonical_origin_key,
              'date_precision', le.date_precision,
              'business_date', case when le.business_date is null then null else pg_catalog.to_char(le.business_date, 'YYYY-MM-DD') end,
              'resolved_amount_cents', le.resolved_amount_cents::text,
              'zero_confirmed', le.zero_confirmed,
              'cash_impact_status', le.cash_impact_status
            )
            order by le.id asc
          )
          from public.legacy_period_expenses le
          where le.company_id = p_company_id
            and le.competence_year = p_competence_year
            and le.competence_month = p_competence_month
        ),
        '[]'::jsonb
      )
    );

    v_activity_fact_count := v_legacy_sale_count;
    v_incomplete_cost_fact_count := v_legacy_incomplete_count;
    v_known_managerial_result_cents := v_legacy_known_profit_cents;

    if v_activity_fact_count = 0 then
      v_realized_profit_cents := 0;
    elsif v_incomplete_cost_fact_count = 0 then
      v_realized_profit_cents := v_known_managerial_result_cents;
    else
      v_realized_profit_cents := null;
    end if;

    v_snapshot_summary := pg_catalog.jsonb_build_object(
      'legacy_sale_record_count', v_legacy_sale_count,
      'incomplete_record_count', v_legacy_incomplete_count,
      'known_revenue_cents', v_legacy_known_revenue_cents::text,
      'known_cost_cents', v_legacy_known_cost_cents::text,
      'known_managerial_result_cents', v_known_managerial_result_cents::text,
      'realized_profit_cents', v_realized_profit_cents::text,
      'legacy_expenses_count', v_general_expenses_count,
      'legacy_expenses_total_cents', v_general_expenses_total_cents::text
    );
  end if;

  v_activity_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_activity_payload::text, 'UTF8')),
    'hex'
  );
  v_general_expenses_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_expenses_payload::text, 'UTF8')),
    'hex'
  );
  v_evidence_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'policy_tag', 'bi01_closing_v1',
          'source', p_source,
          'competence_year', p_competence_year,
          'competence_month', p_competence_month,
          'activity_fingerprint', v_activity_fingerprint,
          'general_expenses_fingerprint', v_general_expenses_fingerprint
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );

  return pg_catalog.jsonb_build_object(
    'source', p_source,
    'competence_year', p_competence_year,
    'competence_month', p_competence_month,
    'activity_fingerprint', v_activity_fingerprint,
    'general_expenses_fingerprint', v_general_expenses_fingerprint,
    'evidence_fingerprint', v_evidence_fingerprint,
    'activity_fact_count', v_activity_fact_count,
    'empty_activity_set_verified', (v_activity_fact_count = 0),
    'incomplete_cost_fact_count', v_incomplete_cost_fact_count,
    'known_managerial_result_cents', v_known_managerial_result_cents::text,
    'realized_profit_cents', v_realized_profit_cents::text,
    'general_expenses_count', v_general_expenses_count,
    'general_expenses_total_cents', v_general_expenses_total_cents::text,
    'snapshot_summary', v_snapshot_summary
  );
end;
$$;

revoke all on function internal.compute_bi01_period_evidence(uuid, text, integer, integer)
  from public, anon, authenticated;

create or replace function internal.resolve_bi01_period_closing_state(
  p_company_id uuid,
  p_source text,
  p_competence_year integer,
  p_competence_month integer,
  p_live_evidence jsonb default null
)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_latest record;
  v_history_count integer := 0;
  v_live jsonb;
  v_activity_changed boolean;
  v_expenses_changed boolean;
  v_is_valid boolean;
  v_invalidation_reasons jsonb := '[]'::jsonb;
begin
  select count(*)::integer
    into v_history_count
  from public.monthly_period_closings mpc
  where mpc.company_id = p_company_id
    and mpc.source = p_source
    and mpc.competence_year = p_competence_year
    and mpc.competence_month = p_competence_month;

  if v_history_count = 0 then
    return null;
  end if;

  select mpc.*
    into v_latest
  from public.monthly_period_closings mpc
  where mpc.company_id = p_company_id
    and mpc.source = p_source
    and mpc.competence_year = p_competence_year
    and mpc.competence_month = p_competence_month
  order by mpc.closing_sequence desc
  limit 1;

  v_live := coalesce(
    p_live_evidence,
    internal.compute_bi01_period_evidence(p_company_id, p_source, p_competence_year, p_competence_month)
  );

  v_activity_changed := (v_latest.activity_fingerprint <> (v_live ->> 'activity_fingerprint'));
  v_expenses_changed := (v_latest.general_expenses_fingerprint <> (v_live ->> 'general_expenses_fingerprint'));
  v_is_valid := (v_latest.evidence_fingerprint = (v_live ->> 'evidence_fingerprint'))
    and not v_activity_changed
    and not v_expenses_changed;

  if v_activity_changed then
    v_invalidation_reasons := v_invalidation_reasons || pg_catalog.jsonb_build_array('activity_changed');
  end if;
  if v_expenses_changed then
    v_invalidation_reasons := v_invalidation_reasons || pg_catalog.jsonb_build_array('general_expenses_changed');
  end if;
  if not v_is_valid and pg_catalog.jsonb_array_length(v_invalidation_reasons) = 0 then
    v_invalidation_reasons := pg_catalog.jsonb_build_array('activity_changed');
  end if;

  return pg_catalog.jsonb_build_object(
    'closing_id', v_latest.id,
    'closing_sequence', v_latest.closing_sequence,
    'closing_history_count', v_history_count,
    'competence_year', v_latest.competence_year,
    'competence_month', v_latest.competence_month,
    'source', v_latest.source,
    'validation_status', case when v_is_valid then 'valid' else 'invalidated_by_retroactive_change' end,
    'invalidation_reasons', v_invalidation_reasons,
    'closing_status', case when v_is_valid then 'closed' else 'unconfirmed' end,
    'declared_coverage', case when v_is_valid then 'complete' else 'missing' end,
    'closed_at', case when v_is_valid then pg_catalog.to_char(v_latest.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') else null end,
    'last_closed_at', pg_catalog.to_char(v_latest.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'closed_by', v_latest.closed_by,
    'zero_activity_verified', case when v_is_valid then v_latest.zero_activity_verified else false end,
    'recorded_zero_activity_verified', v_latest.zero_activity_verified,
    'empty_activity_set_verified', v_latest.empty_activity_set_verified,
    'general_expenses_coverage_attested', case when v_is_valid then v_latest.general_expenses_coverage_attested else false end,
    'recorded_general_expenses_coverage_attested', v_latest.general_expenses_coverage_attested,
    'general_expenses_policy_version', v_latest.general_expenses_policy_version,
    'activity_fingerprint', v_latest.activity_fingerprint,
    'current_activity_fingerprint', v_live ->> 'activity_fingerprint',
    'general_expenses_fingerprint', v_latest.general_expenses_fingerprint,
    'current_general_expenses_fingerprint', v_live ->> 'general_expenses_fingerprint',
    'evidence_fingerprint', v_latest.evidence_fingerprint,
    'current_evidence_fingerprint', v_live ->> 'evidence_fingerprint',
    'company_timezone', v_latest.company_timezone,
    'business_date_at_closing', pg_catalog.to_char(v_latest.business_date_at_closing, 'YYYY-MM-DD'),
    'recorded_realized_profit_cents', v_latest.realized_profit_cents::text,
    'recorded_general_expenses_total_cents', v_latest.general_expenses_total_cents::text,
    'recorded_result_after_general_expenses_cents', v_latest.result_after_general_expenses_cents::text,
    'note', v_latest.note
  );
end;
$$;

revoke all on function internal.resolve_bi01_period_closing_state(uuid, text, integer, integer, jsonb)
  from public, anon, authenticated;

-- =============================================================================
-- 3. RPC de conferência somente leitura: public.review_bi01_period_closing
-- =============================================================================

create or replace function public.review_bi01_period_closing(
  p_company_id uuid,
  p_source text,
  p_competence_year integer,
  p_competence_month integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_raw_timezone text;
  v_tz_res record;
  v_now timestamptz;
  v_is_past_month boolean;
  v_evidence jsonb;
  v_latest jsonb;
  v_history_count integer := 0;
  v_blocking_reasons jsonb := '[]'::jsonb;
  v_can_close boolean := false;
  v_activity_fact_count integer;
  v_incomplete_cost_count integer;
  v_realized_profit_cents bigint;
  v_general_expenses_total_cents bigint;
  v_projected_after_expenses bigint;
  v_current_key text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if p_source is null or p_source not in ('operational', 'legacy') then
    raise exception 'source must be operational or legacy'
      using errcode = '22023';
  end if;

  if p_competence_year is null or p_competence_year not between 1970 and 2100 then
    raise exception 'competence_year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  if p_competence_month is null or p_competence_month not between 1 and 12 then
    raise exception 'competence_month must be between 1 and 12'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.role = 'owner'
      and m.status = 'active'
  ) then
    raise exception 'active owner membership required to review period closing'
      using errcode = '42501';
  end if;

  select c.timezone
    into v_raw_timezone
  from public.companies c
  where c.id = p_company_id;

  if not found then
    raise exception 'company % not found', p_company_id
      using errcode = '23503';
  end if;

  v_now := pg_catalog.now();
  select r.resolved_timezone, r.business_date
    into v_tz_res
  from internal.resolve_company_business_date(v_raw_timezone, v_now) r;

  v_is_past_month := internal.is_competence_past_in_timezone(
    p_competence_year,
    p_competence_month,
    v_tz_res.resolved_timezone,
    v_now
  );
  v_current_key := pg_catalog.to_char(v_tz_res.business_date, 'YYYY-MM');

  v_evidence := internal.compute_bi01_period_evidence(
    p_company_id,
    p_source,
    p_competence_year,
    p_competence_month
  );
  v_latest := internal.resolve_bi01_period_closing_state(
    p_company_id,
    p_source,
    p_competence_year,
    p_competence_month,
    v_evidence
  );

  if v_latest is not null then
    v_history_count := (v_latest ->> 'closing_history_count')::integer;
  end if;

  v_activity_fact_count := (v_evidence ->> 'activity_fact_count')::integer;
  v_incomplete_cost_count := (v_evidence ->> 'incomplete_cost_fact_count')::integer;
  v_realized_profit_cents := (v_evidence ->> 'realized_profit_cents')::bigint;
  v_general_expenses_total_cents := (v_evidence ->> 'general_expenses_total_cents')::bigint;

  if p_source = 'operational' and v_incomplete_cost_count = 0 and v_realized_profit_cents is not null then
    v_projected_after_expenses := v_realized_profit_cents - v_general_expenses_total_cents;
  else
    v_projected_after_expenses := null;
  end if;

  if not v_is_past_month then
    v_blocking_reasons := v_blocking_reasons || pg_catalog.jsonb_build_array('current_or_future_month_not_closable');
  end if;

  if v_latest is not null
    and (v_latest ->> 'validation_status') = 'valid'
    and not (
      p_source = 'operational'
      and coalesce((v_latest ->> 'recorded_general_expenses_coverage_attested')::boolean, false) = false
    )
  then
    v_blocking_reasons := v_blocking_reasons || pg_catalog.jsonb_build_array('already_closed_with_current_evidence');
  end if;

  v_can_close := (pg_catalog.jsonb_array_length(v_blocking_reasons) = 0);

  return pg_catalog.jsonb_build_object(
    'contract_version', 'bi-01-closing.v1',
    'company_id', p_company_id,
    'source', p_source,
    'competence_year', p_competence_year,
    'competence_month', p_competence_month,
    'competence_key', p_competence_year::text || '-' || pg_catalog.lpad(p_competence_month::text, 2, '0'),
    'timezone', v_tz_res.resolved_timezone,
    'business_date', pg_catalog.to_char(v_tz_res.business_date, 'YYYY-MM-DD'),
    'current_competence_key', v_current_key,
    'is_past_month', v_is_past_month,
    'can_close', v_can_close,
    'blocking_reasons', v_blocking_reasons,
    'requires_zero_activity_attestation', (v_activity_fact_count = 0),
    'empty_activity_set_verified', (v_activity_fact_count = 0),
    'has_incomplete_cost', (v_incomplete_cost_count > 0),
    'can_attest_general_expenses_coverage', (p_source = 'operational'),
    'would_be_record_eligible_after_close', (v_is_past_month and v_incomplete_cost_count = 0),
    'would_compute_result_after_general_expenses_if_attested', (
      p_source = 'operational' and v_is_past_month and v_incomplete_cost_count = 0
    ),
    'evidence', v_evidence || pg_catalog.jsonb_build_object(
      'projected_result_after_general_expenses_cents', v_projected_after_expenses::text
    ),
    'latest_closing', v_latest,
    'closing_history_count', v_history_count
  );
end;
$$;

revoke all on function public.review_bi01_period_closing(uuid, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.review_bi01_period_closing(uuid, text, integer, integer)
  to authenticated;

-- =============================================================================
-- 4. RPC de histórico auditável: public.list_bi01_period_closings
-- =============================================================================

create or replace function public.list_bi01_period_closings(
  p_company_id uuid,
  p_source text default null,
  p_start_month text default null,
  p_end_month text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_start_idx integer := null;
  v_end_idx integer := null;
  v_start_year integer;
  v_start_month integer;
  v_end_year integer;
  v_end_month integer;
  v_items jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to list period closings'
      using errcode = '42501';
  end if;

  if p_source is not null and p_source not in ('operational', 'legacy') then
    raise exception 'source filter must be operational or legacy'
      using errcode = '22023';
  end if;

  if p_start_month is not null then
    if pg_catalog.btrim(p_start_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      raise exception 'start_month must follow YYYY-MM format'
        using errcode = '22023';
    end if;
    v_start_year := pg_catalog.substr(pg_catalog.btrim(p_start_month), 1, 4)::integer;
    v_start_month := pg_catalog.substr(pg_catalog.btrim(p_start_month), 6, 2)::integer;
    if v_start_year not between 1970 and 2100 then
      raise exception 'competence year must be between 1970 and 2100'
        using errcode = '22023';
    end if;
    v_start_idx := v_start_year * 12 + (v_start_month - 1);
  end if;

  if p_end_month is not null then
    if pg_catalog.btrim(p_end_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      raise exception 'end_month must follow YYYY-MM format'
        using errcode = '22023';
    end if;
    v_end_year := pg_catalog.substr(pg_catalog.btrim(p_end_month), 1, 4)::integer;
    v_end_month := pg_catalog.substr(pg_catalog.btrim(p_end_month), 6, 2)::integer;
    if v_end_year not between 1970 and 2100 then
      raise exception 'competence year must be between 1970 and 2100'
        using errcode = '22023';
    end if;
    v_end_idx := v_end_year * 12 + (v_end_month - 1);
  end if;

  if v_start_idx is not null and v_end_idx is not null then
    if v_start_idx > v_end_idx then
      raise exception 'start_month cannot exceed end_month'
        using errcode = '22023';
    end if;
    if (v_end_idx - v_start_idx + 1) > 120 then
      raise exception 'month span cannot exceed 120 months'
        using errcode = '22023';
    end if;
  end if;

  with filtered as (
    select
      mpc.*,
      max(mpc.closing_sequence) over (
        partition by mpc.company_id, mpc.source, mpc.competence_year, mpc.competence_month
      ) as max_sequence
    from public.monthly_period_closings mpc
    where mpc.company_id = p_company_id
      and (p_source is null or mpc.source = p_source)
      and (v_start_idx is null or (mpc.competence_year * 12 + (mpc.competence_month - 1)) >= v_start_idx)
      and (v_end_idx is null or (mpc.competence_year * 12 + (mpc.competence_month - 1)) <= v_end_idx)
  ),
  latest_revalidated as (
    select
      f.id,
      internal.resolve_bi01_period_closing_state(
        f.company_id,
        f.source,
        f.competence_year,
        f.competence_month,
        null
      ) as live_state
    from filtered f
    where f.closing_sequence = f.max_sequence
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'closing_id', f.id,
        'company_id', f.company_id,
        'source', f.source,
        'competence_year', f.competence_year,
        'competence_month', f.competence_month,
        'competence_key', f.competence_year::text || '-' || pg_catalog.lpad(f.competence_month::text, 2, '0'),
        'closing_sequence', f.closing_sequence,
        'is_latest_for_period', (f.closing_sequence = f.max_sequence),
        'validation_status', case
          when f.closing_sequence < f.max_sequence then 'superseded'
          else lr.live_state ->> 'validation_status'
        end,
        'invalidation_reasons', case
          when f.closing_sequence < f.max_sequence then '[]'::jsonb
          else coalesce(lr.live_state -> 'invalidation_reasons', '[]'::jsonb)
        end,
        'zero_activity_verified', f.zero_activity_verified,
        'empty_activity_set_verified', f.empty_activity_set_verified,
        'general_expenses_coverage_attested', f.general_expenses_coverage_attested,
        'general_expenses_policy_version', f.general_expenses_policy_version,
        'company_timezone', f.company_timezone,
        'business_date_at_closing', pg_catalog.to_char(f.business_date_at_closing, 'YYYY-MM-DD'),
        'activity_fingerprint', f.activity_fingerprint,
        'general_expenses_fingerprint', f.general_expenses_fingerprint,
        'evidence_fingerprint', f.evidence_fingerprint,
        'current_evidence_fingerprint', case
          when f.closing_sequence = f.max_sequence then lr.live_state ->> 'current_evidence_fingerprint'
          else null
        end,
        'activity_fact_count', f.activity_fact_count,
        'incomplete_cost_fact_count', f.incomplete_cost_fact_count,
        'realized_profit_cents', f.realized_profit_cents::text,
        'general_expenses_count', f.general_expenses_count,
        'general_expenses_total_cents', f.general_expenses_total_cents::text,
        'result_after_general_expenses_cents', f.result_after_general_expenses_cents::text,
        'snapshot_summary', f.snapshot_summary,
        'note', f.note,
        'closed_by', f.closed_by,
        'closed_at', pg_catalog.to_char(f.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
      order by f.competence_year desc, f.competence_month desc, f.source asc, f.closing_sequence desc
    ),
    '[]'::jsonb
  )
    into v_items
  from filtered f
  left join latest_revalidated lr on lr.id = f.id;

  return pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'closings', v_items
  );
end;
$$;

revoke all on function public.list_bi01_period_closings(uuid, text, text, text)
  from public, anon, authenticated;

grant execute on function public.list_bi01_period_closings(uuid, text, text, text)
  to authenticated;

-- =============================================================================
-- 5. RPC de escrita idempotente e concorrente: public.confirm_bi01_period_closing
-- =============================================================================

create or replace function public.confirm_bi01_period_closing(
  p_company_id uuid,
  p_idempotency_key text,
  p_source text,
  p_competence_year integer,
  p_competence_month integer,
  p_expected_evidence_fingerprint text,
  p_zero_activity_verified boolean default false,
  p_general_expenses_coverage_attested boolean default false,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_source text;
  v_expected_fp text;
  v_zero_verified boolean;
  v_gen_exp_attested boolean;
  v_note text;
  v_request_payload jsonb;
  v_begin record;
  v_raw_timezone text;
  v_tz_res record;
  v_now timestamptz;
  v_live_evidence jsonb;
  v_live_fingerprint text;
  v_activity_fingerprint text;
  v_general_expenses_fingerprint text;
  v_activity_fact_count integer;
  v_incomplete_cost_count integer;
  v_realized_profit_cents bigint;
  v_general_expenses_count integer;
  v_general_expenses_total_cents bigint;
  v_result_after_general_expenses_cents bigint;
  v_policy_version text;
  v_latest record;
  v_next_sequence integer;
  v_closing_id uuid;
  v_closed_at timestamptz;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  v_source := pg_catalog.btrim(coalesce(p_source, ''));
  if v_source not in ('operational', 'legacy') then
    raise exception 'source must be operational or legacy'
      using errcode = '22023';
  end if;

  if p_competence_year is null or p_competence_year not between 1970 and 2100 then
    raise exception 'competence_year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  if p_competence_month is null or p_competence_month not between 1 and 12 then
    raise exception 'competence_month must be between 1 and 12'
      using errcode = '22023';
  end if;

  v_expected_fp := pg_catalog.lower(pg_catalog.btrim(coalesce(p_expected_evidence_fingerprint, '')));
  if v_expected_fp !~ '^[0-9a-f]{64}$' then
    raise exception 'expected_evidence_fingerprint must be a 64-character lowercase SHA-256 hex digest'
      using errcode = '22023';
  end if;

  v_zero_verified := coalesce(p_zero_activity_verified, false);
  v_gen_exp_attested := coalesce(p_general_expenses_coverage_attested, false);

  v_note := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  if v_note is not null and pg_catalog.char_length(v_note) > 1000 then
    raise exception 'closing note cannot exceed 1000 characters'
      using errcode = '22023';
  end if;

  -- No legado, dedução de despesas gerais permanece desabilitada até MIG-03 e D-11/D-18.
  if v_source = 'legacy' and v_gen_exp_attested = true then
    raise exception 'legacy_expense_deduction_not_allowed: general expenses coverage attestation is disabled for legacy source pending MIG-03 and D-11/D-18'
      using errcode = '22023';
  end if;

  -- Somente owner ativo da empresa pode fechar competência.
  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.role = 'owner'
      and m.status = 'active'
  ) then
    raise exception 'active owner membership required to close accounting period'
      using errcode = '42501';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'source', v_source,
    'competence_year', p_competence_year,
    'competence_month', p_competence_month,
    'expected_evidence_fingerprint', v_expected_fp,
    'zero_activity_verified', v_zero_verified,
    'general_expenses_coverage_attested', v_gen_exp_attested,
    'note', v_note
  );

  -- 1. Idempotência e serialização por chave (rejeita P0409 em divergência e P0410 em tombstone).
  select b.status, b.execution_id, b.request_hash, b.response_payload
    into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'confirm_bi01_period_closing',
    p_idempotency_key,
    v_request_payload,
    v_actor_user_id,
    'user'
  ) b;

  if v_begin.status = 'replayed' then
    return v_begin.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- 2. Lock determinístico por (empresa, fonte, competência) para evitar corrida entre fechamentos.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text
        || ':bi01_period_closing:'
        || v_source
        || ':'
        || p_competence_year::text
        || '-'
        || pg_catalog.lpad(p_competence_month::text, 2, '0'),
      0
    )
  );

  select c.timezone
    into v_raw_timezone
  from public.companies c
  where c.id = p_company_id
  for key share;

  if not found then
    raise exception 'company % not found', p_company_id
      using errcode = '23503';
  end if;

  v_now := pg_catalog.now();
  select r.resolved_timezone, r.business_date
    into v_tz_res
  from internal.resolve_company_business_date(v_raw_timezone, v_now) r;

  -- 3. Nunca fecha mês em curso nem futuro no fuso da empresa.
  if not internal.is_competence_past_in_timezone(
    p_competence_year,
    p_competence_month,
    v_tz_res.resolved_timezone,
    v_now
  ) then
    raise exception 'current_or_future_month_cannot_be_closed: competence %-% cannot be closed on business_date % (%)',
      p_competence_year,
      pg_catalog.lpad(p_competence_month::text, 2, '0'),
      v_tz_res.business_date,
      v_tz_res.resolved_timezone
      using errcode = '22023';
  end if;

  -- 4. Recalcula evidência ao vivo e compara com o fingerprint conferido pelo owner.
  v_live_evidence := internal.compute_bi01_period_evidence(
    p_company_id,
    v_source,
    p_competence_year,
    p_competence_month
  );
  v_live_fingerprint := v_live_evidence ->> 'evidence_fingerprint';
  v_activity_fingerprint := v_live_evidence ->> 'activity_fingerprint';
  v_general_expenses_fingerprint := v_live_evidence ->> 'general_expenses_fingerprint';

  if v_live_fingerprint <> v_expected_fp then
    raise exception 'closing_evidence_stale: period data changed since conference; review again before closing'
      using errcode = 'P0409';
  end if;

  -- 5. Zero de atividade exige atestação expressa E evidência do conjunto efetivamente vazio.
  v_activity_fact_count := (v_live_evidence ->> 'activity_fact_count')::integer;
  if v_activity_fact_count = 0 and not v_zero_verified then
    raise exception 'zero_activity_attestation_required: empty period requires explicit zero_activity_verified=true attestation'
      using errcode = '22023';
  end if;
  if v_activity_fact_count > 0 and v_zero_verified then
    raise exception 'activity_exists_cannot_attest_zero: period has % recorded fact(s) and cannot be closed as verified zero activity',
      v_activity_fact_count
      using errcode = '22023';
  end if;

  -- 6. Preserva histórico append-only e bloqueia fechamento duplicado sem alteração nem upgrade.
  select mpc.*
    into v_latest
  from public.monthly_period_closings mpc
  where mpc.company_id = p_company_id
    and mpc.source = v_source
    and mpc.competence_year = p_competence_year
    and mpc.competence_month = p_competence_month
  order by mpc.closing_sequence desc
  limit 1;

  if found then
    v_next_sequence := v_latest.closing_sequence + 1;
    if v_latest.evidence_fingerprint = v_live_fingerprint then
      if not (
        v_source = 'operational'
        and v_latest.general_expenses_coverage_attested = false
        and v_gen_exp_attested = true
      ) then
        raise exception 'period_already_closed_with_current_evidence: competence %-% (%) is already validly closed for the current evidence fingerprint',
          p_competence_year,
          pg_catalog.lpad(p_competence_month::text, 2, '0'),
          v_source
          using errcode = 'P0409';
      end if;
    end if;
  else
    v_next_sequence := 1;
  end if;

  v_incomplete_cost_count := (v_live_evidence ->> 'incomplete_cost_fact_count')::integer;
  v_realized_profit_cents := (v_live_evidence ->> 'realized_profit_cents')::bigint;
  v_general_expenses_count := (v_live_evidence ->> 'general_expenses_count')::integer;
  v_general_expenses_total_cents := (v_live_evidence ->> 'general_expenses_total_cents')::bigint;

  if v_source = 'legacy' then
    v_policy_version := 'legacy_disabled_pending_mig03_d11_d18';
    v_result_after_general_expenses_cents := null;
  elsif v_gen_exp_attested then
    v_policy_version := 'operational_v1_attested_once_per_competence';
    if v_incomplete_cost_count = 0 and v_realized_profit_cents is not null then
      v_result_after_general_expenses_cents := v_realized_profit_cents - v_general_expenses_total_cents;
    else
      v_result_after_general_expenses_cents := null;
    end if;
  else
    v_policy_version := 'operational_v1_unattested_reference_only';
    v_result_after_general_expenses_cents := null;
  end if;

  insert into public.monthly_period_closings (
    company_id,
    source,
    competence_year,
    competence_month,
    closing_sequence,
    command_execution_id,
    idempotency_key,
    contract_version,
    closing_status,
    declared_coverage,
    zero_activity_verified,
    empty_activity_set_verified,
    general_expenses_coverage_attested,
    general_expenses_policy_version,
    company_timezone,
    business_date_at_closing,
    activity_fingerprint,
    general_expenses_fingerprint,
    evidence_fingerprint,
    activity_fact_count,
    incomplete_cost_fact_count,
    realized_profit_cents,
    general_expenses_count,
    general_expenses_total_cents,
    result_after_general_expenses_cents,
    snapshot_summary,
    note,
    closed_by
  )
  values (
    p_company_id,
    v_source,
    p_competence_year,
    p_competence_month,
    v_next_sequence,
    v_begin.execution_id,
    pg_catalog.btrim(p_idempotency_key),
    'bi-01-closing.v1',
    'closed',
    'complete',
    v_zero_verified,
    (v_activity_fact_count = 0),
    v_gen_exp_attested,
    v_policy_version,
    v_tz_res.resolved_timezone,
    v_tz_res.business_date,
    v_activity_fingerprint,
    v_general_expenses_fingerprint,
    v_live_fingerprint,
    v_activity_fact_count,
    v_incomplete_cost_count,
    v_realized_profit_cents,
    v_general_expenses_count,
    v_general_expenses_total_cents,
    v_result_after_general_expenses_cents,
    v_live_evidence -> 'snapshot_summary',
    v_note,
    v_actor_user_id
  )
  returning id, closed_at
    into v_closing_id, v_closed_at;

  v_response := pg_catalog.jsonb_build_object(
    'replayed', false,
    'execution_id', v_begin.execution_id,
    'closing_id', v_closing_id,
    'company_id', p_company_id,
    'source', v_source,
    'competence_year', p_competence_year,
    'competence_month', p_competence_month,
    'competence_key', p_competence_year::text || '-' || pg_catalog.lpad(p_competence_month::text, 2, '0'),
    'closing_sequence', v_next_sequence,
    'closed_at', pg_catalog.to_char(v_closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'closed_by', v_actor_user_id,
    'zero_activity_verified', v_zero_verified,
    'empty_activity_set_verified', (v_activity_fact_count = 0),
    'general_expenses_coverage_attested', v_gen_exp_attested,
    'general_expenses_policy_version', v_policy_version,
    'company_timezone', v_tz_res.resolved_timezone,
    'business_date_at_closing', pg_catalog.to_char(v_tz_res.business_date, 'YYYY-MM-DD'),
    'activity_fingerprint', v_activity_fingerprint,
    'general_expenses_fingerprint', v_general_expenses_fingerprint,
    'evidence_fingerprint', v_live_fingerprint,
    'activity_fact_count', v_activity_fact_count,
    'incomplete_cost_fact_count', v_incomplete_cost_count,
    'realized_profit_cents', v_realized_profit_cents::text,
    'general_expenses_count', v_general_expenses_count,
    'general_expenses_total_cents', v_general_expenses_total_cents::text,
    'result_after_general_expenses_cents', v_result_after_general_expenses_cents::text,
    'snapshot_summary', v_live_evidence -> 'snapshot_summary',
    'note', v_note
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'confirm_bi01_period_closing',
    p_idempotency_key,
    v_request_payload,
    v_begin.request_hash,
    v_response,
    v_actor_user_id,
    'user'
  );

  return v_response;
end;
$$;

revoke all on function public.confirm_bi01_period_closing(
  uuid, text, text, integer, integer, text, boolean, boolean, text
) from public, anon, authenticated;

grant execute on function public.confirm_bi01_period_closing(
  uuid, text, text, integer, integer, text, boolean, boolean, text
) to authenticated;

-- =============================================================================
-- 6. Integração das evidências persistidas e revalidadas nos leitores SECURITY INVOKER
--    (preserva SECURITY INVOKER, RLS, assinatura e nunca emite cobertura completa artificial)
-- =============================================================================

create or replace function public.query_bi01_operational_dataset(
  p_company_id uuid,
  p_start_month text,
  p_end_month text,
  p_include_cash_series boolean default true,
  p_acquisition_id uuid default null,
  p_category text default null,
  p_condition text default null,
  p_sales_channel text default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_start_year integer;
  v_start_month integer;
  v_end_year integer;
  v_end_month integer;
  v_start_idx integer;
  v_end_idx integer;
  v_start_date date;
  v_end_date date;
  v_include_cash boolean;
  v_category_trimmed text;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for analytics query'
      using errcode = '42501';
  end if;

  if p_start_month is null or pg_catalog.btrim(p_start_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'start_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  if p_end_month is null or pg_catalog.btrim(p_end_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'end_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  v_start_year := pg_catalog.substr(pg_catalog.btrim(p_start_month), 1, 4)::integer;
  v_start_month := pg_catalog.substr(pg_catalog.btrim(p_start_month), 6, 2)::integer;
  v_end_year := pg_catalog.substr(pg_catalog.btrim(p_end_month), 1, 4)::integer;
  v_end_month := pg_catalog.substr(pg_catalog.btrim(p_end_month), 6, 2)::integer;

  if v_start_year not between 1970 and 2100 or v_end_year not between 1970 and 2100 then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  v_start_idx := v_start_year * 12 + (v_start_month - 1);
  v_end_idx := v_end_year * 12 + (v_end_month - 1);

  if v_start_idx > v_end_idx then
    raise exception 'start_month cannot exceed end_month'
      using errcode = '22023';
  end if;

  if (v_end_idx - v_start_idx + 1) > 120 then
    raise exception 'month span cannot exceed 120 months'
      using errcode = '22023';
  end if;

  v_category_trimmed := nullif(pg_catalog.btrim(coalesce(p_category, '')), '');
  if v_category_trimmed is not null and pg_catalog.char_length(v_category_trimmed) > 120 then
    raise exception 'category filter exceeds 120 characters'
      using errcode = '22023';
  end if;

  if p_condition is not null and p_condition not in (
    'new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown'
  ) then
    raise exception 'invalid condition filter'
      using errcode = '22023';
  end if;

  if p_sales_channel is not null and p_sales_channel not in (
    'direct_local', 'whatsapp', 'olx', 'mercado_livre', 'marketplace_other', 'instagram', 'referral', 'other'
  ) then
    raise exception 'invalid sales_channel filter'
      using errcode = '22023';
  end if;

  v_start_date := pg_catalog.make_date(v_start_year, v_start_month, 1);
  v_end_date := (pg_catalog.make_date(v_end_year, v_end_month, 1) + interval '1 month' - interval '1 day')::date;
  v_include_cash := coalesce(p_include_cash_series, true);

  select c.timezone
    into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := nullif(pg_catalog.btrim(coalesce(v_timezone, '')), '');
  if v_timezone is null then
    v_timezone := 'America/Sao_Paulo';
  end if;
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with window_sale_ids as (
    select distinct sl.sale_id
    from public.sale_lines sl
    where sl.company_id = p_company_id
      and (sl.competence_year * 12 + (sl.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_adjustments as (
    select
      sa.id,
      sa.sale_id,
      sa.adjustment_kind,
      sa.effective_date,
      sa.competence_year,
      sa.competence_month,
      sa.revenue_adjustment_cents,
      sa.cancelled_receivable_cents,
      sa.cost_completeness,
      sa.reintegrated_cost_cents,
      sa.profit_impact_cents,
      sa.reason
    from public.sale_adjustments sa
    where sa.company_id = p_company_id
      and (sa.competence_year * 12 + (sa.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_recoveries as (
    select
      r.id,
      r.sale_id,
      r.charge_id,
      r.charge_kind,
      r.effective_date,
      r.competence_year,
      r.competence_month,
      r.amount_cents,
      r.reason,
      r.credit_reference
    from public.sale_charge_recoveries r
    where r.company_id = p_company_id
      and (r.competence_year * 12 + (r.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_disposals as (
    select
      d.event_id,
      d.item_id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      d.cycle_number,
      i.origin_acquisition_id,
      d.disposal_date,
      d.competence_year,
      d.competence_month,
      d.cost_state,
      d.management_loss_cents,
      coalesce(
        d.reason_note,
        case d.reason_code
          when 'irreparable_defect' then 'Defeito sem reparo'
          when 'physical_damage' then 'Dano físico'
          when 'obsolete' then 'Obsolescência'
          when 'lost_or_theft' then 'Perda ou furto'
          else 'Outro motivo'
        end
      ) as reason
    from public.inventory_item_disposals d
    join public.inventory_items i
      on i.company_id = d.company_id
     and i.id = d.item_id
    where d.company_id = p_company_id
      and (d.competence_year * 12 + (d.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_cash_entries as (
    select
      ce.id,
      ce.effective_date,
      ce.entry_direction,
      ce.entry_origin,
      ce.amount_cents,
      ce.reconciliation_status,
      ce.origin_acquisition_id,
      ce.origin_reservation_id,
      ce.origin_sale_id,
      ce.origin_exchange_id,
      ce.origin_item_id,
      ce.obligation_id,
      ce.sale_receipt_id,
      ce.sale_refund_id,
      ce.sale_charge_settlement_id,
      ce.sale_charge_recovery_id,
      ce.reservation_payment_id,
      ce.reservation_refund_id,
      ce.exchange_boot_settlement_id
    from public.cash_entries ce
    where v_include_cash = true
      and ce.company_id = p_company_id
      and ce.effective_date between v_start_date and v_end_date
  ),
  window_general_expenses as (
    select
      o.id,
      o.competence_date,
      extract(year from o.competence_date)::integer as competence_year,
      extract(month from o.competence_date)::integer as competence_month,
      o.original_amount_cents,
      o.description
    from public.financial_obligations o
    where o.company_id = p_company_id
      and o.obligation_origin = 'general_expense'
      and o.status <> 'cancelled'
      and o.competence_date between v_start_date and v_end_date
  ),
  referred_sale_ids as (
    select sale_id from window_sale_ids
    union
    select sale_id from window_adjustments
    union
    select sale_id from window_recoveries
    union
    select origin_sale_id as sale_id from window_cash_entries where origin_sale_id is not null
  ),
  referred_sale_lines as (
    select
      sl.id as sale_line_id,
      sl.sale_id,
      sl.line_order,
      sl.item_id,
      sl.sku,
      sl.title,
      sl.category,
      sl.condition,
      sl.item_cycle_number,
      sl.delivery_date,
      sl.competence_year,
      sl.competence_month,
      s.sales_channel,
      sl.origin_acquisition_id,
      sl.origin_acquisition_title,
      sl.origin_acquisition_competence_date,
      sl.origin_exchange_id,
      sl.gross_amount_cents,
      sl.discount_amount_cents,
      sl.charged_amount_cents,
      sl.fee_amount_cents,
      sl.seller_freight_amount_cents,
      sl.net_revenue_amount_cents,
      sl.cost_state,
      sl.cost_origin,
      sl.allocated_cost_cents,
      sl.direct_cost_cents,
      sl.total_cost_cents,
      sl.profit_cents
    from public.sale_lines sl
    join public.sales s
      on s.company_id = sl.company_id
     and s.id = sl.sale_id
    where sl.company_id = p_company_id
      and sl.sale_id in (select sale_id from referred_sale_ids)
  ),
  latest_window_closings as (
    select
      ranked.*
    from (
      select
        mpc.*,
        count(*) over (
          partition by mpc.company_id, mpc.source, mpc.competence_year, mpc.competence_month
        )::integer as history_count,
        row_number() over (
          partition by mpc.company_id, mpc.source, mpc.competence_year, mpc.competence_month
          order by mpc.closing_sequence desc
        ) as rn
      from public.monthly_period_closings mpc
      where mpc.company_id = p_company_id
        and mpc.source = 'operational'
        and (mpc.competence_year * 12 + (mpc.competence_month - 1)) between v_start_idx and v_end_idx
    ) ranked
    where ranked.rn = 1
  ),
  revalidated_window_closings as (
    select
      c.*,
      hashes.live_activity_fp,
      hashes.live_expenses_fp,
      pg_catalog.encode(
        pg_catalog.sha256(
          pg_catalog.convert_to(
            pg_catalog.jsonb_build_object(
              'policy_tag', 'bi01_closing_v1',
              'source', 'operational',
              'competence_year', c.competence_year,
              'competence_month', c.competence_month,
              'activity_fingerprint', hashes.live_activity_fp,
              'general_expenses_fingerprint', hashes.live_expenses_fp
            )::text,
            'UTF8'
          )
        ),
        'hex'
      ) as live_evidence_fp
    from latest_window_closings c
    cross join lateral (
      select
        pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.jsonb_build_object(
                'sale_lines', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', sl.id,
                        'sale_id', sl.sale_id,
                        'item_id', sl.item_id,
                        'item_cycle_number', sl.item_cycle_number,
                        'delivery_date', pg_catalog.to_char(sl.delivery_date, 'YYYY-MM-DD'),
                        'gross_amount_cents', sl.gross_amount_cents::text,
                        'discount_amount_cents', sl.discount_amount_cents::text,
                        'charged_amount_cents', sl.charged_amount_cents::text,
                        'fee_amount_cents', sl.fee_amount_cents::text,
                        'seller_freight_amount_cents', sl.seller_freight_amount_cents::text,
                        'net_revenue_amount_cents', sl.net_revenue_amount_cents::text,
                        'cost_state', sl.cost_state,
                        'cost_origin', sl.cost_origin,
                        'allocated_cost_cents', sl.allocated_cost_cents::text,
                        'direct_cost_cents', sl.direct_cost_cents::text,
                        'total_cost_cents', sl.total_cost_cents::text,
                        'profit_cents', sl.profit_cents::text
                      )
                      order by sl.id asc
                    )
                    from public.sale_lines sl
                    where sl.company_id = p_company_id
                      and sl.competence_year = c.competence_year
                      and sl.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                ),
                'adjustments', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', sa.id,
                        'sale_id', sa.sale_id,
                        'adjustment_kind', sa.adjustment_kind,
                        'effective_date', pg_catalog.to_char(sa.effective_date, 'YYYY-MM-DD'),
                        'revenue_adjustment_cents', sa.revenue_adjustment_cents::text,
                        'cancelled_receivable_cents', sa.cancelled_receivable_cents::text,
                        'cost_completeness', sa.cost_completeness,
                        'reintegrated_cost_cents', sa.reintegrated_cost_cents::text,
                        'profit_impact_cents', sa.profit_impact_cents::text,
                        'lines', coalesce(
                          (
                            select pg_catalog.jsonb_agg(
                              pg_catalog.jsonb_build_object(
                                'sale_line_id', sal.sale_line_id,
                                'item_id', sal.item_id,
                                'physical_return', sal.physical_return,
                                'revenue_adjustment_cents', sal.revenue_adjustment_cents::text,
                                'reintegrated_cost_cents', sal.reintegrated_cost_cents::text,
                                'profit_impact_cents', sal.profit_impact_cents::text
                              )
                              order by sal.sale_line_id asc
                            )
                            from public.sale_adjustment_lines sal
                            where sal.company_id = p_company_id
                              and sal.adjustment_id = sa.id
                          ),
                          '[]'::jsonb
                        )
                      )
                      order by sa.id asc
                    )
                    from public.sale_adjustments sa
                    where sa.company_id = p_company_id
                      and sa.competence_year = c.competence_year
                      and sa.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                ),
                'charge_recoveries', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', r.id,
                        'sale_id', r.sale_id,
                        'charge_id', r.charge_id,
                        'charge_kind', r.charge_kind,
                        'effective_date', pg_catalog.to_char(r.effective_date, 'YYYY-MM-DD'),
                        'amount_cents', r.amount_cents::text
                      )
                      order by r.id asc
                    )
                    from public.sale_charge_recoveries r
                    where r.company_id = p_company_id
                      and r.competence_year = c.competence_year
                      and r.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                ),
                'disposals', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'event_id', d.event_id,
                        'item_id', d.item_id,
                        'cycle_number', d.cycle_number,
                        'disposal_date', pg_catalog.to_char(d.disposal_date, 'YYYY-MM-DD'),
                        'cost_state', d.cost_state,
                        'management_loss_cents', d.management_loss_cents::text
                      )
                      order by d.event_id asc
                    )
                    from public.inventory_item_disposals d
                    where d.company_id = p_company_id
                      and d.competence_year = c.competence_year
                      and d.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                )
              )::text,
              'UTF8'
            )
          ),
          'hex'
        ) as live_activity_fp,
        pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.jsonb_build_object(
                'general_expenses', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', o.id,
                        'competence_date', pg_catalog.to_char(o.competence_date, 'YYYY-MM-DD'),
                        'original_amount_cents', o.original_amount_cents::text
                      )
                      order by o.id asc
                    )
                    from public.financial_obligations o
                    where o.company_id = p_company_id
                      and o.obligation_origin = 'general_expense'
                      and o.status <> 'cancelled'
                      and o.competence_date between
                        pg_catalog.make_date(c.competence_year, c.competence_month, 1)
                        and (pg_catalog.make_date(c.competence_year, c.competence_month, 1) + interval '1 month' - interval '1 day')::date
                  ),
                  '[]'::jsonb
                )
              )::text,
              'UTF8'
            )
          ),
          'hex'
        ) as live_expenses_fp
    ) hashes
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'currency_code', 'BRL',
    'sale_units', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'sale_id', u.sale_id,
            'sale_line_id', u.sale_line_id,
            'item_id', u.item_id,
            'sku', u.sku,
            'title', u.title,
            'category', u.category,
            'condition', u.condition,
            'item_cycle_number', u.item_cycle_number,
            'delivery_date', pg_catalog.to_char(u.delivery_date, 'YYYY-MM-DD'),
            'competence_year', u.competence_year,
            'competence_month', u.competence_month,
            'sales_channel', u.sales_channel,
            'origin_acquisition_id', u.origin_acquisition_id,
            'origin_acquisition_title', u.origin_acquisition_title,
            'origin_acquisition_competence_date',
              case
                when u.origin_acquisition_competence_date is null then null
                else pg_catalog.to_char(u.origin_acquisition_competence_date, 'YYYY-MM-DD')
              end,
            'origin_exchange_id', u.origin_exchange_id,
            'gross_amount_cents', u.gross_amount_cents::text,
            'discount_amount_cents', u.discount_amount_cents::text,
            'charged_amount_cents', u.charged_amount_cents::text,
            'fee_amount_cents', u.fee_amount_cents::text,
            'seller_freight_amount_cents', u.seller_freight_amount_cents::text,
            'net_revenue_amount_cents', u.net_revenue_amount_cents::text,
            'cost_state', u.cost_state,
            'cost_origin', u.cost_origin,
            'allocated_cost_cents', u.allocated_cost_cents::text,
            'direct_cost_cents', u.direct_cost_cents::text,
            'total_cost_cents', u.total_cost_cents::text,
            'profit_cents', u.profit_cents::text
          )
          order by u.delivery_date asc, u.sale_id asc, u.line_order asc, u.sale_line_id asc
        )
        from referred_sale_lines u
      ),
      '[]'::jsonb
    ),
    'adjustments', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'adjustment_id', a.id,
            'sale_id', a.sale_id,
            'adjustment_kind', a.adjustment_kind,
            'effective_date', pg_catalog.to_char(a.effective_date, 'YYYY-MM-DD'),
            'competence_year', a.competence_year,
            'competence_month', a.competence_month,
            'revenue_adjustment_cents', a.revenue_adjustment_cents::text,
            'cancelled_receivable_cents', a.cancelled_receivable_cents::text,
            'cost_completeness', a.cost_completeness,
            'reintegrated_cost_cents', a.reintegrated_cost_cents::text,
            'profit_impact_cents', a.profit_impact_cents::text,
            'reason', a.reason,
            'lines', coalesce(
              (
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'sale_line_id', sal.sale_line_id,
                    'item_id', sal.item_id,
                    'origin_acquisition_id', sl.origin_acquisition_id,
                    'physical_return', sal.physical_return,
                    'revenue_adjustment_cents', sal.revenue_adjustment_cents::text,
                    'reintegrated_cost_cents', sal.reintegrated_cost_cents::text,
                    'profit_impact_cents', sal.profit_impact_cents::text
                  )
                  order by sal.sale_line_id asc
                )
                from public.sale_adjustment_lines sal
                join public.sale_lines sl
                  on sl.company_id = sal.company_id
                 and sl.id = sal.sale_line_id
                where sal.company_id = p_company_id
                  and sal.adjustment_id = a.id
              ),
              '[]'::jsonb
            )
          )
          order by a.effective_date asc, a.id asc
        )
        from window_adjustments a
      ),
      '[]'::jsonb
    ),
    'charge_recoveries', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'recovery_id', r.id,
            'sale_id', r.sale_id,
            'charge_id', r.charge_id,
            'charge_kind', r.charge_kind,
            'effective_date', pg_catalog.to_char(r.effective_date, 'YYYY-MM-DD'),
            'competence_year', r.competence_year,
            'competence_month', r.competence_month,
            'amount_cents', r.amount_cents::text,
            'reason', r.reason,
            'credit_reference', r.credit_reference
          )
          order by r.effective_date asc, r.id asc
        )
        from window_recoveries r
      ),
      '[]'::jsonb
    ),
    'disposals', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'event_id', d.event_id,
            'item_id', d.item_id,
            'sku', d.sku,
            'title', d.title,
            'category', d.category,
            'condition', d.condition,
            'cycle_number', d.cycle_number,
            'origin_acquisition_id', d.origin_acquisition_id,
            'disposal_date', pg_catalog.to_char(d.disposal_date, 'YYYY-MM-DD'),
            'competence_year', d.competence_year,
            'competence_month', d.competence_month,
            'cost_state', d.cost_state,
            'managerial_loss_cents', d.management_loss_cents::text,
            'cash_impact_cents', '0',
            'reason', d.reason
          )
          order by d.disposal_date asc, d.event_id asc
        )
        from window_disposals d
      ),
      '[]'::jsonb
    ),
    'cash_entries', case
      when v_include_cash = false then null
      else coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'cash_entry_id', ce.id,
              'effective_date', pg_catalog.to_char(ce.effective_date, 'YYYY-MM-DD'),
              'direction', ce.entry_direction,
              'origin', ce.entry_origin,
              'amount_cents', ce.amount_cents::text,
              'reconciliation_status', ce.reconciliation_status,
              'origin_acquisition_id', ce.origin_acquisition_id,
              'origin_reservation_id', ce.origin_reservation_id,
              'origin_sale_id', ce.origin_sale_id,
              'origin_exchange_id', ce.origin_exchange_id,
              'origin_item_id', ce.origin_item_id,
              'obligation_id', ce.obligation_id,
              'sale_receipt_id', ce.sale_receipt_id,
              'sale_refund_id', ce.sale_refund_id,
              'sale_charge_settlement_id', ce.sale_charge_settlement_id,
              'sale_charge_recovery_id', ce.sale_charge_recovery_id,
              'reservation_payment_id', ce.reservation_payment_id,
              'reservation_refund_id', ce.reservation_refund_id,
              'exchange_boot_settlement_id', ce.exchange_boot_settlement_id
            )
            order by ce.effective_date asc, ce.id asc
          )
          from window_cash_entries ce
        ),
        '[]'::jsonb
      )
    end,
    'general_expenses_reference', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'obligation_id', g.id,
            'competence_date', pg_catalog.to_char(g.competence_date, 'YYYY-MM-DD'),
            'competence_year', g.competence_year,
            'competence_month', g.competence_month,
            'amount_cents', g.original_amount_cents::text,
            'description', g.description
          )
          order by g.competence_date asc, g.id asc
        )
        from window_general_expenses g
      ),
      '[]'::jsonb
    ),
    'period_closings', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'closing_id', rc.id,
            'closing_sequence', rc.closing_sequence,
            'closing_history_count', rc.history_count,
            'competence_year', rc.competence_year,
            'competence_month', rc.competence_month,
            'source', rc.source,
            'validation_status', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'valid'
              else 'invalidated_by_retroactive_change'
            end,
            'invalidation_reasons', (
              case when rc.activity_fingerprint <> rc.live_activity_fp
                then pg_catalog.jsonb_build_array('activity_changed') else '[]'::jsonb end
              ||
              case when rc.general_expenses_fingerprint <> rc.live_expenses_fp
                then pg_catalog.jsonb_build_array('general_expenses_changed') else '[]'::jsonb end
            ),
            'closing_status', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'closed'
              else 'unconfirmed'
            end,
            'declared_coverage', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'complete'
              else 'missing'
            end,
            'closed_at', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then pg_catalog.to_char(rc.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              else null
            end,
            'last_closed_at', pg_catalog.to_char(rc.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'closed_by', rc.closed_by,
            'zero_activity_verified', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then rc.zero_activity_verified
              else false
            end,
            'recorded_zero_activity_verified', rc.zero_activity_verified,
            'empty_activity_set_verified', rc.empty_activity_set_verified,
            'general_expenses_coverage_attested', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then rc.general_expenses_coverage_attested
              else false
            end,
            'recorded_general_expenses_coverage_attested', rc.general_expenses_coverage_attested,
            'general_expenses_policy_version', rc.general_expenses_policy_version,
            'activity_fingerprint', rc.activity_fingerprint,
            'current_activity_fingerprint', rc.live_activity_fp,
            'general_expenses_fingerprint', rc.general_expenses_fingerprint,
            'current_general_expenses_fingerprint', rc.live_expenses_fp,
            'evidence_fingerprint', rc.evidence_fingerprint,
            'current_evidence_fingerprint', rc.live_evidence_fp,
            'company_timezone', rc.company_timezone,
            'business_date_at_closing', pg_catalog.to_char(rc.business_date_at_closing, 'YYYY-MM-DD'),
            'recorded_realized_profit_cents', rc.realized_profit_cents::text,
            'recorded_general_expenses_total_cents', rc.general_expenses_total_cents::text,
            'recorded_result_after_general_expenses_cents', rc.result_after_general_expenses_cents::text,
            'note', rc.note
          )
          order by rc.competence_year asc, rc.competence_month asc
        )
        from revalidated_window_closings rc
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi01_operational_dataset(
  uuid, text, text, boolean, uuid, text, text, text
) from public, anon, authenticated;

grant execute on function public.query_bi01_operational_dataset(
  uuid, text, text, boolean, uuid, text, text, text
) to authenticated;

create or replace function public.query_bi01_legacy_dataset(
  p_company_id uuid,
  p_start_month text,
  p_end_month text
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_start_year integer;
  v_start_month integer;
  v_end_year integer;
  v_end_month integer;
  v_start_idx integer;
  v_end_idx integer;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for legacy analytics query'
      using errcode = '42501';
  end if;

  if p_start_month is null or pg_catalog.btrim(p_start_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'start_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  if p_end_month is null or pg_catalog.btrim(p_end_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'end_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  v_start_year := pg_catalog.substr(pg_catalog.btrim(p_start_month), 1, 4)::integer;
  v_start_month := pg_catalog.substr(pg_catalog.btrim(p_start_month), 6, 2)::integer;
  v_end_year := pg_catalog.substr(pg_catalog.btrim(p_end_month), 1, 4)::integer;
  v_end_month := pg_catalog.substr(pg_catalog.btrim(p_end_month), 6, 2)::integer;

  if v_start_year not between 1970 and 2100 or v_end_year not between 1970 and 2100 then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  v_start_idx := v_start_year * 12 + (v_start_month - 1);
  v_end_idx := v_end_year * 12 + (v_end_month - 1);

  if v_start_idx > v_end_idx then
    raise exception 'start_month cannot exceed end_month'
      using errcode = '22023';
  end if;

  if (v_end_idx - v_start_idx + 1) > 120 then
    raise exception 'month span cannot exceed 120 months'
      using errcode = '22023';
  end if;

  select c.timezone
    into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := nullif(pg_catalog.btrim(coalesce(v_timezone, '')), '');
  if v_timezone is null then
    v_timezone := 'America/Sao_Paulo';
  end if;
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with latest_window_closings as (
    select
      ranked.*
    from (
      select
        mpc.*,
        count(*) over (
          partition by mpc.company_id, mpc.source, mpc.competence_year, mpc.competence_month
        )::integer as history_count,
        row_number() over (
          partition by mpc.company_id, mpc.source, mpc.competence_year, mpc.competence_month
          order by mpc.closing_sequence desc
        ) as rn
      from public.monthly_period_closings mpc
      where mpc.company_id = p_company_id
        and mpc.source = 'legacy'
        and (mpc.competence_year * 12 + (mpc.competence_month - 1)) between v_start_idx and v_end_idx
    ) ranked
    where ranked.rn = 1
  ),
  revalidated_window_closings as (
    select
      c.*,
      hashes.live_activity_fp,
      hashes.live_expenses_fp,
      pg_catalog.encode(
        pg_catalog.sha256(
          pg_catalog.convert_to(
            pg_catalog.jsonb_build_object(
              'policy_tag', 'bi01_closing_v1',
              'source', 'legacy',
              'competence_year', c.competence_year,
              'competence_month', c.competence_month,
              'activity_fingerprint', hashes.live_activity_fp,
              'general_expenses_fingerprint', hashes.live_expenses_fp
            )::text,
            'UTF8'
          )
        ),
        'hex'
      ) as live_evidence_fp
    from latest_window_closings c
    cross join lateral (
      select
        pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.jsonb_build_object(
                'legacy_sales', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', ls.id,
                        'canonical_origin_key', ls.canonical_origin_key,
                        'date_precision', ls.date_precision,
                        'business_date', case when ls.business_date is null then null else pg_catalog.to_char(ls.business_date, 'YYYY-MM-DD') end,
                        'quantity', ls.quantity,
                        'unit_cost_cents', ls.unit_cost_cents::text,
                        'unit_sale_price_cents', ls.unit_sale_price_cents::text,
                        'total_cost_cents', ls.total_cost_cents::text,
                        'total_revenue_cents', ls.total_revenue_cents::text,
                        'unit_cost_zero_confirmed', ls.unit_cost_zero_confirmed,
                        'unit_sale_price_zero_confirmed', ls.unit_sale_price_zero_confirmed
                      )
                      order by ls.id asc
                    )
                    from public.legacy_sales_records ls
                    where ls.company_id = p_company_id
                      and ls.competence_year = c.competence_year
                      and ls.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                )
              )::text,
              'UTF8'
            )
          ),
          'hex'
        ) as live_activity_fp,
        pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.jsonb_build_object(
                'legacy_expenses', coalesce(
                  (
                    select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', le.id,
                        'canonical_origin_key', le.canonical_origin_key,
                        'date_precision', le.date_precision,
                        'business_date', case when le.business_date is null then null else pg_catalog.to_char(le.business_date, 'YYYY-MM-DD') end,
                        'resolved_amount_cents', le.resolved_amount_cents::text,
                        'zero_confirmed', le.zero_confirmed,
                        'cash_impact_status', le.cash_impact_status
                      )
                      order by le.id asc
                    )
                    from public.legacy_period_expenses le
                    where le.company_id = p_company_id
                      and le.competence_year = c.competence_year
                      and le.competence_month = c.competence_month
                  ),
                  '[]'::jsonb
                )
              )::text,
              'UTF8'
            )
          ),
          'hex'
        ) as live_expenses_fp
    ) hashes
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'currency_code', 'BRL',
    'sales', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'legacy_record_id', ls.id,
            'batch_id', ls.batch_id,
            'canonical_origin_key', ls.canonical_origin_key,
            'file_name', ls.file_name,
            'sheet_name', ls.sheet_name,
            'sheet_index', ls.sheet_index,
            'row_number', ls.row_number,
            'content_sha256', ls.content_sha256,
            'product_name', ls.product_name,
            'normalized_product_name', ls.normalized_product_name,
            'date_precision', ls.date_precision,
            'business_date',
              case
                when ls.business_date is null then null
                else pg_catalog.to_char(ls.business_date, 'YYYY-MM-DD')
              end,
            'competence_year', ls.competence_year,
            'competence_month', ls.competence_month,
            'quantity', ls.quantity,
            'unit_cost_cents', ls.unit_cost_cents::text,
            'unit_sale_price_cents', ls.unit_sale_price_cents::text,
            'total_cost_cents', ls.total_cost_cents::text,
            'total_revenue_cents', ls.total_revenue_cents::text,
            'unit_cost_zero_confirmed', ls.unit_cost_zero_confirmed,
            'unit_sale_price_zero_confirmed', ls.unit_sale_price_zero_confirmed
          )
          order by ls.competence_year asc, ls.competence_month asc, ls.business_date asc nulls last, ls.id asc
        )
        from public.legacy_sales_records ls
        where ls.company_id = p_company_id
          and (ls.competence_year * 12 + (ls.competence_month - 1)) between v_start_idx and v_end_idx
      ),
      '[]'::jsonb
    ),
    'expenses', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'legacy_expense_id', le.id,
            'batch_id', le.batch_id,
            'canonical_origin_key', le.canonical_origin_key,
            'label', le.label,
            'date_precision', le.date_precision,
            'business_date',
              case
                when le.business_date is null then null
                else pg_catalog.to_char(le.business_date, 'YYYY-MM-DD')
              end,
            'competence_year', le.competence_year,
            'competence_month', le.competence_month,
            'resolved_amount_cents', le.resolved_amount_cents::text,
            'zero_confirmed', le.zero_confirmed,
            'cash_impact_status', le.cash_impact_status
          )
          order by le.competence_year asc, le.competence_month asc, le.business_date asc nulls last, le.id asc
        )
        from public.legacy_period_expenses le
        where le.company_id = p_company_id
          and (le.competence_year * 12 + (le.competence_month - 1)) between v_start_idx and v_end_idx
      ),
      '[]'::jsonb
    ),
    'period_closings', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'closing_id', rc.id,
            'closing_sequence', rc.closing_sequence,
            'closing_history_count', rc.history_count,
            'competence_year', rc.competence_year,
            'competence_month', rc.competence_month,
            'source', rc.source,
            'validation_status', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'valid'
              else 'invalidated_by_retroactive_change'
            end,
            'invalidation_reasons', (
              case when rc.activity_fingerprint <> rc.live_activity_fp
                then pg_catalog.jsonb_build_array('activity_changed') else '[]'::jsonb end
              ||
              case when rc.general_expenses_fingerprint <> rc.live_expenses_fp
                then pg_catalog.jsonb_build_array('general_expenses_changed') else '[]'::jsonb end
            ),
            'closing_status', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'closed'
              else 'unconfirmed'
            end,
            'declared_coverage', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then 'complete'
              else 'missing'
            end,
            'closed_at', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then pg_catalog.to_char(rc.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              else null
            end,
            'last_closed_at', pg_catalog.to_char(rc.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'closed_by', rc.closed_by,
            'zero_activity_verified', case
              when rc.evidence_fingerprint = rc.live_evidence_fp
                and rc.activity_fingerprint = rc.live_activity_fp
                and rc.general_expenses_fingerprint = rc.live_expenses_fp
              then rc.zero_activity_verified
              else false
            end,
            'recorded_zero_activity_verified', rc.zero_activity_verified,
            'empty_activity_set_verified', rc.empty_activity_set_verified,
            'general_expenses_coverage_attested', false,
            'recorded_general_expenses_coverage_attested', false,
            'general_expenses_policy_version', rc.general_expenses_policy_version,
            'activity_fingerprint', rc.activity_fingerprint,
            'current_activity_fingerprint', rc.live_activity_fp,
            'general_expenses_fingerprint', rc.general_expenses_fingerprint,
            'current_general_expenses_fingerprint', rc.live_expenses_fp,
            'evidence_fingerprint', rc.evidence_fingerprint,
            'current_evidence_fingerprint', rc.live_evidence_fp,
            'company_timezone', rc.company_timezone,
            'business_date_at_closing', pg_catalog.to_char(rc.business_date_at_closing, 'YYYY-MM-DD'),
            'recorded_realized_profit_cents', rc.realized_profit_cents::text,
            'recorded_general_expenses_total_cents', rc.general_expenses_total_cents::text,
            'recorded_result_after_general_expenses_cents', null,
            'note', rc.note
          )
          order by rc.competence_year asc, rc.competence_month asc
        )
        from revalidated_window_closings rc
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi01_legacy_dataset(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.query_bi01_legacy_dataset(uuid, text, text)
  to authenticated;

-- =============================================================================
-- 7. Atualiza reconciliadores compartilhados (FND-03): inclui confirm_bi01_period_closing
-- =============================================================================

create or replace function public.get_idempotent_command_result(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  found boolean,
  command_status text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_got_lock boolean;
  v_row record;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to query command result'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'record_inventory_disposal',
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'record_sale_adjustment',
    'record_sale_refund',
    'record_sale_charge_recovery',
    'confirm_exchange',
    'confirm_migration_batch',
    'confirm_bi01_period_closing'
  ) then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  v_got_lock := pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  if not v_got_lock then
    return query
      select false, 'in_progress'::text, null::uuid, null::jsonb;
    return;
  end if;

  select
    ce.id,
    ce.status,
    ce.response_payload
  into v_row
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor_user_id;

  if found then
    if v_row.status = 'abandoned' then
      return query
        select true, 'abandoned'::text, v_row.id, null::jsonb;
      return;
    end if;

    return query
      select true, 'completed'::text, v_row.id, v_row.response_payload;
    return;
  end if;

  return query
    select false, 'not_found'::text, null::uuid, null::jsonb;
end;
$$;

revoke all on function public.get_idempotent_command_result(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.get_idempotent_command_result(uuid, text, text)
  to authenticated;

create or replace function public.abandon_idempotent_command(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  outcome text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_existing record;
  v_new_id uuid;
  v_tombstone_hash text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to abandon command'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'record_inventory_disposal',
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'record_sale_adjustment',
    'record_sale_refund',
    'record_sale_charge_recovery',
    'confirm_exchange',
    'confirm_migration_batch',
    'confirm_bi01_period_closing'
  ) then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.status,
    ce.actor_source,
    ce.actor_user_id,
    ce.response_payload
  into v_existing
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key;

  if found then
    if v_existing.actor_source <> 'user' or v_existing.actor_user_id is distinct from v_actor_user_id then
      raise exception 'idempotency_conflict: key % belongs to a different actor', v_idempotency_key
        using errcode = 'P0409';
    end if;

    if v_existing.status = 'completed' then
      return query
        select 'completed'::text, v_existing.id, v_existing.response_payload;
      return;
    end if;

    return query
      select 'abandoned'::text, v_existing.id, null::jsonb;
    return;
  end if;

  v_tombstone_hash := internal.compute_command_request_hash(
    pg_catalog.jsonb_build_object(
      'abandoned', true,
      'command_type', v_command_type,
      'idempotency_key', v_idempotency_key
    )
  );

  insert into internal.command_executions (
    company_id,
    command_type,
    idempotency_key,
    request_hash,
    request_payload,
    response_payload,
    actor_user_id,
    actor_source,
    status
  )
  values (
    p_company_id,
    v_command_type,
    v_idempotency_key,
    v_tombstone_hash,
    pg_catalog.jsonb_build_object('abandoned', true),
    pg_catalog.jsonb_build_object('status', 'abandoned'),
    v_actor_user_id,
    'user',
    'abandoned'
  )
  returning id into v_new_id;

  return query
    select 'abandoned'::text, v_new_id, null::jsonb;
end;
$$;

revoke all on function public.abandon_idempotent_command(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.abandon_idempotent_command(uuid, text, text)
  to authenticated;
