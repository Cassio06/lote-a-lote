-- GAR-02. A categoria nova só é resolvida na execução das RPCs, após o commit.
alter type public.expense_category add value 'warranty';

alter table public.financial_obligations
  add column warranty_case_id uuid,
  add column sale_id uuid,
  add column warranty_cost_type text,
  add column warranty_cancel_reason text,
  add column warranty_cancel_execution_id uuid,
  add foreign key (company_id, sale_id, warranty_case_id)
    references public.warranty_cases(company_id, sale_id, id),
  add foreign key (company_id, warranty_cancel_execution_id)
    references internal.command_executions(company_id, id) deferrable initially deferred,
  add constraint warranty_cost_links check (
    (warranty_case_id is null and sale_id is null and warranty_cost_type is null
      and warranty_cancel_reason is null and warranty_cancel_execution_id is null)
    or (warranty_case_id is not null and sale_id is not null and warranty_cost_type is not null
      and warranty_cost_type in ('parts', 'shipping', 'service', 'replacement', 'other')
      and obligation_origin = 'general_expense' and expense_category is not null
      and expense_category::text = 'warranty' and recurring_template_id is null
      and ((status <> 'cancelled' and warranty_cancel_reason is null and warranty_cancel_execution_id is null)
        or (status = 'cancelled' and warranty_cancel_execution_id is not null and warranty_cancel_reason is not null
          and length(warranty_cancel_reason) between 1 and 500 and warranty_cancel_reason ~ '[^[:space:]]')))
  );

create index warranty_costs_by_sale on public.financial_obligations(company_id, sale_id, warranty_case_id)
  where warranty_case_id is not null;
create index warranty_costs_by_period on public.financial_obligations(company_id, competence_date)
  where warranty_case_id is not null and status <> 'cancelled';

create function public.manage_warranty_cost(
  p_company_id uuid, p_idempotency_key text, p_sale_id uuid, p_case_id uuid, p_event jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  attempt record;
  today date;
  cost_date date;
  due_on date;
  amount bigint;
  method text;
  target uuid;
  reason text;
  response jsonb;
  request jsonb := jsonb_build_object('saleId', p_sale_id, 'caseId', p_case_id, 'event', p_event);
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id, 'manage_warranty_cost', p_idempotency_key, request, actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;

  if not exists (select from public.warranty_cases w
    where w.company_id = p_company_id and w.sale_id = p_sale_id and w.id = p_case_id) then
    raise exception 'warranty_case_not_found' using errcode = '22023';
  end if;

  if p_event->>'action' = 'add' then
    select (now() at time zone c.timezone)::date into strict today from public.companies c where c.id = p_company_id;
    cost_date := (p_event->>'date')::date;
    due_on := (p_event->>'dueOn')::date;
    amount := (p_event->>'amountCents')::bigint;
    method := p_event->>'method';
    if cost_date is null or cost_date not between date '1970-01-01' and today
      or amount is null or amount not between 1 and 9007199254740991
      or jsonb_typeof(p_event->'description') is distinct from 'string'
      or length(btrim(p_event->>'description')) not between 1 and 240
      or (p_event->>'description') !~ '[^[:space:]]'
      or p_event->>'type' is null or p_event->>'type' not in ('parts', 'shipping', 'service', 'replacement', 'other')
      or (method is null) = (due_on is null) or btrim(method) = ''
      or (due_on is not null and not isfinite(due_on)) then
      raise exception 'invalid_warranty_cost' using errcode = '22023';
    end if;

    -- A baixa inicial e a despesa são gravadas pelo mesmo caminho do FIN-03.
    select (r.response_payload->>'obligation_id')::uuid into strict target
    from public.create_categorized_expense(
      p_company_id := p_company_id,
      p_expense_category := 'warranty',
      p_idempotency_key := 'gar02-' || attempt.execution_id,
      p_obligation_origin := 'general_expense',
      p_description := p_event->>'description',
      p_competence_date := cost_date,
      p_original_amount_cents := amount,
      p_due_date := due_on,
      p_initial_payment_cents := case when method is not null then amount end,
      p_initial_payment_date := case when method is not null then today end,
      p_payment_method := method
    ) r;

    update public.financial_obligations
    set warranty_case_id = p_case_id, sale_id = p_sale_id, warranty_cost_type = p_event->>'type'
    where company_id = p_company_id and id = target;
  elsif p_event->>'action' = 'cancel' then
    reason := btrim(p_event->>'reason');
    if jsonb_typeof(p_event->'reason') is distinct from 'string'
      or reason is null or length(reason) > 500 or reason !~ '[^[:space:]]' then
      raise exception 'warranty_cancel_reason_required' using errcode = '22023';
    end if;
    -- UPDATE disputa o mesmo lock da baixa e reavalia o saldo após uma baixa concorrente.
    update public.financial_obligations
    set status = 'cancelled', warranty_cancel_reason = reason, warranty_cancel_execution_id = attempt.execution_id,
      updated_at = now(), version = version + 1
    where company_id = p_company_id and sale_id = p_sale_id and warranty_case_id = p_case_id
      and id = (p_event->>'id')::uuid and version = (p_event->>'version')::integer
      and status = 'open' and paid_amount_cents = 0
    returning id into target;
    if target is null then raise exception 'warranty_cost_not_open' using errcode = '22023'; end if;
  else
    raise exception 'invalid_warranty_cost_action' using errcode = '22023';
  end if;

  response := jsonb_build_object('companyId', p_company_id, 'id', target);
  perform internal.complete_idempotent_command(attempt.execution_id, p_company_id, 'manage_warranty_cost',
    p_idempotency_key, request, attempt.request_hash, response, actor);
  return response;
end $$;

create function public.query_warranty_costs(p_company_id uuid, p_sale_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform internal.assert_opening_owner(p_company_id);
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id, 'caseId', o.warranty_case_id, 'version', o.version, 'type', o.warranty_cost_type,
    'description', o.description, 'date', o.competence_date, 'dueOn', o.due_date,
    'amountCents', o.original_amount_cents::text, 'status', o.status, 'cancelReason', o.warranty_cancel_reason
  ) order by o.competence_date desc, o.recorded_at desc, o.id), '[]'::jsonb)
    from public.financial_obligations o
    where o.company_id = p_company_id and o.sale_id = p_sale_id and o.warranty_case_id is not null);
end $$;

create function public.query_warranty_cost_report(p_company_id uuid, p_from date, p_through date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  revenue numeric;
  today date;
begin
  perform internal.assert_opening_owner(p_company_id);
  select (now() at time zone c.timezone)::date into strict today from public.companies c where c.id = p_company_id;
  if p_from is null or p_through is null or p_from < date '1970-01-01' or p_through < p_from
    or not isfinite(p_through) or p_through >= date '2101-01-01' then
    raise exception 'invalid_warranty_report_period' using errcode = '22023';
  end if;
  p_through := least(p_through, today);

  select coalesce(sum(internal.fiscal_monthly_revenue(p_company_id, month::date,
    greatest(p_from, month::date), least(p_through, (month + interval '1 month - 1 day')::date))), 0)
  into revenue from generate_series(date_trunc('month', p_from::timestamp),
    date_trunc('month', p_through::timestamp), interval '1 month') month
  where p_from <= p_through;

  return (with costs as (
    select o.original_amount_cents as amount, o.warranty_cost_type as type, l.category, l.title
    from public.financial_obligations o
    join public.warranty_cases w on (w.company_id, w.sale_id, w.id) = (o.company_id, o.sale_id, o.warranty_case_id)
    join public.sale_lines l on (l.company_id, l.sale_id, l.id) = (w.company_id, w.sale_id, w.sale_line_id)
    where o.company_id = p_company_id and o.status <> 'cancelled' and o.competence_date between p_from and p_through
  ), totals as (
    select coalesce(sum(amount), 0) as cost from costs
  ), returns as (
    select count(*) as quantity, coalesce(sum(revenue_adjustment_cents), 0) as amount
    from public.sale_adjustment_lines
    where company_id = p_company_id and physical_return and effective_date between p_from and p_through
  )
  select jsonb_build_object(
    'coveredSales', (select count(*) from public.sales s
      cross join lateral (select coverage from public.sale_warranties w
        where w.company_id = s.company_id and w.sale_id = s.id order by w.version desc limit 1) w
      where s.company_id = p_company_id and s.delivery_date between p_from and p_through and w.coverage = 'covered'),
    'openedCases', (select count(*) from public.warranty_cases where company_id = p_company_id
      and opened_on between p_from and p_through),
    'closedCases', (select count(*) from public.warranty_case_closures where company_id = p_company_id
      and closed_on between p_from and p_through),
    'totalCents', totals.cost::text,
    'revenueCents', revenue::text,
    'costPercent', case when revenue > 0 then round(100 * totals.cost / revenue, 2) end,
    'returnCount', returns.quantity, 'returnCents', returns.amount::text,
    'byType', (select coalesce(jsonb_agg(jsonb_build_object('label', type, 'amountCents', amount::text)
      order by amount desc, type), '[]') from (select type, sum(amount) amount from costs group by type) a),
    'byCategory', (select coalesce(jsonb_agg(jsonb_build_object('label', category, 'amountCents', amount::text)
      order by amount desc, category), '[]') from (select category, sum(amount) amount from costs group by category) a),
    'byProduct', (select coalesce(jsonb_agg(jsonb_build_object('label', title, 'category', category, 'amountCents', amount::text)
      order by amount desc, title, category), '[]') from (select title, category, sum(amount) amount from costs group by title, category) a)
  ) from totals cross join returns);
end $$;

revoke all on function public.manage_warranty_cost, public.query_warranty_costs, public.query_warranty_cost_report
  from public, anon, authenticated, service_role;
grant execute on function public.manage_warranty_cost, public.query_warranty_costs, public.query_warranty_cost_report
  to authenticated;

do $$
declare
  ddl text := replace(pg_get_functiondef('public.query_expenses'::regproc), E'\r\n', E'\n');
  anchor constant text := '''recurring'',o.recurring_template_id is not null';
begin
  if length(ddl) - length(replace(ddl, anchor, '')) <> length(anchor) then
    raise exception 'Revisar a consulta de despesas FIN-03';
  end if;
  execute replace(ddl, anchor, anchor || ',''warrantyCost'',o.warranty_case_id is not null');
end $$;

do $$
declare
  rpc regproc;
  ddl text;
  anchor constant text := '''manage_mei_obligations'', ''correct_sale_invoice'', ''manage_fiscal_settings'',';
begin
  foreach rpc in array array['public.get_idempotent_command_result'::regproc, 'public.abandon_idempotent_command'::regproc]
  loop
    ddl := replace(pg_get_functiondef(rpc), E'\r\n', E'\n');
    if length(ddl) - length(replace(ddl, anchor, '')) <> 2 * length(anchor) then
      raise exception 'Revisar listas de comandos em %', rpc;
    end if;
    execute replace(ddl, anchor, anchor || ' ''manage_warranty_cost'',');
  end loop;
end $$;
