-- FIS-01. Configuração fiscal versionada, independente dos lançamentos.
create table public.company_fiscal_regimes (
  id uuid primary key,
  version bigint generated always as identity,
  company_id uuid not null,
  regime text not null check (regime in ('mei','me_simples')),
  starts_on date not null check (starts_on between '1970-01-01' and '2100-12-31'),
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id,user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id,id)
);

create table public.fiscal_revenue_limits (
  id uuid primary key,
  version bigint generated always as identity,
  company_id uuid not null,
  regime text not null check (regime in ('mei','me_simples')),
  fiscal_year integer not null check (fiscal_year between 1970 and 2100),
  annual_limit_cents bigint not null check (annual_limit_cents between 1 and 9007199254740991),
  tolerance_basis_points integer not null default 2000 check (tolerance_basis_points between 0 and 10000),
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id,user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id,id)
);

create index fiscal_regimes_by_start on public.company_fiscal_regimes(company_id,starts_on desc,version desc);
create index fiscal_limits_by_year on public.fiscal_revenue_limits(company_id,regime,fiscal_year,version desc);

do $$
declare
  tbl text;
begin
  foreach tbl in array array['company_fiscal_regimes','fiscal_revenue_limits'] loop
    execute format('create trigger fiscal_append_only before update or delete on public.%I
      for each row execute function internal.prevent_append_only_mutation()',tbl);
    execute format('alter table public.%I enable row level security',tbl);
    execute format('alter table public.%I force row level security',tbl);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',tbl);
    execute format('revoke all on sequence public.%I from public, anon, authenticated, service_role',tbl || '_version_seq');
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy fiscal_select_owner on public.%I for select to authenticated using (exists (
      select from public.company_memberships m where m.company_id = %I.company_id
        and m.user_id = (select auth.uid()) and m.role = ''owner'' and m.status = ''active''
    ))',tbl,tbl);
  end loop;
end $$;

create function public.manage_fiscal_settings(
  p_company_id uuid, p_idempotency_key text, p_regime text,
  p_starts_on date default null, p_year integer default null,
  p_annual_limit_cents bigint default null, p_tolerance_basis_points integer default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  request jsonb := jsonb_build_object('regime',p_regime,'startsOn',p_starts_on,
    'year',p_year,'annualLimitCents',p_annual_limit_cents,'toleranceBasisPoints',p_tolerance_basis_points);
  attempt record;
  event_id uuid := gen_random_uuid();
  response jsonb := jsonb_build_object('companyId',p_company_id,'eventId',event_id);
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'manage_fiscal_settings',p_idempotency_key,request,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'manage_fiscal_settings',
    p_idempotency_key,request,attempt.request_hash,response,actor);

  if p_regime is null or p_regime not in ('mei','me_simples') then
    raise exception 'invalid_fiscal_regime' using errcode = '22023';
  end if;
  -- Serialize configuration writes so identity order also orders commits within the company.
  perform pg_advisory_xact_lock(hashtextextended('fiscal_settings:' || p_company_id,0));
  if p_starts_on is not null then
    if num_nonnulls(p_year,p_annual_limit_cents,p_tolerance_basis_points) <> 0
       or p_starts_on not between '1970-01-01' and '2100-12-31' then
      raise exception 'invalid_fiscal_start' using errcode = '22023';
    end if;
    insert into public.company_fiscal_regimes(id,company_id,regime,starts_on,actor_user_id,command_execution_id)
      values(event_id,p_company_id,p_regime,p_starts_on,actor,attempt.execution_id);
  else
    if p_year is null or p_year not between 1970 and 2100 or p_annual_limit_cents is null
       or p_annual_limit_cents not between 1 and 9007199254740991
       or coalesce(p_tolerance_basis_points,2000) not between 0 and 10000 then
      raise exception 'invalid_fiscal_limit' using errcode = '22023';
    end if;
    insert into public.fiscal_revenue_limits(id,company_id,regime,fiscal_year,annual_limit_cents,
      tolerance_basis_points,actor_user_id,command_execution_id)
      values(event_id,p_company_id,p_regime,p_year,p_annual_limit_cents,
        coalesce(p_tolerance_basis_points,2000),actor,attempt.execution_id);
  end if;
  return response;
end $$;

create function internal.fiscal_monthly_revenue(
  p_company_id uuid, p_month date, p_from date, p_through date
) returns numeric language plpgsql stable set search_path = pg_catalog as $$
declare
  yr integer := extract(year from p_month);
  mon integer := extract(month from p_month);
  revenue numeric;
begin
  revenue := (internal.compute_bi01_period_evidence(p_company_id,'operational',yr,mon)
    #>>'{snapshot_summary,net_revenue_cents}')::numeric;

  -- O BI-01 contabiliza os ajustes no mês do evento. Para a leitura fiscal,
  -- atribua a mesma redução ao mês da venda, inclusive nas devoluções tardias.
  revenue := revenue + (select coalesce(sum(sa.revenue_adjustment_cents),0)
    from public.sale_adjustments sa where sa.company_id = p_company_id
      and sa.competence_year = yr and sa.competence_month = mon)
    - (select coalesce(sum(sa.revenue_adjustment_cents),0)
      from public.sales s join public.sale_adjustments sa
        on sa.company_id = s.company_id and sa.sale_id = s.id
      where s.company_id = p_company_id and s.competence_year = yr and s.competence_month = mon
        and s.delivery_date between p_from and p_through);

  -- O BI-01 é mensal. Retire as vendas fora das datas de um mês parcial.
  if p_from > p_month or p_through < (p_month + interval '1 month - 1 day')::date then
    revenue := revenue - (select coalesce(sum(sl.net_revenue_amount_cents),0)
      from public.sale_lines sl where sl.company_id = p_company_id
        and sl.competence_year = yr and sl.competence_month = mon
        and sl.delivery_date not between p_from and p_through);
  end if;
  return revenue;
end $$;

create function internal.compute_fiscal_revenue(p_company_id uuid,p_year integer,p_today date,p_alert_only boolean)
returns jsonb language plpgsql stable set search_path = pg_catalog as $$
declare
  year_start date := make_date(p_year,1,1);
  year_end date := make_date(p_year,12,31);
  through_date date := least(p_today,year_end);
  first_month date;
  activity_start date;
  current_month date := date_trunc('month',p_today)::date;
  fiscal public.company_fiscal_regimes%rowtype;
  configured public.fiscal_revenue_limits%rowtype;
  annual numeric;
  ceiling numeric;
  revenue numeric;
  recent_sum numeric;
  recent_count integer;
  months jsonb;
  used_basis_points text;
  warning text := 'normal';
  near_ceiling boolean := false;
  forecast date;
  ceiling_forecast date;
begin
  -- Para ano futuro, mostra a configuração já cadastrada, sem faturamento.
  select * into fiscal from public.company_fiscal_regimes
    where company_id = p_company_id and starts_on <= case when p_today < year_start then year_end else through_date end
    order by starts_on desc, version desc limit 1;
  select * into configured from public.fiscal_revenue_limits
    where company_id = p_company_id and fiscal_year = p_year and regime = fiscal.regime
    order by version desc limit 1;
  if p_alert_only and configured.id is null then return null; end if;
  activity_start := greatest(year_start, fiscal.starts_on);
  first_month := date_trunc('month',activity_start)::date;
  if configured.id is not null then
    annual := round(configured.annual_limit_cents::numeric *
      (13 - extract(month from first_month)) / 12);
    ceiling := annual * (10000 + configured.tolerance_basis_points) * 0.0001;
  end if;

  with monthly as materialized (
    select d::date as month, internal.fiscal_monthly_revenue(p_company_id,d::date,activity_start,through_date) as net
    from generate_series(first_month::timestamp,through_date::timestamp,interval '1 month') d
  ), recent as (
    select net from monthly
    where month >= activity_start and month < current_month
    order by month desc limit 3
  )
  select coalesce(sum(net),0),coalesce(jsonb_agg(jsonb_build_object(
    'month',to_char(month,'YYYY-MM'),'revenueCents',net::text) order by month),'[]'::jsonb),
    (select sum(net) from recent),(select count(*) from recent)
  into revenue,months,recent_sum,recent_count from monthly;

  if annual is not null then
    used_basis_points := div(revenue * 10000, nullif(annual,0))::text;
    warning := case when annual = 0 and revenue = 0 then 'normal'
      when revenue >= annual then 'reached'
      when revenue * 100 >= annual * 85 then 'near'
      when revenue * 100 >= annual * 70 then 'attention'
      else 'normal' end;
    near_ceiling := revenue * 100 > ceiling * 95;
    if recent_count > 0 and recent_sum > 0 then
      -- Multiplica cruzado para preservar a média exata, mesmo com fração de centavo.
      select (min(d) filter (where revenue < annual and
                revenue * recent_count + recent_sum * n >= annual * recent_count))::date,
             (min(d) filter (where revenue < ceiling and
                revenue * recent_count + recent_sum * n >= ceiling * recent_count))::date
      into forecast,ceiling_forecast
      from generate_series(current_month + interval '1 month',year_end::timestamp,interval '1 month')
        with ordinality as next_month(d,n);
    end if;
  end if;
  if p_alert_only and warning = 'normal' then return null; end if;
  return jsonb_build_object('companyId',p_company_id,'year',p_year,
    'businessDate',p_today,'regime',fiscal.regime,'startsOn',fiscal.starts_on,
    'configuredLimitCents',configured.annual_limit_cents::text,
    'toleranceBasisPoints',configured.tolerance_basis_points,
    'revenueCents',revenue::text,'limitCents',annual::text,'ceilingCents',round(ceiling)::text,
    'remainingCents',(case when annual is not null then greatest(0,annual-revenue) end)::text,
    'usedBasisPoints',used_basis_points,'warning',warning,'nearCeiling',near_ceiling,
    'forecastMonth',to_char(forecast,'YYYY-MM'),'ceilingForecastMonth',to_char(ceiling_forecast,'YYYY-MM'),
    'months',months);
end $$;

create function public.query_fiscal_revenue(p_company_id uuid,p_year integer default null,p_alert_only boolean default false)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  today date;
  yr integer;
begin
  perform internal.assert_opening_owner(p_company_id);
  select (now() at time zone c.timezone)::date into strict today from public.companies c where c.id = p_company_id;
  yr := coalesce(p_year,extract(year from today)::integer);
  if yr not between 1970 and 2100 then raise exception 'invalid_fiscal_year' using errcode = '22023'; end if;
  return internal.compute_fiscal_revenue(p_company_id,yr,today,coalesce(p_alert_only,false));
end $$;

revoke all on function internal.fiscal_monthly_revenue, internal.compute_fiscal_revenue,
  public.manage_fiscal_settings, public.query_fiscal_revenue from public, anon, authenticated, service_role;
grant execute on function public.manage_fiscal_settings, public.query_fiscal_revenue to authenticated;

do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn),E'\r\n',E'\n');
    if strpos(ddl,'''manage_cash_boxes'', ''record_opening_settlement'',') = 0 or
       strpos(ddl,'''manage_cash_boxes'', ''record_opening_settlement'') then') = 0 then
      raise exception 'Revisar reconciliação de %', fn;
    end if;
    execute replace(ddl,'''manage_cash_boxes'',','''manage_fiscal_settings'', ''manage_cash_boxes'',');
  end loop;
end $$;
