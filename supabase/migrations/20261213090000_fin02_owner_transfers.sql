-- FIN-02. Movimentos do titular afetam somente o caixa.
create table public.owner_transfers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  kind text not null check (kind in ('withdrawal','contribution')),
  payment_method text check (payment_method in ('pix','cash','debit_card','credit_card','bank_transfer','boleto','other')),
  note text check (length(note) <= 500),
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  effective_date date not null,
  reversal_of uuid,
  reason text,
  actor_user_id uuid not null,
  command_execution_id uuid not null unique,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (company_id, id, kind, amount_cents, effective_date),
  unique (company_id, id, amount_cents, effective_date, command_execution_id),
  unique (reversal_of),
  foreign key (company_id, reversal_of, kind, amount_cents, effective_date)
    references public.owner_transfers(company_id, id, kind, amount_cents, effective_date),
  foreign key (company_id, actor_user_id) references public.company_memberships(company_id, user_id),
  foreign key (company_id, command_execution_id) references internal.command_executions(company_id, id),
  check ((reversal_of is null and reason is null) or
         (reversal_of is not null and reason is not null and length(btrim(reason)) between 1 and 500))
);

create index owner_transfers_by_date on public.owner_transfers(company_id, effective_date);
create trigger trg_owner_transfers_append_only before update or delete on public.owner_transfers
  for each row execute function internal.prevent_append_only_mutation();

alter table public.owner_transfers enable row level security;
alter table public.owner_transfers force row level security;
revoke all on public.owner_transfers from public, anon, authenticated, service_role;
grant select on public.owner_transfers to authenticated;
create policy owner_transfers_select_owner on public.owner_transfers
  for select to authenticated using (exists (
    select from public.company_memberships m
    where m.company_id = owner_transfers.company_id and m.user_id = (select auth.uid())
      and m.role = 'owner' and m.status = 'active'
  ));

alter table public.cash_entries
  add column owner_transfer_id uuid unique,
  add foreign key (company_id, owner_transfer_id, amount_cents, effective_date, command_execution_id)
    references public.owner_transfers(company_id, id, amount_cents, effective_date, command_execution_id);

-- Conservar literalmente a exclusividade das origens até MIG-03.
do $$
declare
  previous_sources text;
begin
  select pg_get_expr(conbin, conrelid) into strict previous_sources
  from pg_constraint where conrelid = 'public.cash_entries'::regclass
    and conname = 'cash_entries_exclusive_source_link_check';
  alter table public.cash_entries drop constraint cash_entries_exclusive_source_link_check;
  execute format($check$
    alter table public.cash_entries add constraint cash_entries_exclusive_source_link_check check (
      (owner_transfer_id is null and (%s)) or (
        owner_transfer_id is not null and (
          (entry_direction = 'inflow' and entry_origin in ('owner_contribution','owner_withdrawal_reversal')) or
          (entry_direction = 'outflow' and entry_origin in ('owner_withdrawal','owner_contribution_reversal'))
        ) and num_nonnulls(opening_settlement_id, settlement_id, obligation_id, origin_acquisition_id, origin_item_id,
          origin_cost_entry_id, origin_reservation_id, reservation_payment_id, reservation_refund_id,
          origin_sale_id, sale_receipt_id, sale_charge_settlement_id, sale_refund_id,
          sale_charge_recovery_id, origin_exchange_id, exchange_boot_settlement_id) = 0
      )
    )
  $check$, previous_sources);
end;
$$;

create function public.record_owner_transfer(
  p_company_id uuid, p_idempotency_key text, p_kind text default null,
  p_amount_cents bigint default null, p_effective_date date default null,
  p_payment_method text default null, p_note text default null,
  p_reversal_of uuid default null, p_reason text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_command constant text := 'record_owner_transfer';
  v_request jsonb := jsonb_build_object('kind',p_kind,'paymentMethod',p_payment_method,'note',p_note,
    'amountCents',p_amount_cents,'effectiveDate',p_effective_date,'reversalOf',p_reversal_of,'reason',p_reason);
  v_attempt record;
  v_original public.owner_transfers%rowtype;
  v_event uuid := gen_random_uuid();
  v_response jsonb;
  v_origin text;
begin
  perform internal.assert_opening_owner(p_company_id);
  select * into v_attempt from internal.begin_idempotent_command(
    p_company_id, v_command, p_idempotency_key, v_request, v_actor);
  if v_attempt.status = 'replayed' then return v_attempt.response_payload; end if;

  if current_setting('transaction_isolation') = 'repeatable read' then
    raise exception 'transfer_requires_fresh_snapshot' using errcode = '40001';
  end if;
  if p_reversal_of is not null then
    if p_kind is not null or p_note is not null or p_payment_method is not null or
       p_amount_cents is not null or p_effective_date is not null or p_reason is null
       or length(btrim(p_reason)) not between 1 and 500 or p_reason !~ '[^[:space:]]' then
      raise exception 'invalid_reversal' using errcode = '22023';
    end if;
    select * into v_original from public.owner_transfers s
    where s.company_id = p_company_id and s.id = p_reversal_of and s.reversal_of is null
    for update;
    if not found or exists (select from public.owner_transfers where reversal_of = p_reversal_of) then
      raise exception 'invalid_reversal_target' using errcode = '22023';
    end if;
    p_kind := v_original.kind;
    p_payment_method := v_original.payment_method;
    p_amount_cents := v_original.amount_cents;
    p_effective_date := v_original.effective_date;
  else
    if p_kind is null or p_kind not in ('withdrawal','contribution') or p_reason is not null
       or p_amount_cents is null or p_amount_cents not between 1 and 9007199254740991
       or length(p_note) > 500 or p_payment_method not in
          ('pix','cash','debit_card','credit_card','bank_transfer','boleto','other') then
      raise exception 'invalid_transfer' using errcode = '22023';
    end if;
    -- Serializar a verificação do corte com a confirmação da abertura.
    perform pg_advisory_xact_lock_shared(internal.opening_inputs_lock_key(p_company_id));
    if p_effective_date is null or p_effective_date < date '1970-01-01'
       or p_effective_date > (public.query_opening_cash_position(p_company_id)->>'serverBusinessDate')::date
       or exists (select from public.company_openings where company_id = p_company_id
                  and reference_date >= p_effective_date) then
      raise exception 'invalid_transfer_date' using errcode = '22023';
    end if;
  end if;

  v_response := jsonb_build_object('companyId', p_company_id, 'eventId', v_event);
  perform internal.complete_idempotent_command(v_attempt.execution_id, p_company_id, v_command,
    p_idempotency_key, v_request, v_attempt.request_hash, v_response, v_actor);
  insert into public.owner_transfers(id, company_id, kind, payment_method, note, amount_cents, effective_date,
    reversal_of, reason, actor_user_id, command_execution_id)
  values(v_event, p_company_id, p_kind, p_payment_method, p_note, p_amount_cents, p_effective_date,
    p_reversal_of, btrim(p_reason), v_actor, v_attempt.execution_id);

  v_origin := 'owner_' || p_kind || case when p_reversal_of is null then '' else '_reversal' end;
  insert into public.cash_entries(company_id, owner_transfer_id, entry_origin, entry_direction,
    amount_cents, effective_date, payment_method, description, actor_user_id, command_execution_id)
  values(p_company_id, v_event, v_origin,
    case when v_origin in ('owner_contribution','owner_withdrawal_reversal') then 'inflow' else 'outflow' end,
    p_amount_cents, p_effective_date, p_payment_method, case v_origin
      when 'owner_contribution' then 'Aporte do titular'
      when 'owner_withdrawal' then 'Retirada do titular'
      when 'owner_contribution_reversal' then 'Estorno de aporte'
      else 'Estorno de retirada' end, v_actor, v_attempt.execution_id);
  return v_response;
end;
$$;

revoke all on function public.record_owner_transfer(uuid,text,text,bigint,date,text,text,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_owner_transfer(uuid,text,text,bigint,date,text,text,uuid,text) to authenticated;

create function public.query_owner_transfers(p_company_id uuid, p_start_date date, p_end_date date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'invalid_transfer_range' using errcode = '22023';
  end if;
  return (
    with events as (
      select t.*, to_char(effective_date,'YYYY-MM') as month_key,
        case when reversal_of is null then amount_cents else -amount_cents end as net
      from public.owner_transfers t
      where company_id = p_company_id and effective_date between p_start_date and p_end_date
    ), totals as (
      select month_key, coalesce(sum(net) filter (where kind = 'withdrawal'),0)::text as withdrawn,
        coalesce(sum(net) filter (where kind = 'contribution'),0)::text as contributed
      from events group by month_key
    )
    select jsonb_build_object('companyId',p_company_id,'startDate',p_start_date,'endDate',p_end_date,
      'months',coalesce((select jsonb_object_agg(month_key,jsonb_build_object(
        'withdrawnCents',withdrawn,'contributedCents',contributed)) from totals),'{}'::jsonb),
      'events',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'amountCents',amount_cents,
        'effectiveDate',effective_date,'paymentMethod',payment_method,'note',note,'reversalOf',reversal_of,
        'reason',reason,'recordedAt',recorded_at) order by effective_date desc, recorded_at desc,id)
        from events),'[]'::jsonb))
  );
end;
$$;

revoke all on function public.query_owner_transfers(uuid,date,date) from public, anon, authenticated, service_role;
grant execute on function public.query_owner_transfers(uuid,date,date) to authenticated;

-- BI-01 e BI-03 leem todas as origens. Fechamento ignora caixa e a posição
-- BI-04 soma pela direção em query_opening_cash_position.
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
    $filter$'owner_contribution', 'owner_withdrawal', 'owner_contribution_reversal', 'owner_withdrawal_reversal',
    $filter$ || origin_filter);
  ddl := replace(ddl,origin_total,
    $total$'owner_contribution', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'owner_contribution'),0)::text,
          'owner_withdrawal', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'owner_withdrawal'),0)::text,
          'owner_contribution_reversal', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'owner_contribution_reversal'),0)::text,
          'owner_withdrawal_reversal', coalesce(sum(c.amount_cents) filter (where c.entry_origin = 'owner_withdrawal_reversal'),0)::text,
          $total$ || origin_total);
  execute ddl;

  ddl := pg_get_functiondef('public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)'::regprocedure);
  if strpos(ddl,'''opening_receipt'',') = 0 then raise exception 'Revisar filtro de exportação'; end if;
  execute replace(ddl,'''opening_receipt'',',
    $filter$'owner_contribution','owner_withdrawal','owner_contribution_reversal','owner_withdrawal_reversal','opening_receipt',$filter$);
end $$;

-- Incluir o novo comando sem remover os de outras frentes (inclusive GAR-01).
do $$
declare
  fn regprocedure;
  ddl text;
begin
  foreach fn in array array['public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
      'public.abandon_idempotent_command(uuid,text,text)'::regprocedure] loop
    ddl := pg_get_functiondef(fn);
    if strpos(ddl,'''record_opening_settlement'',') = 0 or
       strpos(ddl,'''record_opening_settlement'') then') = 0 then
      raise exception 'Revisar reconciliação de %', fn;
    end if;
    execute replace(ddl,'''record_opening_settlement''','''record_owner_transfer'', ''record_opening_settlement''');
  end loop;
end $$;
