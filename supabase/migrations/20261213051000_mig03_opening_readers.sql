-- D-23 v3. Mesma fotografia atual, com o restante da abertura separado da operação.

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
    select b.nature, b.amount_state, b.amount_cents, b.breakdown_item_count,
      b.amount_cents - coalesce((select sum(case when s.reversal_of is null then s.amount_cents else -s.amount_cents end)
        from public.opening_settlements s where s.company_id = p_company_id and s.balance_id = b.id
          and s.effective_date <= p_position_date), 0) as remaining_cents
    from public.opening_balances b
    join opening_ctx o on o.id = b.opening_id
    where b.company_id = p_company_id
      and b.nature in ('receivable', 'payable')
  )
  select pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-position-components.v3',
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
          'remainingCents', b.remaining_cents::text,
          'breakdownItemCount', b.breakdown_item_count
        )
        from opening_balance_ctx b
        where b.nature = 'receivable'
      ),
      'payable', (
        select pg_catalog.jsonb_build_object(
          'amountState', b.amount_state,
          'amountCents', b.amount_cents::text,
          'remainingCents', b.remaining_cents::text,
          'breakdownItemCount', b.breakdown_item_count
        )
        from opening_balance_ctx b
        where b.nature = 'payable'
      ),
      'notLinkedToSettlements', false
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi04_position_components(uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.query_bi04_position_components(uuid, date) to authenticated;


-- FIN-01. Estender só o filtro e o agrupamento do extrato em vigor.
do $$
declare
  ddl text := pg_get_functiondef('public.query_company_financial_overview(uuid,date,date,text,text,uuid,integer,integer,integer,integer)'::regprocedure);
  origin_filter text := $filter$'exchange_boot_receipt'
  ) then$filter$;
  origin_total text := $total$'exchange_boot_receipt', coalesce$total$;
begin
  if strpos(ddl,origin_filter) = 0 or strpos(ddl,origin_total) = 0 then
    raise exception 'Revisar origens do extrato financeiro';
  end if;
  ddl := replace(ddl,origin_filter,
    $filter$'opening_receipt', 'opening_payment', 'opening_receipt_reversal', 'opening_payment_reversal',
    $filter$ || origin_filter);
  ddl := replace(ddl,origin_total,
    $total$'opening_receipt', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'opening_receipt'),0)::text,
          'opening_payment', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'opening_payment'),0)::text,
          'opening_receipt_reversal', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'opening_receipt_reversal'),0)::text,
          'opening_payment_reversal', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'opening_payment_reversal'),0)::text,
          $total$ || origin_total);
  execute ddl;
end $$;

-- MVP-02: uma fotografia por arquivo. Caixa e contas a pagar mantêm a visão geral.
-- Recebíveis seguem query_bi04_position_components e a próxima parcela de query_company_sales.
-- Apenas o período se aplica à venda (data de entrega). Origem de caixa, situação
-- de obrigação e aquisição não identificam uma venda, que pode reunir várias peças.
create or replace function public.export_company_financial_entries(
  p_company_id uuid,
  p_kind text,
  p_date_from date default null,
  p_date_to date default null,
  p_origin text default null,
  p_obligation_status text default null,
  p_acquisition_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  c_max_rows constant integer := 5000;
  v_kind text;
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_origin text;
  v_ob_status text;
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
    raise exception 'active company membership required for financial query'
      using errcode = '42501';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
      using errcode = '22023';
  end if;

  v_origin := nullif(pg_catalog.btrim(coalesce(p_origin, '')), '');
  if v_origin is not null and v_origin not in (
    'acquisition_supplier',
    'acquisition_freight',
    'direct_item_cost',
    'general_expense',
    'reservation_receipt',
    'reservation_refund',
    'sale_receipt',
    'sale_fee_settlement',
    'sale_freight_settlement',
    'sale_refund',
    'sale_charge_recovery',
    'opening_receipt',
    'opening_payment',
    'opening_receipt_reversal',
    'opening_payment_reversal',
    'exchange_boot_receipt'
  ) then
    raise exception 'invalid origin filter: %', v_origin
      using errcode = '22023';
  end if;

  v_ob_status := nullif(pg_catalog.btrim(coalesce(p_obligation_status, '')), '');
  if v_ob_status is not null and v_ob_status not in ('open_or_partial', 'open', 'partially_paid', 'paid', 'cancelled') then
    raise exception 'invalid obligation_status filter: %', v_ob_status
      using errcode = '22023';
  end if;

  v_kind := nullif(pg_catalog.btrim(coalesce(p_kind, '')), '');
  if v_kind is null or v_kind not in ('cash', 'obligations', 'receivables') then
    raise exception 'invalid kind: %', p_kind
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  -- Projete só as colunas exportadas. Os joins de detalhamento da visão geral
  -- não filtram linhas e tornam o teto de 5.000 impraticável com RLS.
  with opening_paid as (
    select s.balance_id, s.item_id,
      sum(case when s.reversal_of is null then s.amount_cents else -s.amount_cents end) as paid
    from public.opening_settlements s
    where s.company_id = p_company_id and s.effective_date <= v_today
    group by s.balance_id, s.item_id
  ),
  opening_payables as (
    select coalesce(i.id,b.id) id, coalesce(i.label, 'Saldo de abertura a pagar') description,
      coalesce(i.amount_cents,b.amount_cents) amount, coalesce(e.paid,0) paid,
      i.due_business_date due_date, i.counterparty_label, o.reference_date, o.confirmed_at as recorded_at,
      i.due_competence_year::text || '-' || lpad(i.due_competence_month::text,2,'0') due_month
    from public.opening_balances b
    join public.company_openings o on o.id = b.opening_id
    left join public.opening_balance_items i on i.balance_id = b.id
    left join opening_paid e on e.balance_id = b.id and e.item_id is not distinct from i.id
    where b.company_id = p_company_id and b.nature = 'payable' and b.amount_cents > 0
      and v_kind = 'obligations' and v_origin is null and p_acquisition_id is null
  ),
  ob_filtered as (
    select
      b.id, b.obligation_origin, b.status, b.description, b.original_amount_cents,
      b.original_amount_cents - b.paid_amount_cents as remaining_amount_cents,
      b.due_date, b.counterparty_name, b.competence_date, b.recorded_at,
      (b.status in ('open', 'partially_paid') and b.due_date is not null and b.due_date < v_today) as is_overdue, null::text as due_month
    from public.financial_obligations b
    where b.company_id = p_company_id
      and (v_origin is null or b.obligation_origin = v_origin)
      and (p_acquisition_id is null or b.origin_acquisition_id = p_acquisition_id)
      and (
        v_ob_status is null
        or (v_ob_status = 'open_or_partial' and b.status in ('open', 'partially_paid'))
        or (v_ob_status <> 'open_or_partial' and b.status = v_ob_status)
      )

    union all
    select a.id, 'opening_payable', case when a.paid = a.amount then 'paid'
        when a.paid > 0 then 'partially_paid' else 'open' end,
      a.description, a.amount, a.amount - a.paid, a.due_date, a.counterparty_label, a.reference_date,
      a.recorded_at, a.paid < a.amount and a.due_date < v_today, a.due_month
    from opening_payables a
    where v_ob_status is null
      or (v_ob_status = 'open_or_partial' and a.paid < a.amount)
      or (v_ob_status = 'open' and a.paid = 0)
      or (v_ob_status = 'partially_paid' and a.paid > 0 and a.paid < a.amount)
      or (v_ob_status = 'paid' and a.paid = a.amount)
  ),
  ob_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when f.status in ('open', 'partially_paid') then 0 else 1 end asc,
          f.due_date asc nulls last,
          f.competence_date desc,
          f.recorded_at desc,
          f.id desc
      ) as rn
    from ob_filtered f
  ),
  ce_filtered as (
    select
      c.id, c.effective_date, c.entry_direction, c.entry_origin, c.amount_cents,
      c.description, c.payment_method, c.recorded_at
    from public.cash_entries c
    where c.company_id = p_company_id
      and (p_date_from is null or c.effective_date >= p_date_from)
      and (p_date_to is null or c.effective_date <= p_date_to)
      and (v_origin is null or c.entry_origin = v_origin)
      and (p_acquisition_id is null or c.origin_acquisition_id = p_acquisition_id)
  ),
  ce_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.effective_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from ce_filtered f
  ),
  sale_rows as (
    select
      s.id, s.company_id, s.delivery_date, s.recorded_at, s.customer_name,
      s.charged_amount_cents,
      s.charged_amount_cents - s.cancelled_receivable_cents as effective_cents,
      s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents as received_cents
    from public.sales s
    where s.company_id = p_company_id
      and (p_date_from is null or s.delivery_date >= p_date_from)
      and (p_date_to is null or s.delivery_date <= p_date_to)
  ),
  receivables as (
    select s.*, s.effective_cents - s.received_cents as remaining_cents
    from sale_rows s
  ),
  counted as (
    select
      case
        when v_kind = 'cash' then (select pg_catalog.count(*) from ce_filtered)
        when v_kind = 'receivables' then (select pg_catalog.count(*) from receivables)
        else (select pg_catalog.count(*) from ob_filtered)
      end as total
  )
  select pg_catalog.jsonb_build_object(
    'status', case when c.total > c_max_rows then 'too_large' else 'ok' end,
    'company_id', p_company_id,
    'kind', v_kind,
    'business_date', v_today,
    'timezone', v_timezone,
    'filters', pg_catalog.jsonb_build_object(
      'date_from', p_date_from,
      'date_to', p_date_to,
      'origin', v_origin,
      'obligation_status', v_ob_status,
      'acquisition_id', p_acquisition_id
    ),
    'total', c.total,
    'max_rows', c_max_rows,
    'items', case
      when c.total > c_max_rows then '[]'::jsonb
      when v_kind = 'receivables' then coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'delivery_date', r.delivery_date,
              'customer_name', r.customer_name,
              'description', (
                select pg_catalog.string_agg(l.title, ', ' order by l.line_order)
                from public.sale_lines l
                where l.company_id = r.company_id and l.sale_id = r.id
              ),
              'charged_amount_cents', r.charged_amount_cents,
              'received_cents', r.received_cents,
              'remaining_cents', r.remaining_cents,
              'due_date', (
                -- Como na ficha, a redução abate primeiro as parcelas mais antigas.
                -- Uma parcela ainda tem saldo se as posteriores não cobrem todo o restante.
                select pg_catalog.min(i.due_date)
                from (
                  select inst.due_date,
                    pg_catalog.sum(greatest(inst.expected_amount_cents - inst.received_amount_cents, 0))
                      over (order by inst.due_date, inst.sequence_number, inst.id
                            rows between 1 following and unbounded following) as later_cents
                  from public.sale_installments inst
                  where inst.company_id = r.company_id and inst.sale_id = r.id
                    and inst.expected_amount_cents > inst.received_amount_cents
                ) i
                where coalesce(i.later_cents, 0) < r.remaining_cents
              ),
              'status', case
                when r.effective_cents = 0 then 'cancelled'
                when r.remaining_cents = 0 then 'received'
                when r.received_cents = 0 then 'open'
                else 'partially_received'
              end
            )
            order by r.delivery_date desc, r.recorded_at desc, r.id desc
          )
          from receivables r
        ),
        '[]'::jsonb
      )
      when v_kind = 'cash' then coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', p.id,
              'effective_date', p.effective_date,
              'entry_direction', p.entry_direction,
              'entry_origin', p.entry_origin,
              'amount_cents', p.amount_cents,
              'description', p.description,
              'payment_method', p.payment_method
            )
            order by p.rn
          )
          from ce_paged p
        ),
        '[]'::jsonb
      )
      else coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', p.id,
              'obligation_origin', p.obligation_origin,
              'status', p.status,
              'is_overdue', p.is_overdue,
              'description', p.description,
              'original_amount_cents', p.original_amount_cents,
              'remaining_amount_cents', p.remaining_amount_cents,
              'due_date', coalesce(p.due_date::text, p.due_month),
              'counterparty_name', p.counterparty_name
            )
            order by p.rn
          )
          from ob_paged p
        ),
        '[]'::jsonb
      )
    end
  )
  into v_result
  from counted c;

  return v_result;
end;
$$;

revoke all on function public.export_company_financial_entries(
  uuid, text, date, date, text, text, uuid
) from public, anon, authenticated;

grant execute on function public.export_company_financial_entries(
  uuid, text, date, date, text, text, uuid
) to authenticated;

-- Incluir o novo comando sem remover os de outras frentes (inclusive GAR-01).
do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := pg_get_functiondef(fn);
    if strpos(ddl,'''confirm_opening'',') = 0 or strpos(ddl,'if v_command_type = ''confirm_opening'' then') = 0 then
      raise exception 'Revisar lista e guarda de reconciliação de %', fn;
    end if;
    ddl := replace(ddl,'''confirm_opening'',','''record_opening_settlement'', ''confirm_opening'',');
    ddl := replace(ddl,'if v_command_type = ''confirm_opening'' then',
      'if v_command_type in (''confirm_opening'', ''record_opening_settlement'') then');
    execute ddl;
  end loop;
end $$;
