-- NEG-01: Reservas de uma ou mais unidades, sinais e complementos, previsões de parcelas,
-- devoluções parciais/integrais vinculadas ao recebimento, retenção explícita no encerramento,
-- liberação atômica de estoque e evolução aditiva da trilha central de caixa (public.cash_entries).
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001200.
-- Preserva integralmente EST-01..EST-03, FIN-01, dados preexistentes, RLS e histórico.
-- Não antecipa conversão em venda (NEG-02), lucro de peça, trocas ou múltiplas contas.

-- ---------------------------------------------------------------------------
-- 1. Helper interno: classifica o estado de tratamento de sinal da reserva
-- ---------------------------------------------------------------------------
create or replace function internal.compute_reservation_deposit_handling(
  p_total_received_cents numeric,
  p_total_refunded_cents numeric,
  p_retained_amount_cents bigint
)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_net numeric;
begin
  if coalesce(p_total_received_cents, 0) = 0 then
    return 'none';
  end if;

  v_net := p_total_received_cents - p_total_refunded_cents;

  if v_net = 0 then
    return 'fully_refunded';
  end if;

  if coalesce(p_retained_amount_cents, 0)::numeric = v_net then
    if coalesce(p_total_refunded_cents, 0) > 0 then
      return 'refunded_and_retained';
    end if;
    return 'retained';
  end if;

  return 'pending_settlement';
end;
$$;

revoke all on function internal.compute_reservation_deposit_handling(numeric, numeric, bigint)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tabela aditiva: public.reservations
--    Totais brutos acumulados (total_received_cents, total_refunded_cents) usam
--    numeric(38, 0) para preservar precisão exata quando múltiplos ciclos de
--    recebimento/devolução ultrapassarem Number.MAX_SAFE_INTEGER (2^53 - 1).
--    Valor combinado, líquido e retenção permanecem dentro da faixa segura MoneyCents.
-- ---------------------------------------------------------------------------
create table public.reservations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  status text not null default 'open'
    check (status in ('open', 'cancelled', 'expired')),
  customer_name text null
    check (
      customer_name is null
      or pg_catalog.char_length(pg_catalog.btrim(customer_name)) between 1 and 160
    ),
  customer_contact text null
    check (
      customer_contact is null
      or pg_catalog.char_length(pg_catalog.btrim(customer_contact)) between 1 and 160
    ),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  agreed_amount_cents bigint not null
    check (agreed_amount_cents > 0 and agreed_amount_cents <= 9007199254740991),
  expires_on date not null
    check (expires_on >= date '1970-01-01'),
  total_received_cents numeric(38, 0) not null default 0
    check (total_received_cents >= 0),
  total_refunded_cents numeric(38, 0) not null default 0
    check (total_refunded_cents >= 0 and total_refunded_cents <= total_received_cents),
  retained_amount_cents bigint not null default 0
    check (retained_amount_cents >= 0 and retained_amount_cents <= 9007199254740991),
  retention_confirmed_at timestamptz null,
  retention_confirmed_by uuid null,
  retention_reason text null
    check (
      retention_reason is null
      or pg_catalog.char_length(pg_catalog.btrim(retention_reason)) between 1 and 500
    ),
  notes text null,
  closed_at timestamptz null,
  closed_action text null
    check (closed_action is null or closed_action in ('cancel', 'expire')),
  closed_reason text null
    check (
      closed_reason is null
      or pg_catalog.char_length(pg_catalog.btrim(closed_reason)) between 1 and 500
    ),
  closed_by uuid null,
  source_system text not null default 'app'
    check (source_system in ('app', 'migration', 'system')),
  recorded_by_source text not null default 'user'
    check (recorded_by_source in ('user', 'system', 'migration')),
  created_by uuid null,
  command_execution_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  version integer not null default 1 check (version >= 1),

  constraint reservations_company_id_id_key unique (company_id, id),
  constraint reservations_net_within_agreed_check check (
    (total_received_cents - total_refunded_cents) <= agreed_amount_cents::numeric
    and retained_amount_cents::numeric <= (total_received_cents - total_refunded_cents)
  ),
  constraint reservations_lifecycle_consistency_check check (
    (
      status = 'open'
      and closed_at is null
      and closed_action is null
      and closed_reason is null
      and closed_by is null
      and retained_amount_cents = 0
      and retention_confirmed_at is null
      and retention_confirmed_by is null
      and retention_reason is null
    )
    or (
      status in ('cancelled', 'expired')
      and closed_at is not null
      and closed_reason is not null
      and (
        (status = 'cancelled' and closed_action = 'cancel')
        or (status = 'expired' and closed_action = 'expire')
      )
      -- Encerramento exige saldo líquido pendente zerado (devolvido ou retido explicitamente).
      and (total_received_cents - total_refunded_cents) = retained_amount_cents::numeric
      and (
        (
          retained_amount_cents = 0
          and retention_confirmed_at is null
          and retention_confirmed_by is null
          and retention_reason is null
        )
        or (
          retained_amount_cents > 0
          and retention_confirmed_at is not null
          and retention_reason is not null
        )
      )
    )
  ),
  constraint reservations_creator_membership_fkey
    foreign key (company_id, created_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint reservations_closed_by_membership_fkey
    foreign key (company_id, closed_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint reservations_retention_by_membership_fkey
    foreign key (company_id, retention_confirmed_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint reservations_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_reservations_company_status_expires
  on public.reservations (company_id, status, expires_on asc, recorded_at desc);

create index idx_reservations_company_recorded
  on public.reservations (company_id, recorded_at desc, id desc);

create or replace function internal.protect_reservation_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.reservations does not allow DELETE'
      using errcode = '42501';
  end if;

  if old.status <> 'open' then
    raise exception 'closed reservation % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.agreed_amount_cents is distinct from old.agreed_amount_cents
    or new.currency_code is distinct from old.currency_code
    or new.expires_on is distinct from old.expires_on
    or new.created_by is distinct from old.created_by
    or new.command_execution_id is distinct from old.command_execution_id
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on reservation % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.total_received_cents < old.total_received_cents then
    raise exception 'total_received_cents on reservation % cannot decrease', old.id
      using errcode = '42501';
  end if;

  if new.total_refunded_cents < old.total_refunded_cents then
    raise exception 'total_refunded_cents on reservation % cannot decrease', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_reservation_immutables()
  from public, anon, authenticated;

create trigger trg_reservations_protect_immutables
  before update or delete on public.reservations
  for each row
  execute function internal.protect_reservation_immutables();

alter table public.reservations enable row level security;
alter table public.reservations force row level security;

revoke all on table public.reservations from public, anon, authenticated;
grant select on table public.reservations to authenticated;

create policy reservations_select_active_member
  on public.reservations
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = reservations.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Tabela aditiva: public.reservation_items (unidades físicas vinculadas)
-- ---------------------------------------------------------------------------
create table public.reservation_items (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  reservation_id uuid not null,
  item_id uuid not null,
  reserved_at timestamptz not null default pg_catalog.now(),
  released_at timestamptz null,

  constraint reservation_items_company_reservation_item_key unique (company_id, reservation_id, item_id),
  constraint reservation_items_reservation_fkey
    foreign key (company_id, reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  constraint reservation_items_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items(company_id, id)
    on delete restrict
);

-- Garantia estrutural: nenhuma unidade pode pertencer a duas reservas ativas ao mesmo tempo.
create unique index idx_reservation_items_unique_active_item
  on public.reservation_items (company_id, item_id)
  where released_at is null;

create index idx_reservation_items_company_reservation
  on public.reservation_items (company_id, reservation_id);

create or replace function internal.protect_reservation_item_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.reservation_items does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.reservation_id is distinct from old.reservation_id
    or new.item_id is distinct from old.item_id
    or new.reserved_at is distinct from old.reserved_at
  then
    raise exception 'immutable columns on reservation_item % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if old.released_at is not null and new.released_at is distinct from old.released_at then
    raise exception 'released_at on reservation_item % is immutable once released', old.id
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function internal.protect_reservation_item_immutables()
  from public, anon, authenticated;

create trigger trg_reservation_items_protect_immutables
  before update or delete on public.reservation_items
  for each row
  execute function internal.protect_reservation_item_immutables();

alter table public.reservation_items enable row level security;
alter table public.reservation_items force row level security;

revoke all on table public.reservation_items from public, anon, authenticated;
grant select on table public.reservation_items to authenticated;

create policy reservation_items_select_active_member
  on public.reservation_items
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = reservation_items.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Tabela aditiva: public.reservation_installments (previsões — nunca geram caixa)
-- ---------------------------------------------------------------------------
create table public.reservation_installments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  reservation_id uuid not null,
  sequence_number integer not null check (sequence_number >= 1),
  label text null
    check (
      label is null
      or pg_catalog.char_length(pg_catalog.btrim(label)) between 1 and 120
    ),
  due_date date not null
    check (due_date >= date '1970-01-01'),
  expected_amount_cents bigint not null
    check (expected_amount_cents > 0 and expected_amount_cents <= 9007199254740991),
  received_amount_cents bigint not null default 0
    check (received_amount_cents >= 0 and received_amount_cents <= expected_amount_cents),
  notes text null,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint reservation_installments_company_id_id_key unique (company_id, id),
  constraint reservation_installments_company_res_seq_key unique (company_id, reservation_id, sequence_number),
  constraint reservation_installments_reservation_fkey
    foreign key (company_id, reservation_id)
    references public.reservations(company_id, id)
    on delete restrict
);

create index idx_reservation_installments_company_res_due
  on public.reservation_installments (company_id, reservation_id, sequence_number asc);

create or replace function internal.protect_reservation_installment_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.reservation_installments does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.reservation_id is distinct from old.reservation_id
    or new.sequence_number is distinct from old.sequence_number
    or new.due_date is distinct from old.due_date
    or new.expected_amount_cents is distinct from old.expected_amount_cents
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on reservation_installment % cannot be modified', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_reservation_installment_immutables()
  from public, anon, authenticated;

create trigger trg_reservation_installments_protect_immutables
  before update or delete on public.reservation_installments
  for each row
  execute function internal.protect_reservation_installment_immutables();

alter table public.reservation_installments enable row level security;
alter table public.reservation_installments force row level security;

revoke all on table public.reservation_installments from public, anon, authenticated;
grant select on table public.reservation_installments to authenticated;

create policy reservation_installments_select_active_member
  on public.reservation_installments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = reservation_installments.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Tabela aditiva append-only: public.reservation_payments (sinais e complementos)
-- ---------------------------------------------------------------------------
create table public.reservation_payments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  reservation_id uuid not null,
  installment_id uuid null,
  payment_kind text not null
    check (payment_kind in ('deposit', 'complement')),
  effective_date date not null
    check (effective_date >= date '1970-01-01'),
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

  constraint reservation_payments_company_id_id_key unique (company_id, id),
  constraint reservation_payments_reservation_fkey
    foreign key (company_id, reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  constraint reservation_payments_installment_fkey
    foreign key (company_id, installment_id)
    references public.reservation_installments(company_id, id)
    on delete restrict,
  constraint reservation_payments_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint reservation_payments_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_reservation_payments_company_res_date
  on public.reservation_payments (company_id, reservation_id, effective_date desc, recorded_at desc);

create trigger trg_reservation_payments_append_only
  before update or delete on public.reservation_payments
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.reservation_payments enable row level security;
alter table public.reservation_payments force row level security;

revoke all on table public.reservation_payments from public, anon, authenticated;
grant select on table public.reservation_payments to authenticated;

create policy reservation_payments_select_active_member
  on public.reservation_payments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = reservation_payments.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Tabela aditiva append-only: public.reservation_refunds (devoluções vinculadas)
-- ---------------------------------------------------------------------------
create table public.reservation_refunds (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  reservation_id uuid not null,
  payment_id uuid not null,
  effective_date date not null
    check (effective_date >= date '1970-01-01'),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  amount_cents bigint not null
    check (amount_cents > 0 and amount_cents <= 9007199254740991),
  payment_method text null
    check (
      payment_method is null
      or payment_method in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    ),
  reason text null
    check (
      reason is null
      or pg_catalog.char_length(pg_catalog.btrim(reason)) between 1 and 500
    ),
  notes text null,
  actor_user_id uuid null,
  actor_source text not null default 'user'
    check (actor_source in ('user', 'system', 'migration')),
  command_execution_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),

  constraint reservation_refunds_company_id_id_key unique (company_id, id),
  constraint reservation_refunds_reservation_fkey
    foreign key (company_id, reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  constraint reservation_refunds_payment_fkey
    foreign key (company_id, payment_id)
    references public.reservation_payments(company_id, id)
    on delete restrict,
  constraint reservation_refunds_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint reservation_refunds_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_reservation_refunds_company_res_date
  on public.reservation_refunds (company_id, reservation_id, effective_date desc, recorded_at desc);

create index idx_reservation_refunds_company_payment
  on public.reservation_refunds (company_id, payment_id);

create trigger trg_reservation_refunds_append_only
  before update or delete on public.reservation_refunds
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.reservation_refunds enable row level security;
alter table public.reservation_refunds force row level security;

revoke all on table public.reservation_refunds from public, anon, authenticated;
grant select on table public.reservation_refunds to authenticated;

create policy reservation_refunds_select_active_member
  on public.reservation_refunds
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = reservation_refunds.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Evolução aditiva da trilha central public.cash_entries
--    Vínculos tipados e exclusivos: liquidação FIN-01 OU recebimento NEG-01 OU devolução NEG-01.
-- ---------------------------------------------------------------------------
alter table public.cash_entries
  alter column settlement_id drop not null,
  alter column obligation_id drop not null,
  add column if not exists origin_reservation_id uuid null,
  add column if not exists reservation_payment_id uuid null,
  add column if not exists reservation_refund_id uuid null;

alter table public.cash_entries
  drop constraint if exists cash_entries_entry_origin_check;

alter table public.cash_entries
  add constraint cash_entries_entry_origin_check check (
    entry_origin in (
      'acquisition_supplier',
      'acquisition_freight',
      'direct_item_cost',
      'general_expense',
      'reservation_receipt',
      'reservation_refund'
    )
  ),
  add constraint cash_entries_reservation_fkey
    foreign key (company_id, origin_reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  add constraint cash_entries_reservation_payment_fkey
    foreign key (company_id, reservation_payment_id)
    references public.reservation_payments(company_id, id)
    on delete restrict,
  add constraint cash_entries_reservation_refund_fkey
    foreign key (company_id, reservation_refund_id)
    references public.reservation_refunds(company_id, id)
    on delete restrict,
  add constraint cash_entries_exclusive_source_link_check check (
    (
      entry_origin in ('acquisition_supplier', 'acquisition_freight', 'direct_item_cost', 'general_expense')
      and entry_direction = 'outflow'
      and settlement_id is not null
      and obligation_id is not null
      and origin_reservation_id is null
      and reservation_payment_id is null
      and reservation_refund_id is null
    )
    or (
      entry_origin = 'reservation_receipt'
      and entry_direction = 'inflow'
      and origin_reservation_id is not null
      and reservation_payment_id is not null
      and reservation_refund_id is null
      and settlement_id is null
      and obligation_id is null
      and origin_acquisition_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
    )
    or (
      entry_origin = 'reservation_refund'
      and entry_direction = 'outflow'
      and origin_reservation_id is not null
      and reservation_refund_id is not null
      and reservation_payment_id is null
      and settlement_id is null
      and obligation_id is null
      and origin_acquisition_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
    )
  );

create unique index idx_cash_entries_unique_reservation_payment
  on public.cash_entries (company_id, reservation_payment_id)
  where reservation_payment_id is not null;

create unique index idx_cash_entries_unique_reservation_refund
  on public.cash_entries (company_id, reservation_refund_id)
  where reservation_refund_id is not null;

create index idx_cash_entries_company_reservation
  on public.cash_entries (company_id, origin_reservation_id)
  where origin_reservation_id is not null;

-- ---------------------------------------------------------------------------
-- 8. RPC 1 (escrita atômica): public.create_reservation
-- ---------------------------------------------------------------------------
create or replace function public.create_reservation(
  p_company_id uuid,
  p_idempotency_key text,
  p_items jsonb,
  p_agreed_amount_cents bigint,
  p_expires_on date,
  p_customer_name text default null,
  p_customer_contact text default null,
  p_notes text default null,
  p_installments jsonb default null,
  p_initial_payment jsonb default null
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
  v_idempotency_key text;
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_customer_name text;
  v_customer_contact text;
  v_notes text;
  v_item_count integer;
  v_idx integer;
  v_entry jsonb;
  v_item_id_text text;
  v_item_id uuid;
  v_expected_version bigint;
  v_item_ids uuid[] := array[]::uuid[];
  v_expected_versions integer[] := array[]::integer[];
  v_distinct_item_count integer;
  v_normalized_items jsonb := '[]'::jsonb;
  v_installment_count integer := 0;
  v_inst_due date;
  v_inst_amount bigint;
  v_inst_label text;
  v_inst_notes text;
  v_inst_sum numeric := 0;
  v_normalized_installments jsonb := '[]'::jsonb;
  v_has_initial_payment boolean := false;
  v_init_amount bigint := null;
  v_init_date date := null;
  v_init_method text := null;
  v_init_seq integer := null;
  v_init_notes text := null;
  v_normalized_init_payment jsonb := null;
  v_request_payload jsonb;
  v_begin record;
  v_locked_count integer;
  v_unavailable_ids uuid[] := array[]::uuid[];
  v_version_conflict_ids uuid[] := array[]::uuid[];
  v_item_row record;
  v_reservation_id uuid;
  v_installment_ids uuid[] := array[]::uuid[];
  v_inst_id uuid;
  v_init_installment_id uuid := null;
  v_init_payment_id uuid := null;
  v_init_cash_entry_id uuid := null;
  v_cash_desc text;
  v_response jsonb;
  v_res_recorded_at timestamptz;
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
    raise exception 'active company membership required to create reservation'
      using errcode = '42501';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  if p_agreed_amount_cents is null or p_agreed_amount_cents < 1 or p_agreed_amount_cents > c_max_safe_cents then
    raise exception 'agreed_amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  if p_expires_on is null or p_expires_on < date '1970-01-01' then
    raise exception 'expires_on must be a valid ISO date'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_expires_on < v_today then
    raise exception 'expires_on (%) cannot precede company business_date (%)', p_expires_on, v_today
      using errcode = '22023';
  end if;

  v_customer_name := nullif(pg_catalog.btrim(coalesce(p_customer_name, '')), '');
  if v_customer_name is not null and pg_catalog.char_length(v_customer_name) > 160 then
    raise exception 'customer_name cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_customer_contact := nullif(pg_catalog.btrim(coalesce(p_customer_contact, '')), '');
  if v_customer_contact is not null and pg_catalog.char_length(v_customer_contact) > 160 then
    raise exception 'customer_contact cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 1000 then
    raise exception 'notes cannot exceed 1000 characters'
      using errcode = '22023';
  end if;

  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be a non-empty JSON array'
      using errcode = '22023';
  end if;

  v_item_count := pg_catalog.jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 100 then
    raise exception 'items must contain between 1 and 100 units'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_item_count loop
    v_entry := p_items -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      raise exception 'item entry at position % must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_item_id_text := pg_catalog.btrim(coalesce(v_entry ->> 'item_id', ''));
    if v_item_id_text = '' then
      raise exception 'item entry % requires item_id', v_idx
        using errcode = '22023';
    end if;

    begin
      v_item_id := v_item_id_text::uuid;
    exception when invalid_text_representation then
      raise exception 'item entry % has invalid uuid item_id', v_idx
        using errcode = '22023';
    end;

    v_expected_version := internal.parse_jsonb_safe_bigint(
      v_entry -> 'expected_version',
      'item entry ' || v_idx || ' expected_version',
      1,
      2147483647
    );

    v_item_ids := pg_catalog.array_append(v_item_ids, v_item_id);
    v_expected_versions := pg_catalog.array_append(v_expected_versions, v_expected_version::integer);
    v_normalized_items := v_normalized_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_id,
        'expected_version', v_expected_version::integer
      )
    );
  end loop;

  select pg_catalog.count(distinct u.item_id)::integer
  into v_distinct_item_count
  from pg_catalog.unnest(v_item_ids) as u(item_id);

  if v_distinct_item_count <> v_item_count then
    raise exception 'items contains duplicate item_id entries'
      using errcode = '22023';
  end if;

  -- Validação opcional das parcelas previstas (nunca geram caixa)
  if p_installments is not null and pg_catalog.jsonb_typeof(p_installments) <> 'null' then
    if pg_catalog.jsonb_typeof(p_installments) <> 'array' then
      raise exception 'installments must be a JSON array'
        using errcode = '22023';
    end if;
    v_installment_count := pg_catalog.jsonb_array_length(p_installments);
    if v_installment_count > 60 then
      raise exception 'installments cannot exceed 60 entries'
        using errcode = '22023';
    end if;

    for v_idx in 1..v_installment_count loop
      v_entry := p_installments -> (v_idx - 1);
      if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
        raise exception 'installment entry % must be a JSON object', v_idx
          using errcode = '22023';
      end if;

      begin
        v_inst_due := pg_catalog.btrim(coalesce(v_entry ->> 'due_date', ''))::date;
      exception when others then
        raise exception 'installment entry % requires a valid ISO due_date', v_idx
          using errcode = '22023';
      end;

      if v_inst_due < date '1970-01-01' then
        raise exception 'installment entry % due_date is out of range', v_idx
          using errcode = '22023';
      end if;

      v_inst_amount := internal.parse_jsonb_safe_bigint(
        v_entry -> 'expected_amount_cents',
        'installment ' || v_idx || ' expected_amount_cents',
        1,
        c_max_safe_cents
      );
      v_inst_sum := v_inst_sum + v_inst_amount::numeric;

      v_inst_label := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'label', '')), '');
      if v_inst_label is not null and pg_catalog.char_length(v_inst_label) > 120 then
        raise exception 'installment % label cannot exceed 120 characters', v_idx
          using errcode = '22023';
      end if;

      v_inst_notes := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'notes', '')), '');
      if v_inst_notes is not null and pg_catalog.char_length(v_inst_notes) > 500 then
        raise exception 'installment % notes cannot exceed 500 characters', v_idx
          using errcode = '22023';
      end if;

      v_normalized_installments := v_normalized_installments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'sequence_number', v_idx,
          'due_date', v_inst_due,
          'expected_amount_cents', v_inst_amount,
          'label', v_inst_label,
          'notes', v_inst_notes
        )
      );
    end loop;

    if v_inst_sum > p_agreed_amount_cents::numeric then
      raise exception 'sum of scheduled installments (%) cannot exceed agreed_amount_cents (%)',
        v_inst_sum, p_agreed_amount_cents
        using errcode = '22023';
    end if;
  end if;

  -- Validação opcional do sinal inicial confirmado no caixa
  if p_initial_payment is not null and pg_catalog.jsonb_typeof(p_initial_payment) <> 'null' then
    if pg_catalog.jsonb_typeof(p_initial_payment) <> 'object' then
      raise exception 'initial_payment must be a JSON object'
        using errcode = '22023';
    end if;
    v_has_initial_payment := true;

    v_init_amount := internal.parse_jsonb_safe_bigint(
      p_initial_payment -> 'amount_cents',
      'initial_payment.amount_cents',
      1,
      c_max_safe_cents
    );
    if v_init_amount > p_agreed_amount_cents then
      raise exception 'initial_payment amount_cents cannot exceed agreed_amount_cents'
        using errcode = '22023';
    end if;

    begin
      v_init_date := pg_catalog.btrim(coalesce(p_initial_payment ->> 'effective_date', ''))::date;
    exception when others then
      raise exception 'initial_payment requires a valid ISO effective_date'
        using errcode = '22023';
    end;

    if v_init_date < date '1970-01-01' or v_init_date > v_today then
      raise exception 'initial_payment effective_date (%) cannot exceed company business_date (%)',
        v_init_date, v_today
        using errcode = '22023';
    end if;

    v_init_method := nullif(pg_catalog.btrim(coalesce(p_initial_payment ->> 'payment_method', '')), '');
    if v_init_method is not null and v_init_method not in (
      'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
    ) then
      raise exception 'invalid initial_payment payment_method: %', v_init_method
        using errcode = '22023';
    end if;

    if (p_initial_payment ? 'installment_sequence')
      and pg_catalog.jsonb_typeof(p_initial_payment -> 'installment_sequence') <> 'null'
    then
      v_init_seq := internal.parse_jsonb_safe_bigint(
        p_initial_payment -> 'installment_sequence',
        'initial_payment.installment_sequence',
        1,
        60
      )::integer;
      if v_init_seq > v_installment_count then
        raise exception 'initial_payment installment_sequence (%) does not exist in installments', v_init_seq
          using errcode = '22023';
      end if;
      if v_init_amount > ((v_normalized_installments -> (v_init_seq - 1)) ->> 'expected_amount_cents')::bigint then
        raise exception 'initial_payment amount_cents exceeds selected installment expected_amount_cents'
          using errcode = '22023';
      end if;
    end if;

    v_init_notes := nullif(pg_catalog.btrim(coalesce(p_initial_payment ->> 'notes', '')), '');
    if v_init_notes is not null and pg_catalog.char_length(v_init_notes) > 500 then
      raise exception 'initial_payment notes cannot exceed 500 characters'
        using errcode = '22023';
    end if;

    v_normalized_init_payment := pg_catalog.jsonb_build_object(
      'amount_cents', v_init_amount,
      'effective_date', v_init_date,
      'payment_method', v_init_method,
      'installment_sequence', v_init_seq,
      'notes', v_init_notes
    );
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'items', v_normalized_items,
    'agreed_amount_cents', p_agreed_amount_cents,
    'expires_on', p_expires_on,
    'customer_name', v_customer_name,
    'customer_contact', v_customer_contact,
    'notes', v_notes,
    'installments', v_normalized_installments,
    'initial_payment', v_normalized_init_payment
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'create_reservation',
    v_idempotency_key,
    v_request_payload,
    v_actor_user_id,
    'user'
  ) b;

  if v_begin.status = 'replayed' then
    return query
      select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  -- Trava determinística em ordem crescente de ID para evitar deadlocks entre reservas simultâneas
  perform i.id
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = any(v_item_ids)
  order by i.id asc
  for update;

  select pg_catalog.count(*)::integer
  into v_locked_count
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = any(v_item_ids);

  if v_locked_count <> v_item_count then
    raise exception 'one or more inventory items were not found in company %', p_company_id
      using errcode = '23503';
  end if;

  -- Verifica disponibilidade e controle otimista de versão de CADA unidade (falha em 1 bloqueia todas)
  for v_item_row in
    select
      i.id,
      i.sku,
      i.operational_status,
      i.version,
      v_expected_versions[inp.ord] as expected_version,
      exists (
        select 1
        from public.reservation_items ri
        where ri.company_id = i.company_id
          and ri.item_id = i.id
          and ri.released_at is null
      ) as has_active_reservation
    from public.inventory_items i
    join pg_catalog.unnest(v_item_ids) with ordinality as inp(item_id, ord)
      on inp.item_id = i.id
    where i.company_id = p_company_id
    order by i.id asc
  loop
    if v_item_row.operational_status <> 'available' or v_item_row.has_active_reservation then
      v_unavailable_ids := pg_catalog.array_append(v_unavailable_ids, v_item_row.id);
    elsif v_item_row.version <> v_item_row.expected_version then
      v_version_conflict_ids := pg_catalog.array_append(v_version_conflict_ids, v_item_row.id);
    end if;
  end loop;

  if pg_catalog.array_length(v_unavailable_ids, 1) is not null then
    raise exception 'item_unavailable: one or more selected units are no longer available for reservation'
      using errcode = 'P0422',
            detail = 'item_ids=' || pg_catalog.array_to_string(v_unavailable_ids, ',');
  end if;

  if pg_catalog.array_length(v_version_conflict_ids, 1) is not null then
    raise exception 'version_conflict: one or more units changed before confirmation'
      using errcode = 'P0411',
            detail = 'item_ids=' || pg_catalog.array_to_string(v_version_conflict_ids, ',');
  end if;

  -- Cria a reserva
  insert into public.reservations (
    company_id,
    status,
    customer_name,
    customer_contact,
    currency_code,
    agreed_amount_cents,
    expires_on,
    total_received_cents,
    total_refunded_cents,
    retained_amount_cents,
    notes,
    source_system,
    recorded_by_source,
    created_by,
    command_execution_id,
    recorded_at,
    updated_at
  )
  values (
    p_company_id,
    'open',
    v_customer_name,
    v_customer_contact,
    'BRL',
    p_agreed_amount_cents,
    p_expires_on,
    case when v_has_initial_payment then v_init_amount::numeric else 0::numeric end,
    0::numeric,
    0,
    v_notes,
    'app',
    'user',
    v_actor_user_id,
    v_begin.execution_id,
    v_now,
    v_now
  )
  returning id, recorded_at into v_reservation_id, v_res_recorded_at;

  -- Vincula unidades, atualiza status físico para 'reserved' (+version) e registra evento 'reserved' preservando custo/origem
  for v_item_row in
    select i.id, i.sku, i.origin_acquisition_id
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.id = any(v_item_ids)
    order by i.id asc
  loop
    insert into public.reservation_items (
      company_id,
      reservation_id,
      item_id,
      reserved_at
    )
    values (
      p_company_id,
      v_reservation_id,
      v_item_row.id,
      v_now
    );

    update public.inventory_items
    set operational_status = 'reserved',
        version = version + 1,
        updated_at = v_now
    where company_id = p_company_id
      and id = v_item_row.id;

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
      v_item_row.origin_acquisition_id,
      'reserved',
      'available',
      'reserved',
      v_today,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      pg_catalog.left(
        'Reservada' || coalesce(' para ' || v_customer_name, '') || ' · validade ' || p_expires_on::text,
        240
      ),
      pg_catalog.jsonb_build_object(
        'reservation_id', v_reservation_id,
        'agreed_amount_cents', p_agreed_amount_cents,
        'expires_on', p_expires_on,
        'customer_name', v_customer_name
      )
    );
  end loop;

  -- Registra parcelas previstas opcionais (sem gerar caixa)
  if v_installment_count > 0 then
    for v_idx in 1..v_installment_count loop
      v_entry := v_normalized_installments -> (v_idx - 1);
      insert into public.reservation_installments (
        company_id,
        reservation_id,
        sequence_number,
        label,
        due_date,
        expected_amount_cents,
        received_amount_cents,
        notes,
        recorded_at,
        updated_at
      )
      values (
        p_company_id,
        v_reservation_id,
        v_idx,
        nullif(v_entry ->> 'label', ''),
        (v_entry ->> 'due_date')::date,
        (v_entry ->> 'expected_amount_cents')::bigint,
        case when v_has_initial_payment and v_init_seq = v_idx then v_init_amount else 0 end,
        nullif(v_entry ->> 'notes', ''),
        v_now,
        v_now
      )
      returning id into v_inst_id;

      v_installment_ids := pg_catalog.array_append(v_installment_ids, v_inst_id);
      if v_has_initial_payment and v_init_seq = v_idx then
        v_init_installment_id := v_inst_id;
      end if;
    end loop;
  end if;

  -- Registra sinal inicial efetivo e movimento único de entrada em cash_entries
  if v_has_initial_payment then
    insert into public.reservation_payments (
      company_id,
      reservation_id,
      installment_id,
      payment_kind,
      effective_date,
      currency_code,
      amount_cents,
      payment_method,
      notes,
      actor_user_id,
      actor_source,
      command_execution_id,
      recorded_at
    )
    values (
      p_company_id,
      v_reservation_id,
      v_init_installment_id,
      'deposit',
      v_init_date,
      'BRL',
      v_init_amount,
      v_init_method,
      v_init_notes,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_init_payment_id;

    v_cash_desc := pg_catalog.left(
      'Sinal de reserva' || coalesce(' · ' || v_customer_name, ''),
      240
    );

    insert into public.cash_entries (
      company_id,
      entry_direction,
      entry_origin,
      origin_reservation_id,
      reservation_payment_id,
      effective_date,
      currency_code,
      amount_cents,
      description,
      payment_method,
      reconciliation_status,
      actor_user_id,
      actor_source,
      command_execution_id,
      recorded_at
    )
    values (
      p_company_id,
      'inflow',
      'reservation_receipt',
      v_reservation_id,
      v_init_payment_id,
      v_init_date,
      'BRL',
      v_init_amount,
      v_cash_desc,
      v_init_method,
      'unreconciled',
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_init_cash_entry_id;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'reservation_id', v_reservation_id,
    'status', 'open',
    'version', 1,
    'agreed_amount_cents', p_agreed_amount_cents,
    'expires_on', p_expires_on,
    'item_count', v_item_count,
    'item_ids', (select pg_catalog.jsonb_agg(u.item_id order by u.ord) from pg_catalog.unnest(v_item_ids) with ordinality as u(item_id, ord)),
    'initial_payment_id', v_init_payment_id,
    'initial_cash_entry_id', v_init_cash_entry_id,
    'initial_payment_cents', v_init_amount,
    'initial_payment_date', v_init_date,
    'recorded_at', v_res_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'create_reservation',
    v_idempotency_key,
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

revoke all on function public.create_reservation(uuid, text, jsonb, bigint, date, text, text, text, jsonb, jsonb)
  from public, anon, authenticated;

grant execute on function public.create_reservation(uuid, text, jsonb, bigint, date, text, text, text, jsonb, jsonb)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 9. RPC 2 (escrita atômica): public.record_reservation_payment
-- ---------------------------------------------------------------------------
create or replace function public.record_reservation_payment(
  p_company_id uuid,
  p_idempotency_key text,
  p_reservation_id uuid,
  p_expected_version integer,
  p_amount_cents bigint,
  p_effective_date date,
  p_payment_kind text default null,
  p_payment_method text default null,
  p_installment_id uuid default null,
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
  v_idempotency_key text;
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_payment_kind text;
  v_payment_method text;
  v_notes text;
  v_request_payload jsonb;
  v_begin record;
  v_res record;
  v_inst record;
  v_new_total_received numeric;
  v_new_net_cents bigint;
  v_remaining_agreed_cents bigint;
  v_new_version integer;
  v_payment_id uuid;
  v_cash_entry_id uuid;
  v_cash_desc text;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_reservation_id is null then
    raise exception 'company_id and reservation_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to record reservation payment'
      using errcode = '42501';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be >= 1'
      using errcode = '22023';
  end if;

  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > c_max_safe_cents then
    raise exception 'amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_effective_date is null or p_effective_date < date '1970-01-01' or p_effective_date > v_today then
    raise exception 'effective_date (%) cannot exceed company business_date (%)', p_effective_date, v_today
      using errcode = '22023';
  end if;

  v_payment_kind := nullif(pg_catalog.btrim(coalesce(p_payment_kind, '')), '');
  if v_payment_kind is not null and v_payment_kind not in ('deposit', 'complement') then
    raise exception 'invalid payment_kind: %', v_payment_kind
      using errcode = '22023';
  end if;

  v_payment_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_payment_method is not null and v_payment_method not in (
    'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
  ) then
    raise exception 'invalid payment_method: %', v_payment_method
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 500 then
    raise exception 'notes cannot exceed 500 characters'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'reservation_id', p_reservation_id,
    'expected_version', p_expected_version,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_kind', v_payment_kind,
    'payment_method', v_payment_method,
    'installment_id', p_installment_id,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_reservation_payment',
    v_idempotency_key,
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
    r.id,
    r.status,
    r.version,
    r.customer_name,
    r.agreed_amount_cents,
    r.expires_on,
    r.total_received_cents,
    r.total_refunded_cents
  into v_res
  from public.reservations r
  where r.company_id = p_company_id
    and r.id = p_reservation_id
  for update;

  if not found then
    raise exception 'reservation % not found in company %', p_reservation_id, p_company_id
      using errcode = '23503';
  end if;

  if v_res.version <> p_expected_version then
    raise exception 'version_conflict: reservation version mismatch'
      using errcode = 'P0411',
            detail = 'current_version=' || v_res.version::text;
  end if;

  if v_res.status <> 'open' then
    raise exception 'cannot record payment on a closed reservation (status=%)', v_res.status
      using errcode = '22023';
  end if;

  if v_today > v_res.expires_on then
    raise exception 'cannot record new payment on an expired reservation (expires_on=%, today=%)',
      v_res.expires_on, v_today
      using errcode = '22023';
  end if;

  v_new_total_received := v_res.total_received_cents + p_amount_cents::numeric;
  if (v_new_total_received - v_res.total_refunded_cents) > v_res.agreed_amount_cents::numeric then
    raise exception 'net received amount cannot exceed reservation agreed_amount_cents (%)' ,
      v_res.agreed_amount_cents
      using errcode = '22023';
  end if;

  v_new_net_cents := (v_new_total_received - v_res.total_refunded_cents)::bigint;
  v_remaining_agreed_cents := v_res.agreed_amount_cents - v_new_net_cents;

  if v_payment_kind is null then
    v_payment_kind := case when v_res.total_received_cents = 0 then 'deposit' else 'complement' end;
  end if;

  if p_installment_id is not null then
    select i.id, i.expected_amount_cents, i.received_amount_cents
    into v_inst
    from public.reservation_installments i
    where i.company_id = p_company_id
      and i.reservation_id = p_reservation_id
      and i.id = p_installment_id
    for update;

    if not found then
      raise exception 'installment % not found on reservation %', p_installment_id, p_reservation_id
        using errcode = '23503';
    end if;

    if (v_inst.received_amount_cents::numeric + p_amount_cents::numeric) > v_inst.expected_amount_cents::numeric then
      raise exception 'payment amount exceeds remaining expected balance of selected installment'
        using errcode = '22023';
    end if;

    update public.reservation_installments
    set received_amount_cents = received_amount_cents + p_amount_cents,
        updated_at = v_now
    where company_id = p_company_id
      and id = p_installment_id;
  end if;

  v_new_version := v_res.version + 1;

  update public.reservations
  set total_received_cents = v_new_total_received,
      version = v_new_version,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_reservation_id;

  insert into public.reservation_payments (
    company_id,
    reservation_id,
    installment_id,
    payment_kind,
    effective_date,
    currency_code,
    amount_cents,
    payment_method,
    notes,
    actor_user_id,
    actor_source,
    command_execution_id,
    recorded_at
  )
  values (
    p_company_id,
    p_reservation_id,
    p_installment_id,
    v_payment_kind,
    p_effective_date,
    'BRL',
    p_amount_cents,
    v_payment_method,
    v_notes,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_payment_id;

  v_cash_desc := pg_catalog.left(
    (case when v_payment_kind = 'deposit' then 'Sinal de reserva' else 'Complemento de reserva' end)
    || coalesce(' · ' || v_res.customer_name, ''),
    240
  );

  insert into public.cash_entries (
    company_id,
    entry_direction,
    entry_origin,
    origin_reservation_id,
    reservation_payment_id,
    effective_date,
    currency_code,
    amount_cents,
    description,
    payment_method,
    reconciliation_status,
    actor_user_id,
    actor_source,
    command_execution_id,
    recorded_at
  )
  values (
    p_company_id,
    'inflow',
    'reservation_receipt',
    p_reservation_id,
    v_payment_id,
    p_effective_date,
    'BRL',
    p_amount_cents,
    v_cash_desc,
    v_payment_method,
    'unreconciled',
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_cash_entry_id;

  v_response := pg_catalog.jsonb_build_object(
    'payment_id', v_payment_id,
    'cash_entry_id', v_cash_entry_id,
    'reservation_id', p_reservation_id,
    'installment_id', p_installment_id,
    'payment_kind', v_payment_kind,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_method', v_payment_method,
    'total_received_cents', v_new_total_received::text,
    'total_refunded_cents', v_res.total_refunded_cents::text,
    'net_received_cents', v_new_net_cents,
    'remaining_agreed_cents', v_remaining_agreed_cents,
    'previous_version', v_res.version,
    'version', v_new_version,
    'recorded_at', v_now
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_reservation_payment',
    v_idempotency_key,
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

revoke all on function public.record_reservation_payment(uuid, text, uuid, integer, bigint, date, text, text, uuid, text)
  from public, anon, authenticated;

grant execute on function public.record_reservation_payment(uuid, text, uuid, integer, bigint, date, text, text, uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 10. RPC 3 (escrita atômica): public.record_reservation_refund
-- ---------------------------------------------------------------------------
create or replace function public.record_reservation_refund(
  p_company_id uuid,
  p_idempotency_key text,
  p_reservation_id uuid,
  p_expected_version integer,
  p_payment_id uuid,
  p_amount_cents bigint,
  p_effective_date date,
  p_payment_method text default null,
  p_reason text default null,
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
  v_idempotency_key text;
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_payment_method text;
  v_reason text;
  v_notes text;
  v_request_payload jsonb;
  v_begin record;
  v_res record;
  v_pay record;
  v_already_refunded bigint;
  v_payment_new_refunded bigint;
  v_payment_remaining bigint;
  v_new_total_refunded numeric;
  v_new_net_cents bigint;
  v_new_version integer;
  v_refund_id uuid;
  v_cash_entry_id uuid;
  v_cash_desc text;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_reservation_id is null or p_payment_id is null then
    raise exception 'company_id, reservation_id and payment_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to record reservation refund'
      using errcode = '42501';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be >= 1'
      using errcode = '22023';
  end if;

  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > c_max_safe_cents then
    raise exception 'amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_effective_date is null or p_effective_date < date '1970-01-01' or p_effective_date > v_today then
    raise exception 'effective_date (%) cannot exceed company business_date (%)', p_effective_date, v_today
      using errcode = '22023';
  end if;

  v_payment_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_payment_method is not null and v_payment_method not in (
    'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
  ) then
    raise exception 'invalid payment_method: %', v_payment_method
      using errcode = '22023';
  end if;

  v_reason := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'reason cannot exceed 500 characters'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 500 then
    raise exception 'notes cannot exceed 500 characters'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'reservation_id', p_reservation_id,
    'expected_version', p_expected_version,
    'payment_id', p_payment_id,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_method', v_payment_method,
    'reason', v_reason,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_reservation_refund',
    v_idempotency_key,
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
    r.id,
    r.status,
    r.version,
    r.customer_name,
    r.total_received_cents,
    r.total_refunded_cents
  into v_res
  from public.reservations r
  where r.company_id = p_company_id
    and r.id = p_reservation_id
  for update;

  if not found then
    raise exception 'reservation % not found in company %', p_reservation_id, p_company_id
      using errcode = '23503';
  end if;

  if v_res.version <> p_expected_version then
    raise exception 'version_conflict: reservation version mismatch'
      using errcode = 'P0411',
            detail = 'current_version=' || v_res.version::text;
  end if;

  if v_res.status <> 'open' then
    raise exception 'cannot record refund on a closed reservation (status=%)', v_res.status
      using errcode = '22023';
  end if;

  select
    p.id,
    p.installment_id,
    p.amount_cents,
    p.effective_date
  into v_pay
  from public.reservation_payments p
  where p.company_id = p_company_id
    and p.reservation_id = p_reservation_id
    and p.id = p_payment_id;

  if not found then
    raise exception 'payment % not found on reservation %', p_payment_id, p_reservation_id
      using errcode = '23503';
  end if;

  if p_effective_date < v_pay.effective_date then
    raise exception 'refund effective_date (%) cannot precede origin payment effective_date (%)',
      p_effective_date, v_pay.effective_date
      using errcode = '22023';
  end if;

  select coalesce(pg_catalog.sum(rf.amount_cents), 0)::bigint
  into v_already_refunded
  from public.reservation_refunds rf
  where rf.company_id = p_company_id
    and rf.payment_id = p_payment_id;

  if (v_already_refunded::numeric + p_amount_cents::numeric) > v_pay.amount_cents::numeric then
    raise exception 'refund amount (%) exceeds refundable remaining balance (%) for payment %',
      p_amount_cents, (v_pay.amount_cents - v_already_refunded), p_payment_id
      using errcode = '22023';
  end if;

  v_payment_new_refunded := v_already_refunded + p_amount_cents;
  v_payment_remaining := v_pay.amount_cents - v_payment_new_refunded;
  v_new_total_refunded := v_res.total_refunded_cents + p_amount_cents::numeric;
  v_new_net_cents := (v_res.total_received_cents - v_new_total_refunded)::bigint;
  v_new_version := v_res.version + 1;

  -- Se o recebimento devolvido estava vinculado a uma parcela prevista, ajusta o saldo recebido da parcela
  if v_pay.installment_id is not null then
    update public.reservation_installments
    set received_amount_cents = greatest(0, received_amount_cents - p_amount_cents),
        updated_at = v_now
    where company_id = p_company_id
      and id = v_pay.installment_id;
  end if;

  update public.reservations
  set total_refunded_cents = v_new_total_refunded,
      version = v_new_version,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_reservation_id;

  insert into public.reservation_refunds (
    company_id,
    reservation_id,
    payment_id,
    effective_date,
    currency_code,
    amount_cents,
    payment_method,
    reason,
    notes,
    actor_user_id,
    actor_source,
    command_execution_id,
    recorded_at
  )
  values (
    p_company_id,
    p_reservation_id,
    p_payment_id,
    p_effective_date,
    'BRL',
    p_amount_cents,
    v_payment_method,
    v_reason,
    v_notes,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_refund_id;

  v_cash_desc := pg_catalog.left(
    'Devolução de sinal' || coalesce(' · ' || v_res.customer_name, '') || coalesce(' · ' || v_reason, ''),
    240
  );

  insert into public.cash_entries (
    company_id,
    entry_direction,
    entry_origin,
    origin_reservation_id,
    reservation_refund_id,
    effective_date,
    currency_code,
    amount_cents,
    description,
    payment_method,
    reconciliation_status,
    actor_user_id,
    actor_source,
    command_execution_id,
    recorded_at
  )
  values (
    p_company_id,
    'outflow',
    'reservation_refund',
    p_reservation_id,
    v_refund_id,
    p_effective_date,
    'BRL',
    p_amount_cents,
    v_cash_desc,
    v_payment_method,
    'unreconciled',
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_cash_entry_id;

  v_response := pg_catalog.jsonb_build_object(
    'refund_id', v_refund_id,
    'cash_entry_id', v_cash_entry_id,
    'reservation_id', p_reservation_id,
    'payment_id', p_payment_id,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_method', v_payment_method,
    'payment_refunded_total_cents', v_payment_new_refunded,
    'payment_refundable_remaining_cents', v_payment_remaining,
    'reservation_total_refunded_cents', v_new_total_refunded::text,
    'reservation_net_received_cents', v_new_net_cents,
    'previous_version', v_res.version,
    'version', v_new_version,
    'recorded_at', v_now
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_reservation_refund',
    v_idempotency_key,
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

revoke all on function public.record_reservation_refund(uuid, text, uuid, integer, uuid, bigint, date, text, text, text)
  from public, anon, authenticated;

grant execute on function public.record_reservation_refund(uuid, text, uuid, integer, uuid, bigint, date, text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 11. RPC 4 (escrita atômica): public.close_reservation
--     Libera todas as unidades vinculadas e encerra a reserva sem gerar caixa nem lucro.
--     Bloqueia liberação enquanto houver sinal líquido pendente sem retenção exata confirmada.
-- ---------------------------------------------------------------------------
create or replace function public.close_reservation(
  p_company_id uuid,
  p_idempotency_key text,
  p_reservation_id uuid,
  p_expected_version integer,
  p_action text,
  p_reason text,
  p_retained_amount_cents bigint default null,
  p_retention_reason text default null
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
  v_idempotency_key text;
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_action text;
  v_reason text;
  v_retained bigint;
  v_retention_reason text;
  v_request_payload jsonb;
  v_begin record;
  v_res record;
  v_net_cents bigint;
  v_target_status text;
  v_new_version integer;
  v_item_row record;
  v_released_item_ids uuid[] := array[]::uuid[];
  v_handling_status text;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_reservation_id is null then
    raise exception 'company_id and reservation_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to close reservation'
      using errcode = '42501';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be >= 1'
      using errcode = '22023';
  end if;

  v_action := pg_catalog.btrim(coalesce(p_action, ''));
  if v_action not in ('cancel', 'expire') then
    raise exception 'action must be cancel or expire'
      using errcode = '22023';
  end if;

  v_reason := pg_catalog.btrim(coalesce(p_reason, ''));
  if pg_catalog.char_length(v_reason) not between 1 and 500 then
    raise exception 'reason must have between 1 and 500 non-blank characters'
      using errcode = '22023';
  end if;

  v_retained := coalesce(p_retained_amount_cents, 0);
  if v_retained < 0 or v_retained > c_max_safe_cents then
    raise exception 'retained_amount_cents must be between 0 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  v_retention_reason := nullif(pg_catalog.btrim(coalesce(p_retention_reason, '')), '');
  if v_retention_reason is not null and pg_catalog.char_length(v_retention_reason) > 500 then
    raise exception 'retention_reason cannot exceed 500 characters'
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  v_request_payload := pg_catalog.jsonb_build_object(
    'reservation_id', p_reservation_id,
    'expected_version', p_expected_version,
    'action', v_action,
    'reason', v_reason,
    'retained_amount_cents', v_retained,
    'retention_reason', v_retention_reason
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'close_reservation',
    v_idempotency_key,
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
    r.id,
    r.status,
    r.version,
    r.expires_on,
    r.total_received_cents,
    r.total_refunded_cents
  into v_res
  from public.reservations r
  where r.company_id = p_company_id
    and r.id = p_reservation_id
  for update;

  if not found then
    raise exception 'reservation % not found in company %', p_reservation_id, p_company_id
      using errcode = '23503';
  end if;

  if v_res.version <> p_expected_version then
    raise exception 'version_conflict: reservation version mismatch'
      using errcode = 'P0411',
            detail = 'current_version=' || v_res.version::text;
  end if;

  if v_res.status <> 'open' then
    raise exception 'reservation % is already closed (status=%)', p_reservation_id, v_res.status
      using errcode = '22023';
  end if;

  -- Validade inclusiva no fuso da empresa:
  -- até o dia de expires_on (inclusive), o encerramento usa 'cancel';
  -- passado o dia de expires_on (expired_pending), o encerramento usa 'expire'.
  if v_action = 'expire' and v_today <= v_res.expires_on then
    raise exception 'reservation % is still within validity (expires_on=%, today=%)',
      p_reservation_id, v_res.expires_on, v_today
      using errcode = '22023';
  end if;

  if v_action = 'cancel' and v_today > v_res.expires_on then
    raise exception 'reservation % has expired on company business_date (expires_on=%, today=%); use expire action',
      p_reservation_id, v_res.expires_on, v_today
      using errcode = '22023';
  end if;

  v_net_cents := (v_res.total_received_cents - v_res.total_refunded_cents)::bigint;

  if v_net_cents = 0 then
    if v_retained <> 0 or v_retention_reason is not null then
      raise exception 'cannot confirm retention when unsettled deposit balance is zero'
        using errcode = '22023';
    end if;
  else
    if v_retained <> v_net_cents then
      raise exception 'unsettled deposit balance (%) must be refunded or confirmed in full as retained_amount_cents',
        v_net_cents
        using errcode = '22023';
    end if;
    if v_retention_reason is null then
      raise exception 'retention_reason is required when confirming retained deposit balance'
        using errcode = '22023';
    end if;
  end if;

  v_target_status := case when v_action = 'expire' then 'expired' else 'cancelled' end;
  v_new_version := v_res.version + 1;
  v_handling_status := internal.compute_reservation_deposit_handling(
    v_res.total_received_cents,
    v_res.total_refunded_cents,
    v_retained
  );

  -- Trava e libera todas as unidades ativas vinculadas em ordem determinística
  for v_item_row in
    select
      ri.id as reservation_item_id,
      i.id as item_id,
      i.origin_acquisition_id,
      i.operational_status
    from public.reservation_items ri
    join public.inventory_items i
      on i.company_id = ri.company_id and i.id = ri.item_id
    where ri.company_id = p_company_id
      and ri.reservation_id = p_reservation_id
      and ri.released_at is null
    order by i.id asc
    for update of i, ri
  loop
    if v_item_row.operational_status <> 'reserved' then
      raise exception 'item % linked to reservation % is not in reserved status (status=%)',
        v_item_row.item_id, p_reservation_id, v_item_row.operational_status
        using errcode = '22023';
    end if;

    update public.reservation_items
    set released_at = v_now
    where company_id = p_company_id
      and id = v_item_row.reservation_item_id;

    update public.inventory_items
    set operational_status = 'available',
        version = version + 1,
        updated_at = v_now
    where company_id = p_company_id
      and id = v_item_row.item_id;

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
      v_item_row.item_id,
      v_item_row.origin_acquisition_id,
      'reservation_cancelled',
      'reserved',
      'available',
      v_today,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      pg_catalog.left(
        (case when v_action = 'expire' then 'Reserva vencida encerrada: ' else 'Reserva cancelada: ' end) || v_reason,
        240
      ),
      pg_catalog.jsonb_build_object(
        'reservation_id', p_reservation_id,
        'close_action', v_action,
        'reason', v_reason,
        'retained_amount_cents', v_retained,
        'retention_reason', v_retention_reason
      )
    );

    v_released_item_ids := pg_catalog.array_append(v_released_item_ids, v_item_row.item_id);
  end loop;

  update public.reservations
  set status = v_target_status,
      closed_at = v_now,
      closed_action = v_action,
      closed_reason = v_reason,
      closed_by = v_actor_user_id,
      retained_amount_cents = v_retained,
      retention_confirmed_at = case when v_retained > 0 then v_now else null end,
      retention_confirmed_by = case when v_retained > 0 then v_actor_user_id else null end,
      retention_reason = case when v_retained > 0 then v_retention_reason else null end,
      version = v_new_version,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_reservation_id;

  v_response := pg_catalog.jsonb_build_object(
    'reservation_id', p_reservation_id,
    'action', v_action,
    'status', v_target_status,
    'released_item_ids', coalesce((select pg_catalog.jsonb_agg(u.item_id order by u.ord) from pg_catalog.unnest(v_released_item_ids) with ordinality as u(item_id, ord)), '[]'::jsonb),
    'released_item_count', coalesce(pg_catalog.array_length(v_released_item_ids, 1), 0),
    'total_received_cents', v_res.total_received_cents::text,
    'total_refunded_cents', v_res.total_refunded_cents::text,
    'retained_amount_cents', v_retained,
    'deposit_handling_status', v_handling_status,
    'retention_reason', case when v_retained > 0 then v_retention_reason else null end,
    'reason', v_reason,
    'previous_version', v_res.version,
    'version', v_new_version,
    'closed_at', v_now
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'close_reservation',
    v_idempotency_key,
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

revoke all on function public.close_reservation(uuid, text, uuid, integer, text, text, bigint, text)
  from public, anon, authenticated;

grant execute on function public.close_reservation(uuid, text, uuid, integer, text, text, bigint, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 12. RPC 5 (leitura SECURITY INVOKER): public.query_company_reservations
-- ---------------------------------------------------------------------------
create or replace function public.query_company_reservations(
  p_company_id uuid,
  p_status text default null,
  p_search text default null,
  p_limit integer default 25,
  p_offset integer default 0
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
  v_status text;
  v_limit integer;
  v_offset integer;
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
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
    raise exception 'active company membership required for reservations query'
      using errcode = '42501';
  end if;

  v_status := nullif(pg_catalog.btrim(coalesce(p_status, '')), '');
  if v_status = 'all' then
    v_status := null;
  end if;
  if v_status is not null and v_status not in ('open', 'expired_pending', 'cancelled', 'expired') then
    raise exception 'invalid reservation status filter: %', v_status
      using errcode = '22023';
  end if;

  v_limit := coalesce(p_limit, 25);
  v_offset := coalesce(p_offset, 0);
  if v_limit < 1 or v_limit > 100 then
    raise exception 'p_limit must be between 1 and 100'
      using errcode = '22023';
  end if;
  if v_offset < 0 or v_offset > 100000000 then
    raise exception 'p_offset must be between 0 and 100000000'
      using errcode = '22023';
  end if;

  v_search := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 120 then
      raise exception 'search cannot exceed 120 characters'
        using errcode = '22023';
    end if;
    v_terms := pg_catalog.regexp_split_to_array(v_search, '\s+');
    if pg_catalog.array_length(v_terms, 1) > 8 then
      raise exception 'search cannot contain more than 8 terms'
        using errcode = '22023';
    end if;
    foreach v_term in array v_terms loop
      v_patterns := pg_catalog.array_append(
        v_patterns,
        '%' || pg_catalog.replace(
          pg_catalog.replace(pg_catalog.replace(v_term, '\', '\\'), '%', '\%'),
          '_',
          '\_'
        ) || '%'
      );
    end loop;
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with res_base as (
    select
      r.id,
      r.company_id,
      r.status,
      (r.status = 'open' and v_today > r.expires_on) as is_expired_pending,
      case
        when r.status = 'open' and v_today > r.expires_on then 'expired_pending'
        else r.status
      end as display_state,
      r.version,
      r.customer_name,
      r.customer_contact,
      r.currency_code,
      r.agreed_amount_cents,
      r.total_received_cents,
      r.total_refunded_cents,
      (r.total_received_cents - r.total_refunded_cents)::bigint as net_received_cents,
      r.retained_amount_cents,
      case
        when r.status = 'open' then (r.agreed_amount_cents::numeric - (r.total_received_cents - r.total_refunded_cents))::bigint
        else 0::bigint
      end as remaining_agreed_cents,
      ((r.total_received_cents - r.total_refunded_cents) - r.retained_amount_cents::numeric)::bigint as unsettled_deposit_cents,
      case
        when coalesce(r.total_received_cents, 0) = 0 then 'none'
        when (r.total_received_cents - r.total_refunded_cents) = 0 then 'fully_refunded'
        when coalesce(r.retained_amount_cents, 0)::numeric = (r.total_received_cents - r.total_refunded_cents) then
          case when coalesce(r.total_refunded_cents, 0) > 0 then 'refunded_and_retained' else 'retained' end
        else 'pending_settlement'
      end as deposit_handling_status,
      r.expires_on,
      coalesce(items_agg.item_count, 0)::integer as item_count,
      coalesce(items_agg.item_skus, '[]'::jsonb) as item_skus,
      coalesce(items_agg.search_blob, '') as items_search_blob,
      coalesce(inst_agg.installment_count, 0)::integer as installment_count,
      coalesce(inst_agg.overdue_installment_count, 0)::integer as overdue_installment_count,
      inst_agg.next_due_date,
      r.notes,
      r.closed_at,
      r.closed_action,
      r.closed_reason,
      r.closed_by,
      r.created_by,
      r.recorded_at,
      r.updated_at
    from public.reservations r
    left join lateral (
      select
        pg_catalog.count(*)::integer as item_count,
        pg_catalog.jsonb_agg(i.sku order by i.sku asc) as item_skus,
        pg_catalog.string_agg(i.sku || ' ' || i.title, ' ') as search_blob
      from public.reservation_items ri
      join public.inventory_items i
        on i.company_id = ri.company_id and i.id = ri.item_id
      where ri.company_id = r.company_id
        and ri.reservation_id = r.id
    ) items_agg on true
    left join lateral (
      select
        pg_catalog.count(*)::integer as installment_count,
        pg_catalog.count(*) filter (
          where r.status = 'open'
            and inst.received_amount_cents < inst.expected_amount_cents
            and inst.due_date < v_today
        )::integer as overdue_installment_count,
        pg_catalog.min(inst.due_date) filter (
          where r.status = 'open'
            and inst.received_amount_cents < inst.expected_amount_cents
        ) as next_due_date
      from public.reservation_installments inst
      where inst.company_id = r.company_id
        and inst.reservation_id = r.id
    ) inst_agg on true
    where r.company_id = p_company_id
  ),
  res_filtered as (
    select b.*
    from res_base b
    where (
      v_status is null
      or (v_status = 'open' and b.status = 'open' and not b.is_expired_pending)
      or (v_status = 'expired_pending' and b.is_expired_pending)
      or (v_status in ('cancelled', 'expired') and b.status = v_status)
    )
    and (
      v_search is null
      or not exists (
        select 1
        from pg_catalog.unnest(v_patterns) as pat(p)
        where not (
          coalesce(b.customer_name, '') ilike pat.p escape '\'
          or coalesce(b.customer_contact, '') ilike pat.p escape '\'
          or coalesce(b.notes, '') ilike pat.p escape '\'
          or b.items_search_blob ilike pat.p escape '\'
        )
      )
    )
  ),
  res_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case
            when f.is_expired_pending then 0
            when f.status = 'open' then 1
            else 2
          end asc,
          f.expires_on asc,
          f.recorded_at desc,
          f.id desc
      ) as rn
    from res_filtered f
  ),
  legacy_reserved as (
    select
      i.id as item_id,
      i.sku,
      i.title,
      i.category,
      i.origin_acquisition_id,
      i.entry_date,
      i.version as item_version
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.operational_status = 'reserved'
      and not exists (
        select 1
        from public.reservation_items ri
        where ri.company_id = i.company_id
          and ri.item_id = i.id
          and ri.released_at is null
      )
    order by i.sku asc, i.id asc
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'totals', (
      select pg_catalog.jsonb_build_object(
        'total_count', pg_catalog.count(*)::integer,
        'open_count', pg_catalog.count(*) filter (where b.status = 'open' and not b.is_expired_pending)::integer,
        'expired_pending_count', pg_catalog.count(*) filter (where b.is_expired_pending)::integer,
        'cancelled_count', pg_catalog.count(*) filter (where b.status = 'cancelled')::integer,
        'expired_count', pg_catalog.count(*) filter (where b.status = 'expired')::integer,
        'open_agreed_total_cents', coalesce(pg_catalog.sum(b.agreed_amount_cents::numeric) filter (where b.status = 'open'), 0::numeric)::text,
        'open_net_received_total_cents', coalesce(pg_catalog.sum(b.net_received_cents::numeric) filter (where b.status = 'open'), 0::numeric)::text,
        'open_remaining_total_cents', coalesce(pg_catalog.sum(b.remaining_agreed_cents::numeric) filter (where b.status = 'open'), 0::numeric)::text,
        'unlinked_legacy_reserved_item_count', (select pg_catalog.count(*)::integer from legacy_reserved)
      )
      from res_base b
    ),
    'filtered_total_count', (select pg_catalog.count(*)::integer from res_filtered),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + v_limit) < (select pg_catalog.count(*)::integer from res_filtered),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'status', p.status,
            'display_state', p.display_state,
            'is_expired_pending', p.is_expired_pending,
            'version', p.version,
            'customer_name', p.customer_name,
            'customer_contact', p.customer_contact,
            'currency_code', p.currency_code,
            'agreed_amount_cents', p.agreed_amount_cents,
            'total_received_cents', p.total_received_cents::text,
            'total_refunded_cents', p.total_refunded_cents::text,
            'net_received_cents', p.net_received_cents,
            'retained_amount_cents', p.retained_amount_cents,
            'remaining_agreed_cents', p.remaining_agreed_cents,
            'unsettled_deposit_cents', p.unsettled_deposit_cents,
            'deposit_handling_status', p.deposit_handling_status,
            'expires_on', p.expires_on,
            'item_count', p.item_count,
            'item_skus', p.item_skus,
            'installment_count', p.installment_count,
            'overdue_installment_count', p.overdue_installment_count,
            'next_due_date', p.next_due_date,
            'notes', p.notes,
            'closed_at', p.closed_at,
            'closed_action', p.closed_action,
            'closed_reason', p.closed_reason,
            'closed_by', p.closed_by,
            'created_by', p.created_by,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at
          )
          order by p.rn
        )
        from res_paged p
        where p.rn > v_offset
          and p.rn <= v_offset + v_limit
      ),
      '[]'::jsonb
    ),
    'legacy_reserved_items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'item_id', l.item_id,
            'sku', l.sku,
            'title', l.title,
            'category', l.category,
            'origin_acquisition_id', l.origin_acquisition_id,
            'entry_date', l.entry_date,
            'item_version', l.item_version
          )
          order by l.sku asc, l.item_id asc
        )
        from (select * from legacy_reserved limit 50) l
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_company_reservations(uuid, text, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.query_company_reservations(uuid, text, text, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 13. RPC 6 (leitura SECURITY INVOKER): public.get_reservation_detail
-- ---------------------------------------------------------------------------
create or replace function public.get_reservation_detail(
  p_company_id uuid,
  p_reservation_id uuid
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
  v_res record;
  v_is_expired_pending boolean;
  v_display_state text;
  v_net_cents bigint;
  v_remaining_agreed bigint;
  v_unsettled_cents bigint;
  v_handling_status text;
  v_items_agg record;
  v_inst_agg record;
  v_items_json jsonb;
  v_installments_json jsonb;
  v_payments_json jsonb;
  v_refunds_json jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_reservation_id is null then
    raise exception 'company_id and reservation_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for reservation detail'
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

  select r.*
  into v_res
  from public.reservations r
  where r.company_id = p_company_id
    and r.id = p_reservation_id;

  if not found then
    raise exception 'reservation % not found in company %', p_reservation_id, p_company_id
      using errcode = '23503';
  end if;

  v_is_expired_pending := (v_res.status = 'open' and v_today > v_res.expires_on);
  v_display_state := case when v_is_expired_pending then 'expired_pending' else v_res.status end;
  v_net_cents := (v_res.total_received_cents - v_res.total_refunded_cents)::bigint;
  v_remaining_agreed := case
    when v_res.status = 'open' then (v_res.agreed_amount_cents::numeric - v_net_cents::numeric)::bigint
    else 0::bigint
  end;
  v_unsettled_cents := (v_net_cents::numeric - v_res.retained_amount_cents::numeric)::bigint;
  v_handling_status := case
    when coalesce(v_res.total_received_cents, 0) = 0 then 'none'
    when (v_res.total_received_cents - v_res.total_refunded_cents) = 0 then 'fully_refunded'
    when coalesce(v_res.retained_amount_cents, 0)::numeric = (v_res.total_received_cents - v_res.total_refunded_cents) then
      case when coalesce(v_res.total_refunded_cents, 0) > 0 then 'refunded_and_retained' else 'retained' end
    else 'pending_settlement'
  end;

  select
    pg_catalog.count(*)::integer as item_count,
    coalesce(pg_catalog.jsonb_agg(i.sku order by i.sku asc), '[]'::jsonb) as item_skus
  into v_items_agg
  from public.reservation_items ri
  join public.inventory_items i
    on i.company_id = ri.company_id and i.id = ri.item_id
  where ri.company_id = p_company_id
    and ri.reservation_id = p_reservation_id;

  select
    pg_catalog.count(*)::integer as installment_count,
    pg_catalog.count(*) filter (
      where v_res.status = 'open'
        and inst.received_amount_cents < inst.expected_amount_cents
        and inst.due_date < v_today
    )::integer as overdue_installment_count,
    pg_catalog.min(inst.due_date) filter (
      where v_res.status = 'open'
        and inst.received_amount_cents < inst.expected_amount_cents
    ) as next_due_date
  into v_inst_agg
  from public.reservation_installments inst
  where inst.company_id = p_company_id
    and inst.reservation_id = p_reservation_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'reservation_item_id', ri.id,
        'item_id', i.id,
        'sku', i.sku,
        'title', i.title,
        'category', i.category,
        'condition', i.condition,
        'operational_status', i.operational_status,
        'item_version', i.version,
        'origin_acquisition_id', i.origin_acquisition_id,
        'origin_acquisition_title', a.title,
        'allocated_cost_cents', i.allocated_cost_cents,
        'direct_cost_cents', coalesce(dc.direct_cost_cents, 0),
        'total_cost_cents', case
          when i.allocated_cost_cents is null then null::bigint
          else (i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0))
        end,
        'listed_price_cents', i.listed_price_cents,
        'reserved_at', ri.reserved_at,
        'released_at', ri.released_at
      )
      order by i.sku asc, i.id asc
    ),
    '[]'::jsonb
  )
  into v_items_json
  from public.reservation_items ri
  join public.inventory_items i
    on i.company_id = ri.company_id and i.id = ri.item_id
  left join public.acquisitions a
    on a.company_id = i.company_id and a.id = i.origin_acquisition_id
  left join lateral (
    select coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents
    from public.item_cost_entries ice
    where ice.company_id = i.company_id
      and ice.item_id = i.id
  ) dc on true
  where ri.company_id = p_company_id
    and ri.reservation_id = p_reservation_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', inst.id,
        'reservation_id', inst.reservation_id,
        'sequence_number', inst.sequence_number,
        'label', inst.label,
        'due_date', inst.due_date,
        'expected_amount_cents', inst.expected_amount_cents,
        'received_amount_cents', inst.received_amount_cents,
        'remaining_amount_cents', (inst.expected_amount_cents - inst.received_amount_cents),
        'status', case
          when inst.received_amount_cents >= inst.expected_amount_cents then 'received'
          when v_res.status <> 'open' then 'cancelled'
          when inst.due_date < v_today then 'overdue'
          when inst.received_amount_cents > 0 then 'partially_received'
          else 'pending'
        end,
        'is_overdue', (
          v_res.status = 'open'
          and inst.received_amount_cents < inst.expected_amount_cents
          and inst.due_date < v_today
        ),
        'notes', inst.notes
      )
      order by inst.sequence_number asc
    ),
    '[]'::jsonb
  )
  into v_installments_json
  from public.reservation_installments inst
  where inst.company_id = p_company_id
    and inst.reservation_id = p_reservation_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', p.id,
        'reservation_id', p.reservation_id,
        'cash_entry_id', ce.id,
        'installment_id', p.installment_id,
        'payment_kind', p.payment_kind,
        'amount_cents', p.amount_cents,
        'refunded_amount_cents', coalesce(rf_agg.refunded_amount_cents, 0),
        'refundable_remaining_cents', (p.amount_cents - coalesce(rf_agg.refunded_amount_cents, 0)),
        'effective_date', p.effective_date,
        'payment_method', p.payment_method,
        'reconciliation_status', ce.reconciliation_status,
        'notes', p.notes,
        'actor_user_id', p.actor_user_id,
        'actor_source', p.actor_source,
        'recorded_at', p.recorded_at
      )
      order by p.effective_date desc, p.recorded_at desc, p.id desc
    ),
    '[]'::jsonb
  )
  into v_payments_json
  from public.reservation_payments p
  join public.cash_entries ce
    on ce.company_id = p.company_id and ce.reservation_payment_id = p.id
  left join lateral (
    select coalesce(pg_catalog.sum(rf.amount_cents), 0)::bigint as refunded_amount_cents
    from public.reservation_refunds rf
    where rf.company_id = p.company_id
      and rf.payment_id = p.id
  ) rf_agg on true
  where p.company_id = p_company_id
    and p.reservation_id = p_reservation_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', rf.id,
        'reservation_id', rf.reservation_id,
        'payment_id', rf.payment_id,
        'cash_entry_id', ce.id,
        'amount_cents', rf.amount_cents,
        'effective_date', rf.effective_date,
        'payment_method', rf.payment_method,
        'reconciliation_status', ce.reconciliation_status,
        'reason', rf.reason,
        'notes', rf.notes,
        'actor_user_id', rf.actor_user_id,
        'actor_source', rf.actor_source,
        'recorded_at', rf.recorded_at
      )
      order by rf.effective_date desc, rf.recorded_at desc, rf.id desc
    ),
    '[]'::jsonb
  )
  into v_refunds_json
  from public.reservation_refunds rf
  join public.cash_entries ce
    on ce.company_id = rf.company_id and ce.reservation_refund_id = rf.id
  where rf.company_id = p_company_id
    and rf.reservation_id = p_reservation_id;

  return pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'reservation', pg_catalog.jsonb_build_object(
      'id', v_res.id,
      'company_id', v_res.company_id,
      'status', v_res.status,
      'display_state', v_display_state,
      'is_expired_pending', v_is_expired_pending,
      'version', v_res.version,
      'customer_name', v_res.customer_name,
      'customer_contact', v_res.customer_contact,
      'currency_code', v_res.currency_code,
      'agreed_amount_cents', v_res.agreed_amount_cents,
      'total_received_cents', v_res.total_received_cents::text,
      'total_refunded_cents', v_res.total_refunded_cents::text,
      'net_received_cents', v_net_cents,
      'retained_amount_cents', v_res.retained_amount_cents,
      'remaining_agreed_cents', v_remaining_agreed,
      'unsettled_deposit_cents', v_unsettled_cents,
      'deposit_handling_status', v_handling_status,
      'expires_on', v_res.expires_on,
      'item_count', coalesce(v_items_agg.item_count, 0),
      'item_skus', coalesce(v_items_agg.item_skus, '[]'::jsonb),
      'installment_count', coalesce(v_inst_agg.installment_count, 0),
      'overdue_installment_count', coalesce(v_inst_agg.overdue_installment_count, 0),
      'next_due_date', v_inst_agg.next_due_date,
      'notes', v_res.notes,
      'closed_at', v_res.closed_at,
      'closed_action', v_res.closed_action,
      'closed_reason', v_res.closed_reason,
      'closed_by', v_res.closed_by,
      'created_by', v_res.created_by,
      'recorded_at', v_res.recorded_at,
      'updated_at', v_res.updated_at
    ),
    'deposit_resolution', pg_catalog.jsonb_build_object(
      'handling_status', v_handling_status,
      'total_received_cents', v_res.total_received_cents::text,
      'total_refunded_cents', v_res.total_refunded_cents::text,
      'net_received_cents', v_net_cents,
      'retained_amount_cents', v_res.retained_amount_cents,
      'unsettled_balance_cents', v_unsettled_cents,
      'retention_confirmed_at', v_res.retention_confirmed_at,
      'retention_confirmed_by', v_res.retention_confirmed_by,
      'retention_reason', v_res.retention_reason
    ),
    'items', v_items_json,
    'installments', v_installments_json,
    'payments', v_payments_json,
    'refunds', v_refunds_json
  );
end;
$$;

revoke all on function public.get_reservation_detail(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_reservation_detail(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 13b. RPC 7 (leitura SECURITY INVOKER): public.query_eligible_reservation_items_by_ids
--      Consulta pontual de unidades elegíveis ('available', sem reserva ativa)
--      da empresa por lista de IDs, preservando RLS nativo e diferenciando
--      explicitamente IDs não retornados/indisponíveis sem vazar outra empresa.
-- ---------------------------------------------------------------------------
create or replace function public.query_eligible_reservation_items_by_ids(
  p_company_id uuid,
  p_item_ids uuid[]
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
  v_distinct_ids uuid[];
  v_items_json jsonb;
  v_found_ids uuid[];
  v_unavailable_ids uuid[];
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
    raise exception 'active company membership required for eligible items lookup'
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

  select coalesce(
    (
      select pg_catalog.array_agg(u.item_id order by u.first_ord)
      from (
        select item_id, pg_catalog.min(ord) as first_ord
        from pg_catalog.unnest(coalesce(p_item_ids, array[]::uuid[])) with ordinality as t(item_id, ord)
        where item_id is not null
        group by item_id
      ) u
    ),
    array[]::uuid[]
  )
  into v_distinct_ids;

  if coalesce(pg_catalog.array_length(v_distinct_ids, 1), 0) > 100 then
    raise exception 'p_item_ids cannot exceed 100 distinct items'
      using errcode = '22023';
  end if;

  if coalesce(pg_catalog.array_length(v_distinct_ids, 1), 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'business_date', v_today,
      'timezone', v_timezone,
      'items', '[]'::jsonb,
      'unavailable_item_ids', '[]'::jsonb
    );
  end if;

  with matched as (
    select
      i.id,
      i.company_id,
      i.origin_acquisition_id,
      i.sku,
      i.category,
      i.title,
      i.brand,
      i.model,
      i.serial_number,
      i.condition,
      i.operational_status,
      i.entry_date,
      i.currency_code,
      i.allocated_cost_cents,
      i.listed_price_cents,
      i.notes,
      i.recorded_by_source,
      i.created_by,
      i.recorded_at,
      i.updated_at,
      i.version,
      a.title as origin_title,
      a.acquisition_type as origin_type,
      a.competence_date as origin_competence_date,
      a.contracted_amount_cents as origin_contracted_amount_cents,
      case
        when i.allocated_cost_cents is not null then 'declared'
        when a.id is not null and a.contracted_amount_cents is null then 'unknown'
        when a.id is not null and a.cost_allocated_at is null then 'pending'
        else 'unknown'
      end as cost_state,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.direct_cost_entry_count, 0)::integer as direct_cost_entry_count,
      case
        when i.allocated_cost_cents is null then null::bigint
        else (i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0))::bigint
      end as total_cost_cents,
      true as is_physical,
      true as is_available,
      case
        when i.entry_date is null then 'no_entry_date'
        when i.entry_date > v_today then 'future_entry_date'
        else 'known'
      end as age_state,
      case
        when i.entry_date is null or i.entry_date > v_today then null::integer
        else (v_today - i.entry_date)::integer
      end as age_days,
      req.ord as req_ord
    from pg_catalog.unnest(v_distinct_ids) with ordinality as req(item_id, ord)
    join public.inventory_items i
      on i.company_id = p_company_id
      and i.id = req.item_id
      and i.operational_status = 'available'
    left join public.acquisitions a
      on a.company_id = i.company_id
      and a.id = i.origin_acquisition_id
    left join lateral (
      select
        coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents,
        pg_catalog.count(*)::integer as direct_cost_entry_count
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    where not exists (
      select 1
      from public.reservation_items ri
      where ri.company_id = i.company_id
        and ri.item_id = i.id
        and ri.released_at is null
    )
  )
  select
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', m.id,
          'company_id', m.company_id,
          'origin_acquisition_id', m.origin_acquisition_id,
          'sku', m.sku,
          'category', m.category,
          'title', m.title,
          'brand', m.brand,
          'model', m.model,
          'serial_number', m.serial_number,
          'condition', m.condition,
          'operational_status', m.operational_status,
          'entry_date', m.entry_date,
          'currency_code', m.currency_code,
          'allocated_cost_cents', m.allocated_cost_cents,
          'listed_price_cents', m.listed_price_cents,
          'notes', m.notes,
          'recorded_by_source', m.recorded_by_source,
          'created_by', m.created_by,
          'recorded_at', m.recorded_at,
          'updated_at', m.updated_at,
          'version', m.version,
          'origin_title', m.origin_title,
          'origin_type', m.origin_type,
          'origin_competence_date', m.origin_competence_date,
          'origin_contracted_amount_cents', m.origin_contracted_amount_cents,
          'cost_state', m.cost_state,
          'direct_cost_cents', m.direct_cost_cents,
          'direct_cost_entry_count', m.direct_cost_entry_count,
          'total_cost_cents', m.total_cost_cents,
          'is_physical', m.is_physical,
          'is_available', m.is_available,
          'age_state', m.age_state,
          'age_days', m.age_days
        )
        order by m.req_ord asc
      ),
      '[]'::jsonb
    ),
    coalesce(pg_catalog.array_agg(m.id), array[]::uuid[])
  into v_items_json, v_found_ids
  from matched m;

  select coalesce(
    pg_catalog.array_agg(req.item_id order by req.ord asc),
    array[]::uuid[]
  )
  into v_unavailable_ids
  from pg_catalog.unnest(v_distinct_ids) with ordinality as req(item_id, ord)
  where not (req.item_id = any(v_found_ids));

  return pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'items', v_items_json,
    'unavailable_item_ids', coalesce(
      (select pg_catalog.jsonb_agg(u.item_id order by u.ord) from pg_catalog.unnest(v_unavailable_ids) with ordinality as u(item_id, ord)),
      '[]'::jsonb
    )
  );
end;
$$;

revoke all on function public.query_eligible_reservation_items_by_ids(uuid, uuid[])
  from public, anon, authenticated;

grant execute on function public.query_eligible_reservation_items_by_ids(uuid, uuid[])
  to authenticated;

-- ---------------------------------------------------------------------------
-- 14. Evolução aditiva de public.query_company_financial_overview (FIN-01 + NEG-01)
--     Preserva assinatura exata de 10 parâmetros, inclui entradas/devoluções de
--     reserva nos totais exatos do caixa e no filtro de origem, sem alterar obrigações.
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
    'general_expense',
    'reservation_receipt',
    'reservation_refund'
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
      ce.origin_reservation_id,
      ce.reservation_payment_id,
      ce.reservation_refund_id,
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      coalesce(o.counterparty_name, r.customer_name) as counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title,
      r.customer_name as reservation_customer_name
    from public.cash_entries ce
    left join public.financial_obligations o
      on o.company_id = ce.company_id and o.id = ce.obligation_id
    left join public.acquisitions a
      on a.company_id = ce.company_id and a.id = ce.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = ce.company_id and i.id = ce.origin_item_id
    left join public.reservations r
      on r.company_id = ce.company_id and r.id = ce.origin_reservation_id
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
  unlinked_costs_all as (
    select
      ice.id as cost_entry_id,
      ice.item_id,
      i.sku as item_sku,
      i.title as item_title,
      ice.cost_origin,
      ice.amount_cents,
      ice.business_date,
      ice.description,
      ice.recorded_at,
      pg_catalog.row_number() over (
        order by ice.business_date desc, ice.recorded_at desc, ice.id desc
      ) as rn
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
          'general_expense', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'general_expense' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'reservation_receipt', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'reservation_receipt' and c.entry_direction = 'inflow'), 0::numeric)::text,
          'reservation_refund', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'reservation_refund' and c.entry_direction = 'outflow'), 0::numeric)::text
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
            'origin_reservation_id', p.origin_reservation_id,
            'reservation_payment_id', p.reservation_payment_id,
            'reservation_refund_id', p.reservation_refund_id,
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
            'item_title', p.item_title,
            'reservation_customer_name', p.reservation_customer_name
          )
          order by p.rn
        )
        from ce_paged p
        where p.rn > v_cash_offset
          and p.rn <= v_cash_offset + v_cash_limit
      ),
      '[]'::jsonb
    ),
    'unlinked_direct_costs_total', (select pg_catalog.count(*)::integer from unlinked_costs_all),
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
          order by u.rn
        )
        from unlinked_costs_all u
        where u.rn <= 25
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

-- ---------------------------------------------------------------------------
-- 15. Estende reconciliação e abandono idempotente para os 4 comandos NEG-01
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
    raise exception 'active company membership required to query command result'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation'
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
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation'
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
