-- BI-03: leitor somente leitura dos fatos de desempenho das aquisições (RF-11 §3.11.3 e §4.3).
--
-- Migration estritamente aditiva sobre 20261212050000_bi02_rankings_readers.sql:
-- - Somente leitura. Não altera tabelas, índices, comandos de escrita nem os leitores da BI-01/BI-02.
-- - SECURITY INVOKER: o RLS de cada tabela continua valendo; a função ainda exige sessão autenticada
--   e vínculo ativo com a empresa.
-- - STABLE e uma única chamada: todas as coleções saem do mesmo snapshot do comando.
-- - Nenhum fato é recortado por competência de aquisição, mês ou período: o recorte de lotes é do domínio.
-- - Cada coleção tem limite explícito por entidade-pai (venda, troca e reserva vêm sempre inteiras) e é
--   listada em `truncated_collections` quando há mais linhas que o limite.
-- - `read_gaps` lista provas que não fecham (registro de origem sem lançamento de caixa correspondente,
--   saldo de obrigação divergente, saída de unidade sem fato de saída).
-- - Contraprestação em itens não existe no modelo canônico: nada é derivado nem emitido sobre ela.
-- - Valores monetários em centavos exatos como texto decimal (`::text`), como na BI-01.

create or replace function public.query_bi03_acquisition_dataset(
  p_company_id uuid,
  p_max_rows integer default 5000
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
  v_result jsonb := '{}'::jsonb;
  v_truncated text[] := array[]::text[];
  v_gaps jsonb;
  v_rows jsonb;
  v_count bigint;
  v_sale_ids uuid[];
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

  if p_max_rows is null or p_max_rows < 1 or p_max_rows > 20000 then
    raise exception 'max_rows must be between 1 and 20000'
      using errcode = '22023';
  end if;

  select c.timezone
    into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  -- ---------------------------------------------------------------------------
  -- Aquisições (sem recorte: o domínio escolhe os lotes comparados)
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by a.competence_date, a.id) as rn,
      pg_catalog.jsonb_build_object(
        'acquisition_id', a.id,
        'title', a.title,
        'acquisition_type', a.acquisition_type,
        'competence_date', pg_catalog.to_char(a.competence_date, 'YYYY-MM-DD'),
        'contracted_amount_cents', a.contracted_amount_cents::text,
        'counterparty_name', (
          select o.counterparty_name
          from public.financial_obligations o
          where o.company_id = a.company_id
            and o.origin_acquisition_id = a.id
            and o.obligation_origin = 'acquisition_supplier'
            and o.counterparty_name is not null
          order by o.recorded_at, o.id
          limit 1
        )
      ) as j
    from public.acquisitions a
    where a.company_id = p_company_id
    order by a.competence_date, a.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('acquisitions', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'acquisitions'); end if;

  -- ---------------------------------------------------------------------------
  -- Obrigações e baixas. Custo direto herda a aquisição de origem da unidade.
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by o.id) as rn,
      pg_catalog.jsonb_build_object(
        'obligation_id', o.id,
        'origin_acquisition_id', coalesce(o.origin_acquisition_id, i.origin_acquisition_id),
        'origin', o.obligation_origin,
        'original_amount_cents', o.original_amount_cents::text,
        'status', o.status,
        'due_date', pg_catalog.to_char(o.due_date, 'YYYY-MM-DD'),
        'settlements', coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'settlement_id', s.id,
                'cash_entry_id', ce.id,
                'settlement_date', pg_catalog.to_char(s.settlement_date, 'YYYY-MM-DD'),
                'amount_cents', s.amount_cents::text
              )
              order by s.settlement_date, s.id
            )
            from public.financial_settlements s
            left join public.cash_entries ce
              on ce.company_id = s.company_id
             and ce.settlement_id = s.id
            where s.company_id = o.company_id
              and s.obligation_id = o.id
          ),
          '[]'::jsonb
        )
      ) as j
    from public.financial_obligations o
    left join public.inventory_items i
      on i.company_id = o.company_id
     and i.id = o.origin_item_id
    where o.company_id = p_company_id
      and o.obligation_origin <> 'general_expense'
    order by o.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('obligations', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'obligations'); end if;

  -- ---------------------------------------------------------------------------
  -- Unidades e descendentes: custo do ciclo atual (base + custos diretos, como NEG-04) e data de saída.
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by i.id) as rn,
      pg_catalog.jsonb_build_object(
        'item_id', i.id,
        'title', i.title,
        'origin_acquisition_id', i.origin_acquisition_id,
        'origin_exchange_id', i.origin_exchange_id,
        'operational_status', i.operational_status,
        'carried_cost_cents', (
          case
            when i.current_cycle_number = 1 then i.allocated_cost_cents
            else cy.base_cost_cents
          end
          + coalesce(
            (
              select pg_catalog.sum(ce.amount_cents)
              from public.item_cost_entries ce
              where ce.company_id = i.company_id
                and ce.item_id = i.id
                and ce.cycle_number = i.current_cycle_number
            ),
            0
          )
        )::bigint::text,
        'exit_date', pg_catalog.to_char(
          case i.operational_status
            when 'sold' then (
              select pg_catalog.max(sl.delivery_date)
              from public.sale_lines sl
              where sl.company_id = i.company_id
                and sl.item_id = i.id
                and sl.item_cycle_number = i.current_cycle_number
            )
            when 'traded' then (
              select pg_catalog.max(x.exchange_date)
              from public.exchange_lines el
              join public.exchanges x
                on x.company_id = el.company_id
               and x.id = el.exchange_id
              where el.company_id = i.company_id
                and el.item_id = i.id
                and el.direction = 'out'
            )
            when 'discarded' then (
              select pg_catalog.max(d.disposal_date)
              from public.inventory_item_disposals d
              where d.company_id = i.company_id
                and d.item_id = i.id
                and d.cycle_number = i.current_cycle_number
            )
          end,
          'YYYY-MM-DD'
        ),
        'listed_price_cents', i.listed_price_cents::text
      ) as j
    from public.inventory_items i
    left join public.inventory_item_cycles cy
      on cy.company_id = i.company_id
     and cy.item_id = i.id
     and cy.cycle_number = i.current_cycle_number
    where i.company_id = p_company_id
    order by i.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('items', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'items'); end if;

  -- ---------------------------------------------------------------------------
  -- Vendas: o limite é por venda e cada venda vem com todas as linhas (kit nunca é cortado).
  -- ---------------------------------------------------------------------------
  select coalesce(pg_catalog.array_agg(q.id order by q.id), array[]::uuid[])
    into v_sale_ids
  from (
    select s.id
    from public.sales s
    where s.company_id = p_company_id
    order by s.id
    limit p_max_rows + 1
  ) q;
  if pg_catalog.cardinality(v_sale_ids) > p_max_rows then
    v_truncated := pg_catalog.array_append(v_truncated, 'sales');
    v_sale_ids := v_sale_ids[1:p_max_rows];
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'sale_id', sl.sale_id,
        'sale_line_id', sl.id,
        'item_id', sl.item_id,
        'sku', sl.sku,
        'title', sl.title,
        'category', sl.category,
        'condition', sl.condition,
        'item_cycle_number', sl.item_cycle_number,
        'delivery_date', pg_catalog.to_char(sl.delivery_date, 'YYYY-MM-DD'),
        'competence_year', sl.competence_year,
        'competence_month', sl.competence_month,
        'sales_channel', s.sales_channel,
        'origin_acquisition_id', sl.origin_acquisition_id,
        'origin_acquisition_title', sl.origin_acquisition_title,
        'origin_acquisition_competence_date', pg_catalog.to_char(sl.origin_acquisition_competence_date, 'YYYY-MM-DD'),
        'origin_exchange_id', sl.origin_exchange_id,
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
      order by sl.delivery_date, sl.sale_id, sl.line_order, sl.id
    ),
    '[]'::jsonb
  )
    into v_rows
  from public.sale_lines sl
  join public.sales s
    on s.company_id = sl.company_id
   and s.id = sl.sale_id
  where sl.company_id = p_company_id
    and sl.sale_id = any (v_sale_ids);
  v_result := v_result || pg_catalog.jsonb_build_object('sale_units', v_rows);

  -- Recebíveis em aberto pela mesma conta canônica da consulta de vendas (NEG-02/NEG-04).
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'receivable_id', s.id,
        'sale_id', s.id,
        'open_amount_cents', (
          s.charged_amount_cents - s.cancelled_receivable_cents
          - (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents)
        )::bigint::text,
        'due_date', (
          select pg_catalog.to_char(pg_catalog.min(inst.due_date), 'YYYY-MM-DD')
          from public.sale_installments inst
          where inst.company_id = s.company_id
            and inst.sale_id = s.id
            and inst.expected_amount_cents > inst.received_amount_cents
        )
      )
      order by s.id
    ),
    '[]'::jsonb
  )
    into v_rows
  from public.sales s
  where s.company_id = p_company_id
    and s.id = any (v_sale_ids)
    and s.charged_amount_cents - s.cancelled_receivable_cents
      - (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents) > 0;
  v_result := v_result || pg_catalog.jsonb_build_object('receivables', v_rows);

  -- ---------------------------------------------------------------------------
  -- Ajustes, recuperações de encargo e descartes (NEG-04)
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by a.effective_date, a.id) as rn,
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
              order by sal.sale_line_id
            )
            from public.sale_adjustment_lines sal
            join public.sale_lines sl
              on sl.company_id = sal.company_id
             and sl.id = sal.sale_line_id
            where sal.company_id = a.company_id
              and sal.adjustment_id = a.id
          ),
          '[]'::jsonb
        )
      ) as j
    from public.sale_adjustments a
    where a.company_id = p_company_id
    order by a.effective_date, a.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('adjustments', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'adjustments'); end if;

  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by r.effective_date, r.id) as rn,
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
      ) as j
    from public.sale_charge_recoveries r
    where r.company_id = p_company_id
    order by r.effective_date, r.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('charge_recoveries', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'charge_recoveries'); end if;

  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by d.disposal_date, d.event_id) as rn,
      pg_catalog.jsonb_build_object(
        'event_id', d.event_id,
        'item_id', d.item_id,
        'sku', i.sku,
        'title', i.title,
        'category', i.category,
        'condition', i.condition,
        'cycle_number', d.cycle_number,
        'origin_acquisition_id', i.origin_acquisition_id,
        'disposal_date', pg_catalog.to_char(d.disposal_date, 'YYYY-MM-DD'),
        'competence_year', d.competence_year,
        'competence_month', d.competence_month,
        'cost_state', d.cost_state,
        'managerial_loss_cents', d.management_loss_cents::text,
        'cash_impact_cents', '0',
        'reason', coalesce(d.reason_note, d.reason_code)
      ) as j
    from public.inventory_item_disposals d
    join public.inventory_items i
      on i.company_id = d.company_id
     and i.id = d.item_id
    where d.company_id = p_company_id
    order by d.disposal_date, d.event_id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('disposals', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'disposals'); end if;

  -- ---------------------------------------------------------------------------
  -- Caixa: cada lançamento persistido uma única vez, em qualquer data.
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by ce.effective_date, ce.id) as rn,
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
      ) as j
    from public.cash_entries ce
    where ce.company_id = p_company_id
    order by ce.effective_date, ce.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('cash_entries', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'cash_entries'); end if;

  -- ---------------------------------------------------------------------------
  -- Trocas e reservas, cada uma com o conjunto inteiro de unidades
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by x.exchange_date, x.id) as rn,
      pg_catalog.jsonb_build_object(
        'exchange_id', x.id,
        'exchange_date', pg_catalog.to_char(x.exchange_date, 'YYYY-MM-DD'),
        'origin_acquisition_id', x.origin_acquisition_id,
        'delivered_item_ids', coalesce(
          (
            select pg_catalog.jsonb_agg(el.item_id order by el.line_order, el.item_id)
            from public.exchange_lines el
            where el.company_id = x.company_id and el.exchange_id = x.id and el.direction = 'out'
          ),
          '[]'::jsonb
        ),
        'received_item_ids', coalesce(
          (
            select pg_catalog.jsonb_agg(el.item_id order by el.line_order, el.item_id)
            from public.exchange_lines el
            where el.company_id = x.company_id and el.exchange_id = x.id and el.direction = 'in'
          ),
          '[]'::jsonb
        )
      ) as j
    from public.exchanges x
    where x.company_id = p_company_id
    order by x.exchange_date, x.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('exchanges', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'exchanges'); end if;

  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by r.id) as rn,
      pg_catalog.jsonb_build_object(
        'reservation_id', r.id,
        'status', r.status,
        'retention_confirmed', (r.retained_amount_cents > 0 and r.retention_confirmed_at is not null),
        -- Data de negócio em que o sinal deixou de ser devolvível, no fuso da empresa.
        'release_date', pg_catalog.to_char(
          (case
            when r.status = 'converted' then r.converted_at
            when r.retained_amount_cents > 0 then r.retention_confirmed_at
          end at time zone v_timezone)::date,
          'YYYY-MM-DD'
        ),
        'item_ids', coalesce(
          (
            select pg_catalog.jsonb_agg(ri.item_id order by ri.item_id)
            from public.reservation_items ri
            where ri.company_id = r.company_id and ri.reservation_id = r.id
          ),
          '[]'::jsonb
        )
      ) as j
    from public.reservations r
    where r.company_id = p_company_id
    order by r.id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('reservations', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'reservations'); end if;

  -- ---------------------------------------------------------------------------
  -- Compromissos sem quitação comprovada: custo direto e frete sem obrigação, encargo de venda em aberto.
  -- ---------------------------------------------------------------------------
  select
    coalesce(pg_catalog.jsonb_agg(q.j order by q.rn) filter (where q.rn <= p_max_rows), '[]'::jsonb),
    pg_catalog.count(*)
    into v_rows, v_count
  from (
    select
      pg_catalog.row_number() over (order by c.kind, c.commitment_id) as rn,
      pg_catalog.jsonb_build_object(
        'commitment_id', c.commitment_id,
        'kind', c.kind,
        'amount_cents', c.amount_cents::text,
        'acquisition_id', c.acquisition_id,
        'sale_id', c.sale_id
      ) as j
    from (
      select
        ce.id as commitment_id,
        'direct_cost_payment_unproven'::text as kind,
        ce.amount_cents,
        i.origin_acquisition_id as acquisition_id,
        null::uuid as sale_id
      from public.item_cost_entries ce
      join public.inventory_items i
        on i.company_id = ce.company_id
       and i.id = ce.item_id
      where ce.company_id = p_company_id
        and ce.amount_cents > 0
        and not exists (
          select 1
          from public.financial_obligations o
          where o.company_id = ce.company_id
            and o.origin_cost_entry_id = ce.id
            and o.status <> 'cancelled'
        )
      union all
      select
        a.id,
        'freight_payment_unproven',
        a.direct_freight_cents,
        a.id,
        null::uuid
      from public.acquisitions a
      where a.company_id = p_company_id
        and a.freight_mode = 'additional'
        and a.direct_freight_cents > 0
        and not exists (
          select 1
          from public.financial_obligations o
          where o.company_id = a.company_id
            and o.origin_acquisition_id = a.id
            and o.obligation_origin = 'acquisition_freight'
            and o.status <> 'cancelled'
        )
      union all
      select
        sc.id,
        'sale_charge_open',
        sc.original_amount_cents - sc.withheld_amount_cents - sc.paid_separately_cents,
        null::uuid,
        sc.sale_id
      from public.sale_charges sc
      where sc.company_id = p_company_id
        and sc.original_amount_cents - sc.withheld_amount_cents - sc.paid_separately_cents > 0
    ) c
    order by c.kind, c.commitment_id
    limit p_max_rows + 1
  ) q;
  v_result := v_result || pg_catalog.jsonb_build_object('commitments', v_rows);
  if v_count > p_max_rows then v_truncated := pg_catalog.array_append(v_truncated, 'commitments'); end if;

  -- ---------------------------------------------------------------------------
  -- Provas que não fecham (contagem exata; identificadores apenas como amostra)
  -- ---------------------------------------------------------------------------
  with gaps as (
    select 'settlement_without_cash'::text as code, s.id
    from public.financial_settlements s
    join public.financial_obligations o
      on o.company_id = s.company_id and o.id = s.obligation_id
    where s.company_id = p_company_id
      and o.obligation_origin <> 'general_expense'
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = s.company_id and ce.settlement_id = s.id
          and ce.amount_cents = s.amount_cents and ce.effective_date = s.settlement_date
      )
    union all
    select 'obligation_balance_mismatch', o.id
    from public.financial_obligations o
    where o.company_id = p_company_id
      and o.obligation_origin <> 'general_expense'
      and o.paid_amount_cents <> coalesce(
        (
          select pg_catalog.sum(s.amount_cents)
          from public.financial_settlements s
          where s.company_id = o.company_id and s.obligation_id = o.id
        ),
        0
      )
    union all
    select 'reservation_payment_without_cash', p.id
    from public.reservation_payments p
    where p.company_id = p_company_id
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = p.company_id and ce.reservation_payment_id = p.id
          and ce.amount_cents = p.amount_cents and ce.effective_date = p.effective_date
      )
    union all
    select 'reservation_refund_without_cash', rf.id
    from public.reservation_refunds rf
    where rf.company_id = p_company_id
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = rf.company_id and ce.reservation_refund_id = rf.id
          and ce.amount_cents = rf.amount_cents and ce.effective_date = rf.effective_date
      )
    union all
    select 'sale_receipt_without_cash', sr.id
    from public.sale_receipts sr
    where sr.company_id = p_company_id
      and sr.net_cash_inflow_cents > 0
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = sr.company_id and ce.sale_receipt_id = sr.id
          and ce.amount_cents = sr.net_cash_inflow_cents and ce.effective_date = sr.effective_date
      )
    union all
    select 'charge_settlement_without_cash', cs.id
    from public.sale_charge_settlements cs
    where cs.company_id = p_company_id
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = cs.company_id and ce.sale_charge_settlement_id = cs.id
          and ce.amount_cents = cs.amount_cents and ce.effective_date = cs.effective_date
      )
    union all
    select 'sale_refund_without_cash', rf.id
    from public.sale_refunds rf
    where rf.company_id = p_company_id
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = rf.company_id and ce.sale_refund_id = rf.id
          and ce.amount_cents = rf.amount_cents and ce.effective_date = rf.effective_date
      )
    union all
    select 'charge_recovery_without_cash', cr.id
    from public.sale_charge_recoveries cr
    where cr.company_id = p_company_id
      and not exists (
        select 1 from public.cash_entries ce
        where ce.company_id = cr.company_id and ce.sale_charge_recovery_id = cr.id
          and ce.amount_cents = cr.amount_cents and ce.effective_date = cr.effective_date
      )
    union all
    select 'exchange_boot_without_cash', x.id
    from public.exchanges x
    where x.company_id = p_company_id
      and x.boot_received_cents > 0
      and x.boot_received_cents <> coalesce(
        (
          select pg_catalog.sum(ce.amount_cents)
          from public.cash_entries ce
          where ce.company_id = x.company_id and ce.origin_exchange_id = x.id
            and ce.entry_origin = 'exchange_boot_receipt'
        ),
        0
      )
    union all
    select 'sold_item_without_sale', i.id
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.operational_status = 'sold'
      and not exists (
        select 1 from public.sale_lines sl
        where sl.company_id = i.company_id and sl.item_id = i.id
          and sl.item_cycle_number = i.current_cycle_number
      )
    union all
    select 'traded_item_without_exchange', i.id
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.operational_status = 'traded'
      and not exists (
        select 1 from public.exchange_lines el
        where el.company_id = i.company_id and el.item_id = i.id and el.direction = 'out'
      )
    union all
    select 'discarded_item_without_disposal', i.id
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.operational_status = 'discarded'
      and not exists (
        select 1 from public.inventory_item_disposals d
        where d.company_id = i.company_id and d.item_id = i.id
          and d.cycle_number = i.current_cycle_number
      )
  ),
  summarized as (
    select
      g.code,
      pg_catalog.count(*) as total,
      (pg_catalog.array_agg(g.id order by g.id))[1:20] as sample_ids
    from gaps g
    group by g.code
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('code', s.code, 'count', s.total, 'sample_ids', s.sample_ids)
      order by s.code
    ),
    '[]'::jsonb
  )
    into v_gaps
  from summarized s;

  return v_result || pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'currency_code', 'BRL',
    'max_rows', p_max_rows,
    'truncated_collections', pg_catalog.to_jsonb(v_truncated),
    'read_gaps', v_gaps
  );
end;
$$;

revoke all on function public.query_bi03_acquisition_dataset(uuid, integer)
  from public, anon, authenticated;

grant execute on function public.query_bi03_acquisition_dataset(uuid, integer)
  to authenticated;
