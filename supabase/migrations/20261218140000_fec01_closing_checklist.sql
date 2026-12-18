-- FEC-01: lista mensal calculada no servidor. Reusa as leituras de DRE, reserva e regime.
create function internal.sale_invoice_was_reported(p_company_id uuid, p_sale_id uuid, p_invoice_issued boolean)
returns boolean language sql stable set search_path = pg_catalog as $$
  -- OBR-01 guarda a declaração explícita, inclusive "não emiti", no comando concluído.
  select p_invoice_issued or exists (
    select 1 from internal.command_executions e where e.company_id = p_company_id
      and e.command_type = 'correct_sale_invoice' and e.request_payload->>'saleId' = p_sale_id::text
  )
$$;

revoke all on function internal.sale_invoice_was_reported(uuid,uuid,boolean) from public, anon, authenticated, service_role;

-- get_sale_detail é security invoker e não alcança o schema internal. Este atalho confere o vínculo.
create function public.query_sale_invoice_reported(p_company_id uuid, p_sale_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select internal.sale_invoice_was_reported(s.company_id, s.id, s.invoice_issued)
  from public.sales s
  where s.company_id = p_company_id and s.id = p_sale_id and exists (
    select 1 from public.company_memberships m
    where m.company_id = s.company_id and m.user_id = auth.uid() and m.status = 'active'
  )
$$;

revoke all on function public.query_sale_invoice_reported(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.query_sale_invoice_reported(uuid,uuid) to authenticated;

do $$
declare
  ddl text := pg_get_functiondef('public.get_sale_detail(uuid,uuid)'::regprocedure);
  anchor text := '''invoice_issued'', v_sale.invoice_issued,';
begin
  if strpos(ddl, anchor) = 0 then
    raise exception 'FEC-01: revisar detalhe da nota fiscal OBR-01';
  end if;
  execute replace(ddl, anchor, anchor || $patch$
    'invoice_reported', public.query_sale_invoice_reported(p_company_id, v_sale.id),
$patch$);
end $$;

create function internal.month_closing_items(p_company_id uuid, p_year integer, p_month integer)
returns jsonb
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  month_start date := make_date(p_year, p_month, 1);
  next_month date := (month_start + interval '1 month')::date;
  today date;
  through_day date;
  mei_start date;
  das_missing bigint;
  das_unpaid bigint;
  opening_balances jsonb := '[]'::jsonb;
  fiscal jsonb;
  dre jsonb;
  dre_gaps jsonb;
  revenue_month text;
  reserve_missing bigint := 0;
  fiscal_attention boolean;
  legacy_missing_cost bigint;
begin
  select r.business_date into strict today
  from public.companies c
  cross join lateral internal.resolve_company_business_date(c.timezone, now()) r
  where c.id = p_company_id;
  through_day := least(today, next_month - 1);
  mei_start := internal.obligation_mei_start(p_company_id, through_day);
  select count(*) into das_missing from internal.obligation_items(p_company_id, today, mei_start)
  where kind = 'das_missing' and period = month_start;
  select count(*) into das_unpaid from public.financial_obligations
  where company_id = p_company_id and expense_category = 'das_mei' and status in ('open', 'partially_paid')
    and competence_date >= month_start and competence_date < next_month;
  if exists (select 1 from public.company_openings where company_id = p_company_id and reference_date <= through_day) then
    opening_balances := public.query_opening_settlements(p_company_id)->'balances';
  end if;
  fiscal := internal.compute_fiscal_revenue(p_company_id, p_year, through_day, false);
  select coalesce((select m->>'revenueCents' from jsonb_array_elements(fiscal->'months') m
    where m->>'month' = to_char(month_start, 'YYYY-MM')), '0') into revenue_month;
  fiscal_attention := coalesce(fiscal->>'regime' = 'mei'
    and (fiscal->>'revenueCents')::bigint::numeric * 100 > (fiscal->>'limitCents')::bigint::numeric * 80, false);

  if exists (select 1 from public.tax_reserve_rates where company_id = p_company_id and start_month <= month_start) then
    reserve_missing := coalesce((public.query_cash_boxes(p_company_id, month_start)->>'missing')::bigint, 0);
  end if;
  dre := public.query_income_statement(p_company_id, month_start, month_start)#>'{months,0}';
  dre_gaps := dre->'gaps';
  select count(*) into legacy_missing_cost from public.legacy_sales_records
  where company_id = p_company_id and competence_year = p_year and competence_month = p_month
    and total_cost_cents is null;

  return (
    with purchases as (
      select a.id, a.contracted_amount_cents, a.cost_allocated_at,
        count(i.id) as units, count(i.allocated_cost_cents) as allocated_units
      from public.acquisitions a
      left join public.inventory_items i on i.company_id = a.company_id and i.origin_acquisition_id = a.id
      where a.company_id = p_company_id and a.status in ('open', 'closed')
        and a.competence_date >= month_start and a.competence_date < next_month
      group by a.id
    ), obligations as (
      select o.* from public.financial_obligations o
      where o.company_id = p_company_id and o.status <> 'cancelled'
    ), month_expenses as (
      select o.* from obligations o where o.obligation_origin = 'general_expense'
        and o.competence_date >= month_start and o.competence_date < next_month
    ), sales as (
      select s.* from public.sales s where s.company_id = p_company_id
        and s.competence_year = p_year and s.competence_month = p_month
    ), active_docs as (
      select d.* from public.documents d where d.company_id = p_company_id
        and not exists (select 1 from public.document_archives a where a.company_id = d.company_id and a.document_id = d.id)
    ), items(position, key, target, quantity, issue, detail) as (
      values
        (1, 'sales_cost', 'sales', legacy_missing_cost + (select count(distinct sl.sale_id) from public.sale_lines sl
          where sl.company_id = p_company_id and sl.competence_year = p_year and sl.competence_month = p_month
            and (sl.cost_state <> 'known' or sl.total_cost_cents is null or sl.profit_cents is null)),
          'attention', null::jsonb),
        (2, 'purchase_allocation', 'purchases', (select count(*) from purchases
          where contracted_amount_cents is not null and cost_allocated_at is null and units > 0 and allocated_units = 0),
          'block', null),
        (3, 'purchase_cost', 'purchases', (select count(*) from purchases
          where units = 0 or ((contracted_amount_cents is null or cost_allocated_at is not null or allocated_units > 0)
            and units > allocated_units)), 'attention', null),
        (4, 'payables', 'payables', (select count(*) from obligations
          where status in ('open', 'partially_paid') and expense_category is distinct from 'das_mei'
            and (competence_date >= month_start and competence_date < next_month or due_date <= through_day)),
          'attention', null),
        (5, 'das', 'das', das_missing + das_unpaid, 'attention',
          jsonb_build_object('missing', das_missing, 'unpaid', das_unpaid)),
        (6, 'receivables', 'receivables', (select count(*) from public.sales s
          cross join lateral (select s.charged_amount_cents - s.cancelled_receivable_cents
            - s.carried_reservation_deposit_cents - s.direct_receipts_gross_cents as remaining) balance
          where s.company_id = p_company_id and s.delivery_date < next_month and balance.remaining > 0
            and (s.delivery_date >= month_start or balance.remaining > (
              -- O cancelamento reduz as primeiras parcelas, como na lista de vendas.
              select coalesce(sum(i.expected_amount_cents - i.received_amount_cents), 0)
              from public.sale_installments i where i.company_id = s.company_id and i.sale_id = s.id
                and i.due_date > through_day
            ))), 'attention', null),
        (7, 'expense_category', 'expenses', (select count(*) from month_expenses where expense_category is null), 'attention', null),
        (8, 'sale_invoice', 'sales', (select count(*) from sales s
          where not internal.sale_invoice_was_reported(s.company_id, s.id, s.invoice_issued)), 'attention', null),
        (9, 'expense_receipt', 'expense_receipts', (select count(*) from month_expenses o
          where o.paid_amount_cents > 0 and not exists (
            select 1 from active_docs d where d.document_type in ('payment_receipt', 'tax_receipt')
              and (d.obligation_id = o.id or exists (
                select 1 from public.cash_entries c join public.financial_settlements s
                  on s.company_id = c.company_id and s.id = c.settlement_id
                where c.company_id = o.company_id and c.id = d.cash_entry_id and s.obligation_id = o.id
              ))
          )), 'attention', null),
        (10, 'purchase_document', 'purchases', (select count(*) from purchases p
          where not exists (select 1 from active_docs d where d.acquisition_id = p.id
            and d.document_type in ('purchase_invoice', 'purchase_receipt', 'payment_receipt', 'xml'))), 'attention', null),
        (11, 'tax_reserve', 'tax_reserve', (reserve_missing > 0)::integer, 'attention',
          jsonb_build_object('missingCents', reserve_missing::text)),
        (12, 'mei_revenue', 'mei_revenue', fiscal_attention::integer, 'attention',
          jsonb_build_object('monthCents', revenue_month, 'yearCents', fiscal->>'revenueCents',
            'limitCents', case when fiscal->>'regime' = 'mei' then fiscal->>'limitCents' end)),
        (13, 'long_testing', 'inventory', (select count(*) from public.inventory_items i
          cross join lateral (select max(e.business_date) as entered_on from public.inventory_item_events e
            where e.company_id = i.company_id and e.item_id = i.id and e.cycle_number = i.current_cycle_number
              and e.new_status = 'in_testing' and e.previous_status is distinct from e.new_status) transition
          where i.company_id = p_company_id and i.operational_status = 'in_testing'
            and transition.entered_on < through_day - 30), 'attention', null),
        (14, 'income_statement', 'income_statement',
          (dre_gaps->>'unknownCostUnits')::bigint + (dre_gaps->>'unknownCostAdjustments')::bigint
          + (dre_gaps->>'unknownCostDisposals')::bigint
          + (dre_gaps->>'legacyRecords')::bigint + ((dre_gaps->>'retainedDepositsCents')::bigint > 0)::integer,
          'attention', jsonb_build_object('resultCents', dre->>'resultCents', 'gaps', dre_gaps)),
        (15, 'opening_payables', 'opening', (select count(*) from jsonb_array_elements(opening_balances) b
          where b->>'nature' = 'payable' and (b->>'remainingCents')::bigint > 0
            and coalesce(left(b->>'dueDate', 7) <= to_char(month_start, 'YYYY-MM'), true)), 'attention', null),
        (16, 'opening_receivables', 'opening', (select count(*) from jsonb_array_elements(opening_balances) b
          where b->>'nature' = 'receivable' and (b->>'remainingCents')::bigint > 0), 'attention', null)
    )
    select jsonb_agg(jsonb_build_object('key', key, 'target', target,
      'status', case when quantity > 0 then issue else 'ok' end, 'count', quantity, 'detail', detail)
      order by position) from items
  );
end $$;

revoke all on function internal.month_closing_items(uuid,integer,integer) from public, anon, authenticated, service_role;

-- Acrescenta a lista à mesma revisão que já verifica prazo, duplicidade e divergências do BI-01.
do $$
declare
  ddl text := replace(pg_get_functiondef('public.review_bi01_period_closing(uuid,text,integer,integer)'::regprocedure),E'\r\n',E'\n');
  anchor text := '  v_can_close := (pg_catalog.jsonb_array_length(v_blocking_reasons) = 0);';
begin
  if strpos(ddl, anchor) = 0 or strpos(ddl, '''can_close'', v_can_close,') = 0
    or strpos(ddl, '  v_current_key text;') = 0 then
    raise exception 'FEC-01: revisar contrato da conferência BI-01';
  end if;
  ddl := replace(ddl, '  v_current_key text;', '  v_current_key text; v_checklist jsonb;');
  ddl := replace(ddl, anchor, $patch$
  v_checklist := internal.month_closing_items(p_company_id, p_competence_year, p_competence_month);
$patch$ || anchor);
  execute replace(ddl, '''can_close'', v_can_close,', $patch$
    'can_close', v_can_close,
    'checklist', v_checklist,
    'checklist_blocked', v_checklist @> '[{"status":"block"}]'::jsonb,
    'checklist_fingerprint', internal.compute_command_request_hash(jsonb_build_object('items', v_checklist)),
$patch$);
end $$;

create function public.query_month_closing_checklist(p_company_id uuid, p_year integer, p_month integer)
returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select jsonb_build_object('items', review->'checklist', 'fingerprint', review->'checklist_fingerprint',
    'canClose', (review->>'can_close')::boolean and not (review->>'checklist_blocked')::boolean,
    'blockingReasons', review->'blocking_reasons')
  from public.review_bi01_period_closing(p_company_id, 'operational', p_year, p_month) review
$$;

revoke all on function public.query_month_closing_checklist(uuid,integer,integer) from public, anon, authenticated, service_role;
grant execute on function public.query_month_closing_checklist(uuid,integer,integer) to authenticated;

-- Mantém a chave e o recibo do BI-01. O replay ocorre antes da conferência dos dados vivos.
do $$
declare
  ddl text := replace(pg_get_functiondef(
    'public.confirm_bi01_period_closing(uuid,text,text,integer,integer,text,boolean,boolean,text)'::regprocedure
  ),E'\r\n',E'\n');
  gate text := '  insert into public.monthly_period_closings (';
  payload_anchor text := '  -- 1. Idempotência e serialização por chave';
begin
  -- A assinatura gerada contém casts de defaults. Use o cabeçalho inteiro antes do RETURNS.
  if strpos(ddl, gate) = 0 or strpos(ddl, payload_anchor) = 0 or strpos(ddl, '  v_note text;') = 0
    or strpos(ddl, 'RETURNS jsonb') = 0 then
    raise exception 'FEC-01: revisar contrato da confirmação BI-01';
  end if;
  ddl := $signature$CREATE FUNCTION public.confirm_bi01_period_closing_with_checklist(
    p_company_id uuid, p_idempotency_key text, p_source text, p_competence_year integer,
    p_competence_month integer, p_expected_evidence_fingerprint text, p_zero_activity_verified boolean,
    p_general_expenses_coverage_attested boolean, p_note text, p_checklist_fingerprint text,
    p_checklist_acknowledged boolean
  )
$signature$ || substr(ddl, strpos(ddl, 'RETURNS jsonb'));
  ddl := replace(ddl, '  v_note text;', '  v_note text; v_checklist jsonb;');
  ddl := replace(ddl, payload_anchor, $patch$
  if p_checklist_fingerprint is not null then
    v_request_payload := v_request_payload || jsonb_build_object(
      'checklist_fingerprint', p_checklist_fingerprint, 'checklist_acknowledged', coalesce(p_checklist_acknowledged, false));
  end if;

$patch$ || payload_anchor);
  ddl := replace(ddl, gate, $patch$
  -- A lista só vale para quem a conferiu. Sem fingerprint, o fechamento é o do BI-01.
  if p_checklist_fingerprint is not null then
    v_checklist := internal.month_closing_items(p_company_id, p_competence_year, p_competence_month);
    if v_checklist @> '[{"status":"block"}]'::jsonb then
      raise exception 'month_closing_checklist_blocked' using errcode = 'P0409';
    end if;
    if p_checklist_fingerprint is distinct from
      internal.compute_command_request_hash(jsonb_build_object('items', v_checklist)) then
      raise exception 'closing_evidence_stale: month checklist changed' using errcode = 'P0409';
    end if;
    if v_checklist @> '[{"status":"attention"}]'::jsonb then
      if not coalesce(p_checklist_acknowledged, false) or coalesce(v_note, '') !~ '[^[:space:]]' then
        raise exception 'month_closing_justification_required' using errcode = '22023';
      end if;
      if char_length(v_note) > 300 then
        raise exception 'month_closing_justification_too_long' using errcode = '22023';
      end if;
    end if;
  end if;
$patch$ || gate);
  execute ddl;
end $$;

revoke all on function public.confirm_bi01_period_closing_with_checklist(
  uuid,text,text,integer,integer,text,boolean,boolean,text,text,boolean
) from public, anon, authenticated, service_role;
grant execute on function public.confirm_bi01_period_closing_with_checklist(
  uuid,text,text,integer,integer,text,boolean,boolean,text,text,boolean
) to authenticated;

-- Chamadas antigas continuam reconciliáveis e fecham como antes do FEC-01.
create or replace function public.confirm_bi01_period_closing(
  p_company_id uuid, p_idempotency_key text, p_source text, p_competence_year integer,
  p_competence_month integer, p_expected_evidence_fingerprint text, p_zero_activity_verified boolean default false,
  p_general_expenses_coverage_attested boolean default false, p_note text default null
) returns jsonb language sql security definer set search_path = pg_catalog as $$
  select public.confirm_bi01_period_closing_with_checklist(p_company_id, p_idempotency_key, p_source, p_competence_year,
    p_competence_month, p_expected_evidence_fingerprint, p_zero_activity_verified,
    p_general_expenses_coverage_attested, p_note, null, false)
$$;

notify pgrst, 'reload schema';
