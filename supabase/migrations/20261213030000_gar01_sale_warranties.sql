-- GAR-01. Ausência de versão significa “não informada”, inclusive no acervo existente.
-- Os atendimentos apontam para a versão vigente na abertura e para a linha vendida
-- (não para o ciclo atual da peça, que pode já ter sido revendida).
create table public.sale_warranties (
  company_id uuid not null,
  sale_id uuid not null,
  version integer not null check (version > 0),
  coverage text not null check (coverage in ('unspecified', 'none', 'covered')),
  duration integer,
  unit text,
  expires_on date,
  terms text,
  reason text,
  recorded_at timestamptz not null default now(),
  actor_id uuid not null,
  execution_id uuid not null unique,
  primary key (company_id, sale_id, version),
  foreign key (company_id, sale_id) references public.sales(company_id, id),
  foreign key (company_id, actor_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, execution_id) references internal.command_executions(company_id, id)
    deferrable initially deferred,
  check ((version = 1 and reason is null and coverage <> 'unspecified') or
         (version > 1 and reason is not null and btrim(reason) <> '')),
  check (
    (coverage = 'covered' and duration is not null and duration > 0
      and unit is not null and unit in ('days', 'months') and expires_on is not null)
    or (coverage <> 'covered' and duration is null and unit is null
      and expires_on is null and terms is null)
  )
);

create table public.warranty_cases (
  company_id uuid not null,
  sale_id uuid not null,
  id uuid not null default gen_random_uuid(),
  warranty_version integer not null,
  sale_line_id uuid not null,
  opened_on date not null,
  problem text not null check (btrim(problem) <> ''),
  outside_coverage boolean not null,
  recorded_at timestamptz not null default now(),
  actor_id uuid not null,
  execution_id uuid not null unique,
  primary key (company_id, sale_id, id),
  foreign key (company_id, sale_id, warranty_version)
    references public.sale_warranties(company_id, sale_id, version),
  foreign key (company_id, sale_id, sale_line_id)
    references public.sale_lines(company_id, sale_id, id),
  foreign key (company_id, actor_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, execution_id) references internal.command_executions(company_id, id)
    deferrable initially deferred
);

create table public.warranty_case_closures (
  company_id uuid not null,
  sale_id uuid not null,
  case_id uuid not null,
  closed_on date not null,
  outcome text not null check (btrim(outcome) <> ''),
  recorded_at timestamptz not null default now(),
  actor_id uuid not null,
  execution_id uuid not null unique,
  primary key (company_id, sale_id, case_id),
  foreign key (company_id, sale_id, case_id)
    references public.warranty_cases(company_id, sale_id, id),
  foreign key (company_id, actor_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, execution_id) references internal.command_executions(company_id, id)
    deferrable initially deferred
);

do $$
declare
  t text;
begin
  foreach t in array array['sale_warranties','warranty_cases','warranty_case_closures'] loop
    execute format('create trigger append_only before update or delete on public.%I
      for each row execute function internal.prevent_append_only_mutation()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy owner_read on public.%1$I for select to authenticated using (
      exists (select from public.company_memberships m where m.company_id = %1$I.company_id
        and m.user_id = (select auth.uid()) and m.status = ''active'' and m.role = ''owner'')
    )', t);
  end loop;
end $$;

-- Única porta de escrita. O lock da venda é compartilhado com NEG-04.
-- A revisão de garantia conta os três tipos de evento sem alterar public.sales.
create function public.record_sale_warranty(
  p_company_id uuid, p_idempotency_key text, p_sale_id uuid,
  p_sale_version integer, p_expected_revision integer, p_event jsonb
) returns table(replayed boolean, execution_id uuid, response_payload jsonb)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  business_day date;
  sale public.sales;
  last_policy public.sale_warranties;
  ticket public.warranty_cases;
  revision integer;
  request jsonb;
  cmd record;
  receipt jsonb;
  action text := p_event->>'action';
  state text := p_event->>'coverage';
  duration_value integer;
  period_unit text := p_event->>'unit';
  expiry date;
  reason_text text := nullif(btrim(p_event->>'reason'), '');
  event_date date;
  line_id uuid;
begin
  select (statement_timestamp() at time zone c.timezone)::date into business_day
  from public.companies c join public.company_memberships m on m.company_id = c.id
  where c.id = p_company_id and m.user_id = actor and m.role = 'owner' and m.status = 'active';
  if not found then
    raise exception 'active owner required' using errcode = '42501';
  end if;

  request := jsonb_build_object('sale_id', p_sale_id, 'sale_version', p_sale_version,
    'revision', p_expected_revision, 'event', p_event);
  select * into cmd from internal.begin_idempotent_command(
    p_company_id, 'record_sale_warranty', p_idempotency_key, request, actor, 'user');
  if cmd.status = 'replayed' then
    return query select true, cmd.execution_id, cmd.response_payload;
    return;
  end if;

  select * into sale from public.sales s
    where s.company_id = p_company_id and s.id = p_sale_id
      and s.origin_kind in ('direct', 'reservation_conversion') for update;
  if not found then
    raise exception 'sale not found' using errcode = '23503';
  end if;
  select * into last_policy from public.sale_warranties w
    where w.company_id = p_company_id and w.sale_id = p_sale_id order by version desc limit 1;
  select coalesce(last_policy.version, 0) + count(*) + count(x.case_id) into revision
    from public.warranty_cases a left join public.warranty_case_closures x
      on (x.company_id,x.sale_id,x.case_id) = (a.company_id,a.sale_id,a.id)
    where a.company_id = p_company_id and a.sale_id = p_sale_id;
  if sale.version is distinct from p_sale_version or revision is distinct from p_expected_revision then
    raise exception 'version_conflict' using errcode = 'P0411', detail = 'current_version=' || revision;
  end if;

  if action = 'set' then
    if (p_event ? 'terms' and jsonb_typeof(p_event->'terms') not in ('string','null'))
       or (p_event ? 'reason' and jsonb_typeof(p_event->'reason') not in ('string','null'))
       or (state <> 'covered' and (p_event->>'duration' is not null or period_unit is not null
          or p_event->>'terms' is not null)) then
      raise exception 'Confira os termos, o prazo e o motivo da garantia.' using errcode = '22023';
    end if;
    if state is null or state not in ('none','covered','unspecified')
       or (last_policy.version is null and state = 'unspecified')
       or (last_policy.version is not null and reason_text is null) then
      raise exception 'Informe a cobertura e, ao corrigir, o motivo.' using errcode = '22023';
    end if;
    if state = 'covered' then
      if jsonb_typeof(p_event->'duration') is distinct from 'number'
          or p_event->>'duration' !~ '^[1-9][0-9]*$'
          or period_unit is null or period_unit not in ('days','months') then
        raise exception 'Informe um prazo inteiro positivo em dias ou meses.' using errcode = '22023';
      end if;
      begin
        duration_value := (p_event->>'duration')::integer;
        expiry := case period_unit when 'days' then sale.delivery_date + duration_value
          else (sale.delivery_date + make_interval(months => duration_value))::date end;
        if expiry > date '9999-12-31' or expiry <= sale.delivery_date then
          raise datetime_field_overflow;
        end if;
      exception when numeric_value_out_of_range or datetime_field_overflow or interval_field_overflow then
        raise exception 'Prazo fora do intervalo de datas.' using errcode = '22023';
      end;
    end if;
    insert into public.sale_warranties(company_id,sale_id,version,coverage,duration,unit,
      expires_on,terms,reason,actor_id,execution_id)
    values (p_company_id,p_sale_id,coalesce(last_policy.version,0)+1,state,duration_value,
      period_unit,expiry,nullif(btrim(p_event->>'terms'),''),reason_text,actor,cmd.execution_id);
  elsif action in ('open','close') then
    if action = 'open' and (jsonb_typeof(p_event->'problem') is distinct from 'string'
        or btrim(p_event->>'problem') = '') then
      raise exception 'Descreva o problema.' using errcode = '22023';
    elsif action = 'close' and (jsonb_typeof(p_event->'outcome') is distinct from 'string'
        or btrim(p_event->>'outcome') = '') then
      raise exception 'Informe o desfecho.' using errcode = '22023';
    end if;
    begin
      if p_event->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise invalid_datetime_format;
      end if;
      event_date := (p_event->>'date')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'Data de atendimento inválida.' using errcode = '22023';
    end;
    if event_date is null or event_date not between sale.delivery_date and business_day then
      raise exception 'Use uma data entre a entrega e hoje.' using errcode = '22023';
    end if;
    if action = 'open' then
      line_id := (p_event->>'lineId')::uuid;
      if last_policy.coverage is distinct from 'covered' or not exists (
        select from public.sale_lines l where l.company_id = p_company_id
          and l.sale_id = p_sale_id and l.id = line_id
          and not exists (select from public.sale_adjustment_lines r
            where r.company_id = l.company_id and r.sale_line_id = l.id and r.physical_return)
      ) then
        raise exception 'Escolha uma unidade coberta e não devolvida.' using errcode = '22023';
      end if;
      insert into public.warranty_cases(company_id,sale_id,warranty_version,sale_line_id,
        opened_on,problem,outside_coverage,actor_id,execution_id)
      values (p_company_id,p_sale_id,last_policy.version,line_id,event_date,
        btrim(coalesce(p_event->>'problem','')),event_date > last_policy.expires_on,actor,cmd.execution_id)
      returning * into ticket;
    else
      select * into ticket from public.warranty_cases a where a.company_id = p_company_id
        and a.sale_id = p_sale_id and a.id = (p_event->>'caseId')::uuid;
      if not found or event_date < ticket.opened_on or exists (
        select from public.warranty_case_closures x where x.company_id = p_company_id
          and x.sale_id = p_sale_id and x.case_id = ticket.id
      ) then
        raise exception 'Confira o atendimento aberto e a data de encerramento.' using errcode = '22023';
      end if;
      insert into public.warranty_case_closures(company_id,sale_id,case_id,closed_on,outcome,actor_id,execution_id)
      values (p_company_id,p_sale_id,ticket.id,event_date,btrim(coalesce(p_event->>'outcome','')),actor,cmd.execution_id);
    end if;
  else
    raise exception 'Ação de garantia inválida.' using errcode = '22023';
  end if;

  receipt := jsonb_build_object('sale_id',p_sale_id,'revision',revision+1,
    'action',action,'case_id',ticket.id);
  perform internal.complete_idempotent_command(cmd.execution_id,p_company_id,'record_sale_warranty',
    p_idempotency_key,request,cmd.request_hash,receipt,actor,'user');
  return query select false,cmd.execution_id,receipt;
end $$;

revoke all on function public.record_sale_warranty(uuid,text,uuid,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.record_sale_warranty(uuid,text,uuid,integer,integer,jsonb) to authenticated;

-- Consulta única por ficha ou página. A data é civil, inclusiva no fuso da empresa.
create function public.query_sale_warranties(
  p_company_id uuid, p_sale_id uuid default null, p_filter text default 'all',
  p_offset integer default 0
) returns jsonb language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  business_day date;
  zone_name text;
  result jsonb;
begin
  select c.timezone, (statement_timestamp() at time zone c.timezone)::date
    into zone_name, business_day
  from public.companies c join public.company_memberships m on m.company_id = c.id
  where c.id = p_company_id and m.user_id = auth.uid() and m.role = 'owner' and m.status = 'active';
  if not found then
    raise exception 'active owner required' using errcode = '42501';
  end if;
  if p_filter is null or p_filter not in ('all','alerts','expiring','active','expired','open')
     or p_offset is null or p_offset < 0 then
    raise exception 'Filtro inválido.' using errcode = '22023';
  end if;

  with summaries as (
    select s.id, s.version, s.customer_name, s.delivery_date, w.expires_on,
      coalesce(w.coverage,'unspecified') as coverage,
      a.open_count, a.events + coalesce(w.version,0) as revision,
      l.first_item, l.item_count, s.returned_item_count = l.item_count as returned
    from public.sales s
    left join lateral (
      select * from public.sale_warranties w where w.company_id = s.company_id and w.sale_id = s.id
        order by w.version desc limit 1
    ) w on true
    cross join lateral (
      select count(*) + count(x.case_id) as events, count(*) - count(x.case_id) as open_count
      from public.warranty_cases a left join public.warranty_case_closures x
        on (x.company_id,x.sale_id,x.case_id) = (a.company_id,a.sale_id,a.id)
      where a.company_id = s.company_id and a.sale_id = s.id
    ) a
    cross join lateral (
      select count(*) as item_count, (array_agg(l.title order by l.line_order))[1] as first_item
      from public.sale_lines l where l.company_id = s.company_id and l.sale_id = s.id
    ) l
    where s.company_id = p_company_id and s.origin_kind in ('direct','reservation_conversion')
      and (p_sale_id is null or s.id = p_sale_id)
  ), classified as (
    select *, case when returned then 'returned'
      when coverage <> 'covered' then coverage
      when expires_on < business_day then 'expired' else 'active' end as state,
      not returned and coalesce(expires_on between business_day and business_day+30,false) as expiring
    from summaries
  ), page as (
    select *, count(*) over () as total from classified
    where case p_filter
      when 'all' then true
      when 'alerts' then expiring or (open_count > 0 and not returned)
      when 'expiring' then expiring
      when 'open' then open_count > 0
      else state = p_filter end
    order by expires_on nulls last, delivery_date desc, id
    limit 30 offset p_offset
  )
  select jsonb_build_object('today', business_day, 'timezone',zone_name,
    'total',coalesce(max(total),0),
    'items',coalesce(jsonb_agg(jsonb_build_object(
      'saleId',id,'saleVersion',version,'revision',revision,'customer',customer_name,
      'deliveryDate',delivery_date,'item',first_item,'itemCount',item_count,
      'coverage',coverage,'state',state,'expiring',expiring,'expiresOn',expires_on,
      'openCount',open_count
    ) order by expires_on nulls last, delivery_date desc, id),'[]'::jsonb))
    into result from page;

  if p_sale_id is not null then
    if (result->>'total')::integer = 0 then
      raise exception 'sale not found' using errcode = '23503';
    end if;
    result := result || jsonb_build_object(
      'history',coalesce((select jsonb_agg(jsonb_build_object(
        'version',w.version,'coverage',w.coverage,'duration',w.duration,'unit',w.unit,
        'expiresOn',w.expires_on,'terms',w.terms,'reason',w.reason,'recordedAt',w.recorded_at
      ) order by w.version desc) from public.sale_warranties w
        where w.company_id=p_company_id and w.sale_id=p_sale_id),'[]'::jsonb),
      'returnedIds',coalesce((select jsonb_agg(r.sale_line_id) from public.sale_adjustment_lines r
        where r.company_id=p_company_id and r.sale_id=p_sale_id and r.physical_return),'[]'::jsonb),
      'cases',coalesce((select jsonb_agg(jsonb_build_object(
        'id',a.id,'lineId',a.sale_line_id,'version',a.warranty_version,'openedOn',a.opened_on,
        'problem',a.problem,'outsideCoverage',a.outside_coverage,
        'closedOn',x.closed_on,'outcome',x.outcome
      ) order by a.recorded_at desc,a.id) from public.warranty_cases a
        left join public.warranty_case_closures x
          on (x.company_id,x.sale_id,x.case_id) = (a.company_id,a.sale_id,a.id)
        where a.company_id=p_company_id and a.sale_id=p_sale_id),'[]'::jsonb)
    );
  end if;
  return result;
end $$;

revoke all on function public.query_sale_warranties(uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.query_sale_warranties(uuid,uuid,text,integer) to authenticated;

-- Acrescenta o comando às duas listas da reconciliação sem substituir os comandos
-- de outras frentes. Reutiliza a guarda de proprietário ativo do fechamento.
do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := pg_get_functiondef(fn);
    if strpos(ddl,'''record_sale_receipt'',') = 0
       or strpos(ddl,'elsif v_command_type = ''confirm_bi01_period_closing'' then') = 0 then
      raise exception 'Revisar lista e guarda de reconciliação de %', fn;
    end if;
    ddl := replace(ddl,'''record_sale_receipt'',','''record_sale_warranty'', ''record_sale_receipt'',');
    ddl := replace(ddl,'elsif v_command_type = ''confirm_bi01_period_closing'' then',
      'elsif v_command_type in (''confirm_bi01_period_closing'', ''record_sale_warranty'') then');
    execute ddl;
  end loop;
end $$;
