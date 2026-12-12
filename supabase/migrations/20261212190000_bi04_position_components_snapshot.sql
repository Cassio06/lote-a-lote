-- BI-04 · Fotografia única dos componentes da posição empresarial (D-23 pendente)
--
-- `public.query_bi04_position_components(p_company_id, p_position_date)` entrega, numa única
-- instrução `SELECT` (um único snapshot MVCC), os componentes que o Painel hoje lê em chamadas
-- independentes: caixa (prova da abertura), custo físico conhecido e sua cobertura, recebíveis
-- operacionais, contas a pagar, encargos de venda em aberto e sinais devolvíveis de reservas.
--
-- Esta leitura NÃO calcula líquido, NÃO estima, NÃO guarda histórico e NÃO escreve. D-23 segue
-- pendente: o objeto devolve `d23.approvalPending = true` e `d23.netTotal = null`.
--
-- Fontes (mesmas definições dos leitores existentes, sem filtros):
--   * caixa: `public.query_opening_cash_position(company, date)` (retorno literal, paridade exata
--     com `evaluateOpeningCashPositionProof`; mesma guarda de owner e mesmo fuso);
--   * estoque: `internal.stock_aging_units` com `is_physical` (= `all_physical` do ALT-01);
--   * contas a pagar: `financial_obligations` (= `obligations_summary` do FIN-01);
--   * recebíveis e encargos: `sales` (= `totals` de `query_company_sales`, NEG-02/NEG-04);
--   * sinais devolvíveis: `reservations` com status `open` (= `totals` de `query_company_reservations`, NEG-01);
--   * saldos de abertura a receber/pagar: `opening_balances` (sem vínculo de baixas).
--
-- Escopo temporal: somente a data de negócio atual da empresa. Data nula, passada ou futura é
-- recusada (22023); não existe histórico de posição.
--
-- Acesso: `owner` ativo da empresa (`internal.assert_opening_owner`). SECURITY DEFINER com
-- `search_path = pg_catalog`; `execute` somente para `authenticated`.

create or replace function public.query_bi04_position_components(
  p_company_id uuid,
  p_position_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_raw_timezone text;
  v_timezone text;
  v_business_date date;
  v_result jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);

  if p_position_date is null then
    raise exception 'position_date_required: informe a data de posição' using errcode = '22023';
  end if;

  select coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo')
    into v_raw_timezone
  from public.companies c
  where c.id = p_company_id;

  if not found then
    raise exception 'company_not_found: empresa % não encontrada', p_company_id using errcode = '42501';
  end if;

  v_timezone := case
    when exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name = v_raw_timezone)
      then v_raw_timezone
    else 'America/Sao_Paulo'
  end;
  v_business_date := (pg_catalog.now() at time zone v_timezone)::date;

  if p_position_date <> v_business_date then
    raise exception 'position_date_not_current: a posição só existe para a data de negócio atual (%)', v_business_date
      using errcode = '22023';
  end if;

  with stock as (
    select
      pg_catalog.count(*)::integer as item_count,
      pg_catalog.count(u.total_cost_cents)::integer as known_count,
      (pg_catalog.count(*) filter (where u.total_cost_cents = 0))::integer as declared_zero_count,
      pg_catalog.sum(u.total_cost_cents::numeric) as known_subtotal,
      (pg_catalog.count(*) filter (where u.operational_status = 'pending_inspection'))::integer as pending_inspection,
      (pg_catalog.count(*) filter (where u.operational_status = 'available'))::integer as available,
      (pg_catalog.count(*) filter (where u.operational_status = 'reserved'))::integer as reserved,
      (pg_catalog.count(*) filter (where u.operational_status = 'in_maintenance'))::integer as in_maintenance,
      (pg_catalog.count(*) filter (where u.operational_status = 'returned_for_inspection'))::integer as returned_for_inspection
    from internal.stock_aging_units(p_company_id, v_business_date) u
    where u.is_physical
  ),
  sale_rows as (
    select
      (s.charged_amount_cents::numeric - s.cancelled_receivable_cents::numeric
        - (s.carried_reservation_deposit_cents::numeric + s.direct_receipts_gross_cents::numeric)) as receivable_remaining,
      (s.charged_amount_cents::numeric - s.cancelled_receivable_cents::numeric) as receivable_effective,
      (s.carried_reservation_deposit_cents::numeric + s.direct_receipts_gross_cents::numeric) as receivable_settled,
      s.total_charges_cents::numeric as total_charges,
      (s.total_charges_cents::numeric
        - (s.charges_withheld_total_cents::numeric + s.charges_paid_separately_total_cents::numeric)) as charges_remaining
    from public.sales s
    where s.company_id = p_company_id
  ),
  sales_agg as (
    select
      pg_catalog.count(*)::integer as sale_count,
      coalesce(pg_catalog.sum(r.receivable_remaining), 0::numeric) as receivable_remaining,
      (pg_catalog.count(*) filter (
        where r.receivable_effective <> 0 and r.receivable_remaining <> 0
      ))::integer as receivable_open_count,
      coalesce(pg_catalog.sum(r.charges_remaining), 0::numeric) as charges_remaining,
      (pg_catalog.count(*) filter (
        where r.total_charges <> 0 and r.charges_remaining <> 0
      ))::integer as charge_pending_count
    from sale_rows r
  ),
  obligation_agg as (
    select
      (pg_catalog.count(*) filter (where o.status = 'open'))::integer as open_count,
      (pg_catalog.count(*) filter (where o.status = 'partially_paid'))::integer as partially_paid_count,
      coalesce(pg_catalog.sum(o.original_amount_cents::numeric - o.paid_amount_cents::numeric)
        filter (where o.status in ('open', 'partially_paid')), 0::numeric) as remaining,
      (pg_catalog.count(*) filter (
        where o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_business_date
      ))::integer as overdue_count,
      coalesce(pg_catalog.sum(o.original_amount_cents::numeric - o.paid_amount_cents::numeric)
        filter (
          where o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_business_date
        ), 0::numeric) as overdue_remaining,
      (pg_catalog.count(*) filter (
        where o.status in ('open', 'partially_paid') and o.due_date is null
      ))::integer as no_due_date_open_count
    from public.financial_obligations o
    where o.company_id = p_company_id
  ),
  reservation_agg as (
    select
      (pg_catalog.count(*) filter (where r.status = 'open' and v_business_date <= r.expires_on))::integer as open_count,
      (pg_catalog.count(*) filter (where r.status = 'open' and v_business_date > r.expires_on))::integer as expired_pending_count,
      coalesce(pg_catalog.sum(r.total_received_cents::numeric - r.total_refunded_cents::numeric)
        filter (where r.status = 'open'), 0::numeric) as net_received
    from public.reservations r
    where r.company_id = p_company_id
  ),
  opening_ctx as (
    select o.id, o.contract_version, o.reference_date, o.cutoff_semantics, o.server_timezone, o.review_version
    from public.company_openings o
    where o.company_id = p_company_id
  ),
  opening_balance_ctx as (
    select b.nature, b.amount_state, b.amount_cents, b.breakdown_item_count
    from public.opening_balances b
    join opening_ctx o on o.id = b.opening_id
    where b.company_id = p_company_id
      and b.nature in ('receivable', 'payable')
  )
  select pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-position-components.v1',
    'singleSnapshot', true,
    'companyId', p_company_id,
    'positionDate', pg_catalog.to_char(p_position_date, 'YYYY-MM-DD'),
    'businessDate', pg_catalog.to_char(v_business_date, 'YYYY-MM-DD'),
    'currentTimezone', v_timezone,
    'scope', 'company_unfiltered_current_position',
    'opening', (
      select pg_catalog.jsonb_build_object(
        'openingId', o.id,
        'referenceDate', pg_catalog.to_char(o.reference_date, 'YYYY-MM-DD'),
        'contractVersion', o.contract_version,
        'cutoffSemantics', o.cutoff_semantics,
        'serverTimezone', o.server_timezone,
        'reviewVersion', o.review_version
      )
      from opening_ctx o
    ),
    'cash', pg_catalog.jsonb_build_object(
      'proof', public.query_opening_cash_position(p_company_id, p_position_date)
    ),
    'physicalStock', (
      select pg_catalog.jsonb_build_object(
        'scope', 'all_physical',
        'physicalStatuses', pg_catalog.jsonb_build_array(
          'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection'
        ),
        'itemCount', st.item_count,
        'knownCostItemCount', st.known_count,
        'unknownCostItemCount', st.item_count - st.known_count,
        'declaredZeroCostItemCount', st.declared_zero_count,
        'knownCostSubtotalCents', case
          when st.item_count = 0 then '0'
          else (st.known_subtotal)::text
        end,
        'coverageStatus', case
          when st.item_count = 0 then 'empty'
          when st.known_count = st.item_count then 'complete'
          when st.known_count = 0 then 'unavailable'
          else 'partial'
        end,
        'countsByStatus', pg_catalog.jsonb_build_object(
          'pending_inspection', st.pending_inspection,
          'available', st.available,
          'reserved', st.reserved,
          'in_maintenance', st.in_maintenance,
          'returned_for_inspection', st.returned_for_inspection
        )
      )
      from stock st
    ),
    'operationalReceivables', (
      select pg_catalog.jsonb_build_object(
        'saleCount', sa.sale_count,
        'remainingCents', sa.receivable_remaining::text,
        'openCount', sa.receivable_open_count
      )
      from sales_agg sa
    ),
    'saleCharges', (
      select pg_catalog.jsonb_build_object(
        'remainingCents', sa.charges_remaining::text,
        'pendingSaleCount', sa.charge_pending_count
      )
      from sales_agg sa
    ),
    'payables', (
      select pg_catalog.jsonb_build_object(
        'remainingCents', oa.remaining::text,
        'openCount', oa.open_count,
        'partiallyPaidCount', oa.partially_paid_count,
        'overdueCount', oa.overdue_count,
        'overdueRemainingCents', oa.overdue_remaining::text,
        'noDueDateOpenCount', oa.no_due_date_open_count
      )
      from obligation_agg oa
    ),
    'refundableReservationDeposits', (
      select pg_catalog.jsonb_build_object(
        'netReceivedCents', ra.net_received::text,
        'openReservationCount', ra.open_count,
        'expiredPendingReservationCount', ra.expired_pending_count
      )
      from reservation_agg ra
    ),
    'openingBalances', pg_catalog.jsonb_build_object(
      'receivable', (
        select pg_catalog.jsonb_build_object(
          'amountState', b.amount_state,
          'amountCents', b.amount_cents::text,
          'breakdownItemCount', b.breakdown_item_count
        )
        from opening_balance_ctx b
        where b.nature = 'receivable'
      ),
      'payable', (
        select pg_catalog.jsonb_build_object(
          'amountState', b.amount_state,
          'amountCents', b.amount_cents::text,
          'breakdownItemCount', b.breakdown_item_count
        )
        from opening_balance_ctx b
        where b.nature = 'payable'
      ),
      'notLinkedToSettlements', exists (
        select 1 from opening_balance_ctx b where b.amount_cents > 0
      )
    ),
    'd23', pg_catalog.jsonb_build_object(
      'approvalPending', true,
      'netTotal', null
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi04_position_components(uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.query_bi04_position_components(uuid, date) to authenticated;
