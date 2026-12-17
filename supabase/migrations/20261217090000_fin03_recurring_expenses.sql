-- FIN-03. As linhas antigas permanecem sem categoria.
create type public.expense_category as enum (
  'das_mei', 'other_taxes', 'shipping_packaging', 'sales_fees', 'software_internet',
  'tools_equipment', 'marketing', 'accounting_bank', 'other'
);

create table public.recurring_expense_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  description text not null check (length(description) between 1 and 240 and description ~ '[^[:space:]]'),
  expense_category public.expense_category not null,
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  due_day integer not null check (due_day between 1 and 28),
  due_month_offset integer not null check (due_month_offset in (0,1)),
  start_month date not null check (extract(day from start_month) = 1 and start_month >= date '1970-01-01'),
  end_month date check (extract(day from end_month) = 1 and end_month >= start_month),
  note text check (length(note) <= 500),
  version integer not null default 1,
  actor_user_id uuid not null,
  command_execution_id uuid not null,
  unique (company_id,id),
  foreign key (company_id,actor_user_id) references public.company_memberships(company_id,user_id),
  foreign key (company_id,command_execution_id) references internal.command_executions(company_id,id)
    deferrable initially deferred
);
alter table public.recurring_expense_templates enable row level security;
alter table public.recurring_expense_templates force row level security;
revoke all on public.recurring_expense_templates from public, anon, authenticated, service_role;
grant select on public.recurring_expense_templates to authenticated;
create policy recurring_templates_owner on public.recurring_expense_templates
  for select to authenticated using (exists (
    select from public.company_memberships m
    where m.company_id = recurring_expense_templates.company_id and m.user_id = (select auth.uid())
      and m.role = 'owner' and m.status = 'active'
  ));

alter table public.financial_obligations
  add column expense_category public.expense_category,
  add column recurring_template_id uuid,
  add column recurring_month date,
  add column skip_reason text,
  add foreign key (company_id, recurring_template_id) references public.recurring_expense_templates(company_id,id),
  add check (expense_category is null or obligation_origin = 'general_expense'),
  add check ((recurring_template_id is null and recurring_month is null and skip_reason is null) or
    (recurring_template_id is not null and recurring_month is not null and expense_category is not null
      and recurring_month = competence_date and extract(day from recurring_month) = 1
      and ((status <> 'cancelled' and skip_reason is null) or
        (status = 'cancelled' and skip_reason is not null and length(skip_reason) between 1 and 500
          and skip_reason ~ '[^[:space:]]'))));
create unique index recurring_expense_once on public.financial_obligations(recurring_template_id, recurring_month)
  where recurring_template_id is not null;

-- Derivar uma assinatura nova do FIN-01. A antiga conserva inclusive o hash de reenvio.
do $$
declare
  ddl text := replace(pg_get_functiondef('public.create_financial_obligation'::regproc), E'\r\n', E'\n');
  signature text := 'public.create_financial_obligation(p_company_id uuid,';
  request_line text := 'v_request_payload := pg_catalog.jsonb_build_object(';
  finish_line text := 'perform internal.complete_idempotent_command(';
begin
  if strpos(ddl,signature) = 0 or strpos(ddl,request_line) = 0 or strpos(ddl,finish_line) = 0 then
    raise exception 'Revisar criação de obrigações FIN-01';
  end if;
  ddl := replace(ddl,signature,'public.create_categorized_expense(p_company_id uuid, p_expense_category public.expense_category,');
  ddl := replace(ddl,request_line,$patch$
    if p_expense_category is null or v_origin <> 'general_expense' then
      raise exception 'invalid_expense_category' using errcode = '22023';
    end if;
    v_request_payload := pg_catalog.jsonb_build_object('expense_category', p_expense_category,$patch$);
  execute replace(ddl,finish_line,$patch$
    update public.financial_obligations set expense_category = p_expense_category
      where company_id = p_company_id and id = (v_response->>'obligation_id')::uuid;
    perform internal.complete_idempotent_command($patch$);
end $$;
revoke all on function public.create_categorized_expense from public, anon, authenticated, service_role;
grant execute on function public.create_categorized_expense to authenticated;

create function public.manage_expense(
  p_company_id uuid, p_idempotency_key text, p_action text,
  p_id uuid default null, p_version integer default null,
  p_category public.expense_category default null, p_description text default null,
  p_amount_cents bigint default null, p_due_day integer default null, p_due_month_offset integer default null,
  p_start_month date default null, p_end_month date default null, p_note text default null, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  attempt record;
  target uuid;
  response jsonb;
  request jsonb := jsonb_build_object('action',p_action,'id',p_id,'version',p_version,
    'category',p_category,'description',p_description,'amount',p_amount_cents,'day',p_due_day,
    'offset',p_due_month_offset,'start',p_start_month,'end',p_end_month,'note',p_note,'reason',p_reason);
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'manage_expense',p_idempotency_key,request,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;

  if p_action = 'create' then
    insert into public.recurring_expense_templates(company_id,description,expense_category,amount_cents,
      due_day,due_month_offset,start_month,end_month,note,actor_user_id,command_execution_id)
    values(p_company_id,btrim(p_description),p_category,p_amount_cents,p_due_day,p_due_month_offset,
      p_start_month,p_end_month,p_note,actor,attempt.execution_id) returning id into target;
  elsif p_action = 'edit' then
    update public.recurring_expense_templates set description = btrim(p_description), expense_category = p_category,
      amount_cents = p_amount_cents, due_day = p_due_day, due_month_offset = p_due_month_offset, note = p_note,
      version = version + 1, actor_user_id = actor, command_execution_id = attempt.execution_id
    where company_id = p_company_id and id = p_id and version = p_version returning id into target;
  elsif p_action = 'end' and p_end_month is not null then
    update public.recurring_expense_templates set end_month = p_end_month, version = version + 1,
      actor_user_id = actor, command_execution_id = attempt.execution_id
    where company_id = p_company_id and id = p_id and version = p_version
      and (end_month is null or p_end_month < end_month) returning id into target;
  elsif p_action = 'classify' and p_category is not null then
    update public.financial_obligations set expense_category = p_category, version = version + 1
    where company_id = p_company_id and id = p_id and version = p_version
      and obligation_origin = 'general_expense' returning id into target;
  elsif p_action = 'skip' then
    update public.financial_obligations set status = 'cancelled', skip_reason = btrim(p_reason), version = version + 1
    where company_id = p_company_id and id = p_id and version = p_version
      and recurring_template_id is not null and status = 'open' and paid_amount_cents = 0 returning id into target;
  end if;
  if target is null then raise exception 'invalid_or_stale_expense' using errcode = '22023'; end if;
  response := jsonb_build_object('companyId',p_company_id,'id',target);
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'manage_expense',
    p_idempotency_key,request,attempt.request_hash,response,actor);
  return response;
end $$;

create function public.materialize_recurring_expenses(
  p_company_id uuid, p_up_to_month date default null, p_idempotency_key text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  attempt record;
  request jsonb := jsonb_build_object('through',p_up_to_month);
  response jsonb;
  current_month date;
  occurrence record;
  skipped text[] := '{}';
  generated integer := 0;
  automatic boolean := p_idempotency_key is null;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_idempotency_key is null and p_up_to_month is null and not exists (
    select from public.recurring_expense_templates where company_id = p_company_id
  ) then
    return jsonb_build_object('companyId',p_company_id,'created',0,'skipped','[]'::jsonb);
  end if;
  p_idempotency_key := coalesce(p_idempotency_key,gen_random_uuid()::text);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'materialize_recurring_expenses',p_idempotency_key,request,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'requires_fresh_snapshot' using errcode = '40001';
  end if;
  select date_trunc('month',now() at time zone coalesce(tz.name,'America/Sao_Paulo'))::date
    into strict current_month from public.companies c
    left join pg_timezone_names tz on tz.name = btrim(c.timezone)
    where c.id = p_company_id;
  p_up_to_month := coalesce(p_up_to_month,current_month);
  if extract(day from p_up_to_month) <> 1 or p_up_to_month > current_month or p_up_to_month < date '1970-01-01' then
    raise exception 'invalid_month' using errcode = '22023';
  end if;
  -- Serializar edição e geração. Ordem estável para empresas com vários modelos.
  perform from public.recurring_expense_templates where company_id = p_company_id order by id for update;
  for occurrence in
    select t.*, d::date as competence, to_char(d,'YYYY-MM') as month_key
    from public.recurring_expense_templates t
    cross join lateral generate_series(t.start_month::timestamp,least(t.end_month,p_up_to_month)::timestamp,interval '1 month') d
    where t.company_id = p_company_id and not exists (
      select from public.financial_obligations o where o.recurring_template_id = t.id and o.recurring_month = d::date
    ) order by d,t.id
  loop
    perform pg_advisory_xact_lock(hashtextextended(
      p_company_id::text || ':bi01_period_closing:operational:' || occurrence.month_key,0));
    if exists (select from public.monthly_period_closings c where c.company_id = p_company_id
      and c.source = 'operational' and c.competence_year = extract(year from occurrence.competence)
      and c.competence_month = extract(month from occurrence.competence)) then
      if not occurrence.month_key = any(skipped) then skipped := array_append(skipped,occurrence.month_key); end if;
      continue;
    end if;
    insert into public.financial_obligations(company_id,obligation_origin,description,expense_category,
      original_amount_cents,competence_date,due_date,notes,recurring_template_id,recurring_month,created_by,command_execution_id)
    values(p_company_id,'general_expense',occurrence.description,occurrence.expense_category,
      occurrence.amount_cents,occurrence.competence,
      (occurrence.competence + make_interval(months => occurrence.due_month_offset))::date + occurrence.due_day - 1,
      occurrence.note,occurrence.id,occurrence.competence,actor,attempt.execution_id)
    on conflict (recurring_template_id,recurring_month) where recurring_template_id is not null do nothing;
    if found then generated := generated + 1; end if;
  end loop;
  response := jsonb_build_object('companyId',p_company_id,'created',generated,'skipped',skipped);
  -- Abrir a tela sem gerar linhas não cria um histórico de comandos vazios.
  if generated > 0 or not automatic then
    perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'materialize_recurring_expenses',
      p_idempotency_key,request,attempt.request_hash,response,actor);
  end if;
  return response;
end $$;

-- Recorte por competência, independente da paginação e dos filtros do caixa.
create function public.query_expenses(p_company_id uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_month is null or extract(day from p_month) <> 1 then raise exception 'invalid_month' using errcode = '22023'; end if;
  return jsonb_build_object('companyId',p_company_id,'month',p_month,
    'templates',coalesce((select jsonb_agg(jsonb_build_object(
      'id',t.id,'version',t.version,'description',t.description,'category',t.expense_category,
      'amountCents',t.amount_cents,'dueDay',t.due_day,'offset',t.due_month_offset,'note',t.note,
      'startMonth',to_char(t.start_month,'YYYY-MM'),'endMonth',to_char(t.end_month,'YYYY-MM'),
      'nextMonth',to_char(greatest(t.start_month,(select max(o.recurring_month) + interval '1 month'
        from public.financial_obligations o where o.recurring_template_id = t.id)),'YYYY-MM')
    ) order by t.description,t.id) from public.recurring_expense_templates t where t.company_id = p_company_id),'[]'::jsonb),
    'expenses',coalesce((select jsonb_agg(jsonb_build_object(
      'id',o.id,'version',o.version,'description',o.description,'category',o.expense_category,
      'amountCents',o.original_amount_cents,'status',o.status,'recurring',o.recurring_template_id is not null
    ) order by o.competence_date desc,o.id) from public.financial_obligations o
      where o.company_id = p_company_id and o.obligation_origin = 'general_expense'
      and o.competence_date >= p_month and o.competence_date < p_month + interval '1 month'),'[]'::jsonb));
end $$;

revoke all on function public.manage_expense, public.materialize_recurring_expenses, public.query_expenses
  from public, anon, authenticated, service_role;
grant execute on function public.manage_expense, public.materialize_recurring_expenses, public.query_expenses to authenticated;

do $$
declare
  fn regprocedure;
  ddl text;
  ob text := $key$'obligation_origin', p.obligation_origin,$key$;
  cash text := $key$'entry_origin', p.entry_origin,$key$;
begin
  foreach fn in array array['public.query_company_financial_overview(uuid,date,date,text,text,uuid,integer,integer,integer,integer)'::regprocedure,
      'public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
    if strpos(ddl,ob) = 0 or strpos(ddl,cash) = 0 then raise exception 'Revisar extrato %',fn; end if;
    ddl := replace(ddl,ob,ob || $patch$
              'expense_category', (select f.expense_category from public.financial_obligations f
                where f.company_id = p_company_id and f.id = p.id),$patch$);
    execute replace(ddl,cash,cash || $patch$
              'expense_category', (select f.expense_category from public.cash_entries e
                join public.financial_obligations f on f.company_id = e.company_id and f.id = e.obligation_id
                where e.company_id = p_company_id and e.id = p.id),$patch$);
  end loop;
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
    if strpos(ddl,'''record_owner_transfer'',') = 0 or
       strpos(ddl,'''record_opening_settlement'') then') = 0 then raise exception 'Revisar reconciliação %',fn; end if;
    execute replace(ddl,'''record_owner_transfer''',
      '''manage_expense'', ''materialize_recurring_expenses'', ''record_owner_transfer''');
  end loop;
end $$;
