-- FIN-01: Frete direto de aquisição na base distribuível, contas a pagar (obrigações),
-- liquidações parciais/totais, despesas gerais, liquidação de custos diretos pré-venda (EST-03)
-- e caixa efetivo append-only.
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001000.
-- Preserva integralmente contratos EST-01/EST-02/EST-03, dados preexistentes, RLS e histórico.
-- Não antecipa NEG (vendas, reservas, trocas, recebíveis, estornos), saldos de abertura ou múltiplas contas.

-- ---------------------------------------------------------------------------
-- 1. Colunas aditivas de frete direto em public.acquisitions + proteção de custo confirmado
-- ---------------------------------------------------------------------------
alter table public.acquisitions
  add column if not exists direct_freight_cents bigint
    check (direct_freight_cents is null or (direct_freight_cents >= 0 and direct_freight_cents <= 9007199254740991)),
  add column if not exists freight_mode text not null default 'not_declared'
    check (freight_mode in ('not_declared', 'additional', 'included'));

alter table public.acquisitions
  add constraint acquisitions_freight_consistency_check check (
    (
      (freight_mode = 'not_declared' and direct_freight_cents is null)
      or (freight_mode in ('additional', 'included') and direct_freight_cents is not null)
    )
    and (
      freight_mode <> 'additional'
      or contracted_amount_cents is null
      or (contracted_amount_cents::numeric + direct_freight_cents::numeric) <= 9007199254740991::numeric
    )
    and (
      freight_mode <> 'included'
      or contracted_amount_cents is null
      or direct_freight_cents <= contracted_amount_cents
    )
  );

-- Estende a proteção de custo confirmado na aquisição para impedir mutação silenciosa do frete.
create or replace function internal.protect_confirmed_acquisition_cost()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.cost_allocated_at is not null then
    if new.cost_allocated_at is distinct from old.cost_allocated_at
      or new.cost_allocation_method is distinct from old.cost_allocation_method
      or new.contracted_amount_cents is distinct from old.contracted_amount_cents
      or new.direct_freight_cents is distinct from old.direct_freight_cents
      or new.freight_mode is distinct from old.freight_mode
    then
      raise exception 'confirmed cost allocation on acquisition % is immutable', old.id
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function internal.protect_confirmed_acquisition_cost()
  from public, anon, authenticated;

-- Garante chave composta (company_id, id) em public.item_cost_entries para FKs compostas da FIN-01.
alter table public.item_cost_entries
  add constraint item_cost_entries_company_id_id_key unique (company_id, id);

-- ---------------------------------------------------------------------------
-- 2. Tabela aditiva: public.financial_obligations (obrigações a pagar)
-- ---------------------------------------------------------------------------
create table public.financial_obligations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  direction text not null default 'payable'
    check (direction in ('payable')),
  obligation_origin text not null
    check (
      obligation_origin in (
        'acquisition_supplier',
        'acquisition_freight',
        'direct_item_cost',
        'general_expense'
      )
    ),
  origin_acquisition_id uuid null,
  origin_item_id uuid null,
  origin_cost_entry_id uuid null,
  counterparty_name text null
    check (
      counterparty_name is null
      or pg_catalog.char_length(pg_catalog.btrim(counterparty_name)) between 1 and 160
    ),
  description text not null
    check (pg_catalog.char_length(pg_catalog.btrim(description)) between 1 and 240),
  competence_date date not null
    check (competence_date >= date '1970-01-01'),
  due_date date null
    check (due_date is null or due_date >= date '1970-01-01'),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  original_amount_cents bigint not null
    check (original_amount_cents > 0 and original_amount_cents <= 9007199254740991),
  paid_amount_cents bigint not null default 0
    check (paid_amount_cents >= 0 and paid_amount_cents <= original_amount_cents),
  status text not null default 'open'
    check (status in ('open', 'partially_paid', 'paid', 'cancelled')),
  notes text null,
  source_system text not null default 'app'
    check (source_system in ('app', 'migration', 'system')),
  recorded_by_source text not null default 'user'
    check (recorded_by_source in ('user', 'system', 'migration')),
  created_by uuid null,
  command_execution_id uuid null,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  version integer not null default 1 check (version >= 1),

  constraint financial_obligations_company_id_id_key unique (company_id, id),
  constraint financial_obligations_status_balance_check check (
    (status = 'open' and paid_amount_cents = 0)
    or (status = 'partially_paid' and paid_amount_cents > 0 and paid_amount_cents < original_amount_cents)
    or (status = 'paid' and paid_amount_cents = original_amount_cents)
    or (status = 'cancelled' and paid_amount_cents = 0)
  ),
  constraint financial_obligations_origin_links_check check (
    (
      obligation_origin in ('acquisition_supplier', 'acquisition_freight')
      and origin_acquisition_id is not null
      and origin_item_id is null
      and origin_cost_entry_id is null
    )
    or (
      obligation_origin = 'direct_item_cost'
      and origin_cost_entry_id is not null
      and origin_item_id is not null
      and origin_acquisition_id is null
    )
    or (
      obligation_origin = 'general_expense'
      and origin_acquisition_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
    )
  ),
  constraint financial_obligations_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict,
  constraint financial_obligations_item_fkey
    foreign key (company_id, origin_item_id)
    references public.inventory_items(company_id, id)
    on delete restrict,
  constraint financial_obligations_cost_entry_fkey
    foreign key (company_id, origin_cost_entry_id)
    references public.item_cost_entries(company_id, id)
    on delete restrict,
  constraint financial_obligations_actor_membership_fkey
    foreign key (company_id, created_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint financial_obligations_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_financial_obligations_company_status_due
  on public.financial_obligations (company_id, status, due_date, recorded_at desc);

create index idx_financial_obligations_company_origin_date
  on public.financial_obligations (company_id, obligation_origin, competence_date desc, recorded_at desc);

create index idx_financial_obligations_company_acquisition
  on public.financial_obligations (company_id, origin_acquisition_id)
  where origin_acquisition_id is not null;

-- Um gasto direto pré-venda (EST-03) só pode ter no máximo uma obrigação ativa (sem dupla liquidação).
create unique index idx_financial_obligations_unique_cost_entry
  on public.financial_obligations (company_id, origin_cost_entry_id)
  where origin_cost_entry_id is not null and status <> 'cancelled';

-- Um frete direto adicional de aquisição só pode ter no máximo uma obrigação ativa (sem lançamento duplicado).
create unique index idx_financial_obligations_unique_acquisition_freight
  on public.financial_obligations (company_id, origin_acquisition_id)
  where obligation_origin = 'acquisition_freight'
    and origin_acquisition_id is not null
    and status <> 'cancelled';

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
    raise exception 'paid_amount_cents on financial_obligation % cannot decrease', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_financial_obligation_immutables()
  from public, anon, authenticated;

create trigger trg_financial_obligations_protect_immutables
  before update or delete on public.financial_obligations
  for each row
  execute function internal.protect_financial_obligation_immutables();

alter table public.financial_obligations enable row level security;
alter table public.financial_obligations force row level security;

revoke all on table public.financial_obligations from public, anon, authenticated;
grant select on table public.financial_obligations to authenticated;

create policy financial_obligations_select_active_member
  on public.financial_obligations
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = financial_obligations.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Tabela aditiva append-only: public.financial_settlements (liquidações efetivas)
-- ---------------------------------------------------------------------------
create table public.financial_settlements (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  obligation_id uuid not null,
  settlement_date date not null
    check (settlement_date >= date '1970-01-01'),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  amount_cents bigint not null
    check (amount_cents > 0 and amount_cents <= 9007199254740991),
  payment_method text null
    check (
      payment_method is null
      or payment_method in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    ),
  notes text null,
  actor_user_id uuid null,
  actor_source text not null default 'user'
    check (actor_source in ('user', 'system', 'migration')),
  command_execution_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),

  constraint financial_settlements_company_id_id_key unique (company_id, id),
  constraint financial_settlements_obligation_fkey
    foreign key (company_id, obligation_id)
    references public.financial_obligations(company_id, id)
    on delete restrict,
  constraint financial_settlements_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint financial_settlements_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_financial_settlements_company_obligation_date
  on public.financial_settlements (company_id, obligation_id, settlement_date desc, recorded_at desc);

create trigger trg_financial_settlements_append_only
  before update or delete on public.financial_settlements
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.financial_settlements enable row level security;
alter table public.financial_settlements force row level security;

revoke all on table public.financial_settlements from public, anon, authenticated;
grant select on table public.financial_settlements to authenticated;

create policy financial_settlements_select_active_member
  on public.financial_settlements
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = financial_settlements.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Tabela aditiva append-only: public.cash_entries (saídas/entradas efetivas, vínculo 1:1)
-- ---------------------------------------------------------------------------
create table public.cash_entries (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  entry_direction text not null
    check (entry_direction in ('outflow', 'inflow')),
  entry_origin text not null
    check (
      entry_origin in (
        'acquisition_supplier',
        'acquisition_freight',
        'direct_item_cost',
        'general_expense'
      )
    ),
  settlement_id uuid not null,
  obligation_id uuid not null,
  origin_acquisition_id uuid null,
  origin_item_id uuid null,
  origin_cost_entry_id uuid null,
  effective_date date not null
    check (effective_date >= date '1970-01-01'),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  amount_cents bigint not null
    check (amount_cents > 0 and amount_cents <= 9007199254740991),
  description text not null
    check (pg_catalog.char_length(pg_catalog.btrim(description)) between 1 and 240),
  payment_method text null
    check (
      payment_method is null
      or payment_method in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    ),
  reconciliation_status text not null default 'unreconciled'
    check (reconciliation_status in ('unreconciled', 'reconciled')),
  actor_user_id uuid null,
  actor_source text not null default 'user'
    check (actor_source in ('user', 'system', 'migration')),
  command_execution_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),

  -- Vínculo único 1:1 entre liquidação e lançamento de caixa.
  constraint cash_entries_company_settlement_key unique (company_id, settlement_id),
  constraint cash_entries_settlement_fkey
    foreign key (company_id, settlement_id)
    references public.financial_settlements(company_id, id)
    on delete restrict,
  constraint cash_entries_obligation_fkey
    foreign key (company_id, obligation_id)
    references public.financial_obligations(company_id, id)
    on delete restrict,
  constraint cash_entries_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict,
  constraint cash_entries_item_fkey
    foreign key (company_id, origin_item_id)
    references public.inventory_items(company_id, id)
    on delete restrict,
  constraint cash_entries_cost_entry_fkey
    foreign key (company_id, origin_cost_entry_id)
    references public.item_cost_entries(company_id, id)
    on delete restrict,
  constraint cash_entries_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint cash_entries_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_cash_entries_company_date_origin
  on public.cash_entries (company_id, effective_date desc, entry_origin, recorded_at desc);

create index idx_cash_entries_company_obligation
  on public.cash_entries (company_id, obligation_id);

create index idx_cash_entries_company_acquisition
  on public.cash_entries (company_id, origin_acquisition_id)
  where origin_acquisition_id is not null;

create trigger trg_cash_entries_append_only
  before update or delete on public.cash_entries
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.cash_entries enable row level security;
alter table public.cash_entries force row level security;

revoke all on table public.cash_entries from public, anon, authenticated;
grant select on table public.cash_entries to authenticated;

create policy cash_entries_select_active_member
  on public.cash_entries
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = cash_entries.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Helper interno: grava obrigação + eventual liquidação/caixa inicial na mesma transação
-- ---------------------------------------------------------------------------
create or replace function internal.insert_payable_obligation_with_optional_settlement(
  p_company_id uuid,
  p_actor_user_id uuid,
  p_command_execution_id uuid,
  p_today date,
  p_obligation_origin text,
  p_description text,
  p_competence_date date,
  p_original_amount_cents bigint,
  p_due_date date,
  p_origin_acquisition_id uuid,
  p_origin_item_id uuid,
  p_origin_cost_entry_id uuid,
  p_counterparty_name text,
  p_notes text,
  p_initial_payment_cents bigint,
  p_initial_payment_date date,
  p_payment_method text
)
returns jsonb
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_obligation_id uuid;
  v_settlement_id uuid := null;
  v_cash_entry_id uuid := null;
  v_paid_cents bigint := 0;
  v_status text := 'open';
  v_effective_payment_method text := null;
  v_recorded_at timestamptz;
begin
  if p_initial_payment_cents is not null then
    if p_initial_payment_cents <= 0 or p_initial_payment_cents > p_original_amount_cents then
      raise exception 'initial_payment_cents must be between 1 and original_amount_cents'
        using errcode = '22023';
    end if;
    if p_initial_payment_date is null then
      raise exception 'initial_payment_date is required when initial_payment_cents is provided'
        using errcode = '22023';
    end if;
    if p_initial_payment_date < date '1970-01-01' or p_initial_payment_date > p_today then
      raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
        using errcode = '22023';
    end if;
    v_paid_cents := p_initial_payment_cents;
    v_status := case
      when p_initial_payment_cents = p_original_amount_cents then 'paid'
      else 'partially_paid'
    end;
    if p_payment_method is not null
      and p_payment_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    then
      raise exception 'invalid payment_method: %', p_payment_method
        using errcode = '22023';
    end if;
    v_effective_payment_method := p_payment_method;
  elsif p_initial_payment_date is not null then
    raise exception 'initial_payment_date requires initial_payment_cents'
      using errcode = '22023';
  end if;

  insert into public.financial_obligations (
    company_id,
    direction,
    obligation_origin,
    origin_acquisition_id,
    origin_item_id,
    origin_cost_entry_id,
    counterparty_name,
    description,
    competence_date,
    due_date,
    currency_code,
    original_amount_cents,
    paid_amount_cents,
    status,
    notes,
    source_system,
    recorded_by_source,
    created_by,
    command_execution_id
  )
  values (
    p_company_id,
    'payable',
    p_obligation_origin,
    p_origin_acquisition_id,
    p_origin_item_id,
    p_origin_cost_entry_id,
    p_counterparty_name,
    p_description,
    p_competence_date,
    p_due_date,
    'BRL',
    p_original_amount_cents,
    v_paid_cents,
    v_status,
    p_notes,
    'app',
    'user',
    p_actor_user_id,
    p_command_execution_id
  )
  returning id, recorded_at into v_obligation_id, v_recorded_at;

  if p_initial_payment_cents is not null then
    insert into public.financial_settlements (
      company_id,
      obligation_id,
      settlement_date,
      currency_code,
      amount_cents,
      payment_method,
      notes,
      actor_user_id,
      actor_source,
      command_execution_id
    )
    values (
      p_company_id,
      v_obligation_id,
      p_initial_payment_date,
      'BRL',
      p_initial_payment_cents,
      v_effective_payment_method,
      p_notes,
      p_actor_user_id,
      'user',
      p_command_execution_id
    )
    returning id into v_settlement_id;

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
      'outflow',
      p_obligation_origin,
      v_settlement_id,
      v_obligation_id,
      p_origin_acquisition_id,
      p_origin_item_id,
      p_origin_cost_entry_id,
      p_initial_payment_date,
      'BRL',
      p_initial_payment_cents,
      p_description,
      v_effective_payment_method,
      'unreconciled',
      p_actor_user_id,
      'user',
      p_command_execution_id
    )
    returning id into v_cash_entry_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'obligation_id', v_obligation_id,
    'company_id', p_company_id,
    'obligation_origin', p_obligation_origin,
    'origin_acquisition_id', p_origin_acquisition_id,
    'origin_item_id', p_origin_item_id,
    'origin_cost_entry_id', p_origin_cost_entry_id,
    'counterparty_name', p_counterparty_name,
    'description', p_description,
    'competence_date', p_competence_date,
    'due_date', p_due_date,
    'original_amount_cents', p_original_amount_cents,
    'paid_amount_cents', v_paid_cents,
    'remaining_amount_cents', p_original_amount_cents - v_paid_cents,
    'status', v_status,
    'settlement_id', v_settlement_id,
    'cash_entry_id', v_cash_entry_id,
    'initial_payment_cents', p_initial_payment_cents,
    'initial_payment_date', p_initial_payment_date,
    'payment_method', v_effective_payment_method,
    'version', 1,
    'recorded_at', v_recorded_at
  );
end;
$$;

revoke all on function internal.insert_payable_obligation_with_optional_settlement(
  uuid, uuid, uuid, date, text, text, date, bigint, date, uuid, uuid, uuid, text, text, bigint, date, text
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Atualiza public.create_acquisition_with_items preservando compatibilidade
--    integral de chamadas de 9 argumentos da EST-01 e adicionando frete direto
--    e configuração opcional de obrigação/pagamento inicial na mesma transação.
-- ---------------------------------------------------------------------------
drop function if exists public.create_acquisition_with_items(
  uuid, text, text, text, date, bigint, text, jsonb, text
);

create function public.create_acquisition_with_items(
  p_company_id uuid,
  p_idempotency_key text,
  p_acquisition_type text,
  p_title text,
  p_competence_date date,
  p_contracted_amount_cents bigint,
  p_allocation_mode text,
  p_items jsonb,
  p_notes text default null,
  p_direct_freight_cents bigint default null,
  p_freight_mode text default 'not_declared',
  p_payment_setup jsonb default null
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
  c_max_safe_cents constant bigint := 9007199254740991;
  c_max_items constant integer := 200;
  v_actor_user_id uuid;
  v_title text;
  v_notes text;
  v_freight_mode text;
  v_distributable_base_cents bigint;
  v_timezone text;
  v_today date;
  v_item_count integer;
  v_idx integer;
  v_item jsonb;
  v_item_title text;
  v_item_category text;
  v_item_sku text;
  v_item_brand text;
  v_item_model text;
  v_item_serial text;
  v_item_condition text;
  v_item_notes text;
  v_item_listed_price bigint;
  v_item_cost bigint;
  v_item_weight bigint;
  v_normalized_items jsonb := '[]'::jsonb;
  v_normalized_payment_setup jsonb := null;
  v_supplier_cfg jsonb := null;
  v_freight_cfg jsonb := null;
  v_sup_mode text := 'none';
  v_sup_amount bigint := null;
  v_sup_due date := null;
  v_sup_pay_date date := null;
  v_sup_pay_cents bigint := null;
  v_sup_method text := null;
  v_sup_counterparty text := null;
  v_sup_notes text := null;
  v_frt_mode text := 'none';
  v_frt_amount bigint := null;
  v_frt_due date := null;
  v_frt_pay_date date := null;
  v_frt_pay_cents bigint := null;
  v_frt_method text := null;
  v_frt_counterparty text := null;
  v_frt_notes text := null;
  v_request_payload jsonb;
  v_begin record;
  v_weights bigint[] := array[]::bigint[];
  v_manual_costs bigint[] := array[]::bigint[];
  v_final_costs bigint[] := array[]::bigint[];
  v_manual_sum numeric := 0;
  v_acquisition_id uuid;
  v_cost_method text := null;
  v_cost_allocated_at timestamptz := null;
  v_allocation_status text;
  v_resolved_sku text;
  v_inserted_item_id uuid;
  v_inserted_event_id uuid;
  v_event_summary text;
  v_response_items jsonb := '[]'::jsonb;
  v_response_obligations jsonb := '[]'::jsonb;
  v_ob_json jsonb;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for acquisition creation'
      using errcode = '42501';
  end if;

  if p_acquisition_type is null or p_acquisition_type not in ('pc', 'kit', 'lot', 'single_item') then
    raise exception 'invalid acquisition_type: %', coalesce(p_acquisition_type, '<null>')
      using errcode = '22023';
  end if;

  v_title := pg_catalog.btrim(coalesce(p_title, ''));
  if pg_catalog.char_length(v_title) not between 1 and 200 then
    raise exception 'acquisition title must have between 1 and 200 non-blank characters'
      using errcode = '22023';
  end if;

  if p_competence_date is null or p_competence_date < date '1970-01-01' then
    raise exception 'competence_date must be a valid date >= 1970-01-01'
      using errcode = '22023';
  end if;

  if p_allocation_mode is null or p_allocation_mode not in ('manual', 'proportional', 'pending', 'unknown_cost') then
    raise exception 'invalid allocation_mode: %', coalesce(p_allocation_mode, '<null>')
      using errcode = '22023';
  end if;

  if p_allocation_mode = 'unknown_cost' then
    if p_contracted_amount_cents is not null then
      raise exception 'contracted_amount_cents must be null when allocation_mode is unknown_cost'
        using errcode = '22023';
    end if;
  else
    if p_contracted_amount_cents is null
      or p_contracted_amount_cents < 0
      or p_contracted_amount_cents > c_max_safe_cents
    then
      raise exception 'contracted_amount_cents must be between 0 and % for mode %',
        c_max_safe_cents, p_allocation_mode
        using errcode = '22023';
    end if;
  end if;

  -- Validação estrita do frete direto da compra (FIN-01)
  v_freight_mode := nullif(pg_catalog.btrim(coalesce(p_freight_mode, 'not_declared')), '');
  if v_freight_mode is null or v_freight_mode not in ('not_declared', 'additional', 'included') then
    raise exception 'invalid freight_mode: %', coalesce(p_freight_mode, '<null>')
      using errcode = '22023';
  end if;

  if p_direct_freight_cents is null then
    if v_freight_mode <> 'not_declared' then
      raise exception 'freight_mode % requires direct_freight_cents', v_freight_mode
        using errcode = '22023';
    end if;
  else
    if p_direct_freight_cents < 0 or p_direct_freight_cents > c_max_safe_cents then
      raise exception 'direct_freight_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if v_freight_mode = 'not_declared' then
      raise exception 'direct_freight_cents requires freight_mode additional or included'
        using errcode = '22023';
    end if;
    if v_freight_mode = 'included'
      and p_contracted_amount_cents is not null
      and p_direct_freight_cents > p_contracted_amount_cents
    then
      raise exception 'included direct_freight_cents cannot exceed contracted_amount_cents'
        using errcode = '22023';
    end if;
  end if;

  if p_contracted_amount_cents is null then
    v_distributable_base_cents := null;
  elsif v_freight_mode = 'additional' and p_direct_freight_cents is not null then
    if (p_contracted_amount_cents::numeric + p_direct_freight_cents::numeric) > c_max_safe_cents::numeric then
      raise exception 'distributable_base_cents exceeds safe integer range'
        using errcode = '22023';
    end if;
    v_distributable_base_cents := p_contracted_amount_cents + p_direct_freight_cents;
  else
    v_distributable_base_cents := p_contracted_amount_cents;
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');

  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be a non-empty JSON array'
      using errcode = '22023';
  end if;

  v_item_count := pg_catalog.jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > c_max_items then
    raise exception 'items count must be between 1 and %', c_max_items
      using errcode = '22023';
  end if;

  if p_acquisition_type = 'single_item' and v_item_count <> 1 then
    raise exception 'single_item acquisition must contain exactly 1 unit'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_item_count loop
    v_item := p_items -> (v_idx - 1);
    if v_item is null or pg_catalog.jsonb_typeof(v_item) <> 'object' then
      raise exception 'item at position % must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_item_title := pg_catalog.btrim(coalesce(v_item ->> 'title', ''));
    if pg_catalog.char_length(v_item_title) not between 1 and 200 then
      raise exception 'item % title must have between 1 and 200 non-blank characters', v_idx
        using errcode = '22023';
    end if;

    v_item_category := pg_catalog.btrim(coalesce(v_item ->> 'category', ''));
    if pg_catalog.char_length(v_item_category) not between 1 and 80 then
      raise exception 'item % category must have between 1 and 80 non-blank characters', v_idx
        using errcode = '22023';
    end if;

    v_item_sku := nullif(pg_catalog.btrim(coalesce(v_item ->> 'sku', '')), '');
    if v_item_sku is not null and pg_catalog.char_length(v_item_sku) > 64 then
      raise exception 'item % sku must have at most 64 characters', v_idx
        using errcode = '22023';
    end if;

    v_item_brand := nullif(pg_catalog.btrim(coalesce(v_item ->> 'brand', '')), '');
    v_item_model := nullif(pg_catalog.btrim(coalesce(v_item ->> 'model', '')), '');
    v_item_serial := nullif(pg_catalog.btrim(coalesce(v_item ->> 'serial_number', '')), '');
    v_item_notes := nullif(pg_catalog.btrim(coalesce(v_item ->> 'notes', '')), '');

    v_item_condition := coalesce(nullif(pg_catalog.btrim(coalesce(v_item ->> 'condition', '')), ''), 'unknown');
    if v_item_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown') then
      raise exception 'item % has invalid condition: %', v_idx, v_item_condition
        using errcode = '22023';
    end if;

    if (v_item ? 'listed_price_cents') and pg_catalog.jsonb_typeof(v_item -> 'listed_price_cents') <> 'null' then
      v_item_listed_price := internal.parse_jsonb_safe_bigint(
        v_item -> 'listed_price_cents',
        'item ' || v_idx || ' listed_price_cents',
        0,
        c_max_safe_cents
      );
    else
      v_item_listed_price := null;
    end if;

    v_item_cost := null;
    v_item_weight := null;

    if p_allocation_mode = 'manual' then
      if (v_item ? 'allocation_weight') and pg_catalog.jsonb_typeof(v_item -> 'allocation_weight') <> 'null' then
        raise exception 'item % must not provide allocation_weight in manual mode', v_idx
          using errcode = '22023';
      end if;

      v_item_cost := internal.parse_jsonb_safe_bigint(
        v_item -> 'allocated_cost_cents',
        'item ' || v_idx || ' allocated_cost_cents',
        0,
        c_max_safe_cents
      );
      v_manual_costs := pg_catalog.array_append(v_manual_costs, v_item_cost);
      v_manual_sum := v_manual_sum + v_item_cost::numeric;
    elsif p_allocation_mode = 'proportional' then
      if (v_item ? 'allocated_cost_cents') and pg_catalog.jsonb_typeof(v_item -> 'allocated_cost_cents') <> 'null' then
        raise exception 'item % must not provide allocated_cost_cents in proportional mode', v_idx
          using errcode = '22023';
      end if;

      v_item_weight := internal.parse_jsonb_safe_bigint(
        v_item -> 'allocation_weight',
        'item ' || v_idx || ' allocation_weight',
        1,
        c_max_safe_cents
      );
      v_weights := pg_catalog.array_append(v_weights, v_item_weight);
    else
      if (v_item ? 'allocated_cost_cents') and pg_catalog.jsonb_typeof(v_item -> 'allocated_cost_cents') <> 'null' then
        raise exception 'item % must have null allocated_cost_cents for mode %', v_idx, p_allocation_mode
          using errcode = '22023';
      end if;
      if (v_item ? 'allocation_weight') and pg_catalog.jsonb_typeof(v_item -> 'allocation_weight') <> 'null' then
        raise exception 'item % must have null allocation_weight for mode %', v_idx, p_allocation_mode
          using errcode = '22023';
      end if;
    end if;

    v_normalized_items := v_normalized_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'title', v_item_title,
        'category', v_item_category,
        'sku', v_item_sku,
        'brand', v_item_brand,
        'model', v_item_model,
        'serial_number', v_item_serial,
        'condition', v_item_condition,
        'notes', v_item_notes,
        'listed_price_cents', v_item_listed_price,
        'allocated_cost_cents', v_item_cost,
        'allocation_weight', v_item_weight
      )
    );
  end loop;

  -- Validação opcional de p_payment_setup (criação atômica de obrigações / pagamento à vista ou parcial)
  if p_payment_setup is not null and pg_catalog.jsonb_typeof(p_payment_setup) <> 'null' then
    if pg_catalog.jsonb_typeof(p_payment_setup) <> 'object' then
      raise exception 'payment_setup must be a JSON object'
        using errcode = '22023';
    end if;
    if p_contracted_amount_cents is null then
      raise exception 'payment_setup is not permitted when contracted_amount_cents is unknown (null)'
        using errcode = '22023';
    end if;

    select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
    v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
    begin
      v_today := (pg_catalog.now() at time zone v_timezone)::date;
    exception when others then
      v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
    end;

    -- Parse freight config first so we know whether freight has a separate obligation
    if p_payment_setup ? 'freight' and pg_catalog.jsonb_typeof(p_payment_setup -> 'freight') <> 'null' then
      v_freight_cfg := p_payment_setup -> 'freight';
      if pg_catalog.jsonb_typeof(v_freight_cfg) <> 'object' then
        raise exception 'payment_setup.freight must be a JSON object'
          using errcode = '22023';
      end if;
      v_frt_mode := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'mode', 'none')), '');
      if v_frt_mode is null or v_frt_mode not in ('none', 'open', 'paid_now', 'partial_now') then
        raise exception 'invalid payment_setup.freight.mode'
          using errcode = '22023';
      end if;
      if v_frt_mode <> 'none' then
        if v_freight_mode <> 'additional' or coalesce(p_direct_freight_cents, 0) <= 0 then
          raise exception 'separate freight obligation requires positive additional direct_freight_cents'
            using errcode = '22023';
        end if;
        v_frt_amount := p_direct_freight_cents;
        if (v_freight_cfg ? 'due_date') and pg_catalog.jsonb_typeof(v_freight_cfg -> 'due_date') <> 'null' then
          begin
            v_frt_due := nullif(pg_catalog.btrim(v_freight_cfg ->> 'due_date'), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.freight.due_date'
              using errcode = '22023';
          end;
          if v_frt_due is not null and v_frt_due < date '1970-01-01' then
            raise exception 'payment_setup.freight.due_date must be >= 1970-01-01'
              using errcode = '22023';
          end if;
        end if;
        v_frt_method := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'payment_method', '')), '');
        if v_frt_method is not null
          and v_frt_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
        then
          raise exception 'invalid payment_setup.freight.payment_method: %', v_frt_method
            using errcode = '22023';
        end if;
        v_frt_counterparty := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'counterparty_name', '')), '');
        if v_frt_counterparty is not null and pg_catalog.char_length(v_frt_counterparty) > 160 then
          raise exception 'payment_setup.freight.counterparty_name cannot exceed 160 characters'
            using errcode = '22023';
        end if;
        v_frt_notes := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'notes', '')), '');

        if v_frt_mode = 'open' then
          v_frt_method := null;
        elsif v_frt_mode = 'paid_now' then
          v_frt_pay_cents := v_frt_amount;
          begin
            v_frt_pay_date := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'payment_date', '')), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.freight.payment_date'
              using errcode = '22023';
          end;
          if v_frt_pay_date is null or v_frt_pay_date < date '1970-01-01' or v_frt_pay_date > v_today then
            raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
              using errcode = '22023';
          end if;
        elsif v_frt_mode = 'partial_now' then
          v_frt_pay_cents := internal.parse_jsonb_safe_bigint(
            v_freight_cfg -> 'paid_amount_cents',
            'payment_setup.freight.paid_amount_cents',
            1,
            v_frt_amount - 1
          );
          begin
            v_frt_pay_date := nullif(pg_catalog.btrim(coalesce(v_freight_cfg ->> 'payment_date', '')), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.freight.payment_date'
              using errcode = '22023';
          end;
          if v_frt_pay_date is null or v_frt_pay_date < date '1970-01-01' or v_frt_pay_date > v_today then
            raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
              using errcode = '22023';
          end if;
        end if;
      end if;
    end if;

    if p_payment_setup ? 'supplier' and pg_catalog.jsonb_typeof(p_payment_setup -> 'supplier') <> 'null' then
      v_supplier_cfg := p_payment_setup -> 'supplier';
      if pg_catalog.jsonb_typeof(v_supplier_cfg) <> 'object' then
        raise exception 'payment_setup.supplier must be a JSON object'
          using errcode = '22023';
      end if;
      v_sup_mode := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'mode', 'none')), '');
      if v_sup_mode is null or v_sup_mode not in ('none', 'open', 'paid_now', 'partial_now') then
        raise exception 'invalid payment_setup.supplier.mode'
          using errcode = '22023';
      end if;
      if v_sup_mode <> 'none' then
        if (v_supplier_cfg ? 'amount_cents') and pg_catalog.jsonb_typeof(v_supplier_cfg -> 'amount_cents') <> 'null' then
          v_sup_amount := internal.parse_jsonb_safe_bigint(
            v_supplier_cfg -> 'amount_cents',
            'payment_setup.supplier.amount_cents',
            1,
            c_max_safe_cents
          );
        else
          v_sup_amount := case
            when v_frt_mode <> 'none' then p_contracted_amount_cents
            else v_distributable_base_cents
          end;
        end if;
        if v_sup_amount is null or v_sup_amount <= 0 then
          raise exception 'supplier obligation amount must be greater than zero'
            using errcode = '22023';
        end if;
        if (v_sup_amount::numeric + coalesce(v_frt_amount, 0)::numeric) > v_distributable_base_cents::numeric then
          raise exception 'total obligations (%) exceed acquisition distributable base (%)',
            v_sup_amount::numeric + coalesce(v_frt_amount, 0)::numeric, v_distributable_base_cents
            using errcode = '22023';
        end if;

        if (v_supplier_cfg ? 'due_date') and pg_catalog.jsonb_typeof(v_supplier_cfg -> 'due_date') <> 'null' then
          begin
            v_sup_due := nullif(pg_catalog.btrim(v_supplier_cfg ->> 'due_date'), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.supplier.due_date'
              using errcode = '22023';
          end;
          if v_sup_due is not null and v_sup_due < date '1970-01-01' then
            raise exception 'payment_setup.supplier.due_date must be >= 1970-01-01'
              using errcode = '22023';
          end if;
        end if;
        v_sup_method := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'payment_method', '')), '');
        if v_sup_method is not null
          and v_sup_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
        then
          raise exception 'invalid payment_setup.supplier.payment_method: %', v_sup_method
            using errcode = '22023';
        end if;
        v_sup_counterparty := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'counterparty_name', '')), '');
        if v_sup_counterparty is not null and pg_catalog.char_length(v_sup_counterparty) > 160 then
          raise exception 'payment_setup.supplier.counterparty_name cannot exceed 160 characters'
            using errcode = '22023';
        end if;
        v_sup_notes := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'notes', '')), '');

        if v_sup_mode = 'open' then
          v_sup_method := null;
        elsif v_sup_mode = 'paid_now' then
          v_sup_pay_cents := v_sup_amount;
          begin
            v_sup_pay_date := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'payment_date', '')), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.supplier.payment_date'
              using errcode = '22023';
          end;
          if v_sup_pay_date is null or v_sup_pay_date < date '1970-01-01' or v_sup_pay_date > v_today then
            raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
              using errcode = '22023';
          end if;
        elsif v_sup_mode = 'partial_now' then
          v_sup_pay_cents := internal.parse_jsonb_safe_bigint(
            v_supplier_cfg -> 'paid_amount_cents',
            'payment_setup.supplier.paid_amount_cents',
            1,
            v_sup_amount - 1
          );
          begin
            v_sup_pay_date := nullif(pg_catalog.btrim(coalesce(v_supplier_cfg ->> 'payment_date', '')), '')::date;
          exception when others then
            raise exception 'invalid payment_setup.supplier.payment_date'
              using errcode = '22023';
          end;
          if v_sup_pay_date is null or v_sup_pay_date < date '1970-01-01' or v_sup_pay_date > v_today then
            raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
              using errcode = '22023';
          end if;
        end if;
      end if;
    end if;

    if v_sup_mode <> 'none' or v_frt_mode <> 'none' then
      v_normalized_payment_setup := pg_catalog.jsonb_build_object(
        'supplier', case when v_sup_mode = 'none' then null else pg_catalog.jsonb_build_object(
          'mode', v_sup_mode,
          'amount_cents', v_sup_amount,
          'due_date', v_sup_due,
          'payment_date', v_sup_pay_date,
          'paid_amount_cents', v_sup_pay_cents,
          'payment_method', v_sup_method,
          'counterparty_name', v_sup_counterparty,
          'notes', v_sup_notes
        ) end,
        'freight', case when v_frt_mode = 'none' then null else pg_catalog.jsonb_build_object(
          'mode', v_frt_mode,
          'amount_cents', v_frt_amount,
          'due_date', v_frt_due,
          'payment_date', v_frt_pay_date,
          'paid_amount_cents', v_frt_pay_cents,
          'payment_method', v_frt_method,
          'counterparty_name', v_frt_counterparty,
          'notes', v_frt_notes
        ) end
      );
    end if;
  end if;

  -- Preserva hash canônico idêntico ao da EST-01 quando frete e payment_setup não são usados.
  v_request_payload := pg_catalog.jsonb_build_object(
    'acquisition_type', p_acquisition_type,
    'title', v_title,
    'competence_date', p_competence_date,
    'contracted_amount_cents', p_contracted_amount_cents,
    'allocation_mode', p_allocation_mode,
    'notes', v_notes,
    'items', v_normalized_items
  );

  if p_direct_freight_cents is not null
    or v_freight_mode <> 'not_declared'
    or v_normalized_payment_setup is not null
  then
    v_request_payload := v_request_payload || pg_catalog.jsonb_build_object(
      'direct_freight_cents', p_direct_freight_cents,
      'freight_mode', v_freight_mode,
      'payment_setup', v_normalized_payment_setup
    );
  end if;

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'create_acquisition_with_items',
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

  if p_allocation_mode = 'manual' then
    if v_manual_sum <> v_distributable_base_cents::numeric then
      raise exception 'manual allocation sum (%) does not match distributable_base_cents (%)',
        v_manual_sum, v_distributable_base_cents
        using errcode = '22023';
    end if;
    v_final_costs := v_manual_costs;
    v_cost_method := 'manual';
    v_cost_allocated_at := pg_catalog.now();
    v_allocation_status := 'allocated';
  elsif p_allocation_mode = 'proportional' then
    v_final_costs := internal.allocate_cost_proportional(v_distributable_base_cents, v_weights);
    v_cost_method := 'proportional';
    v_cost_allocated_at := pg_catalog.now();
    v_allocation_status := 'allocated';
  elsif p_allocation_mode = 'pending' then
    v_final_costs := pg_catalog.array_fill(null::bigint, array[v_item_count]);
    v_allocation_status := 'pending';
  else
    v_final_costs := pg_catalog.array_fill(null::bigint, array[v_item_count]);
    v_allocation_status := 'unknown_cost';
  end if;

  insert into public.acquisitions (
    company_id,
    acquisition_type,
    title,
    status,
    competence_date,
    currency_code,
    contracted_amount_cents,
    direct_freight_cents,
    freight_mode,
    cost_allocation_method,
    cost_allocated_at,
    notes,
    source_system,
    recorded_by_source,
    created_by
  )
  values (
    p_company_id,
    p_acquisition_type,
    v_title,
    'open',
    p_competence_date,
    'BRL',
    p_contracted_amount_cents,
    p_direct_freight_cents,
    v_freight_mode,
    v_cost_method,
    v_cost_allocated_at,
    v_notes,
    'app',
    'user',
    v_actor_user_id
  )
  returning id into v_acquisition_id;

  v_event_summary := pg_catalog.left('Entrada registrada pela aquisição ' || v_title, 240);

  for v_idx in 1..v_item_count loop
    v_item := v_normalized_items -> (v_idx - 1);
    v_item_title := v_item ->> 'title';
    v_item_category := v_item ->> 'category';
    v_item_sku := v_item ->> 'sku';
    v_item_brand := v_item ->> 'brand';
    v_item_model := v_item ->> 'model';
    v_item_serial := v_item ->> 'serial_number';
    v_item_condition := v_item ->> 'condition';
    v_item_notes := v_item ->> 'notes';
    v_item_listed_price := case
      when pg_catalog.jsonb_typeof(v_item -> 'listed_price_cents') = 'number'
        then (v_item ->> 'listed_price_cents')::bigint
      else null
    end;
    v_item_weight := case
      when pg_catalog.jsonb_typeof(v_item -> 'allocation_weight') = 'number'
        then (v_item ->> 'allocation_weight')::bigint
      else null
    end;
    v_item_cost := v_final_costs[v_idx];

    if v_item_sku is null then
      v_resolved_sku := internal.next_inventory_sku(p_company_id, v_item_category);
    else
      v_resolved_sku := v_item_sku;
    end if;

    insert into public.inventory_items (
      company_id,
      origin_acquisition_id,
      sku,
      category,
      title,
      brand,
      model,
      serial_number,
      condition,
      operational_status,
      entry_date,
      currency_code,
      allocated_cost_cents,
      listed_price_cents,
      notes,
      recorded_by_source,
      created_by
    )
    values (
      p_company_id,
      v_acquisition_id,
      v_resolved_sku,
      v_item_category,
      v_item_title,
      v_item_brand,
      v_item_model,
      v_item_serial,
      v_item_condition,
      'pending_inspection',
      p_competence_date,
      'BRL',
      v_item_cost,
      v_item_listed_price,
      v_item_notes,
      'user',
      v_actor_user_id
    )
    returning id into v_inserted_item_id;

    insert into public.inventory_item_events (
      company_id,
      item_id,
      acquisition_id,
      event_type,
      previous_status,
      new_status,
      business_date,
      actor_user_id,
      actor_source,
      command_execution_id,
      summary,
      details
    )
    values (
      p_company_id,
      v_inserted_item_id,
      v_acquisition_id,
      'acquired',
      null,
      'pending_inspection',
      p_competence_date,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_event_summary,
      pg_catalog.jsonb_build_object(
        'acquisition_type', p_acquisition_type,
        'allocation_mode', p_allocation_mode,
        'allocated_cost_cents', v_item_cost,
        'allocation_weight', v_item_weight,
        'distributable_base_cents', v_distributable_base_cents,
        'direct_freight_cents', p_direct_freight_cents,
        'freight_mode', v_freight_mode,
        'unit_position', v_idx,
        'sku', v_resolved_sku
      )
    )
    returning id into v_inserted_event_id;

    v_response_items := v_response_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'id', v_inserted_item_id,
        'sku', v_resolved_sku,
        'category', v_item_category,
        'title', v_item_title,
        'allocated_cost_cents', v_item_cost,
        'event_id', v_inserted_event_id
      )
    );
  end loop;

  -- Obrigações financeiras iniciais opcionais (mesma transação atômica)
  if v_sup_mode <> 'none' then
    v_ob_json := internal.insert_payable_obligation_with_optional_settlement(
      p_company_id,
      v_actor_user_id,
      v_begin.execution_id,
      v_today,
      'acquisition_supplier',
      pg_catalog.left('Compra · ' || v_title, 240),
      p_competence_date,
      v_sup_amount,
      v_sup_due,
      v_acquisition_id,
      null,
      null,
      v_sup_counterparty,
      v_sup_notes,
      v_sup_pay_cents,
      v_sup_pay_date,
      v_sup_method
    );
    v_response_obligations := v_response_obligations || pg_catalog.jsonb_build_array(v_ob_json);
  end if;

  if v_frt_mode <> 'none' then
    v_ob_json := internal.insert_payable_obligation_with_optional_settlement(
      p_company_id,
      v_actor_user_id,
      v_begin.execution_id,
      v_today,
      'acquisition_freight',
      pg_catalog.left('Frete de compra · ' || v_title, 240),
      p_competence_date,
      v_frt_amount,
      v_frt_due,
      v_acquisition_id,
      null,
      null,
      v_frt_counterparty,
      v_frt_notes,
      v_frt_pay_cents,
      v_frt_pay_date,
      v_frt_method
    );
    v_response_obligations := v_response_obligations || pg_catalog.jsonb_build_array(v_ob_json);
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'acquisition_id', v_acquisition_id,
    'company_id', p_company_id,
    'acquisition_type', p_acquisition_type,
    'title', v_title,
    'competence_date', p_competence_date,
    'contracted_amount_cents', p_contracted_amount_cents,
    'direct_freight_cents', p_direct_freight_cents,
    'freight_mode', v_freight_mode,
    'distributable_base_cents', v_distributable_base_cents,
    'cost_allocation_method', v_cost_method,
    'cost_allocated_at', v_cost_allocated_at,
    'allocation_status', v_allocation_status,
    'item_count', v_item_count,
    'allocated_total_cents', case
      when v_allocation_status = 'allocated' then v_distributable_base_cents
      else null
    end,
    'items', v_response_items,
    'obligations', v_response_obligations
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'create_acquisition_with_items',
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

revoke all on function public.create_acquisition_with_items(
  uuid, text, text, text, date, bigint, text, jsonb, text, bigint, text, jsonb
) from public, anon, authenticated;

grant execute on function public.create_acquisition_with_items(
  uuid, text, text, text, date, bigint, text, jsonb, text, bigint, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Atualiza public.complete_acquisition_cost_allocation para usar a base
--    distribuível (contracted_amount_cents + frete adicional quando houver),
--    preservando todas as regras da EST-01 e o limite de custo acumulado da EST-03.
-- ---------------------------------------------------------------------------
create or replace function public.complete_acquisition_cost_allocation(
  p_company_id uuid,
  p_idempotency_key text,
  p_acquisition_id uuid,
  p_allocation_mode text,
  p_allocations jsonb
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
  c_max_safe_cents constant bigint := 9007199254740991;
  v_actor_user_id uuid;
  v_entry_count integer;
  v_idx integer;
  v_entry jsonb;
  v_item_id_text text;
  v_item_id uuid;
  v_entry_cost bigint;
  v_entry_weight bigint;
  v_item_ids uuid[] := array[]::uuid[];
  v_manual_costs bigint[] := array[]::bigint[];
  v_weights bigint[] := array[]::bigint[];
  v_final_costs bigint[] := array[]::bigint[];
  v_manual_sum numeric := 0;
  v_existing_direct_sum numeric;
  v_distributable_base_cents bigint;
  v_normalized_allocations jsonb := '[]'::jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_acq record;
  v_locked_count integer;
  v_already_allocated_count integer;
  v_distinct_input_count integer;
  v_matched_count integer;
  v_now timestamptz;
  v_item_row record;
  v_event_id uuid;
  v_event_summary text;
  v_response_items jsonb := '[]'::jsonb;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_acquisition_id is null then
    raise exception 'company_id and acquisition_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for cost allocation completion'
      using errcode = '42501';
  end if;

  if p_allocation_mode is null or p_allocation_mode not in ('manual', 'proportional') then
    raise exception 'invalid allocation_mode for completion: %', coalesce(p_allocation_mode, '<null>')
      using errcode = '22023';
  end if;

  if p_allocations is null or pg_catalog.jsonb_typeof(p_allocations) <> 'array' then
    raise exception 'allocations must be a non-empty JSON array'
      using errcode = '22023';
  end if;

  v_entry_count := pg_catalog.jsonb_array_length(p_allocations);
  if v_entry_count < 1 then
    raise exception 'allocations must contain at least one item'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_entry_count loop
    v_entry := p_allocations -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      raise exception 'allocation entry at position % must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_item_id_text := pg_catalog.btrim(coalesce(v_entry ->> 'item_id', ''));
    if v_item_id_text = '' then
      raise exception 'allocation entry % requires item_id', v_idx
        using errcode = '22023';
    end if;

    begin
      v_item_id := v_item_id_text::uuid;
    exception when invalid_text_representation then
      raise exception 'allocation entry % has invalid uuid item_id', v_idx
        using errcode = '22023';
    end;

    v_entry_cost := null;
    v_entry_weight := null;

    if p_allocation_mode = 'manual' then
      if (v_entry ? 'allocation_weight') and pg_catalog.jsonb_typeof(v_entry -> 'allocation_weight') <> 'null' then
        raise exception 'allocation entry % must not provide allocation_weight in manual mode', v_idx
          using errcode = '22023';
      end if;

      v_entry_cost := internal.parse_jsonb_safe_bigint(
        v_entry -> 'allocated_cost_cents',
        'allocation entry ' || v_idx || ' allocated_cost_cents',
        0,
        c_max_safe_cents
      );
      v_manual_costs := pg_catalog.array_append(v_manual_costs, v_entry_cost);
      v_manual_sum := v_manual_sum + v_entry_cost::numeric;
    else
      if (v_entry ? 'allocated_cost_cents') and pg_catalog.jsonb_typeof(v_entry -> 'allocated_cost_cents') <> 'null' then
        raise exception 'allocation entry % must not provide allocated_cost_cents in proportional mode', v_idx
          using errcode = '22023';
      end if;

      v_entry_weight := internal.parse_jsonb_safe_bigint(
        v_entry -> 'allocation_weight',
        'allocation entry ' || v_idx || ' allocation_weight',
        1,
        c_max_safe_cents
      );
      v_weights := pg_catalog.array_append(v_weights, v_entry_weight);
    end if;

    v_item_ids := pg_catalog.array_append(v_item_ids, v_item_id);
    v_normalized_allocations := v_normalized_allocations || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_id,
        'allocated_cost_cents', v_entry_cost,
        'allocation_weight', v_entry_weight
      )
    );
  end loop;

  select pg_catalog.count(distinct u.item_id)
  into v_distinct_input_count
  from pg_catalog.unnest(v_item_ids) as u(item_id);

  if v_distinct_input_count <> v_entry_count then
    raise exception 'allocations contains duplicate item_id entries'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'acquisition_id', p_acquisition_id,
    'allocation_mode', p_allocation_mode,
    'allocations', v_normalized_allocations
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'complete_acquisition_cost_allocation',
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

  select
    a.id,
    a.title,
    a.status,
    a.competence_date,
    a.contracted_amount_cents,
    a.direct_freight_cents,
    a.freight_mode,
    a.cost_allocation_method,
    a.cost_allocated_at
  into v_acq
  from public.acquisitions a
  where a.company_id = p_company_id
    and a.id = p_acquisition_id
  for update;

  if not found then
    raise exception 'acquisition % not found in company %', p_acquisition_id, p_company_id
      using errcode = '23503';
  end if;

  if v_acq.status = 'cancelled' then
    raise exception 'cannot allocate cost on a cancelled acquisition'
      using errcode = '22023';
  end if;

  if v_acq.contracted_amount_cents is null then
    raise exception 'cannot allocate cost when contracted_amount_cents is unknown (null)'
      using errcode = '22023';
  end if;

  if v_acq.cost_allocated_at is not null then
    raise exception 'initial cost allocation was already confirmed for acquisition %', p_acquisition_id
      using errcode = '42501';
  end if;

  if v_acq.freight_mode = 'additional' and v_acq.direct_freight_cents is not null then
    if (v_acq.contracted_amount_cents::numeric + v_acq.direct_freight_cents::numeric) > c_max_safe_cents::numeric then
      raise exception 'distributable_base_cents exceeds safe integer range'
        using errcode = '22023';
    end if;
    v_distributable_base_cents := v_acq.contracted_amount_cents + v_acq.direct_freight_cents;
  else
    v_distributable_base_cents := v_acq.contracted_amount_cents;
  end if;

  perform i.id
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.origin_acquisition_id = p_acquisition_id
  order by i.id asc
  for update;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where i.allocated_cost_cents is not null)::integer,
    pg_catalog.count(*) filter (where i.id = any(v_item_ids))::integer
  into v_locked_count, v_already_allocated_count, v_matched_count
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.origin_acquisition_id = p_acquisition_id;

  if v_locked_count < 1 then
    raise exception 'acquisition % has no linked inventory items to allocate', p_acquisition_id
      using errcode = '22023';
  end if;

  if v_already_allocated_count > 0 then
    raise exception 'one or more items in acquisition % already have confirmed allocated_cost_cents', p_acquisition_id
      using errcode = '42501';
  end if;

  if v_locked_count <> v_entry_count or v_matched_count <> v_entry_count then
    raise exception 'allocations must cover every linked item of acquisition % exactly once', p_acquisition_id
      using errcode = '22023';
  end if;

  if p_allocation_mode = 'manual' then
    if v_manual_sum <> v_distributable_base_cents::numeric then
      raise exception 'manual allocation sum (%) does not match distributable_base_cents (%)',
        v_manual_sum, v_distributable_base_cents
        using errcode = '22023';
    end if;
    v_final_costs := v_manual_costs;
  else
    v_final_costs := internal.allocate_cost_proportional(v_distributable_base_cents, v_weights);
  end if;

  -- Preserva a validação de limite acumulado da EST-03 (allocated + custos diretos <= 9007199254740991)
  for v_idx in 1..v_entry_count loop
    v_item_id := v_item_ids[v_idx];
    v_entry_cost := v_final_costs[v_idx];

    select coalesce(pg_catalog.sum(ce.amount_cents), 0)
    into v_existing_direct_sum
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
      and ce.item_id = v_item_id;

    if (v_entry_cost::numeric + v_existing_direct_sum) > c_max_safe_cents::numeric then
      raise exception 'accumulated unit cost exceeds safe integer range'
        using errcode = '22023';
    end if;
  end loop;

  v_now := pg_catalog.now();
  v_event_summary := case
    when p_allocation_mode = 'manual'
      then 'Alocação inicial de custo confirmada (manual)'
    else 'Alocação inicial de custo confirmada (proporcional)'
  end;

  for v_idx in 1..v_entry_count loop
    v_item_id := v_item_ids[v_idx];
    v_entry_cost := v_final_costs[v_idx];
    v_entry_weight := case
      when p_allocation_mode = 'proportional' then v_weights[v_idx]
      else null
    end;

    update public.inventory_items
    set allocated_cost_cents = v_entry_cost,
        version = version + 1
    where company_id = p_company_id
      and id = v_item_id
      and origin_acquisition_id = p_acquisition_id
    returning id, sku, title, operational_status
    into v_item_row;

    insert into public.inventory_item_events (
      company_id,
      item_id,
      acquisition_id,
      event_type,
      previous_status,
      new_status,
      business_date,
      actor_user_id,
      actor_source,
      command_execution_id,
      summary,
      details
    )
    values (
      p_company_id,
      v_item_row.id,
      p_acquisition_id,
      'adjustment_note',
      v_item_row.operational_status,
      v_item_row.operational_status,
      v_acq.competence_date,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_event_summary,
      pg_catalog.jsonb_build_object(
        'action', 'initial_cost_allocation',
        'allocation_mode', p_allocation_mode,
        'previous_allocated_cost_cents', null,
        'allocated_cost_cents', v_entry_cost,
        'allocation_weight', v_entry_weight,
        'contracted_amount_cents', v_acq.contracted_amount_cents,
        'direct_freight_cents', v_acq.direct_freight_cents,
        'freight_mode', v_acq.freight_mode,
        'distributable_base_cents', v_distributable_base_cents,
        'unit_position', v_idx
      )
    )
    returning id into v_event_id;

    v_response_items := v_response_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'id', v_item_row.id,
        'sku', v_item_row.sku,
        'title', v_item_row.title,
        'allocated_cost_cents', v_entry_cost,
        'event_id', v_event_id
      )
    );
  end loop;

  update public.acquisitions
  set cost_allocation_method = p_allocation_mode,
      cost_allocated_at = v_now
  where company_id = p_company_id
    and id = p_acquisition_id;

  v_response := pg_catalog.jsonb_build_object(
    'acquisition_id', p_acquisition_id,
    'company_id', p_company_id,
    'contracted_amount_cents', v_acq.contracted_amount_cents,
    'direct_freight_cents', v_acq.direct_freight_cents,
    'freight_mode', v_acq.freight_mode,
    'distributable_base_cents', v_distributable_base_cents,
    'cost_allocation_method', p_allocation_mode,
    'cost_allocated_at', v_now,
    'allocation_status', 'allocated',
    'item_count', v_entry_count,
    'allocated_total_cents', v_distributable_base_cents,
    'items', v_response_items
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'complete_acquisition_cost_allocation',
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

revoke all on function public.complete_acquisition_cost_allocation(
  uuid, text, uuid, text, jsonb
) from public, anon, authenticated;

grant execute on function public.complete_acquisition_cost_allocation(
  uuid, text, uuid, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Atualiza public.list_company_acquisitions_summary expondo frete e base distribuível
-- ---------------------------------------------------------------------------
drop function if exists public.list_company_acquisitions_summary(uuid, integer, integer);

create function public.list_company_acquisitions_summary(
  p_company_id uuid,
  p_limit integer default 500,
  p_offset integer default 0
)
returns table (
  id uuid,
  company_id uuid,
  acquisition_type text,
  title text,
  status text,
  competence_date date,
  currency_code char(3),
  contracted_amount_cents bigint,
  cost_allocation_method text,
  cost_allocated_at timestamptz,
  notes text,
  source_system text,
  recorded_by_source text,
  created_by uuid,
  recorded_at timestamptz,
  updated_at timestamptz,
  item_count bigint,
  allocated_item_count bigint,
  allocated_sum_cents bigint,
  total_acquisitions bigint,
  direct_freight_cents bigint,
  freight_mode text,
  distributable_base_cents bigint
)
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_limit integer;
  v_offset integer;
begin
  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  v_limit := coalesce(p_limit, 500);
  v_offset := coalesce(p_offset, 0);

  if v_limit < 1 or v_limit > 500 then
    raise exception 'p_limit must be between 1 and 500'
      using errcode = '22023';
  end if;

  if v_offset < 0 then
    raise exception 'p_offset must be >= 0'
      using errcode = '22023';
  end if;

  return query
    select
      a.id,
      a.company_id,
      a.acquisition_type,
      a.title,
      a.status,
      a.competence_date,
      a.currency_code,
      a.contracted_amount_cents,
      a.cost_allocation_method,
      a.cost_allocated_at,
      a.notes,
      a.source_system,
      a.recorded_by_source,
      a.created_by,
      a.recorded_at,
      a.updated_at,
      coalesce(agg.item_count, 0)::bigint as item_count,
      coalesce(agg.allocated_item_count, 0)::bigint as allocated_item_count,
      case
        when coalesce(agg.item_count, 0) > 0
          and coalesce(agg.allocated_item_count, 0) = coalesce(agg.item_count, 0)
          then agg.allocated_sum_cents
        else null::bigint
      end as allocated_sum_cents,
      count(*) over()::bigint as total_acquisitions,
      a.direct_freight_cents,
      a.freight_mode,
      case
        when a.contracted_amount_cents is null then null::bigint
        when a.freight_mode = 'additional' and a.direct_freight_cents is not null
          then a.contracted_amount_cents + a.direct_freight_cents
        else a.contracted_amount_cents
      end as distributable_base_cents
    from public.acquisitions a
    left join lateral (
      select
        count(*)::bigint as item_count,
        count(*) filter (where i.allocated_cost_cents is not null)::bigint as allocated_item_count,
        sum(i.allocated_cost_cents)::bigint as allocated_sum_cents
      from public.inventory_items i
      where i.company_id = a.company_id
        and i.origin_acquisition_id = a.id
    ) agg on true
    where a.company_id = p_company_id
    order by a.competence_date desc, a.recorded_at desc, a.id desc
    limit v_limit
    offset v_offset;
end;
$$;

revoke all on function public.list_company_acquisitions_summary(uuid, integer, integer)
  from public, anon, authenticated;

grant execute on function public.list_company_acquisitions_summary(uuid, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 9. RPC pública restrita: public.create_financial_obligation
--    Abre obrigação a pagar (sobre compra existente, frete a terceiro, gasto
--    direto pré-venda da EST-03 ou despesa geral), com liquidação inicial
--    opcional (à vista ou parcial) na mesma transação atômica.
-- ---------------------------------------------------------------------------
create or replace function public.create_financial_obligation(
  p_company_id uuid,
  p_idempotency_key text,
  p_obligation_origin text,
  p_description text,
  p_competence_date date,
  p_original_amount_cents bigint,
  p_due_date date default null,
  p_origin_acquisition_id uuid default null,
  p_origin_cost_entry_id uuid default null,
  p_counterparty_name text default null,
  p_notes text default null,
  p_initial_payment_cents bigint default null,
  p_initial_payment_date date default null,
  p_payment_method text default null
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
  c_max_safe_cents constant bigint := 9007199254740991;
  v_actor_user_id uuid;
  v_origin text;
  v_description text;
  v_counterparty text;
  v_notes text;
  v_payment_method text;
  v_timezone text;
  v_today date;
  v_request_payload jsonb;
  v_begin record;
  v_acq record;
  v_cost_entry record;
  v_origin_item_id uuid := null;
  v_distributable_base numeric;
  v_existing_total numeric;
  v_existing_freight numeric;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for financial obligation'
      using errcode = '42501';
  end if;

  v_origin := nullif(pg_catalog.btrim(coalesce(p_obligation_origin, '')), '');
  if v_origin is null or v_origin not in (
    'acquisition_supplier',
    'acquisition_freight',
    'direct_item_cost',
    'general_expense'
  ) then
    raise exception 'invalid obligation_origin: %', coalesce(p_obligation_origin, '<null>')
      using errcode = '22023';
  end if;

  v_description := pg_catalog.btrim(coalesce(p_description, ''));
  if pg_catalog.char_length(v_description) not between 1 and 240 then
    raise exception 'description must have between 1 and 240 non-blank characters'
      using errcode = '22023';
  end if;

  if p_competence_date is null or p_competence_date < date '1970-01-01' then
    raise exception 'competence_date must be a valid date >= 1970-01-01'
      using errcode = '22023';
  end if;

  if p_due_date is not null and p_due_date < date '1970-01-01' then
    raise exception 'due_date must be >= 1970-01-01'
      using errcode = '22023';
  end if;

  if p_original_amount_cents is null
    or p_original_amount_cents <= 0
    or p_original_amount_cents > c_max_safe_cents
  then
    raise exception 'original_amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  v_counterparty := nullif(pg_catalog.btrim(coalesce(p_counterparty_name, '')), '');
  if v_counterparty is not null and pg_catalog.char_length(v_counterparty) > 160 then
    raise exception 'counterparty_name cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  v_payment_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_payment_method is not null
    and v_payment_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
  then
    raise exception 'invalid payment_method: %', v_payment_method
      using errcode = '22023';
  end if;

  -- Validação de combinações de origem
  if v_origin in ('acquisition_supplier', 'acquisition_freight') then
    if p_origin_acquisition_id is null or p_origin_cost_entry_id is not null then
      raise exception 'acquisition obligation requires origin_acquisition_id and null origin_cost_entry_id'
        using errcode = '22023';
    end if;
  elsif v_origin = 'direct_item_cost' then
    if p_origin_cost_entry_id is null or p_origin_acquisition_id is not null then
      raise exception 'direct_item_cost obligation requires origin_cost_entry_id and null origin_acquisition_id'
        using errcode = '22023';
    end if;
  else
    if p_origin_acquisition_id is not null or p_origin_cost_entry_id is not null then
      raise exception 'general_expense cannot link to acquisition or item cost entry'
        using errcode = '22023';
    end if;
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_initial_payment_cents is not null then
    if p_initial_payment_cents <= 0 or p_initial_payment_cents > p_original_amount_cents then
      raise exception 'initial_payment_cents must be between 1 and original_amount_cents'
        using errcode = '22023';
    end if;
    if p_initial_payment_date is null then
      raise exception 'initial_payment_date is required when initial_payment_cents is provided'
        using errcode = '22023';
    end if;
    if p_initial_payment_date < date '1970-01-01' or p_initial_payment_date > v_today then
      raise exception 'initial_payment_date cannot be before 1970-01-01 or in the future'
        using errcode = '22023';
    end if;
  elsif p_initial_payment_date is not null then
    raise exception 'initial_payment_date requires initial_payment_cents'
      using errcode = '22023';
  else
    v_payment_method := null;
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'obligation_origin', v_origin,
    'description', v_description,
    'competence_date', p_competence_date,
    'original_amount_cents', p_original_amount_cents,
    'due_date', p_due_date,
    'origin_acquisition_id', p_origin_acquisition_id,
    'origin_cost_entry_id', p_origin_cost_entry_id,
    'counterparty_name', v_counterparty,
    'notes', v_notes,
    'initial_payment_cents', p_initial_payment_cents,
    'initial_payment_date', p_initial_payment_date,
    'payment_method', v_payment_method
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'create_financial_obligation',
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

  -- Validação sob lock FOR UPDATE na origem real
  if v_origin in ('acquisition_supplier', 'acquisition_freight') then
    select
      a.id,
      a.status,
      a.contracted_amount_cents,
      a.direct_freight_cents,
      a.freight_mode
    into v_acq
    from public.acquisitions a
    where a.company_id = p_company_id
      and a.id = p_origin_acquisition_id
    for update;

    if not found then
      raise exception 'acquisition % not found in company %', p_origin_acquisition_id, p_company_id
        using errcode = '23503';
    end if;

    if v_acq.status = 'cancelled' then
      raise exception 'cannot open obligation on cancelled acquisition'
        using errcode = '22023';
    end if;

    if v_acq.contracted_amount_cents is null then
      raise exception 'cannot open obligation on acquisition with unknown contracted_amount_cents'
        using errcode = '22023';
    end if;

    v_distributable_base := case
      when v_acq.freight_mode = 'additional' and v_acq.direct_freight_cents is not null
        then v_acq.contracted_amount_cents::numeric + v_acq.direct_freight_cents::numeric
      else v_acq.contracted_amount_cents::numeric
    end;

    select
      coalesce(pg_catalog.sum(o.original_amount_cents), 0),
      coalesce(pg_catalog.sum(o.original_amount_cents) filter (where o.obligation_origin = 'acquisition_freight'), 0)
    into v_existing_total, v_existing_freight
    from public.financial_obligations o
    where o.company_id = p_company_id
      and o.origin_acquisition_id = p_origin_acquisition_id
      and o.status <> 'cancelled';

    if v_origin = 'acquisition_freight' then
      if v_acq.freight_mode <> 'additional' or coalesce(v_acq.direct_freight_cents, 0) <= 0 then
        raise exception 'acquisition_freight obligation requires positive additional direct_freight_cents'
          using errcode = '22023';
      end if;
      if exists (
        select 1
        from public.financial_obligations o
        where o.company_id = p_company_id
          and o.origin_acquisition_id = p_origin_acquisition_id
          and o.obligation_origin = 'acquisition_freight'
          and o.status <> 'cancelled'
      ) then
        raise exception 'acquisition % already has an active freight financial obligation', p_origin_acquisition_id
          using errcode = '23505';
      end if;
      if (v_existing_freight + p_original_amount_cents::numeric) > v_acq.direct_freight_cents::numeric then
        raise exception 'freight obligations exceed acquisition direct_freight_cents'
          using errcode = '22023';
      end if;
    end if;

    if (v_existing_total + p_original_amount_cents::numeric) > v_distributable_base then
      raise exception 'acquisition obligations exceed distributable base'
        using errcode = '22023';
    end if;
  elsif v_origin = 'direct_item_cost' then
    select
      ce.id,
      ce.item_id,
      ce.amount_cents
    into v_cost_entry
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
      and ce.id = p_origin_cost_entry_id
    for update;

    if not found then
      raise exception 'item_cost_entry % not found in company %', p_origin_cost_entry_id, p_company_id
        using errcode = '23503';
    end if;

    if v_cost_entry.amount_cents <= 0 then
      raise exception 'zero-declared direct cost entry does not require payable settlement'
        using errcode = '22023';
    end if;

    if p_original_amount_cents <> v_cost_entry.amount_cents then
      raise exception 'direct_item_cost obligation amount (%) must equal item_cost_entry amount (%)',
        p_original_amount_cents, v_cost_entry.amount_cents
        using errcode = '22023';
    end if;

    if exists (
      select 1
      from public.financial_obligations o
      where o.company_id = p_company_id
        and o.origin_cost_entry_id = p_origin_cost_entry_id
        and o.status <> 'cancelled'
    ) then
      raise exception 'direct cost entry % already has an active financial obligation', p_origin_cost_entry_id
        using errcode = '23505';
    end if;

    v_origin_item_id := v_cost_entry.item_id;
  end if;

  v_response := internal.insert_payable_obligation_with_optional_settlement(
    p_company_id,
    v_actor_user_id,
    v_begin.execution_id,
    v_today,
    v_origin,
    v_description,
    p_competence_date,
    p_original_amount_cents,
    p_due_date,
    p_origin_acquisition_id,
    v_origin_item_id,
    p_origin_cost_entry_id,
    v_counterparty,
    v_notes,
    p_initial_payment_cents,
    p_initial_payment_date,
    v_payment_method
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'create_financial_obligation',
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

revoke all on function public.create_financial_obligation(
  uuid, text, text, text, date, bigint, date, uuid, uuid, text, text, bigint, date, text
) from public, anon, authenticated;

grant execute on function public.create_financial_obligation(
  uuid, text, text, text, date, bigint, date, uuid, uuid, text, text, bigint, date, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. RPC pública restrita: public.record_financial_settlement
--     Registra pagamento efetivo total ou parcial e saída de caixa 1:1 na mesma
--     transação, bloqueando pagamento acima do saldo sob lock FOR UPDATE.
--     Não altera valor contratado, frete, alocação nem item_cost_entries.
-- ---------------------------------------------------------------------------
create or replace function public.record_financial_settlement(
  p_company_id uuid,
  p_idempotency_key text,
  p_obligation_id uuid,
  p_amount_cents bigint,
  p_settlement_date date,
  p_expected_version integer default null,
  p_payment_method text default null,
  p_notes text default null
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
  c_max_safe_cents constant bigint := 9007199254740991;
  v_actor_user_id uuid;
  v_payment_method text;
  v_notes text;
  v_timezone text;
  v_today date;
  v_request_payload jsonb;
  v_begin record;
  v_ob record;
  v_remaining_cents bigint;
  v_new_paid_cents bigint;
  v_new_status text;
  v_new_version integer;
  v_settlement_id uuid;
  v_cash_entry_id uuid;
  v_recorded_at timestamptz;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_obligation_id is null then
    raise exception 'company_id and obligation_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for financial settlement'
      using errcode = '42501';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > c_max_safe_cents then
    raise exception 'amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  if p_expected_version is not null and p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_settlement_date is null
    or p_settlement_date < date '1970-01-01'
    or p_settlement_date > v_today
  then
    raise exception 'settlement_date cannot be before 1970-01-01 or in the future'
      using errcode = '22023';
  end if;

  v_payment_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_payment_method is not null
    and v_payment_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
  then
    raise exception 'invalid payment_method: %', v_payment_method
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');

  v_request_payload := pg_catalog.jsonb_build_object(
    'obligation_id', p_obligation_id,
    'amount_cents', p_amount_cents,
    'settlement_date', p_settlement_date,
    'expected_version', p_expected_version,
    'payment_method', v_payment_method,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_financial_settlement',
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

  -- Lock exclusivo na obrigação: serializa pagamentos concorrentes.
  select
    o.id,
    o.obligation_origin,
    o.origin_acquisition_id,
    o.origin_item_id,
    o.origin_cost_entry_id,
    o.description,
    o.original_amount_cents,
    o.paid_amount_cents,
    o.status,
    o.version
  into v_ob
  from public.financial_obligations o
  where o.company_id = p_company_id
    and o.id = p_obligation_id
  for update;

  if not found then
    raise exception 'financial_obligation % not found in company %', p_obligation_id, p_company_id
      using errcode = '23503';
  end if;

  if p_expected_version is not null and v_ob.version <> p_expected_version then
    raise exception 'version_conflict: financial_obligation % is at version % but version % was expected',
      p_obligation_id, v_ob.version, p_expected_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_ob.version::text;
  end if;

  if v_ob.status = 'cancelled' then
    raise exception 'cannot settle a cancelled financial obligation'
      using errcode = '22023';
  end if;

  v_remaining_cents := v_ob.original_amount_cents - v_ob.paid_amount_cents;
  if v_remaining_cents <= 0 or v_ob.status = 'paid' then
    raise exception 'financial obligation is already fully paid'
      using errcode = '22023';
  end if;

  if p_amount_cents > v_remaining_cents then
    raise exception 'settlement amount (%) exceeds remaining obligation balance (%)',
      p_amount_cents, v_remaining_cents
      using errcode = '22023';
  end if;

  v_new_paid_cents := v_ob.paid_amount_cents + p_amount_cents;
  v_new_status := case
    when v_new_paid_cents = v_ob.original_amount_cents then 'paid'
    else 'partially_paid'
  end;

  update public.financial_obligations
  set paid_amount_cents = v_new_paid_cents,
      status = v_new_status,
      version = version + 1
  where company_id = p_company_id
    and id = p_obligation_id
  returning version into v_new_version;

  insert into public.financial_settlements (
    company_id,
    obligation_id,
    settlement_date,
    currency_code,
    amount_cents,
    payment_method,
    notes,
    actor_user_id,
    actor_source,
    command_execution_id
  )
  values (
    p_company_id,
    p_obligation_id,
    p_settlement_date,
    'BRL',
    p_amount_cents,
    v_payment_method,
    v_notes,
    v_actor_user_id,
    'user',
    v_begin.execution_id
  )
  returning id, recorded_at into v_settlement_id, v_recorded_at;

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
    'outflow',
    v_ob.obligation_origin,
    v_settlement_id,
    p_obligation_id,
    v_ob.origin_acquisition_id,
    v_ob.origin_item_id,
    v_ob.origin_cost_entry_id,
    p_settlement_date,
    'BRL',
    p_amount_cents,
    v_ob.description,
    v_payment_method,
    'unreconciled',
    v_actor_user_id,
    'user',
    v_begin.execution_id
  )
  returning id into v_cash_entry_id;

  v_response := pg_catalog.jsonb_build_object(
    'settlement_id', v_settlement_id,
    'cash_entry_id', v_cash_entry_id,
    'obligation_id', p_obligation_id,
    'company_id', p_company_id,
    'obligation_origin', v_ob.obligation_origin,
    'amount_cents', p_amount_cents,
    'settlement_date', p_settlement_date,
    'payment_method', v_payment_method,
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
    'record_financial_settlement',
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

revoke all on function public.record_financial_settlement(
  uuid, text, uuid, bigint, date, integer, text, text
) from public, anon, authenticated;

grant execute on function public.record_financial_settlement(
  uuid, text, uuid, bigint, date, integer, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. RPCs de consulta somente leitura (SECURITY INVOKER, RLS nativo, sem teto de 1.000 linhas)
-- ---------------------------------------------------------------------------
create or replace function public.query_company_financial_overview(
  p_company_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_origin text default null,
  p_obligation_status text default null,
  p_acquisition_id uuid default null,
  p_obligations_limit integer default 100,
  p_obligations_offset integer default 0,
  p_cash_limit integer default 100,
  p_cash_offset integer default 0
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_origin text;
  v_ob_status text;
  v_ob_limit integer;
  v_ob_offset integer;
  v_cash_limit integer;
  v_cash_offset integer;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for financial query'
      using errcode = '42501';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
      using errcode = '22023';
  end if;

  v_origin := nullif(pg_catalog.btrim(coalesce(p_origin, '')), '');
  if v_origin is not null and v_origin not in (
    'acquisition_supplier',
    'acquisition_freight',
    'direct_item_cost',
    'general_expense'
  ) then
    raise exception 'invalid origin filter: %', v_origin
      using errcode = '22023';
  end if;

  v_ob_status := nullif(pg_catalog.btrim(coalesce(p_obligation_status, '')), '');
  if v_ob_status is not null and v_ob_status not in ('open_or_partial', 'open', 'partially_paid', 'paid', 'cancelled') then
    raise exception 'invalid obligation_status filter: %', v_ob_status
      using errcode = '22023';
  end if;

  v_ob_limit := coalesce(p_obligations_limit, 100);
  v_ob_offset := coalesce(p_obligations_offset, 0);
  v_cash_limit := coalesce(p_cash_limit, 100);
  v_cash_offset := coalesce(p_cash_offset, 0);

  if v_ob_limit < 1 or v_ob_limit > 200 or v_cash_limit < 1 or v_cash_limit > 200 then
    raise exception 'limits must be between 1 and 200'
      using errcode = '22023';
  end if;
  if v_ob_offset < 0 or v_cash_offset < 0 then
    raise exception 'offsets must be >= 0'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with ob_base as (
    select
      o.id,
      o.company_id,
      o.direction,
      o.obligation_origin,
      o.origin_acquisition_id,
      o.origin_item_id,
      o.origin_cost_entry_id,
      o.counterparty_name,
      o.description,
      o.competence_date,
      o.due_date,
      o.currency_code,
      o.original_amount_cents,
      o.paid_amount_cents,
      (o.original_amount_cents - o.paid_amount_cents)::bigint as remaining_amount_cents,
      o.status,
      o.notes,
      o.recorded_at,
      o.updated_at,
      o.version,
      a.title as acquisition_title,
      a.competence_date as acquisition_competence_date,
      i.sku as item_sku,
      i.title as item_title,
      coalesce(sc.settlement_count, 0)::integer as settlement_count,
      (o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_today) as is_overdue
    from public.financial_obligations o
    left join public.acquisitions a
      on a.company_id = o.company_id and a.id = o.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = o.company_id and i.id = o.origin_item_id
    left join lateral (
      select pg_catalog.count(*)::integer as settlement_count
      from public.financial_settlements s
      where s.company_id = o.company_id and s.obligation_id = o.id
    ) sc on true
    where o.company_id = p_company_id
  ),
  ob_filtered as (
    select b.*
    from ob_base b
    where (v_origin is null or b.obligation_origin = v_origin)
      and (p_acquisition_id is null or b.origin_acquisition_id = p_acquisition_id)
      and (
        v_ob_status is null
        or (v_ob_status = 'open_or_partial' and b.status in ('open', 'partially_paid'))
        or (v_ob_status <> 'open_or_partial' and b.status = v_ob_status)
      )
  ),
  ob_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when f.status in ('open', 'partially_paid') then 0 else 1 end asc,
          f.due_date asc nulls last,
          f.competence_date desc,
          f.recorded_at desc,
          f.id desc
      ) as rn
    from ob_filtered f
  ),
  ce_base as (
    select
      ce.id,
      ce.company_id,
      ce.entry_direction,
      ce.entry_origin,
      ce.settlement_id,
      ce.obligation_id,
      ce.origin_acquisition_id,
      ce.origin_item_id,
      ce.origin_cost_entry_id,
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      o.counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title
    from public.cash_entries ce
    join public.financial_obligations o
      on o.company_id = ce.company_id and o.id = ce.obligation_id
    left join public.acquisitions a
      on a.company_id = ce.company_id and a.id = ce.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = ce.company_id and i.id = ce.origin_item_id
    where ce.company_id = p_company_id
  ),
  ce_filtered as (
    select c.*
    from ce_base c
    where (p_date_from is null or c.effective_date >= p_date_from)
      and (p_date_to is null or c.effective_date <= p_date_to)
      and (v_origin is null or c.entry_origin = v_origin)
      and (p_acquisition_id is null or c.origin_acquisition_id = p_acquisition_id)
  ),
  ce_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.effective_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from ce_filtered f
  ),
  unlinked_costs as (
    select
      ice.id as cost_entry_id,
      ice.item_id,
      i.sku as item_sku,
      i.title as item_title,
      ice.cost_origin,
      ice.amount_cents,
      ice.business_date,
      ice.description,
      ice.recorded_at
    from public.item_cost_entries ice
    join public.inventory_items i
      on i.company_id = ice.company_id and i.id = ice.item_id
    where ice.company_id = p_company_id
      and ice.amount_cents > 0
      and not exists (
        select 1
        from public.financial_obligations o
        where o.company_id = ice.company_id
          and o.origin_cost_entry_id = ice.id
          and o.status <> 'cancelled'
      )
    order by ice.business_date desc, ice.recorded_at desc, ice.id desc
    limit 100
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'has_opening_balance', false,
    'acquisition_coverage', case
      when p_acquisition_id is null then null::jsonb
      else (
        select pg_catalog.jsonb_build_object(
          'acquisition_id', a.id,
          'contracted_amount_cents', a.contracted_amount_cents,
          'direct_freight_cents', a.direct_freight_cents,
          'freight_mode', a.freight_mode,
          'distributable_base_cents', case
            when a.contracted_amount_cents is null then null::bigint
            when a.freight_mode = 'additional' and a.direct_freight_cents is not null
              then a.contracted_amount_cents + a.direct_freight_cents
            else a.contracted_amount_cents
          end,
          'active_obligation_count', coalesce(cov.active_count, 0),
          'covered_total_cents', coalesce(cov.covered_total, 0::numeric)::text,
          'covered_supplier_cents', coalesce(cov.covered_supplier, 0::numeric)::text,
          'covered_freight_cents', coalesce(cov.covered_freight, 0::numeric)::text,
          'has_active_freight_obligation', coalesce(cov.has_active_freight, false),
          'uncovered_total_cents', case
            when a.contracted_amount_cents is null then null::bigint
            else greatest(
              0::numeric,
              (
                case
                  when a.freight_mode = 'additional' and a.direct_freight_cents is not null
                    then a.contracted_amount_cents::numeric + a.direct_freight_cents::numeric
                  else a.contracted_amount_cents::numeric
                end
              ) - coalesce(cov.covered_total, 0::numeric)
            )::bigint
          end
        )
        from public.acquisitions a
        left join lateral (
          select
            pg_catalog.count(*)::integer as active_count,
            coalesce(pg_catalog.sum(o.original_amount_cents), 0::numeric) as covered_total,
            coalesce(
              pg_catalog.sum(o.original_amount_cents) filter (where o.obligation_origin = 'acquisition_supplier'),
              0::numeric
            ) as covered_supplier,
            coalesce(
              pg_catalog.sum(o.original_amount_cents) filter (where o.obligation_origin = 'acquisition_freight'),
              0::numeric
            ) as covered_freight,
            pg_catalog.bool_or(o.obligation_origin = 'acquisition_freight') as has_active_freight
          from public.financial_obligations o
          where o.company_id = a.company_id
            and o.origin_acquisition_id = a.id
            and o.status <> 'cancelled'
        ) cov on true
        where a.company_id = p_company_id
          and a.id = p_acquisition_id
      )
    end,
    'cash_company', (
      select pg_catalog.jsonb_build_object(
        'entry_count', pg_catalog.count(*),
        'total_inflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)::text,
        'total_outflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)::text,
        'net_registered_movements_cents', (
          coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)
          - coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)
        )::text
      )
      from ce_base c
    ),
    'cash_filtered', (
      select pg_catalog.jsonb_build_object(
        'entry_count', pg_catalog.count(*),
        'total_inflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)::text,
        'total_outflows_cents', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)::text,
        'net_registered_movements_cents', (
          coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'inflow'), 0::numeric)
          - coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_direction = 'outflow'), 0::numeric)
        )::text,
        'by_origin', pg_catalog.jsonb_build_object(
          'acquisition_supplier', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'acquisition_supplier' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'acquisition_freight', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'acquisition_freight' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'direct_item_cost', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'direct_item_cost' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'general_expense', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'general_expense' and c.entry_direction = 'outflow'), 0::numeric)::text
        )
      )
      from ce_filtered c
    ),
    'obligations_summary', (
      select pg_catalog.jsonb_build_object(
        'total_count', pg_catalog.count(*),
        'open_count', pg_catalog.count(*) filter (where b.status = 'open'),
        'partially_paid_count', pg_catalog.count(*) filter (where b.status = 'partially_paid'),
        'paid_count', pg_catalog.count(*) filter (where b.status = 'paid'),
        'total_expected_remaining_cents', coalesce(pg_catalog.sum(b.remaining_amount_cents) filter (where b.status in ('open', 'partially_paid')), 0::numeric)::text,
        'overdue_count', pg_catalog.count(*) filter (where b.is_overdue),
        'overdue_remaining_cents', coalesce(pg_catalog.sum(b.remaining_amount_cents) filter (where b.is_overdue), 0::numeric)::text,
        'no_due_date_open_count', pg_catalog.count(*) filter (where b.status in ('open', 'partially_paid') and b.due_date is null)
      )
      from ob_base b
    ),
    'obligations_filtered_total', (select pg_catalog.count(*) from ob_filtered),
    'obligations', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'direction', p.direction,
            'obligation_origin', p.obligation_origin,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_item_id', p.origin_item_id,
            'origin_cost_entry_id', p.origin_cost_entry_id,
            'counterparty_name', p.counterparty_name,
            'description', p.description,
            'competence_date', p.competence_date,
            'due_date', p.due_date,
            'currency_code', p.currency_code,
            'original_amount_cents', p.original_amount_cents,
            'paid_amount_cents', p.paid_amount_cents,
            'remaining_amount_cents', p.remaining_amount_cents,
            'status', p.status,
            'notes', p.notes,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at,
            'version', p.version,
            'acquisition_title', p.acquisition_title,
            'acquisition_competence_date', p.acquisition_competence_date,
            'item_sku', p.item_sku,
            'item_title', p.item_title,
            'settlement_count', p.settlement_count,
            'is_overdue', p.is_overdue
          )
          order by p.rn
        )
        from ob_paged p
        where p.rn > v_ob_offset
          and p.rn <= v_ob_offset + v_ob_limit
      ),
      '[]'::jsonb
    ),
    'cash_entries', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'entry_direction', p.entry_direction,
            'entry_origin', p.entry_origin,
            'settlement_id', p.settlement_id,
            'obligation_id', p.obligation_id,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_item_id', p.origin_item_id,
            'origin_cost_entry_id', p.origin_cost_entry_id,
            'effective_date', p.effective_date,
            'currency_code', p.currency_code,
            'amount_cents', p.amount_cents,
            'description', p.description,
            'payment_method', p.payment_method,
            'reconciliation_status', p.reconciliation_status,
            'actor_user_id', p.actor_user_id,
            'actor_source', p.actor_source,
            'recorded_at', p.recorded_at,
            'counterparty_name', p.counterparty_name,
            'obligation_competence_date', p.obligation_competence_date,
            'obligation_due_date', p.obligation_due_date,
            'acquisition_title', p.acquisition_title,
            'item_sku', p.item_sku,
            'item_title', p.item_title
          )
          order by p.rn
        )
        from ce_paged p
        where p.rn > v_cash_offset
          and p.rn <= v_cash_offset + v_cash_limit
      ),
      '[]'::jsonb
    ),
    'unlinked_direct_costs', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'cost_entry_id', u.cost_entry_id,
            'item_id', u.item_id,
            'item_sku', u.item_sku,
            'item_title', u.item_title,
            'cost_origin', u.cost_origin,
            'amount_cents', u.amount_cents,
            'business_date', u.business_date,
            'description', u.description,
            'recorded_at', u.recorded_at
          )
        )
        from unlinked_costs u
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_company_financial_overview(
  uuid, date, date, text, text, uuid, integer, integer, integer, integer
) from public, anon, authenticated;

grant execute on function public.query_company_financial_overview(
  uuid, date, date, text, text, uuid, integer, integer, integer, integer
) to authenticated;

create or replace function public.get_financial_obligation_detail(
  p_company_id uuid,
  p_obligation_id uuid
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_obligation_id is null then
    raise exception 'company_id and obligation_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for financial detail'
      using errcode = '42501';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  select pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'obligation', pg_catalog.jsonb_build_object(
      'id', o.id,
      'company_id', o.company_id,
      'direction', o.direction,
      'obligation_origin', o.obligation_origin,
      'origin_acquisition_id', o.origin_acquisition_id,
      'origin_item_id', o.origin_item_id,
      'origin_cost_entry_id', o.origin_cost_entry_id,
      'counterparty_name', o.counterparty_name,
      'description', o.description,
      'competence_date', o.competence_date,
      'due_date', o.due_date,
      'currency_code', o.currency_code,
      'original_amount_cents', o.original_amount_cents,
      'paid_amount_cents', o.paid_amount_cents,
      'remaining_amount_cents', (o.original_amount_cents - o.paid_amount_cents)::bigint,
      'status', o.status,
      'notes', o.notes,
      'recorded_at', o.recorded_at,
      'updated_at', o.updated_at,
      'version', o.version,
      'acquisition_title', a.title,
      'acquisition_competence_date', a.competence_date,
      'item_sku', i.sku,
      'item_title', i.title,
      'settlement_count', (
        select pg_catalog.count(*)::integer
        from public.financial_settlements s
        where s.company_id = o.company_id and s.obligation_id = o.id
      ),
      'is_overdue', (o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_today)
    ),
    'settlements', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', s.id,
            'obligation_id', s.obligation_id,
            'cash_entry_id', ce.id,
            'settlement_date', s.settlement_date,
            'amount_cents', s.amount_cents,
            'payment_method', s.payment_method,
            'reconciliation_status', ce.reconciliation_status,
            'notes', s.notes,
            'actor_user_id', s.actor_user_id,
            'actor_source', s.actor_source,
            'recorded_at', s.recorded_at
          )
          order by s.settlement_date desc, s.recorded_at desc, s.id desc
        )
        from public.financial_settlements s
        join public.cash_entries ce
          on ce.company_id = s.company_id and ce.settlement_id = s.id
        where s.company_id = o.company_id
          and s.obligation_id = o.id
      ),
      '[]'::jsonb
    )
  )
  into v_result
  from public.financial_obligations o
  left join public.acquisitions a
    on a.company_id = o.company_id and a.id = o.origin_acquisition_id
  left join public.inventory_items i
    on i.company_id = o.company_id and i.id = o.origin_item_id
  where o.company_id = p_company_id
    and o.id = p_obligation_id;

  return v_result;
end;
$$;

revoke all on function public.get_financial_obligation_detail(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_financial_obligation_detail(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 12. Estende reconciliação e abandono seguro para comandos da FIN-01.
--     Preserva integralmente contratos e retornos da EST-01, EST-02 e EST-03.
-- ---------------------------------------------------------------------------
create or replace function public.get_idempotent_command_result(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  found boolean,
  command_status text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_got_lock boolean;
  v_row record;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for command reconciliation'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'create_financial_obligation',
    'record_financial_settlement'
  ) then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  v_got_lock := pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  if not v_got_lock then
    return query
      select false, 'in_progress'::text, null::uuid, null::jsonb;
    return;
  end if;

  select
    ce.id,
    ce.status,
    ce.response_payload
  into v_row
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor_user_id;

  if found then
    if v_row.status = 'abandoned' then
      return query
        select true, 'abandoned'::text, v_row.id, null::jsonb;
      return;
    end if;

    return query
      select true, 'completed'::text, v_row.id, v_row.response_payload;
    return;
  end if;

  return query
    select false, 'not_found'::text, null::uuid, null::jsonb;
end;
$$;

revoke all on function public.get_idempotent_command_result(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.get_idempotent_command_result(uuid, text, text)
  to authenticated;

create or replace function public.abandon_idempotent_command(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  outcome text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_existing record;
  v_new_id uuid;
  v_tombstone_hash text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to abandon command'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'create_financial_obligation',
    'record_financial_settlement'
  ) then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.status,
    ce.actor_source,
    ce.actor_user_id,
    ce.response_payload
  into v_existing
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key;

  if found then
    if v_existing.actor_source <> 'user' or v_existing.actor_user_id is distinct from v_actor_user_id then
      raise exception 'idempotency_conflict: key % belongs to a different actor', v_idempotency_key
        using errcode = 'P0409';
    end if;

    if v_existing.status = 'completed' then
      return query
        select 'completed'::text, v_existing.id, v_existing.response_payload;
      return;
    end if;

    return query
      select 'abandoned'::text, v_existing.id, null::jsonb;
    return;
  end if;

  v_tombstone_hash := internal.compute_command_request_hash(
    pg_catalog.jsonb_build_object(
      'abandoned', true,
      'command_type', v_command_type,
      'idempotency_key', v_idempotency_key
    )
  );

  insert into internal.command_executions (
    company_id,
    command_type,
    idempotency_key,
    request_hash,
    request_payload,
    response_payload,
    actor_user_id,
    actor_source,
    status
  )
  values (
    p_company_id,
    v_command_type,
    v_idempotency_key,
    v_tombstone_hash,
    pg_catalog.jsonb_build_object('abandoned', true),
    pg_catalog.jsonb_build_object('status', 'abandoned'),
    v_actor_user_id,
    'user',
    'abandoned'
  )
  returning id into v_new_id;

  return query
    select 'abandoned'::text, v_new_id, null::jsonb;
end;
$$;

revoke all on function public.abandon_idempotent_command(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.abandon_idempotent_command(uuid, text, text)
  to authenticated;
