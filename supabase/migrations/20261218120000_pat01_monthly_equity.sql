-- PAT-01. Patrimônio mês a mês. Só leitura: não altera dados.
-- Refaz a posição do BI-04 (D-23) no último dia de cada mês a partir dos lançamentos com data
-- efetiva, do corte em diante (D-17). Parcela que não dá para refazer vira lacuna, nunca valor.

-- Parcelas na data p_date. p_month_end separa o que já é despesa do que foi pago adiantado.
-- p_cash_today é o caixa de hoje pela mesma prova do BI-04/FIN-04; só quem confere o dono chama.
create function internal.pat01_position(
  p_company_id uuid, p_date date, p_month_end date, p_cutoff date, p_timezone text,
  p_today date, p_cash_today numeric
) returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_cash numeric;
  v_reserves numeric;
  v_stock numeric;
  v_unknown_units integer;
  v_undated_units integer;
  v_receivables numeric;
  v_charges numeric;
  v_pending_refunds numeric;
  v_payables numeric;
  v_prepaid numeric;
  v_opening_receivable numeric;
  v_opening_payable numeric;
  v_deposits numeric;
begin
  -- O caixa na data é o de hoje sem o que entrou ou saiu depois dela. Ler a prova uma vez só
  -- evita repetir, a cada mês, a consulta de fusos que ela faz.
  select p_cash_today - coalesce(sum(case when entry_direction = 'inflow' then amount_cents else -amount_cents end), 0)
    into v_cash
  from public.cash_entries
  where company_id = p_company_id and effective_date > p_date and effective_date <= p_today;

  select coalesce(sum(case when target_box <> 'free' then net else 0 end), 0)
       - coalesce(sum(case when source_box <> 'free' then net else 0 end), 0)
    into v_reserves
  from internal.cash_box_flows
  where company_id = p_company_id and effective_date <= p_date;

  -- Estoque: ciclo vigente em p_date; fora quem saiu (venda, troca, descarte, uso próprio).
  with units as (
    select i.id, i.operational_status, i.current_cycle_number, i.allocated_cost_cents,
      -- Unidade do saldo inicial estava no estoque no corte, mesmo sem data de entrada.
      case when exists (select 1 from public.opening_stock_units o
                        where o.company_id = i.company_id and o.item_id = i.id)
        then p_cutoff else coalesce(i.entry_date, a.competence_date) end as start_date,
      coalesce((select max(c.cycle_number) from public.inventory_item_cycles c
                where c.company_id = i.company_id and c.item_id = i.id and c.entry_date <= p_date), 1) as cycle
    from public.inventory_items i
    left join public.acquisitions a on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    where i.company_id = p_company_id
  ),
  state as (
    select u.*,
      exists (select 1 from public.inventory_item_events e
              where e.company_id = p_company_id and e.item_id = u.id and e.cycle_number = u.cycle
                and e.new_status in ('sold', 'traded', 'discarded')
                and e.previous_status is distinct from e.new_status and e.business_date <= p_date)
      -- Uso próprio pode voltar: vale a última ida ou volta até a data.
      or coalesce((select e.new_status = 'own_use' from public.inventory_item_events e
                   where e.company_id = p_company_id and e.item_id = u.id and e.cycle_number = u.cycle
                     and e.event_type = 'status_changed' and 'own_use' in (e.new_status, e.previous_status)
                     and e.business_date <= p_date
                   order by (e.details ->> 'new_version')::integer desc limit 1), false) as exited,
      -- Ciclo encerrado sem nenhum registro de saída: não dá para saber quando saiu.
      (u.cycle < u.current_cycle_number
        or u.operational_status in ('sold', 'traded', 'discarded', 'own_use'))
      and not exists (select 1 from public.inventory_item_events e
                      where e.company_id = p_company_id and e.item_id = u.id and e.cycle_number = u.cycle
                        and e.new_status in ('sold', 'traded', 'discarded', 'own_use')
                        and e.previous_status is distinct from e.new_status) as exit_undated
    from units u
  ),
  held as (
    select s.*,
      s.start_date is null or s.exit_undated as undated,
      case when s.cycle = 1 then s.allocated_cost_cents
        else (select c.base_cost_cents from public.inventory_item_cycles c
              where c.company_id = p_company_id and c.item_id = s.id and c.cycle_number = s.cycle) end
      + coalesce((select sum(ce.amount_cents) from public.item_cost_entries ce
                  where ce.company_id = p_company_id and ce.item_id = s.id and ce.cycle_number = s.cycle
                    and ce.business_date <= p_date), 0) as cost
    from state s
    where not s.exited and (s.start_date is null or s.start_date <= p_date)
  )
  select coalesce(sum(cost) filter (where not undated), 0),
    count(*) filter (where not undated and cost is null),
    count(*) filter (where undated)
  into v_stock, v_unknown_units, v_undated_units
  from held;

  -- A receber e encargos de venda, como no BI-04, só com o que aconteceu até a data.
  with sale as (
    select s.charged_amount_cents, s.carried_reservation_deposit_cents, s.total_charges_cents,
      coalesce((select sum(a.cancelled_receivable_cents) from public.sale_adjustments a
                where a.company_id = s.company_id and a.sale_id = s.id and a.effective_date <= p_date), 0) as cancelled,
      coalesce((select sum(a.revenue_adjustment_cents - a.cancelled_receivable_cents) from public.sale_adjustments a
                where a.company_id = s.company_id and a.sale_id = s.id and a.effective_date <= p_date), 0) as owed_back,
      coalesce((select sum(f.amount_cents) from public.sale_refunds f
                where f.company_id = s.company_id and f.sale_id = s.id and f.effective_date <= p_date), 0) as refunded,
      coalesce((select sum(r.gross_amount_cents) from public.sale_receipts r
                where r.company_id = s.company_id and r.sale_id = s.id and r.effective_date <= p_date), 0) as received,
      coalesce((select sum(r.withheld_fee_cents + r.withheld_freight_cents) from public.sale_receipts r
                where r.company_id = s.company_id and r.sale_id = s.id and r.effective_date <= p_date), 0)
      + coalesce((select sum(c.amount_cents) from public.sale_charge_settlements c
                  where c.company_id = s.company_id and c.sale_id = s.id and c.effective_date <= p_date), 0)
        as charges_settled
    from public.sales s
    where s.company_id = p_company_id and s.delivery_date <= p_date
  )
  select coalesce(sum(charged_amount_cents - cancelled - carried_reservation_deposit_cents - received), 0),
    coalesce(sum(total_charges_cents - charges_settled), 0),
    coalesce(sum(greatest(owed_back - refunded, 0)), 0)
  into v_receivables, v_charges, v_pending_refunds
  from sale;

  with bill as (
    select o.competence_date, o.original_amount_cents,
      -- Pagamento desfeito (FIN-05) é uma linha com reversal_of: desconta na data do estorno.
      coalesce((select sum(case when s.reversal_of is null then s.amount_cents else -s.amount_cents end)
                from public.financial_settlements s
                where s.company_id = o.company_id and s.obligation_id = o.id and s.settlement_date <= p_date), 0) as paid
    from public.financial_obligations o
    where o.company_id = p_company_id and o.status <> 'cancelled'
  )
  select coalesce(sum(original_amount_cents - paid) filter (where competence_date <= p_month_end), 0),
    coalesce(sum(paid) filter (where competence_date > p_month_end), 0)
  into v_payables, v_prepaid
  from bill;

  -- Saldos do corte menos as baixas (e perdões) até a data.
  select
    coalesce(sum(b.amount_cents - coalesce(s.settled, 0)) filter (where b.nature = 'receivable'), 0),
    coalesce(sum(b.amount_cents - coalesce(s.settled, 0)) filter (where b.nature = 'payable'), 0)
  into v_opening_receivable, v_opening_payable
  from public.opening_balances b
  left join lateral (
    select sum(case when x.reversal_of is null then x.amount_cents else -x.amount_cents end) as settled
    from public.opening_settlements x
    where x.company_id = b.company_id and x.balance_id = b.id and x.effective_date <= p_date
  ) s on true
  where b.company_id = p_company_id and b.nature in ('receivable', 'payable');

  -- Sinal é do cliente enquanto a reserva não virou venda nem foi encerrada.
  select coalesce(sum(
      coalesce((select sum(p.amount_cents) from public.reservation_payments p
                where p.company_id = r.company_id and p.reservation_id = r.id and p.effective_date <= p_date), 0)
      - coalesce((select sum(f.amount_cents) from public.reservation_refunds f
                  where f.company_id = r.company_id and f.reservation_id = r.id and f.effective_date <= p_date), 0)
    ), 0)
    into v_deposits
  from public.reservations r
  left join public.sales s on s.company_id = r.company_id and s.id = r.converted_sale_id
  where r.company_id = p_company_id
    and case when r.converted_sale_id is not null then s.delivery_date > p_date
      else r.closed_at is null or (r.closed_at at time zone p_timezone)::date > p_date end;

  return jsonb_build_object(
    'cash', v_cash, 'reserves', v_reserves, 'stock', v_stock,
    'unknownCostUnits', v_unknown_units, 'undatedUnits', v_undated_units,
    'receivables', v_receivables + v_opening_receivable,
    'payables', v_payables + v_charges + v_opening_payable,
    'deposits', v_deposits, 'pendingRefunds', v_pending_refunds, 'prepaid', v_prepaid
  );
end $$;

revoke all on function internal.pat01_position(uuid, date, date, date, text, date, numeric)
  from public, anon, authenticated, service_role;

create function public.query_monthly_equity(p_company_id uuid, p_from_month date, p_to_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_proof jsonb;
  v_timezone text;
  v_today date;
  v_cutoff date;
  v_cash_today numeric;
  v_verified boolean;
  v_month date;
  v_start date;
  v_end date;
  v_date date;
  v_months jsonb := '[]'::jsonb;
  v_position jsonb;
  v_previous jsonb;
  v_statement jsonb;
  v_last jsonb;
  v_last_end date;
  v_equity numeric;
  v_previous_equity numeric;
  v_change numeric;
  v_contributions numeric;
  v_withdrawals numeric;
  v_product numeric;
  v_unknown_product integer;
  v_result numeric;
  v_retained numeric;
  v_pending numeric;
  v_prepaid numeric;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_from_month is null or p_to_month is null
    or p_from_month not between date '1970-01-01' and date '2100-12-01'
    or p_to_month not between p_from_month and date '2100-12-01'
    or p_to_month >= p_from_month + interval '120 months'
    or extract(day from p_from_month) <> 1 or extract(day from p_to_month) <> 1 then
    raise exception 'invalid_equity_period' using errcode = '22023';
  end if;

  v_proof := public.query_opening_cash_position(p_company_id);
  v_timezone := v_proof ->> 'currentTimezone';
  v_cash_today := internal.cash_box_total(v_proof);
  v_today := (v_proof ->> 'serverBusinessDate')::date;
  v_cutoff := (v_proof #>> '{opening,referenceDate}')::date;
  -- Mesmas condições de `evaluateOpeningCashPositionProof`: sem elas o caixa não vale como saldo.
  v_verified := coalesce(
    v_proof #>> '{opening,serverTimezone}' = v_proof ->> 'currentTimezone'
    and v_proof #>> '{opening,cutoffSemantics}' = 'end_of_day_inclusive'
    and v_proof #>> '{attestedEvidence,openingId}' = v_proof #>> '{opening,openingId}'
    and v_proof #>> '{attestedEvidence,referenceDate}' = v_proof #>> '{opening,referenceDate}'
    and v_proof #>> '{attestedEvidence,cutoffSemantics}' = v_proof #>> '{opening,cutoffSemantics}'
    and v_proof #>> '{attestedEvidence,serverTimezone}' = v_proof #>> '{opening,serverTimezone}'
    and v_proof #>> '{attestedEvidence,boundReviewVersion}' = v_proof #>> '{opening,reviewVersion}'
    and v_proof #>> '{liveCutoffLedger,entryCount}' = v_proof #>> '{attestedEvidence,cutoffEntryCount}'
    and v_proof #>> '{liveCutoffLedger,inflowsCents}' = v_proof #>> '{attestedEvidence,cutoffInflowsCents}'
    and v_proof #>> '{liveCutoffLedger,outflowsCents}' = v_proof #>> '{attestedEvidence,cutoffOutflowsCents}',
    false);

  for v_month in
    select m::date from generate_series(p_from_month::timestamp, p_to_month::timestamp, interval '1 month') m
  loop
    v_end := (v_month + interval '1 month')::date - 1;
    if v_cutoff is null or v_end < v_cutoff or v_month > v_today then
      v_months := v_months || jsonb_build_object(
        'month', to_char(v_month, 'YYYY-MM-DD'),
        'status', case when v_cutoff is null then 'no_opening'
          when v_month > v_today then 'future' else 'before_cutoff' end);
      continue;
    end if;
    v_date := least(v_end, v_today);
    v_position := internal.pat01_position(
      p_company_id, v_date, v_end, v_cutoff, v_timezone, v_today, v_cash_today);

    -- Base de comparação: fim do mês anterior, só se ele já era do corte em diante.
    v_previous := null;
    if v_month - 1 >= v_cutoff then
      if v_last_end = v_month - 1 then
        v_previous := v_last;
      else
        v_previous := internal.pat01_position(
          p_company_id, v_month - 1, v_month - 1, v_cutoff, v_timezone, v_today, v_cash_today);
      end if;
    end if;
    v_start := v_month;

    select
      coalesce(sum(case when reversal_of is null then amount_cents else -amount_cents end)
        filter (where kind = 'contribution'), 0),
      coalesce(sum(case when reversal_of is null then amount_cents else -amount_cents end)
        filter (where kind = 'withdrawal'), 0)
    into v_contributions, v_withdrawals
    from public.owner_transfers
    where company_id = p_company_id and effective_date between v_start and v_date;

    -- Retirada em produto pelo custo registrado nela; a volta desfaz na data em que aconteceu.
    select
      coalesce(sum(case when e.new_status = 'own_use' then (e.details ->> 'cost_cents')::numeric
        else -(w.details ->> 'cost_cents')::numeric end), 0),
      count(*) filter (where coalesce(w.details, e.details) ->> 'cost_cents' is null)
    into v_product, v_unknown_product
    from public.inventory_item_events e
    left join public.inventory_item_events w
      on e.previous_status = 'own_use' and w.company_id = e.company_id and w.id::text = e.details ->> 'reversal_of'
    where e.company_id = p_company_id and e.event_type = 'status_changed'
      and 'own_use' in (e.new_status, e.previous_status)
      and e.business_date between v_start and v_date;

    -- Resultado do mês: o mesmo da aba "Resultado do mês" (DRE-01).
    v_statement := public.query_income_statement(p_company_id, v_month, v_month) #> '{months,0}';
    v_result := (v_statement ->> 'resultCents')::numeric;

    select coalesce(sum(retained_amount_cents), 0) into v_retained
    from public.reservations
    where company_id = p_company_id and retained_amount_cents > 0
      and (closed_at at time zone v_timezone)::date between v_start and v_date;

    v_equity := case when v_verified
        and (v_position ->> 'unknownCostUnits')::integer = 0 and (v_position ->> 'undatedUnits')::integer = 0
      then (v_position ->> 'cash')::numeric + (v_position ->> 'stock')::numeric
        + (v_position ->> 'receivables')::numeric - (v_position ->> 'payables')::numeric
        - (v_position ->> 'deposits')::numeric end;
    v_previous_equity := case when v_verified
        and (v_previous ->> 'unknownCostUnits')::integer = 0 and (v_previous ->> 'undatedUnits')::integer = 0
      then (v_previous ->> 'cash')::numeric + (v_previous ->> 'stock')::numeric
        + (v_previous ->> 'receivables')::numeric - (v_previous ->> 'payables')::numeric
        - (v_previous ->> 'deposits')::numeric end;
    v_change := v_equity - v_previous_equity;
    v_pending := (v_position ->> 'pendingRefunds')::numeric - (v_previous ->> 'pendingRefunds')::numeric;
    v_prepaid := (v_previous ->> 'prepaid')::numeric - (v_position ->> 'prepaid')::numeric;

    v_months := v_months || jsonb_build_object(
      'month', to_char(v_month, 'YYYY-MM-DD'),
      'status', 'available',
      'asOfDate', to_char(v_date, 'YYYY-MM-DD'),
      'availableCashCents', ((v_position ->> 'cash')::numeric - (v_position ->> 'reserves')::numeric)::text,
      'reservesCents', v_position ->> 'reserves',
      'stockCents', case when (v_position ->> 'unknownCostUnits')::integer = 0
        and (v_position ->> 'undatedUnits')::integer = 0 then v_position ->> 'stock' end,
      'receivablesCents', v_position ->> 'receivables',
      'payablesCents', v_position ->> 'payables',
      'depositsCents', v_position ->> 'deposits',
      'equityCents', v_equity::text,
      'changeCents', v_change::text,
      'resultCents', v_result::text,
      'contributionsCents', v_contributions::text,
      'cashWithdrawalsCents', v_withdrawals::text,
      'productWithdrawalsCents', v_product::text,
      'explained', jsonb_build_object(
        'retainedDepositsCents', v_retained::text,
        'pendingRefundsCents', coalesce(v_pending, 0)::text,
        'prepaidCents', coalesce(v_prepaid, 0)::text),
      'unexplainedCents', case when v_unknown_product = 0 then
        (v_change - (v_result + v_contributions - v_withdrawals - v_product
          + v_retained + v_pending + v_prepaid))::text end,
      'gaps', jsonb_build_object(
        'cashUnverified', not v_verified,
        'unknownCostUnits', (v_position ->> 'unknownCostUnits')::integer,
        'undatedUnits', (v_position ->> 'undatedUnits')::integer,
        'unknownCostWithdrawals', v_unknown_product,
        'resultUnknownCost', (v_statement #>> '{gaps,unknownCostUnits}')::integer
          + (v_statement #>> '{gaps,unknownCostAdjustments}')::integer
          + (v_statement #>> '{gaps,unknownCostDisposals}')::integer)
    );
    v_last := v_position;
    v_last_end := v_end;
  end loop;

  return jsonb_build_object(
    'companyId', p_company_id,
    'businessDate', to_char(v_today, 'YYYY-MM-DD'),
    'cutoffDate', to_char(v_cutoff, 'YYYY-MM-DD'),
    'months', v_months
  );
end $$;

revoke all on function public.query_monthly_equity(uuid, date, date) from public, anon, authenticated, service_role;
grant execute on function public.query_monthly_equity(uuid, date, date) to authenticated;
notify pgrst, 'reload schema';
