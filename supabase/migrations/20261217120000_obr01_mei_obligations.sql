alter table public.sales add column invoice_issued boolean not null default false;

-- Preserve the old RPC and its canonical request hashes for pending sales.
do $$
declare
  fn regprocedure := 'public.confirm_sale(uuid,text,text,date,jsonb,bigint,bigint,text,date,bigint,text,date,text,text,text,text,text,uuid,integer,bigint,jsonb,jsonb,jsonb)'::regprocedure;
  ddl text := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
  signature text;
  detail text := replace(pg_get_functiondef('public.get_sale_detail(uuid,uuid)'::regprocedure), E'\r\n', E'\n');
begin
  if strpos(ddl, 'public.confirm_sale(p_company_id uuid, p_idempotency_key text,') = 0
     or strpos(ddl, E'insert into public.sales (\n    company_id,\n    status,') = 0
     or strpos(ddl, E'values (\n    p_company_id,\n    ''confirmed'',\n    v_origin_kind,') = 0
     or strpos(ddl, E'  select b.status, b.execution_id, b.request_hash, b.response_payload\n  into v_begin') = 0
     or strpos(ddl, E'\n RETURNS TABLE') = 0
     or strpos(detail, '''id'', v_sale.id,') = 0 then
    raise exception 'Review OBR-01 sale patch anchors';
  end if;

  signature := split_part(ddl, E'\n RETURNS', 1);
  ddl := replace(ddl, 'public.confirm_sale(p_company_id uuid, p_idempotency_key text,',
    'public.confirm_sale_with_invoice(p_company_id uuid, p_idempotency_key text, p_invoice_issued boolean,');
  ddl := replace(ddl, E'  select b.status, b.execution_id, b.request_hash, b.response_payload\n  into v_begin',
    E'  if p_invoice_issued is null then\n    raise exception ''invalid_invoice_issued'' using errcode = ''22023'';\n' ||
    E'  end if;\n  if p_invoice_issued then\n    v_request_payload := v_request_payload || jsonb_build_object(''invoice_issued'', true);\n' ||
    E'  end if;\n  select b.status, b.execution_id, b.request_hash, b.response_payload\n  into v_begin');
  ddl := replace(ddl, E'insert into public.sales (\n    company_id,\n    status,',
    E'insert into public.sales (\n    company_id,\n    invoice_issued,\n    status,');
  ddl := replace(ddl, E'values (\n    p_company_id,\n    ''confirmed'',\n    v_origin_kind,',
    E'values (\n    p_company_id,\n    p_invoice_issued,\n    ''confirmed'',\n    v_origin_kind,');
  execute ddl;

  -- Keep a single implementation for both clients.
  execute signature || $wrapper$
    returns table(replayed boolean, execution_id uuid, response_payload jsonb)
    language sql security definer set search_path = pg_catalog
    as 'select * from public.confirm_sale_with_invoice($1,$2,false,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)'
  $wrapper$;
  execute replace(detail, '''id'', v_sale.id,', '''id'', v_sale.id, ''invoice_issued'', v_sale.invoice_issued,');
end $$;

create table public.obligation_reminders (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  title text not null check (char_length(title) between 1 and 120),
  frequency text not null check (frequency in ('monthly','quarterly','yearly')),
  day_of_month integer not null check (day_of_month between 1 and 28),
  starts_month date not null check (starts_month between '1970-01-01' and '2100-12-01'
    and extract(day from starts_month) = 1),
  note text,
  ended_at timestamptz,
  unique (company_id,id)
);

create table public.obligation_confirmations (
  id uuid primary key,
  company_id uuid not null,
  kind text not null check (kind in ('monthly_report','dasn','reminder')),
  period date not null check (extract(day from period) = 1 and (kind <> 'dasn' or extract(month from period) = 1)),
  reminder_id uuid,
  reversal_of uuid,
  note text,
  recorded_at timestamptz not null default clock_timestamp(),
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  check ((kind = 'reminder') = (reminder_id is not null)),
  check (reversal_of is null or nullif(btrim(note),'') is not null),
  unique (company_id,id),
  unique (company_id,reversal_of),
  foreign key (company_id,reminder_id) references public.obligation_reminders(company_id,id),
  foreign key (company_id,reversal_of) references public.obligation_confirmations(company_id,id),
  foreign key (company_id,actor_user_id) references public.company_memberships(company_id,user_id),
  foreign key (company_id,command_execution_id) references internal.command_executions(company_id,id)
);

create index obligation_reminders_company on public.obligation_reminders(company_id);
create index obligation_confirmations_period on public.obligation_confirmations(company_id,kind,period,reminder_id);
create trigger obligation_confirmation_append_only before update or delete on public.obligation_confirmations
  for each row execute function internal.prevent_append_only_mutation();

create table public.obligation_dasn_settings (
  company_id uuid not null references public.companies(id),
  fiscal_year integer not null check (fiscal_year between 1970 and 2100),
  had_employee boolean not null,
  primary key (company_id,fiscal_year)
);

do $$
declare
  tbl text;
begin
  foreach tbl in array array['obligation_reminders','obligation_confirmations','obligation_dasn_settings'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('alter table public.%I force row level security',tbl);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy obligation_select_owner on public.%I for select to authenticated using (exists (
      select from public.company_memberships m where m.company_id = %I.company_id
        and m.user_id = (select auth.uid()) and m.role = ''owner'' and m.status = ''active''))',tbl,tbl);
  end loop;
end $$;

create function internal.obligation_mei_start(p_company_id uuid, p_today date)
returns date language sql stable set search_path = pg_catalog as $$
  select case when regime = 'mei' then starts_on end
  from public.company_fiscal_regimes where company_id = p_company_id and starts_on <= p_today
  order by starts_on desc, version desc limit 1
$$;

create function internal.obligation_active_confirmations(p_company_id uuid)
returns setof public.obligation_confirmations language sql stable set search_path = pg_catalog as $$
  select c.* from public.obligation_confirmations c
  where c.company_id = p_company_id and c.reversal_of is null
    and not exists (select from public.obligation_confirmations r
      where r.company_id = c.company_id and r.reversal_of = c.id)
$$;

create function internal.obligation_reminder_step(p_frequency text)
returns integer language sql immutable strict set search_path = pg_catalog as $$
  select case p_frequency when 'monthly' then 1 when 'quarterly' then 3 when 'yearly' then 12 end
$$;

create function internal.obligation_items(p_company_id uuid, p_today date, p_starts_on date)
returns table(kind text, period date, due_on date, title text, reference_id uuid)
language sql stable set search_path = pg_catalog as $$
  with bounds as (
    select date_trunc('month',p_today)::date as this_month,
      date_trunc('month',p_starts_on)::date as first_month
    where p_starts_on is not null
  ), months as (
    select d::date as month, this_month from bounds
    cross join lateral generate_series(first_month::timestamp,this_month::timestamp,interval '1 month') d
  ), das as (
    select o.id, o.competence_date, o.status, o.due_date
    from public.financial_obligations o
    where o.company_id = p_company_id and o.expense_category = 'das_mei' and o.status <> 'cancelled'
  ), scheduled as (
    select r.*, this_month, internal.obligation_reminder_step(r.frequency) as step,
      (extract(year from this_month)::integer - extract(year from r.starts_month)::integer) * 12
        + extract(month from this_month)::integer - extract(month from r.starts_month)::integer as elapsed_months
    from public.obligation_reminders r, bounds
    where r.company_id = p_company_id and r.ended_at is null and r.starts_month <= this_month
  ), reminders as (
    select s.*, (this_month - make_interval(months => mod(elapsed_months,step)))::date as month
    from scheduled s
  ), items as (
    select 'das_missing'::text as kind, m.month as period, (m.month + interval '1 month 19 days')::date as due_on,
      'Adicionar DAS do MEI'::text as title, null::uuid as reference_id
    from months m where not exists (select from das d where d.competence_date >= m.month
      and d.competence_date < m.month + interval '1 month')
    union all
    select 'das_open', m.month, d.due_date, 'Pagar DAS do MEI', d.id
    from months m join das d on d.competence_date >= m.month and d.competence_date < m.month + interval '1 month'
    where m.month < m.this_month and d.status in ('open','partially_paid') and d.due_date <= p_today + 7
    union all
    select 'monthly_report', m.month, (m.month + interval '1 month 19 days')::date,
      'Relatório Mensal de Receitas Brutas', null from months m where m.month < m.this_month
    union all
    select 'dasn', m.month, make_date(extract(year from m.month)::integer + 1,5,31), 'DASN-SIMEI', null
    from months m where extract(month from m.month) = 1 and m.month < date_trunc('year',p_today)
      and m.month >= date_trunc('year',p_starts_on)
    union all
    -- A partial first year also requires a declaration.
    select 'dasn', date_trunc('year',p_starts_on)::date,
      make_date(extract(year from p_starts_on)::integer + 1,5,31), 'DASN-SIMEI', null
    from bounds where extract(month from first_month) <> 1 and first_month < date_trunc('year',p_today)
    union all
    select 'reminder', r.month, r.month + (r.day_of_month - 1), r.title, r.id
    from reminders r
    where r.month + (r.day_of_month - 1) between p_starts_on and p_today
  )
  select i.* from items i where not exists (
    select from internal.obligation_active_confirmations(p_company_id) c
    where c.kind = i.kind and c.period = i.period and c.reminder_id is not distinct from i.reference_id
  )
$$;

create function internal.obligation_monthly_report(p_company_id uuid,p_month date,p_start date,p_today date)
returns jsonb language sql stable set search_path = pg_catalog as $$
  with bounds as (
    select greatest(p_month,p_start) as from_date,
      least(p_today,(p_month + interval '1 month - 1 day')::date) as through_date
  ), totals as (
    select internal.fiscal_monthly_revenue(p_company_id,p_month,from_date,through_date)::bigint as total,
      (select coalesce(sum(sl.net_revenue_amount_cents),0)
       from public.sale_lines sl join public.sales s on s.company_id = sl.company_id and s.id = sl.sale_id
       where sl.company_id = p_company_id and s.invoice_issued
         and sl.competence_year = extract(year from p_month) and sl.competence_month = extract(month from p_month)
         and sl.delivery_date between from_date and through_date)
      - (select coalesce(sum(a.revenue_adjustment_cents),0)
         from public.sale_adjustments a join public.sales s on s.company_id = a.company_id and s.id = a.sale_id
         where s.company_id = p_company_id and s.invoice_issued
           and s.competence_year = extract(year from p_month) and s.competence_month = extract(month from p_month)
           and s.delivery_date between from_date and through_date) as invoiced
    from bounds
  )
  select jsonb_build_object('period',to_char(p_month,'YYYY-MM'),'totalCents',total::text,
    'withInvoiceCents',invoiced::bigint::text,'withoutInvoiceCents',(total-invoiced)::bigint::text)
  from totals
$$;

create function public.query_mei_obligations(
  p_company_id uuid, p_month date default null, p_year integer default null, p_home boolean default false
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  today date;
  begins date;
  selected_month date;
  selected_year integer;
  month_report jsonb;
  annual_report jsonb;
  items jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  select (now() at time zone c.timezone)::date into strict today from public.companies c where c.id = p_company_id;
  begins := internal.obligation_mei_start(p_company_id,today);
  selected_month := coalesce(p_month,date_trunc('month',today - interval '1 month')::date);
  selected_year := coalesce(p_year,extract(year from today)::integer - 1);
  if selected_month not between '1969-01-01' and '2100-12-01' or extract(day from selected_month) <> 1
     or selected_year not between 1969 and 2100 then
    raise exception 'invalid_obligation_period' using errcode = '22023';
  end if;
  if begins is not null and not coalesce(p_home,false) then
    if selected_month + interval '1 month' > begins and selected_month <= today then
      month_report := internal.obligation_monthly_report(p_company_id,selected_month,begins,today);
    end if;
    if make_date(selected_year,12,31) >= begins and make_date(selected_year,1,1) <= today then
      annual_report := jsonb_build_object('year',selected_year,'commerceCents',(
        select coalesce(sum(internal.fiscal_monthly_revenue(p_company_id,d::date,begins,
          least(today,make_date(selected_year,12,31)))),0)::bigint::text
        from generate_series(date_trunc('month',greatest(make_date(selected_year,1,1),begins)),
          least(today,make_date(selected_year,12,31))::timestamp,interval '1 month') d
      ),'hadEmployee',coalesce((select had_employee from public.obligation_dasn_settings
        where company_id = p_company_id and fiscal_year = selected_year),false));
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'title',title,'dueOn',due_on,'referenceId',reference_id,
    'period',case when kind = 'dasn' then to_char(period,'YYYY') else to_char(period,'YYYY-MM') end)
    order by priority,due_on,period,kind,reference_id),'[]'::jsonb) into items
  from (
    select i.*, case when kind = 'reminder' then 3 when due_on < today then 0
      when due_on <= today + 7 then 1 else 2 end as priority
    from internal.obligation_items(p_company_id,today,begins) i
    where not coalesce(p_home,false) or kind = 'reminder' or due_on <= today + 7
    order by priority,due_on,period,kind,reference_id
    limit case when coalesce(p_home,false) then 3 end
  ) ordered;
  return jsonb_build_object('companyId',p_company_id,'businessDate',today,'startsOn',begins,
    'items',items,'monthReport',month_report,'annualReport',annual_report,
    'reminders',case when begins is not null and not coalesce(p_home,false) then (
      select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'title',r.title,'frequency',r.frequency,
        'day',r.day_of_month,'startsMonth',to_char(r.starts_month,'YYYY-MM'),'note',r.note,'ended',r.ended_at is not null)
        order by r.ended_at nulls first,r.title,r.id),'[]'::jsonb)
      from public.obligation_reminders r where r.company_id = p_company_id
    ) else '[]'::jsonb end,
    'confirmations',case when begins is not null and not coalesce(p_home,false) then (
      select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,
        'period',to_char(c.period,case when c.kind = 'dasn' then 'YYYY' else 'YYYY-MM' end),
        'title',r.title,'note',c.note,'recordedAt',c.recorded_at) order by c.recorded_at desc,c.id),'[]'::jsonb)
      from internal.obligation_active_confirmations(p_company_id) c
      left join public.obligation_reminders r on r.company_id = c.company_id and r.id = c.reminder_id
      where (c.kind = 'dasn' and c.period >= date_trunc('year',begins))
         or (c.kind <> 'dasn' and c.period >= date_trunc('month',begins))
    ) else '[]'::jsonb end);
end $$;

create function public.manage_mei_obligations(
  p_company_id uuid, p_idempotency_key text, p_change jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  operation text := p_change->>'operation';
  title text := nullif(btrim(p_change->>'title'),'');
  note text := nullif(btrim(p_change->>'note'),'');
  target_kind text := p_change->>'kind';
  period_text text := p_change->>'period';
  selected_period date;
  target_id uuid := (p_change->>'referenceId')::uuid;
  event public.obligation_confirmations%rowtype;
  attempt record;
  event_id uuid := gen_random_uuid();
  response jsonb := jsonb_build_object('companyId',p_company_id,'eventId',event_id);
  today date;
  begins date;
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'manage_mei_obligations',p_idempotency_key,p_change,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'manage_mei_obligations',
    p_idempotency_key,p_change,attempt.request_hash,response,actor);

  -- Distinct command keys cannot both confirm or reverse the same occurrence.
  perform pg_advisory_xact_lock(hashtextextended('mei_obligations:' || p_company_id,0));
  select (now() at time zone c.timezone)::date into strict today from public.companies c where c.id = p_company_id;
  begins := internal.obligation_mei_start(p_company_id,today);
  if begins is null then raise exception 'mei_regime_required' using errcode = '22023'; end if;
  if char_length(note) > 1000 then raise exception 'invalid_obligation_note' using errcode = '22023'; end if;
  case operation
    when 'create_reminder' then
      if title is null or char_length(title) > 120
         or coalesce(p_change->>'frequency','') not in ('monthly','quarterly','yearly')
         or coalesce(p_change->>'day','') !~ '^(0?[1-9]|1[0-9]|2[0-8])$'
         or coalesce(period_text,'') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        raise exception 'invalid_obligation_reminder' using errcode = '22023';
      end if;
      insert into public.obligation_reminders(id,company_id,title,frequency,day_of_month,starts_month,note)
      values(event_id,p_company_id,title,p_change->>'frequency',(p_change->>'day')::integer,
        (period_text || '-01')::date,note);
    when 'end_reminder' then
      update public.obligation_reminders set ended_at = clock_timestamp()
        where company_id = p_company_id and id = target_id and ended_at is null;
      if not found then raise exception 'active_reminder_not_found' using errcode = 'P0409'; end if;
    when 'confirm' then
      if target_kind = 'dasn' and period_text ~ '^[0-9]{4}$' then
        selected_period := (period_text || '-01-01')::date;
      elsif target_kind in ('monthly_report','reminder') and period_text ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        selected_period := (period_text || '-01')::date;
      else
        raise exception 'invalid_obligation_period' using errcode = '22023';
      end if;
      if not exists (select from internal.obligation_items(p_company_id,today,begins) i
        where i.kind = target_kind and i.period = selected_period and i.reference_id is not distinct from target_id) then
        raise exception 'pending_obligation_not_found' using errcode = 'P0409';
      end if;
      insert into public.obligation_confirmations(id,company_id,kind,period,reminder_id,note,actor_user_id,command_execution_id)
      values(event_id,p_company_id,target_kind,selected_period,target_id,note,actor,attempt.execution_id);
    when 'reverse' then
      if note is null then raise exception 'reversal_reason_required' using errcode = '22023'; end if;
      select c.* into event from internal.obligation_active_confirmations(p_company_id) c where c.id = target_id;
      if not found then raise exception 'active_confirmation_not_found' using errcode = 'P0409'; end if;
      insert into public.obligation_confirmations(id,company_id,kind,period,reminder_id,reversal_of,note,actor_user_id,command_execution_id)
      values(event_id,p_company_id,event.kind,event.period,event.reminder_id,event.id,note,actor,attempt.execution_id);
    when 'set_employee' then
      if coalesce(period_text,'') !~ '^[0-9]{4}$' or jsonb_typeof(p_change->'hadEmployee') is distinct from 'boolean' then
        raise exception 'invalid_dasn_settings' using errcode = '22023';
      end if;
      if period_text::integer not between extract(year from begins) and extract(year from today) then
        raise exception 'invalid_obligation_period' using errcode = '22023';
      end if;
      insert into public.obligation_dasn_settings(company_id,fiscal_year,had_employee)
      values(p_company_id,period_text::integer,(p_change->>'hadEmployee')::boolean)
      on conflict (company_id,fiscal_year) do update set had_employee = excluded.had_employee;
    else
      raise exception 'invalid_obligation_operation' using errcode = '22023';
  end case;
  return response;
end $$;

create function public.correct_sale_invoice(
  p_company_id uuid, p_idempotency_key text, p_sale_id uuid, p_invoice_issued boolean
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  request jsonb := jsonb_build_object('saleId',p_sale_id,'invoiceIssued',p_invoice_issued);
  attempt record;
  response jsonb := request || jsonb_build_object('companyId',p_company_id);
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'correct_sale_invoice',p_idempotency_key,request,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'correct_sale_invoice',
    p_idempotency_key,request,attempt.request_hash,response,actor);
  if p_invoice_issued is null then raise exception 'invalid_invoice_issued' using errcode = '22023'; end if;
  update public.sales set invoice_issued = p_invoice_issued where company_id = p_company_id and id = p_sale_id;
  if not found then raise exception 'sale_not_found' using errcode = 'P0409'; end if;
  return response;
end $$;

revoke all on function internal.obligation_mei_start, internal.obligation_active_confirmations,
  internal.obligation_reminder_step, internal.obligation_items, internal.obligation_monthly_report,
  public.query_mei_obligations, public.manage_mei_obligations, public.correct_sale_invoice,
  public.confirm_sale_with_invoice from public, anon, authenticated, service_role;
grant execute on function public.query_mei_obligations, public.manage_mei_obligations,
  public.correct_sale_invoice, public.confirm_sale_with_invoice to authenticated;

do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn),E'\r\n',E'\n');
    if strpos(ddl,'''manage_fiscal_settings'', ''manage_cash_boxes'', ''record_opening_settlement'',') = 0 or
       strpos(ddl,'''manage_fiscal_settings'', ''manage_cash_boxes'', ''record_opening_settlement'') then') = 0 then
      raise exception 'Review reconciliation for %', fn;
    end if;
    execute replace(ddl,'''manage_fiscal_settings'',','''manage_mei_obligations'', ''correct_sale_invoice'', ''manage_fiscal_settings'',');
  end loop;
end $$;
