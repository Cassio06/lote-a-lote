-- FIN-05: Estorno append-only de baixa de despesa geral (`general_expense`).
--
-- Migration estritamente aditiva:
-- - Adiciona `reversal_of` (UNIQUE) e `reason` em `public.financial_settlements`,
--   seguindo o padrão de `public.opening_settlements`.
-- - Permite a recomposição segura de `paid_amount_cents` em `public.financial_obligations`
--   exclusivamente para `general_expense` dentro da RPC de estorno, validando a soma
--   líquida contra `public.financial_settlements`.
-- - Estende `public.cash_entries` para a contrapartida de entrada `general_expense_reversal`.
-- - Cria a RPC idempotente `public.reverse_financial_settlement` (SECURITY DEFINER).
-- - Atualiza leitores de obrigações, extrato, exportação CSV e conciliação de comandos
--   usando patches com contagem conferida (padrão CMP-01).

-- ---------------------------------------------------------------------------
-- 1. Colunas e restrições aditivas em public.financial_settlements
-- ---------------------------------------------------------------------------
alter table public.financial_settlements
  add column reversal_of uuid null,
  add column reason text null,
  add constraint financial_settlements_company_obligation_id_amount_key
    unique (company_id, obligation_id, id, amount_cents),
  add constraint financial_settlements_reversal_of_key
    unique (reversal_of),
  add constraint financial_settlements_reversal_of_fkey
    foreign key (company_id, obligation_id, reversal_of, amount_cents)
    references public.financial_settlements (company_id, obligation_id, id, amount_cents)
    on delete restrict,
  add constraint financial_settlements_reversal_consistency_check check (
    (reversal_of is null and reason is null)
    or (
      reversal_of is not null
      and reversal_of <> id
      and reason is not null
      and pg_catalog.char_length(pg_catalog.btrim(reason)) between 5 and 500
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Contrapartida de caixa para estorno de despesa geral em public.cash_entries
-- ---------------------------------------------------------------------------
do $fin05_cash$
declare
  previous_sources text;
begin
  select pg_get_expr(conbin, conrelid) into strict previous_sources
  from pg_constraint
  where conrelid = 'public.cash_entries'::regclass
    and conname = 'cash_entries_exclusive_source_link_check';

  alter table public.cash_entries
    drop constraint cash_entries_exclusive_source_link_check;

  execute format($check$
    alter table public.cash_entries add constraint cash_entries_exclusive_source_link_check check (
      (%s)
      or (
        entry_origin = 'general_expense_reversal'
        and entry_direction = 'inflow'
        and settlement_id is not null
        and obligation_id is not null
        and num_nonnulls(
          origin_acquisition_id, origin_item_id, origin_cost_entry_id,
          origin_reservation_id, reservation_payment_id, reservation_refund_id,
          origin_sale_id, sale_receipt_id, sale_charge_settlement_id, sale_refund_id,
          sale_charge_recovery_id, origin_exchange_id, exchange_boot_settlement_id,
          opening_settlement_id, owner_transfer_id
        ) = 0
      )
    )
  $check$, previous_sources);
end;
$fin05_cash$;

-- ---------------------------------------------------------------------------
-- 3. Guarda de imutabilidade de public.financial_obligations: permite redução
--    de paid_amount_cents apenas para general_expense dentro do estorno, com
--    reconciliação exata contra public.financial_settlements.
-- ---------------------------------------------------------------------------
create or replace function internal.protect_financial_obligation_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.financial_obligations does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.direction is distinct from old.direction
    or new.obligation_origin is distinct from old.obligation_origin
    or new.origin_acquisition_id is distinct from old.origin_acquisition_id
    or new.origin_item_id is distinct from old.origin_item_id
    or new.origin_cost_entry_id is distinct from old.origin_cost_entry_id
    or new.original_amount_cents is distinct from old.original_amount_cents
    or new.currency_code is distinct from old.currency_code
    or new.competence_date is distinct from old.competence_date
    or new.created_by is distinct from old.created_by
    or new.command_execution_id is distinct from old.command_execution_id
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on financial_obligation % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.paid_amount_cents < old.paid_amount_cents then
    if old.obligation_origin <> 'general_expense'
      or pg_catalog.current_setting('lote_a_lote.allow_settlement_reversal', true) is distinct from 'on'
      or new.paid_amount_cents <> (
        select coalesce(pg_catalog.sum(
          case when s.reversal_of is null then s.amount_cents else -s.amount_cents end
        ), 0)::bigint
        from public.financial_settlements s
        where s.company_id = old.company_id
          and s.obligation_id = old.id
      )
    then
      raise exception 'paid_amount_cents on financial_obligation % cannot decrease', old.id
        using errcode = '42501';
    end if;
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_financial_obligation_immutables()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. RPC pública idempotente: public.reverse_financial_settlement
-- ---------------------------------------------------------------------------
create function public.reverse_financial_settlement(
  p_company_id uuid,
  p_idempotency_key text,
  p_settlement_id uuid,
  p_reason text,
  p_reversal_date date default null,
  p_expected_version integer default null
)
returns table (
  replayed boolean,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_reason text;
  v_timezone text;
  v_today date;
  v_reversal_date date;
  v_request_payload jsonb;
  v_begin record;
  v_target_obligation_id uuid;
  v_ob public.financial_obligations%rowtype;
  v_original public.financial_settlements%rowtype;
  v_new_paid_cents bigint;
  v_new_status text;
  v_new_version integer;
  v_reversal_settlement_id uuid;
  v_cash_entry_id uuid;
  v_recorded_at timestamptz;
  v_response jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  v_actor_user_id := auth.uid();

  if p_settlement_id is null then
    raise exception 'settlement_id is required'
      using errcode = '22023';
  end if;

  v_reason := pg_catalog.btrim(coalesce(p_reason, ''));
  if pg_catalog.char_length(v_reason) < 5 or pg_catalog.char_length(v_reason) > 500 then
    raise exception 'Informe um motivo com pelo menos 5 caracteres (máximo 500)'
      using errcode = '22023';
  end if;

  if p_expected_version is not null and p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(nullif(pg_catalog.btrim(coalesce(v_timezone, '')), ''), 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  v_reversal_date := coalesce(p_reversal_date, v_today);
  if v_reversal_date < date '1970-01-01' or v_reversal_date > v_today then
    raise exception 'A data do estorno não pode ser anterior a 1970-01-01 nem futura'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'settlement_id', p_settlement_id,
    'reason', v_reason,
    'reversal_date', p_reversal_date,
    'expected_version', p_expected_version
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'reverse_financial_settlement',
    p_idempotency_key,
    v_request_payload,
    v_actor_user_id,
    'user'
  ) b;

  if v_begin.status = 'replayed' then
    return query
      select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  if pg_catalog.current_setting('transaction_isolation') = 'repeatable read' then
    raise exception 'settlement_reversal_requires_fresh_snapshot'
      using errcode = '40001';
  end if;

  select s.obligation_id
  into v_target_obligation_id
  from public.financial_settlements s
  where s.company_id = p_company_id
    and s.id = p_settlement_id;

  if not found then
    if exists (
      select 1 from public.sale_receipts sr
      where sr.company_id = p_company_id and sr.id = p_settlement_id
    ) or exists (
      select 1 from public.sale_charge_settlements scs
      where scs.company_id = p_company_id and scs.id = p_settlement_id
    ) or exists (
      select 1 from public.reservation_payments rp
      where rp.company_id = p_company_id and rp.id = p_settlement_id
    ) or exists (
      select 1 from public.exchange_boot_settlements ebs
      where ebs.company_id = p_company_id and ebs.id = p_settlement_id
    ) then
      raise exception 'Somente pagamentos de despesas gerais podem ser desfeitos: recebimentos de venda, reservas ou trocas não podem ser estornados aqui'
        using errcode = '22023';
    end if;

    raise exception 'settlement % not found in company %', p_settlement_id, p_company_id
      using errcode = '23503';
  end if;

  -- Lock exclusivo na obrigação na mesma ordem de record_financial_settlement.
  select o.*
  into v_ob
  from public.financial_obligations o
  where o.company_id = p_company_id
    and o.id = v_target_obligation_id
  for update;

  if not found then
    raise exception 'financial_obligation % not found in company %', v_target_obligation_id, p_company_id
      using errcode = '23503';
  end if;

  if p_expected_version is not null and v_ob.version <> p_expected_version then
    raise exception 'version_conflict: financial_obligation % is at version % but version % was expected',
      v_ob.id, v_ob.version, p_expected_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_ob.version::text;
  end if;

  if v_ob.obligation_origin <> 'general_expense' then
    raise exception 'Somente pagamentos de despesas gerais podem ser desfeitos (origem atual: %)',
      v_ob.obligation_origin
      using errcode = '22023';
  end if;

  if v_ob.status = 'cancelled' then
    raise exception 'Não é possível desfazer pagamento de uma obrigação cancelada'
      using errcode = '22023';
  end if;

  select s.*
  into v_original
  from public.financial_settlements s
  where s.company_id = p_company_id
    and s.id = p_settlement_id;

  if v_original.reversal_of is not null then
    raise exception 'Não é possível estornar um lançamento que já é um estorno'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.financial_settlements r
    where r.reversal_of = v_original.id
  ) then
    raise exception 'Este pagamento já foi desfeito anteriormente'
      using errcode = '22023';
  end if;

  if v_reversal_date < v_original.settlement_date then
    raise exception 'A data do estorno (%) não pode ser anterior à data do pagamento (%)',
      v_reversal_date, v_original.settlement_date
      using errcode = '22023';
  end if;

  if v_ob.paid_amount_cents < v_original.amount_cents then
    raise exception 'Saldo pago inconsistente na obrigação %', v_ob.id
      using errcode = '22023';
  end if;

  v_new_paid_cents := v_ob.paid_amount_cents - v_original.amount_cents;
  v_new_status := case
    when v_new_paid_cents = 0 then 'open'
    else 'partially_paid'
  end;

  insert into public.financial_settlements (
    company_id,
    obligation_id,
    settlement_date,
    currency_code,
    amount_cents,
    payment_method,
    notes,
    reversal_of,
    reason,
    actor_user_id,
    actor_source,
    command_execution_id
  )
  values (
    p_company_id,
    v_ob.id,
    v_reversal_date,
    'BRL',
    v_original.amount_cents,
    v_original.payment_method,
    null,
    v_original.id,
    v_reason,
    v_actor_user_id,
    'user',
    v_begin.execution_id
  )
  returning id, recorded_at into v_reversal_settlement_id, v_recorded_at;

  insert into public.cash_entries (
    company_id,
    entry_direction,
    entry_origin,
    settlement_id,
    obligation_id,
    origin_acquisition_id,
    origin_item_id,
    origin_cost_entry_id,
    effective_date,
    currency_code,
    amount_cents,
    description,
    payment_method,
    reconciliation_status,
    actor_user_id,
    actor_source,
    command_execution_id
  )
  values (
    p_company_id,
    'inflow',
    'general_expense_reversal',
    v_reversal_settlement_id,
    v_ob.id,
    null,
    null,
    null,
    v_reversal_date,
    'BRL',
    v_original.amount_cents,
    pg_catalog.left('Estorno · ' || v_ob.description, 240),
    v_original.payment_method,
    'unreconciled',
    v_actor_user_id,
    'user',
    v_begin.execution_id
  )
  returning id into v_cash_entry_id;

  perform pg_catalog.set_config('lote_a_lote.allow_settlement_reversal', 'on', true);
  update public.financial_obligations
  set paid_amount_cents = v_new_paid_cents,
      status = v_new_status,
      version = version + 1
  where company_id = p_company_id
    and id = v_ob.id
  returning version into v_new_version;
  perform pg_catalog.set_config('lote_a_lote.allow_settlement_reversal', '', true);

  v_response := pg_catalog.jsonb_build_object(
    'reversal_settlement_id', v_reversal_settlement_id,
    'reversed_settlement_id', v_original.id,
    'cash_entry_id', v_cash_entry_id,
    'obligation_id', v_ob.id,
    'company_id', p_company_id,
    'obligation_origin', v_ob.obligation_origin,
    'amount_cents', v_original.amount_cents,
    'reversal_date', v_reversal_date,
    'reason', v_reason,
    'payment_method', v_original.payment_method,
    'original_amount_cents', v_ob.original_amount_cents,
    'previous_paid_amount_cents', v_ob.paid_amount_cents,
    'paid_amount_cents', v_new_paid_cents,
    'remaining_amount_cents', v_ob.original_amount_cents - v_new_paid_cents,
    'status', v_new_status,
    'previous_version', v_ob.version,
    'version', v_new_version,
    'recorded_at', v_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'reverse_financial_settlement',
    p_idempotency_key,
    v_request_payload,
    v_begin.request_hash,
    v_response,
    v_actor_user_id,
    'user'
  );

  return query
    select false, v_begin.execution_id, v_response;
end;
$$;

revoke all on function public.reverse_financial_settlement(uuid, text, uuid, text, date, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.reverse_financial_settlement(uuid, text, uuid, text, date, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Patches com contagem conferida (padrão CMP-01) em leitores e conciliação
-- ---------------------------------------------------------------------------
do $fin05_patches$
declare
  patch record;
  fn regprocedure;
  ddl text;
  hits integer;
  cmd_anchor constant text := '''manage_mei_obligations'', ''correct_sale_invoice'', ''manage_fiscal_settings'',';
  overview_fn constant regprocedure :=
    'public.query_company_financial_overview(uuid,date,date,text,text,uuid,integer,integer,integer,integer)';
  detail_fn constant regprocedure :=
    'public.get_financial_obligation_detail(uuid,uuid)';
  export_fn constant regprocedure :=
    'public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)';
begin
  for patch in
    select * from (values
      (
        'public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
        cmd_anchor,
        '''reverse_financial_settlement'', ' || cmd_anchor,
        2
      ),
      (
        'public.abandon_idempotent_command(uuid,text,text)'::regprocedure,
        cmd_anchor,
        '''reverse_financial_settlement'', ' || cmd_anchor,
        2
      ),
      (
        overview_fn,
        E'    ''general_expense'',\n',
        E'    ''general_expense'',\n    ''general_expense_reversal'',\n',
        1
      ),
      (
        overview_fn,
        E'      select pg_catalog.count(*)::integer as settlement_count\n'
        || E'      from public.financial_settlements s\n'
        || E'      where s.company_id = o.company_id and s.obligation_id = o.id\n',
        E'      select pg_catalog.count(*)::integer as settlement_count\n'
        || E'      from public.financial_settlements s\n'
        || E'      where s.company_id = o.company_id and s.obligation_id = o.id\n'
        || E'        and s.reversal_of is null\n'
        || E'        and not exists (\n'
        || E'          select 1 from public.financial_settlements r\n'
        || E'          where r.company_id = s.company_id and r.reversal_of = s.id\n'
        || E'        )\n',
        1
      ),
      (
        overview_fn,
        '''general_expense'', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = ''general_expense'' and c.entry_direction = ''outflow''), 0::numeric)::text,',
        '''general_expense'', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = ''general_expense'' and c.entry_direction = ''outflow''), 0::numeric)::text,'
        || E'\n          ''general_expense_reversal'', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = ''general_expense_reversal'' and c.entry_direction = ''inflow''), 0::numeric)::text,',
        1
      ),
      (
        detail_fn,
        E'      ''obligation_origin'', o.obligation_origin,\n',
        E'      ''obligation_origin'', o.obligation_origin,\n      ''expense_category'', o.expense_category,\n',
        1
      ),
      (
        detail_fn,
        E'        select pg_catalog.count(*)::integer\n'
        || E'        from public.financial_settlements s\n'
        || E'        where s.company_id = o.company_id and s.obligation_id = o.id\n',
        E'        select pg_catalog.count(*)::integer\n'
        || E'        from public.financial_settlements s\n'
        || E'        where s.company_id = o.company_id and s.obligation_id = o.id\n'
        || E'          and s.reversal_of is null\n'
        || E'          and not exists (\n'
        || E'            select 1 from public.financial_settlements r\n'
        || E'            where r.company_id = s.company_id and r.reversal_of = s.id\n'
        || E'          )\n',
        1
      ),
      (
        detail_fn,
        E'            ''actor_source'', s.actor_source,\n            ''recorded_at'', s.recorded_at\n',
        E'            ''reversal_of'', s.reversal_of,\n            ''reason'', s.reason,\n            ''actor_source'', s.actor_source,\n            ''recorded_at'', s.recorded_at\n',
        1
      ),
      (
        export_fn,
        E'    ''general_expense'',\n',
        E'    ''general_expense'',\n    ''general_expense_reversal'',\n',
        1
      )
    ) as patches(signature, needle, replacement, expected)
  loop
    fn := patch.signature;
    ddl := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
    hits := (length(ddl) - length(replace(ddl, patch.needle, ''))) / length(patch.needle);
    if hits <> patch.expected then
      raise exception 'Review FIN-05 patch for % (%): expected %, found %', fn, patch.needle, patch.expected, hits;
    end if;
    execute replace(ddl, patch.needle, patch.replacement);
  end loop;
end;
$fin05_patches$;
