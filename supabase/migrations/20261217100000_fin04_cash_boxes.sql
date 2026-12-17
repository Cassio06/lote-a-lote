-- FIN-04. A divisão do caixa não gera lançamentos no extrato.
create table public.cash_box_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  source_box text not null check (source_box in ('free','tax_reserve','warranty_reserve','emergency_reserve','available_profit')),
  target_box text not null check (target_box in ('free','tax_reserve','warranty_reserve','emergency_reserve','available_profit')),
  kind text not null check (kind in ('transfer','use')),
  check (source_box <> target_box and (kind <> 'use' or target_box = 'free')),
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  effective_date date not null check (effective_date >= date '1970-01-01'),
  reversal_of uuid unique,
  reason text check (length(reason) <= 500),
  check (reversal_of is null or (reason is not null and reason ~ '[^[:space:]]')),
  unique (company_id,id,source_box,target_box,kind,amount_cents,effective_date),
  foreign key (company_id,reversal_of,source_box,target_box,kind,amount_cents,effective_date)
    references public.cash_box_movements(company_id,id,source_box,target_box,kind,amount_cents,effective_date),
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id, id)
);

create index cash_box_by_date on public.cash_box_movements(company_id,effective_date);

create table public.tax_reserve_rates (
  id uuid primary key,
  version bigint generated always as identity,
  company_id uuid not null,
  start_month date not null check (extract(day from start_month) = 1 and start_month between '1970-01-01' and '2100-12-01'),
  basis_points integer not null check (basis_points between 0 and 10000),
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id, id)
);

create index tax_rates_by_month on public.tax_reserve_rates(company_id,start_month desc,version desc);

create trigger trg_cash_box_movements_append_only before update or delete on public.cash_box_movements
  for each row execute function internal.prevent_append_only_mutation();

alter table public.cash_box_movements enable row level security;
alter table public.cash_box_movements force row level security;
revoke all on public.cash_box_movements from public, anon, authenticated, service_role;
grant select on public.cash_box_movements to authenticated;
create policy cash_box_movements_select_owner on public.cash_box_movements
  for select to authenticated using (exists (
    select from public.company_memberships m
    where m.company_id = cash_box_movements.company_id and m.user_id = (select auth.uid())
      and m.role = 'owner' and m.status = 'active'
  ));

create trigger trg_tax_reserve_rates_append_only before update or delete on public.tax_reserve_rates
  for each row execute function internal.prevent_append_only_mutation();

alter table public.tax_reserve_rates enable row level security;
alter table public.tax_reserve_rates force row level security;
revoke all on public.tax_reserve_rates from public, anon, authenticated, service_role;
revoke all on sequence public.tax_reserve_rates_version_seq from public, anon, authenticated, service_role;
grant select on public.tax_reserve_rates to authenticated;
create policy tax_reserve_rates_select_owner on public.tax_reserve_rates
  for select to authenticated using (exists (
    select from public.company_memberships m
    where m.company_id = tax_reserve_rates.company_id and m.user_id = (select auth.uid())
      and m.role = 'owner' and m.status = 'active'
  ));


-- Um estorno neutraliza o movimento na mesma competência.
create view internal.cash_box_flows as
  select m.*, case when reversal_of is null then amount_cents else -amount_cents end as net
  from public.cash_box_movements m;
revoke all on internal.cash_box_flows from public, anon, authenticated, service_role;

create function internal.cash_box_total(p_cash jsonb) returns numeric
language sql immutable set search_path = pg_catalog as $$
  select coalesce(
    (p_cash#>>'{opening,openingCashBalanceCents}')::numeric
      + coalesce((p_cash#>>'{postCutoffLedger,netCents}')::numeric,0),
    (p_cash->>'registeredCompanyNetCents')::numeric
  )
$$;
revoke all on function internal.cash_box_total from public, anon, authenticated, service_role;

create function public.manage_cash_boxes(
  p_company_id uuid, p_idempotency_key text, p_action text,
  p_source text default null, p_target text default null, p_amount_cents bigint default null,
  p_effective_date date default null, p_reason text default null, p_reversal_of uuid default null,
  p_start_month date default null, p_basis_points integer default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  request jsonb := jsonb_build_object('action',p_action,'source',p_source,'target',p_target,
    'amountCents',p_amount_cents,'effectiveDate',p_effective_date,'reason',p_reason,
    'reversalOf',p_reversal_of,'startMonth',p_start_month,'basisPoints',p_basis_points);
  attempt record;
  original public.cash_box_movements%rowtype;
  debit_box text;
  cash jsonb;
  available numeric;
  movement_kind text := p_action;
  response jsonb := jsonb_build_object('companyId',p_company_id,'eventId',gen_random_uuid());
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into attempt from internal.begin_idempotent_command(
    p_company_id,'manage_cash_boxes',p_idempotency_key,request,actor);
  if attempt.status = 'replayed' then return attempt.response_payload; end if;
  if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'boxes_require_fresh_snapshot' using errcode = '40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cash_boxes:' || p_company_id,0));
  perform internal.complete_idempotent_command(attempt.execution_id,p_company_id,'manage_cash_boxes',
    p_idempotency_key,request,attempt.request_hash,response,actor);

  if p_action = 'rate' then
    if num_nonnulls(p_source,p_target,p_amount_cents,p_effective_date,p_reason,p_reversal_of) <> 0
       or p_basis_points is null or p_basis_points not between 0 and 10000 or p_start_month is null
       or p_start_month not between '1970-01-01' and '2100-12-01' or extract(day from p_start_month) <> 1 then
      raise exception 'invalid_rate' using errcode = '22023';
    end if;
    insert into public.tax_reserve_rates(id,company_id,start_month,basis_points,actor_user_id,command_execution_id)
      values((response->>'eventId')::uuid,p_company_id,p_start_month,p_basis_points,actor,attempt.execution_id);
    return response;
  end if;

  if p_start_month is not null or p_basis_points is not null or length(p_reason) > 500 then
    raise exception 'invalid_box_fields' using errcode = '22023';
  end if;
  if p_action = 'reverse' then
    if num_nonnulls(p_source,p_target,p_amount_cents,p_effective_date) <> 0
       or p_reason is null or p_reason !~ '[^[:space:]]' then
      raise exception 'invalid_reversal' using errcode = '22023';
    end if;
    select * into original from public.cash_box_movements
      where company_id = p_company_id and id = p_reversal_of and reversal_of is null;
    if not found or exists (select from public.cash_box_movements where reversal_of = p_reversal_of) then
      raise exception 'invalid_reversal_target' using errcode = '22023';
    end if;
    p_source := original.source_box;
    p_target := original.target_box;
    p_amount_cents := original.amount_cents;
    p_effective_date := original.effective_date;
    movement_kind := original.kind;
    debit_box := p_target;
  else
    cash := public.query_opening_cash_position(p_company_id);
    if p_action is null or p_action not in ('use','transfer') or p_reversal_of is not null
       or p_source is null or p_target is null or p_source = p_target
       or p_source not in ('free','tax_reserve','warranty_reserve','emergency_reserve','available_profit')
       or p_target not in ('free','tax_reserve','warranty_reserve','emergency_reserve','available_profit')
       or (p_action = 'use' and p_target <> 'free')
       or p_amount_cents is null or p_amount_cents not between 1 and 9007199254740991
       or p_effective_date is null or p_effective_date < date '1970-01-01'
       or p_effective_date > (cash->>'serverBusinessDate')::date then
      raise exception 'invalid_box_movement' using errcode = '22023';
    end if;
    debit_box := p_source;
  end if;
  select coalesce(sum(case when target_box = debit_box then net else -net end),0)
    into available
    from internal.cash_box_flows where company_id = p_company_id and debit_box in (source_box,target_box);
  if debit_box = 'free' then
    available := available + internal.cash_box_total(coalesce(cash,public.query_opening_cash_position(p_company_id)));
  end if;
  if p_amount_cents > available then
    raise exception 'insufficient_box_balance' using errcode = '22023';
  end if;
  insert into public.cash_box_movements(id,company_id,source_box,target_box,amount_cents,kind,effective_date,
    reason,reversal_of,actor_user_id,command_execution_id)
  values((response->>'eventId')::uuid,p_company_id,p_source,p_target,p_amount_cents,movement_kind,
    p_effective_date,btrim(p_reason),p_reversal_of,actor,attempt.execution_id);
  return response;
end $$;

create function public.query_cash_boxes(p_company_id uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  total numeric;
  year_start date;
  next_month date;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_month is null or p_month not between '1970-01-01' and '2100-12-01' or extract(day from p_month) <> 1 then
    raise exception 'invalid_month' using errcode = '22023';
  end if;
  year_start := date_trunc('year',p_month)::date;
  next_month := (p_month + interval '1 month')::date;
  total := internal.cash_box_total(public.query_opening_cash_position(p_company_id));
  return (
    with flows as (
      select * from internal.cash_box_flows where company_id = p_company_id
    ), balances as (
      select box,coalesce(sum(delta),0) + case when box='free' then total else 0 end as balance
      from unnest(array['free','tax_reserve','warranty_reserve','emergency_reserve','available_profit']) box
      left join (select source_box as name,-net as delta from flows union all
                 select target_box,net from flows) changes on name=box
      group by box
    ), months as (
      select d::date as m, (select basis_points from public.tax_reserve_rates
        where company_id=p_company_id and start_month <= d::date order by start_month desc,version desc limit 1) as rate
      from generate_series(year_start::timestamp,p_month::timestamp,interval '1 month') d
    ), monthly as materialized (
      select m,rate,case when rate is not null then floor(rate::numeric *
        (internal.compute_bi01_period_evidence(p_company_id,'operational',extract(year from m)::int,
          extract(month from m)::int)#>>'{snapshot_summary,net_revenue_cents}')::numeric / 10000 + 0.5) end as recommended,
        coalesce(saved,0) as saved,coalesce(used,0) as used,coalesce(received,0) as received
      from months left join (
        select date_trunc('month',effective_date)::date as m,
          sum(case when target_box='tax_reserve' then net else -net end) filter(where kind='transfer') as saved,
          sum(net) filter(where kind='use') as used
        from flows where effective_date >= year_start and effective_date < next_month
          and 'tax_reserve' in (source_box,target_box) group by 1
      ) movements using(m) left join (
        select date_trunc('month',effective_date)::date as m,sum(amount_cents) as received
        from public.cash_entries where company_id=p_company_id and entry_origin='sale_receipt'
          and effective_date >= year_start and effective_date < next_month group by 1
      ) receipts using(m)
    )
    select jsonb_build_object('companyId',p_company_id,'month',to_char(p_month,'YYYY-MM'),
      'balances',(select jsonb_object_agg(box,balance::text) from balances),
      'basisPoints',max(rate) filter(where m=p_month),
      'januaryRate',(select basis_points from public.tax_reserve_rates where company_id=p_company_id
        and start_month <= '2027-01-01' order by start_month desc,version desc limit 1),
      'period',jsonb_build_object('recommended', (sum(recommended) filter(where m=p_month))::text,
        'saved',(sum(saved) filter(where m=p_month))::text,'used',(sum(used) filter(where m=p_month))::text,
        'received',(sum(received) filter(where m=p_month))::text),
      'year',jsonb_build_object('recommended',sum(recommended)::text,'saved',sum(saved)::text,
        'used',sum(used)::text,'received',sum(received)::text),
      'missing',greatest(0,sum(recommended)-sum(saved)+sum(used))::text,
      'events',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'source',source_box,
        'target',target_box,'amountCents',amount_cents,'effectiveDate',effective_date,'reason',reason,
        'reversalOf',reversal_of) order by effective_date desc,recorded_at desc,id)
        from flows where effective_date >= p_month and effective_date < next_month),'[]'::jsonb))
    from monthly
  );
end $$;

revoke all on function public.manage_cash_boxes, public.query_cash_boxes from public, anon, authenticated, service_role;
grant execute on function public.manage_cash_boxes, public.query_cash_boxes to authenticated;

-- Incluir o novo comando sem remover os de outras frentes (inclusive GAR-01).
do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := replace(pg_get_functiondef(fn),E'\r\n',E'\n');
    if strpos(ddl,'''record_opening_settlement'',') = 0 or
       strpos(ddl,'''record_opening_settlement'') then') = 0 then
      raise exception 'Revisar reconciliação de %', fn;
    end if;
    execute replace(ddl,'''record_opening_settlement''','''manage_cash_boxes'', ''record_opening_settlement''');
  end loop;
end $$;
