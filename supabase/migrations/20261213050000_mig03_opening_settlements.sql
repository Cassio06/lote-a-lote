-- MIG-03. O corte e seus filhos continuam selados. Cada evento tem seu próprio
-- comando e contrapartida de caixa. Um estorno corrige a mesma data efetiva.
alter table public.opening_balance_items
  add unique (company_id, balance_id, id);

create table public.opening_settlements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  balance_id uuid not null,
  item_id uuid,
  amount_cents bigint not null check (amount_cents between 1 and 100000000000000),
  effective_date date not null,
  reversal_of uuid,
  reason text,
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (company_id, balance_id, id),
  unique (company_id, id, amount_cents, effective_date, command_execution_id),
  unique (reversal_of),
  foreign key (company_id, balance_id) references public.opening_balances(company_id, id),
  foreign key (company_id, balance_id, item_id) references public.opening_balance_items(company_id, balance_id, id),
  foreign key (company_id, balance_id, reversal_of) references public.opening_settlements(company_id, balance_id, id),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id, id),
  check ((reversal_of is null and reason is null) or
         (reversal_of is not null and reason is not null and length(btrim(reason)) between 1 and 500))
);

create index opening_settlements_by_item
  on public.opening_settlements(company_id, balance_id, item_id, effective_date);
create trigger trg_opening_settlements_append_only before update or delete on public.opening_settlements
  for each row execute function internal.prevent_append_only_mutation();

alter table public.opening_settlements enable row level security;
alter table public.opening_settlements force row level security;
revoke all on public.opening_settlements from public, anon, authenticated, service_role;
grant select on public.opening_settlements to authenticated;
create policy opening_settlements_select_owner on public.opening_settlements
  for select to authenticated using (exists (
    select from public.company_memberships m
    where m.company_id = opening_settlements.company_id and m.user_id = (select auth.uid())
      and m.role = 'owner' and m.status = 'active'
  ));

alter table public.cash_entries
  add column opening_settlement_id uuid unique,
  add foreign key (company_id, opening_settlement_id, amount_cents, effective_date, command_execution_id)
    references public.opening_settlements(company_id, id, amount_cents, effective_date, command_execution_id);

-- Conservar literalmente a exclusividade das origens de FIN-01 a NEG-04.
do $$
declare
  previous_sources text;
begin
  select pg_get_expr(conbin, conrelid) into strict previous_sources
  from pg_constraint where conrelid = 'public.cash_entries'::regclass
    and conname = 'cash_entries_exclusive_source_link_check';
  alter table public.cash_entries drop constraint cash_entries_entry_origin_check,
    drop constraint cash_entries_exclusive_source_link_check;
  execute format($check$
    alter table public.cash_entries add constraint cash_entries_exclusive_source_link_check check (
      (opening_settlement_id is null and (%s)) or (
        opening_settlement_id is not null and (
          (entry_direction = 'inflow' and entry_origin in ('opening_receipt','opening_payment_reversal')) or
          (entry_direction = 'outflow' and entry_origin in ('opening_payment','opening_receipt_reversal'))
        ) and num_nonnulls(settlement_id, obligation_id, origin_acquisition_id, origin_item_id,
          origin_cost_entry_id, origin_reservation_id, reservation_payment_id, reservation_refund_id,
          origin_sale_id, sale_receipt_id, sale_charge_settlement_id, sale_refund_id,
          sale_charge_recovery_id, origin_exchange_id, exchange_boot_settlement_id) = 0
      )
    )
  $check$, previous_sources);
end;
$$;

create function public.record_opening_settlement(
  p_company_id uuid, p_idempotency_key text, p_balance_id uuid,
  p_item_id uuid default null, p_amount_cents bigint default null, p_effective_date date default null,
  p_reversal_of uuid default null, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_command constant text := 'record_opening_settlement';
  v_request jsonb := jsonb_build_object('balanceId',p_balance_id,'itemId',p_item_id,
    'amountCents',p_amount_cents,'effectiveDate',p_effective_date,'reversalOf',p_reversal_of,'reason',p_reason);
  v_attempt record;
  v_balance record;
  v_target bigint;
  v_label text;
  v_original public.opening_settlements%rowtype;
  v_event uuid := gen_random_uuid();
  v_response jsonb;
  v_origin text;
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into v_attempt from internal.begin_idempotent_command(
    p_company_id, v_command, p_idempotency_key, v_request, v_actor);
  if v_attempt.status = 'replayed' then return v_attempt.response_payload; end if;

  -- Uma transação REPEATABLE READ conservaria um snapshot anterior ao lock,
  -- mesmo depois de outra sessão ter gravado. Falhar antes de admitir essa baixa.
  if current_setting('transaction_isolation') = 'repeatable read' then
    raise exception 'settlement_requires_fresh_snapshot' using errcode = '40001';
  end if;
  -- Chaves distintas disputam o mesmo saldo. O SELECT de soma, após o lock,
  -- usa o snapshot novo de READ COMMITTED do PostgREST.
  select b.*, o.reference_date into v_balance
  from public.opening_balances b join public.company_openings o on o.id = b.opening_id
  where b.company_id = p_company_id and b.id = p_balance_id and b.nature in ('receivable','payable')
  for update of b;
  if not found then raise exception 'invalid_balance' using errcode = '22023'; end if;

  if v_balance.breakdown_item_count > 0 then
    select i.amount_cents, i.label into v_target, v_label from public.opening_balance_items i
    where i.company_id = p_company_id and i.balance_id = p_balance_id and i.id = p_item_id;
    if not found then raise exception 'invalid_balance_item' using errcode = '22023'; end if;
  elsif p_item_id is not null then
    raise exception 'unexpected_balance_item' using errcode = '22023';
  else
    v_target := v_balance.amount_cents;
    v_label := case v_balance.nature when 'receivable' then 'A receber' else 'A pagar' end;
  end if;

  if p_reversal_of is not null then
    if p_amount_cents is not null or p_effective_date is not null or p_reason is null
       or length(btrim(p_reason)) not between 1 and 500 or p_reason !~ '[^[:space:]]' then
      raise exception 'invalid_reversal' using errcode = '22023';
    end if;
    select * into v_original from public.opening_settlements s
    where s.company_id = p_company_id and s.balance_id = p_balance_id
      and s.item_id is not distinct from p_item_id and s.id = p_reversal_of and s.reversal_of is null
      and not exists (select from public.opening_settlements r where r.reversal_of = s.id);
    if not found then raise exception 'invalid_reversal_target' using errcode = '22023'; end if;
    p_amount_cents := v_original.amount_cents;
    p_effective_date := v_original.effective_date;
  else
    if p_reason is not null or p_amount_cents is null or p_amount_cents <= 0 then
      raise exception 'invalid_settlement_amount' using errcode = '22023';
    end if;
    -- A abertura concilia exatamente a soma dos itens. Cada par estornado
    -- zera no mesmo dia, logo a soma válida é monotônica em qualquer data.
    if p_amount_cents + (select coalesce(sum(case when s.reversal_of is null then s.amount_cents else -s.amount_cents end),0)
      from public.opening_settlements s where s.company_id = p_company_id and s.balance_id = p_balance_id
        and s.item_id is not distinct from p_item_id) > v_target then
      raise exception 'opening_balance_exceeded' using errcode = '22023';
    end if;
  end if;
  if p_effective_date is null or p_effective_date <= v_balance.reference_date or
     p_effective_date > (public.query_opening_cash_position(p_company_id)->>'serverBusinessDate')::date then
    raise exception 'invalid_settlement_date' using errcode = '22023';
  end if;

  v_response := jsonb_build_object('companyId', p_company_id, 'eventId', v_event);
  perform internal.complete_idempotent_command(v_attempt.execution_id, p_company_id, v_command,
    p_idempotency_key, v_request, v_attempt.request_hash, v_response, v_actor);
  insert into public.opening_settlements(id, company_id, balance_id, item_id, amount_cents, effective_date,
    reversal_of, reason, actor_user_id, command_execution_id)
  values(v_event, p_company_id, p_balance_id, p_item_id, p_amount_cents, p_effective_date,
    p_reversal_of, btrim(p_reason), v_actor, v_attempt.execution_id);

  v_origin := case v_balance.nature when 'receivable' then 'opening_receipt' else 'opening_payment' end
    || case when p_reversal_of is null then '' else '_reversal' end;
  insert into public.cash_entries(company_id, opening_settlement_id, entry_origin, entry_direction,
    amount_cents, effective_date, description, actor_user_id, command_execution_id)
  values(p_company_id, v_event, v_origin,
    case when v_origin in ('opening_receipt','opening_payment_reversal') then 'inflow' else 'outflow' end,
    p_amount_cents, p_effective_date, left('Abertura · ' || v_label, 240), v_actor, v_attempt.execution_id);
  return v_response;
end;
$$;

revoke all on function public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text) to authenticated;

-- A consulta histórica cobre somente os saldos e a prova do caixa. O histórico
-- mostra os eventos (inclusive correções) cuja data efetiva já foi alcançada.
create function public.query_opening_settlements(p_company_id uuid, p_position_date date default null)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_cash jsonb;
  v_day date;
  v_cutoff date;
begin
  perform internal.assert_opening_owner(p_company_id);
  v_cash := public.query_opening_cash_position(p_company_id, p_position_date);
  v_day := (v_cash->>'requestedPositionDate')::date;
  select reference_date into v_cutoff from public.company_openings where company_id = p_company_id;
  if v_day > (v_cash->>'serverBusinessDate')::date or v_day < v_cutoff then
    raise exception 'invalid_position_date' using errcode = '22023';
  end if;
  return (
    with events as (
      select s.balance_id, s.item_id, sum(case when s.reversal_of is null then s.amount_cents else -s.amount_cents end) settled,
        jsonb_agg(jsonb_build_object('id',s.id,'amountCents',s.amount_cents,'effectiveDate',s.effective_date,
          'reversalOf',s.reversal_of,'reason',s.reason,'recordedAt',s.recorded_at)
          order by s.effective_date desc, s.recorded_at desc, s.id) history
      from public.opening_settlements s where s.company_id = p_company_id and s.effective_date <= v_day
      group by s.balance_id, s.item_id
    )
    select jsonb_build_object('companyId',p_company_id,'positionDate',v_day,'referenceDate',v_cutoff,
      'businessDate',v_cash->>'serverBusinessDate','cashProof',v_cash,
      'balances',coalesce(jsonb_agg(jsonb_build_object(
        'balanceId',b.id,'nature',b.nature,'itemId',i.id,'label',i.label,'counterparty',i.counterparty_label,
        'dueDate',coalesce(i.due_business_date::text, i.due_competence_year::text || '-' || lpad(i.due_competence_month::text,2,'0')),
        'originalCents',coalesce(i.amount_cents,b.amount_cents),'settledCents',coalesce(e.settled,0),
        'remainingCents',coalesce(i.amount_cents,b.amount_cents)-coalesce(e.settled,0),
        'history',coalesce(e.history,'[]'::jsonb)) order by b.nature desc,i.item_key), '[]'::jsonb))
    from public.opening_balances b
    left join public.opening_balance_items i on i.balance_id = b.id
    left join events e on e.balance_id = b.id and e.item_id is not distinct from i.id
    where b.company_id = p_company_id and b.nature in ('receivable','payable') and b.amount_cents > 0
  );
end;
$$;

revoke all on function public.query_opening_settlements(uuid,date) from public, anon, authenticated, service_role;
grant execute on function public.query_opening_settlements(uuid,date) to authenticated;
