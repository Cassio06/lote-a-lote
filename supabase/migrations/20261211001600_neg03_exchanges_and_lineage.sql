-- NEG-03: Trocas rastreáveis (1:1 e múltiplas unidades de mesma aquisição identificada),
-- preservação de origem sem nova compra externa, rateio proporcional padrão com ajuste manual
-- na conferência, volta recebida na data efetiva (independente da data da troca), custo
-- carregado líquido transportado para revendas (NEG-02), linhagem multi-salto com deduplicação
-- estrita de caixa por cash_entries.id (kit exclusivo vs kit misto e sinais reaproveitados de
-- NEG-01) e evolução aditiva de public.inventory_items, public.cash_entries e public.sale_lines.
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001500.
-- Preserva integralmente EST-01..EST-03, FIN-01, NEG-01, NEG-02, dados preexistentes, RLS e histórico.
-- Regras pendentes de D-07/D-22 (multi-lote, custo nulo, volta paga/pendente/excessiva, despesas
-- compartilhadas, edição pós-confirmação e indicador definitivo de recuperação) permanecem barradas.

-- ---------------------------------------------------------------------------
-- 1. Helper interno: rateio determinístico de troca (maior resto + menor índice)
--    Espelha exatamente `allocateExchangeAmountDeterministically` em src/domain/exchanges.ts.
--    Para 1 unidade recebida, atribui 100% do total independentemente do peso.
-- ---------------------------------------------------------------------------
create or replace function internal.allocate_exchange_amount_deterministic(
  p_total_cents bigint,
  p_weights bigint[]
)
returns bigint[]
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_len integer;
  v_weight_sum numeric := 0;
  v_idx integer;
  v_w bigint;
  v_bases bigint[];
  v_base_sum numeric := 0;
  v_residual integer;
  v_alloc_idx integer;
  v_num numeric;
  v_base bigint;
begin
  if p_total_cents is null or p_total_cents < 0 or p_total_cents > 9007199254740991 then
    raise exception 'total_cents out of safe non-negative range: %', p_total_cents
      using errcode = '22023';
  end if;

  v_len := coalesce(pg_catalog.array_length(p_weights, 1), 0);
  if v_len < 1 then
    raise exception 'weights array must contain at least one element'
      using errcode = '22023';
  end if;

  v_bases := pg_catalog.array_fill(0::bigint, array[v_len]);

  for v_idx in 1..v_len loop
    v_w := p_weights[v_idx];
    if v_w is null or v_w < 0 or v_w > 9007199254740991 then
      raise exception 'weight at index % must be a safe non-negative integer', v_idx
        using errcode = '22023';
    end if;
    v_weight_sum := v_weight_sum + v_w::numeric;
  end loop;

  if v_len = 1 then
    v_bases[1] := p_total_cents;
    return v_bases;
  end if;

  if p_total_cents = 0 then
    return v_bases;
  end if;

  if v_weight_sum <= 0 then
    raise exception 'sum of weights must be positive when total_cents > 0 and received_count > 1'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_len loop
    v_w := p_weights[v_idx];
    if v_w > 0 then
      v_num := p_total_cents::numeric * v_w::numeric;
      v_base := pg_catalog.trunc(v_num / v_weight_sum)::bigint;
      v_bases[v_idx] := v_base;
      v_base_sum := v_base_sum + v_base::numeric;
    end if;
  end loop;

  v_residual := (p_total_cents::numeric - v_base_sum)::integer;

  if v_residual > 0 then
    for v_alloc_idx in
      select u.ord::integer
      from pg_catalog.unnest(p_weights) with ordinality as u(w, ord)
      where u.w > 0
      order by pg_catalog.mod(p_total_cents::numeric * u.w::numeric, v_weight_sum) desc,
               u.ord asc
      limit v_residual
    loop
      v_bases[v_alloc_idx] := v_bases[v_alloc_idx] + 1;
    end loop;
  end if;

  return v_bases;
end;
$$;

revoke all on function internal.allocate_exchange_amount_deterministic(bigint, bigint[])
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tabela aditiva append-only: public.exchanges (cabeçalho imutável da troca)
--    Correção pós-confirmação segue pendente em D-07 -> tabela estritamente append-only.
-- ---------------------------------------------------------------------------
create table public.exchanges (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  status text not null default 'confirmed'
    check (status in ('confirmed')),
  origin_scope text not null default 'single_origin'
    check (origin_scope in ('single_origin')),
  origin_traceability_kind text not null
    check (origin_traceability_kind in ('acquisition', 'delivered_item_only')),
  origin_acquisition_id uuid null,
  origin_delivered_item_id uuid null,
  allocation_mode text not null
    check (allocation_mode in ('proportional', 'manual')),
  allocation_confirmed_by_user boolean not null
    check (allocation_confirmed_by_user = true),
  exchange_date date not null
    check (exchange_date >= date '1970-01-01'),
  counterparty_name text null
    check (
      counterparty_name is null
      or pg_catalog.char_length(pg_catalog.btrim(counterparty_name)) between 1 and 160
    ),
  counterparty_contact text null
    check (
      counterparty_contact is null
      or pg_catalog.char_length(pg_catalog.btrim(counterparty_contact)) between 1 and 160
    ),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  delivered_item_count integer not null check (delivered_item_count >= 1),
  received_item_count integer not null check (received_item_count >= 1),
  delivered_allocated_cost_total_cents bigint not null
    check (delivered_allocated_cost_total_cents between 0 and 9007199254740991),
  delivered_direct_cost_total_cents bigint not null
    check (delivered_direct_cost_total_cents between 0 and 9007199254740991),
  origin_cost_basis_total_cents bigint not null
    check (
      origin_cost_basis_total_cents = delivered_allocated_cost_total_cents + delivered_direct_cost_total_cents
      and origin_cost_basis_total_cents between 0 and 9007199254740991
    ),
  boot_kind text not null
    check (boot_kind in ('none', 'received_now')),
  boot_received_cents bigint not null default 0
    check (boot_received_cents between 0 and origin_cost_basis_total_cents),
  boot_effective_date date null
    check (boot_effective_date is null or boot_effective_date >= date '1970-01-01'),
  carried_cost_basis_total_cents bigint not null
    check (
      carried_cost_basis_total_cents = origin_cost_basis_total_cents - boot_received_cents
      and carried_cost_basis_total_cents >= 0
    ),
  delivered_agreed_total_cents bigint not null
    check (delivered_agreed_total_cents between 0 and 9007199254740991),
  received_agreed_total_cents bigint not null
    check (received_agreed_total_cents between 0 and 9007199254740991),
  agreed_balance_difference_cents bigint not null
    check (
      agreed_balance_difference_cents = (received_agreed_total_cents + boot_received_cents) - delivered_agreed_total_cents
      and agreed_balance_difference_cents between -9007199254740991 and 9007199254740991
    ),
  evidence_summary text null
    check (
      evidence_summary is null
      or pg_catalog.char_length(pg_catalog.btrim(evidence_summary)) between 1 and 500
    ),
  notes text null,
  source_system text not null default 'app'
    check (source_system in ('app', 'migration', 'system')),
  recorded_by_source text not null default 'user'
    check (recorded_by_source in ('user', 'system', 'migration')),
  created_by uuid null,
  command_execution_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  version integer not null default 1 check (version >= 1),

  constraint exchanges_company_id_id_key unique (company_id, id),
  constraint exchanges_traceability_consistency_check check (
    (
      origin_traceability_kind = 'acquisition'
      and origin_acquisition_id is not null
      and origin_delivered_item_id is null
    )
    or (
      origin_traceability_kind = 'delivered_item_only'
      and origin_acquisition_id is null
      and origin_delivered_item_id is not null
      and delivered_item_count = 1
      and received_item_count = 1
    )
  ),
  constraint exchanges_boot_consistency_check check (
    (
      boot_kind = 'none'
      and boot_received_cents = 0
      and boot_effective_date is null
    )
    or (
      boot_kind = 'received_now'
      and boot_received_cents > 0
      and boot_effective_date is not null
    )
  ),
  constraint exchanges_actor_consistency_check check (
    (recorded_by_source = 'user' and created_by is not null)
    or (recorded_by_source <> 'user')
  ),
  constraint exchanges_origin_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict,
  constraint exchanges_origin_delivered_item_fkey
    foreign key (company_id, origin_delivered_item_id)
    references public.inventory_items(company_id, id)
    on delete restrict,
  constraint exchanges_creator_membership_fkey
    foreign key (company_id, created_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint exchanges_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_exchanges_company_date
  on public.exchanges (company_id, exchange_date desc, recorded_at desc, id desc);

create index idx_exchanges_company_origin_acquisition
  on public.exchanges (company_id, origin_acquisition_id)
  where origin_acquisition_id is not null;

create trigger trg_exchanges_append_only
  before update or delete on public.exchanges
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.exchanges enable row level security;
alter table public.exchanges force row level security;

revoke all on table public.exchanges from public, anon, authenticated;
grant select on table public.exchanges to authenticated;

create policy exchanges_select_active_member
  on public.exchanges
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = exchanges.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Evolução aditiva de public.inventory_items (linhagem de troca)
--    Distingue claramente itens originais da compra (origin_exchange_id IS NULL)
--    de unidades nascidas de troca (origin_exchange_id IS NOT NULL, chain_depth >= 1).
-- ---------------------------------------------------------------------------
alter table public.inventory_items
  add column if not exists origin_exchange_id uuid null,
  add column if not exists chain_depth integer not null default 0;

alter table public.inventory_items
  drop constraint if exists inventory_items_chain_depth_check,
  drop constraint if exists inventory_items_exchange_depth_consistency_check;

alter table public.inventory_items
  add constraint inventory_items_chain_depth_check check (chain_depth >= 0),
  add constraint inventory_items_exchange_depth_consistency_check check (
    (origin_exchange_id is null and chain_depth = 0)
    or (origin_exchange_id is not null and chain_depth >= 1)
  ),
  add constraint inventory_items_origin_exchange_fkey
    foreign key (company_id, origin_exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict
    deferrable initially deferred;

create index idx_inventory_items_company_origin_exchange
  on public.inventory_items (company_id, origin_exchange_id)
  where origin_exchange_id is not null;

-- ---------------------------------------------------------------------------
-- 4. Tabela append-only: public.exchange_lines (unidades entregues 'out' e recebidas 'in')
-- ---------------------------------------------------------------------------
create table public.exchange_lines (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  exchange_id uuid not null,
  direction text not null check (direction in ('out', 'in')),
  line_order integer not null check (line_order >= 1),
  item_id uuid not null,
  sku text not null,
  title text not null,
  category text not null,
  brand text null,
  model text null,
  serial_number text null,
  condition text not null
    check (condition in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')),
  operational_status_before text null
    check (
      operational_status_before is null
      or operational_status_before in (
        'pending_inspection',
        'available',
        'reserved',
        'in_maintenance',
        'sold',
        'returned_for_inspection',
        'traded',
        'discarded'
      )
    ),
  operational_status_after text not null
    check (
      operational_status_after in ('traded', 'pending_inspection', 'available')
    ),
  item_version_before integer null check (item_version_before is null or item_version_before >= 1),
  item_version_after integer not null check (item_version_after >= 1),
  inventory_event_id uuid not null,
  origin_acquisition_id uuid null,
  origin_acquisition_title text null,
  origin_acquisition_competence_date date null,
  prior_origin_exchange_id uuid null,
  chain_depth integer not null default 0 check (chain_depth >= 0),
  item_entry_date date null,
  delivered_allocated_cost_cents bigint null
    check (delivered_allocated_cost_cents is null or delivered_allocated_cost_cents between 0 and 9007199254740991),
  delivered_direct_cost_cents bigint null
    check (delivered_direct_cost_cents is null or delivered_direct_cost_cents between 0 and 9007199254740991),
  delivered_direct_cost_entry_count integer null
    check (delivered_direct_cost_entry_count is null or delivered_direct_cost_entry_count >= 0),
  delivered_origin_cost_basis_cents bigint null
    check (delivered_origin_cost_basis_cents is null or delivered_origin_cost_basis_cents between 0 and 9007199254740991),
  allocated_origin_cost_cents bigint null
    check (allocated_origin_cost_cents is null or allocated_origin_cost_cents between 0 and 9007199254740991),
  allocated_boot_received_cents bigint null
    check (allocated_boot_received_cents is null or allocated_boot_received_cents between 0 and 9007199254740991),
  carried_cost_basis_cents bigint null
    check (carried_cost_basis_cents is null or carried_cost_basis_cents between 0 and 9007199254740991),
  listed_price_cents bigint null
    check (listed_price_cents is null or listed_price_cents between 0 and 9007199254740991),
  agreed_value_cents bigint not null
    check (agreed_value_cents between 0 and 9007199254740991),
  notes text null,
  recorded_at timestamptz not null default pg_catalog.now(),

  constraint exchange_lines_company_exchange_dir_order_key
    unique (company_id, exchange_id, direction, line_order),
  constraint exchange_lines_company_exchange_dir_item_key
    unique (company_id, exchange_id, direction, item_id),
  constraint exchange_lines_direction_consistency_check check (
    (
      direction = 'out'
      and operational_status_before = 'available'
      and operational_status_after = 'traded'
      and item_version_before is not null
      and item_version_after = item_version_before + 1
      and delivered_allocated_cost_cents is not null
      and delivered_direct_cost_cents is not null
      and delivered_direct_cost_entry_count is not null
      and delivered_origin_cost_basis_cents = delivered_allocated_cost_cents + delivered_direct_cost_cents
      and allocated_origin_cost_cents is null
      and allocated_boot_received_cents is null
      and carried_cost_basis_cents is null
    )
    or (
      direction = 'in'
      and operational_status_before is null
      and operational_status_after in ('pending_inspection', 'available')
      and item_version_before is null
      and item_version_after = 1
      and chain_depth >= 1
      and item_entry_date is not null
      and delivered_allocated_cost_cents is null
      and delivered_direct_cost_cents is null
      and delivered_direct_cost_entry_count is null
      and delivered_origin_cost_basis_cents is null
      and allocated_origin_cost_cents is not null
      and allocated_boot_received_cents is not null
      and allocated_boot_received_cents <= allocated_origin_cost_cents
      and carried_cost_basis_cents = allocated_origin_cost_cents - allocated_boot_received_cents
    )
  ),
  constraint exchange_lines_exchange_fkey
    foreign key (company_id, exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict,
  constraint exchange_lines_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items(company_id, id)
    on delete restrict,
  constraint exchange_lines_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict,
  constraint exchange_lines_prior_exchange_fkey
    foreign key (company_id, prior_origin_exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict
);

-- Garantia estrutural: uma unidade física só pode sair em troca uma única vez e só nasce de uma troca uma única vez.
create unique index idx_exchange_lines_unique_traded_out_item
  on public.exchange_lines (company_id, item_id)
  where direction = 'out';

create unique index idx_exchange_lines_unique_traded_in_item
  on public.exchange_lines (company_id, item_id)
  where direction = 'in';

create index idx_exchange_lines_company_exchange_dir
  on public.exchange_lines (company_id, exchange_id, direction, line_order asc);

create index idx_exchange_lines_company_item
  on public.exchange_lines (company_id, item_id, direction);

create trigger trg_exchange_lines_append_only
  before update or delete on public.exchange_lines
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.exchange_lines enable row level security;
alter table public.exchange_lines force row level security;

revoke all on table public.exchange_lines from public, anon, authenticated;
grant select on table public.exchange_lines to authenticated;

create policy exchange_lines_select_active_member
  on public.exchange_lines
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = exchange_lines.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Tabela append-only: public.exchange_origin_allocations (basis points 10000)
-- ---------------------------------------------------------------------------
create table public.exchange_origin_allocations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  exchange_id uuid not null,
  traceability_kind text not null
    check (traceability_kind in ('acquisition', 'delivered_item_only')),
  origin_acquisition_id uuid null,
  origin_acquisition_title text null,
  origin_acquisition_competence_date date null,
  origin_delivered_item_id uuid null,
  origin_delivered_item_sku text null,
  share_basis_points integer not null check (share_basis_points between 1 and 10000),
  origin_cost_basis_cents bigint not null
    check (origin_cost_basis_cents between 0 and 9007199254740991),
  carried_cost_basis_cents bigint not null
    check (carried_cost_basis_cents between 0 and origin_cost_basis_cents),
  recorded_at timestamptz not null default pg_catalog.now(),

  constraint exchange_origin_allocations_traceability_check check (
    (
      traceability_kind = 'acquisition'
      and origin_acquisition_id is not null
      and origin_delivered_item_id is null
    )
    or (
      traceability_kind = 'delivered_item_only'
      and origin_acquisition_id is null
      and origin_delivered_item_id is not null
    )
  ),
  constraint exchange_origin_allocations_exchange_fkey
    foreign key (company_id, exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict,
  constraint exchange_origin_allocations_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict,
  constraint exchange_origin_allocations_item_fkey
    foreign key (company_id, origin_delivered_item_id)
    references public.inventory_items(company_id, id)
    on delete restrict
);

create index idx_exchange_origin_allocations_company_exchange
  on public.exchange_origin_allocations (company_id, exchange_id);

create trigger trg_exchange_origin_allocations_append_only
  before update or delete on public.exchange_origin_allocations
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.exchange_origin_allocations enable row level security;
alter table public.exchange_origin_allocations force row level security;

revoke all on table public.exchange_origin_allocations from public, anon, authenticated;
grant select on table public.exchange_origin_allocations to authenticated;

create policy exchange_origin_allocations_select_active_member
  on public.exchange_origin_allocations
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = exchange_origin_allocations.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Tabela append-only: public.exchange_boot_settlements (no máximo 1 por troca)
-- ---------------------------------------------------------------------------
create table public.exchange_boot_settlements (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  exchange_id uuid not null,
  amount_cents bigint not null
    check (amount_cents > 0 and amount_cents <= 9007199254740991),
  effective_date date not null
    check (effective_date >= date '1970-01-01'),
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

  constraint exchange_boot_settlements_company_id_id_key unique (company_id, id),
  constraint exchange_boot_settlements_unique_exchange_key unique (company_id, exchange_id),
  constraint exchange_boot_settlements_actor_consistency_check check (
    (actor_source = 'user' and actor_user_id is not null)
    or (actor_source <> 'user')
  ),
  constraint exchange_boot_settlements_exchange_fkey
    foreign key (company_id, exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict,
  constraint exchange_boot_settlements_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint exchange_boot_settlements_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create trigger trg_exchange_boot_settlements_append_only
  before update or delete on public.exchange_boot_settlements
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.exchange_boot_settlements enable row level security;
alter table public.exchange_boot_settlements force row level security;

revoke all on table public.exchange_boot_settlements from public, anon, authenticated;
grant select on table public.exchange_boot_settlements to authenticated;

create policy exchange_boot_settlements_select_active_member
  on public.exchange_boot_settlements
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = exchange_boot_settlements.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Evolução aditiva da trilha central public.cash_entries (exchange_boot_receipt)
-- ---------------------------------------------------------------------------
alter table public.cash_entries
  add column if not exists origin_exchange_id uuid null,
  add column if not exists exchange_boot_settlement_id uuid null;

alter table public.cash_entries
  drop constraint if exists cash_entries_entry_origin_check,
  drop constraint if exists cash_entries_exclusive_source_link_check;

alter table public.cash_entries
  add constraint cash_entries_entry_origin_check check (
    entry_origin in (
      'acquisition_supplier',
      'acquisition_freight',
      'direct_item_cost',
      'general_expense',
      'reservation_receipt',
      'reservation_refund',
      'sale_receipt',
      'sale_fee_settlement',
      'sale_freight_settlement',
      'exchange_boot_receipt'
    )
  ),
  add constraint cash_entries_exchange_fkey
    foreign key (company_id, origin_exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict,
  add constraint cash_entries_exchange_boot_settlement_fkey
    foreign key (company_id, exchange_boot_settlement_id)
    references public.exchange_boot_settlements(company_id, id)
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
      and origin_sale_id is null
      and sale_receipt_id is null
      and sale_charge_settlement_id is null
      and origin_exchange_id is null
      and exchange_boot_settlement_id is null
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
      and origin_sale_id is null
      and sale_receipt_id is null
      and sale_charge_settlement_id is null
      and origin_exchange_id is null
      and exchange_boot_settlement_id is null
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
      and origin_sale_id is null
      and sale_receipt_id is null
      and sale_charge_settlement_id is null
      and origin_exchange_id is null
      and exchange_boot_settlement_id is null
    )
    or (
      entry_origin = 'sale_receipt'
      and entry_direction = 'inflow'
      and origin_sale_id is not null
      and sale_receipt_id is not null
      and sale_charge_settlement_id is null
      and settlement_id is null
      and obligation_id is null
      and origin_acquisition_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
      and origin_reservation_id is null
      and reservation_payment_id is null
      and reservation_refund_id is null
      and origin_exchange_id is null
      and exchange_boot_settlement_id is null
    )
    or (
      entry_origin in ('sale_fee_settlement', 'sale_freight_settlement')
      and entry_direction = 'outflow'
      and origin_sale_id is not null
      and sale_charge_settlement_id is not null
      and sale_receipt_id is null
      and settlement_id is null
      and obligation_id is null
      and origin_acquisition_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
      and origin_reservation_id is null
      and reservation_payment_id is null
      and reservation_refund_id is null
      and origin_exchange_id is null
      and exchange_boot_settlement_id is null
    )
    or (
      entry_origin = 'exchange_boot_receipt'
      and entry_direction = 'inflow'
      and origin_exchange_id is not null
      and exchange_boot_settlement_id is not null
      and settlement_id is null
      and obligation_id is null
      and origin_item_id is null
      and origin_cost_entry_id is null
      and origin_reservation_id is null
      and reservation_payment_id is null
      and reservation_refund_id is null
      and origin_sale_id is null
      and sale_receipt_id is null
      and sale_charge_settlement_id is null
    )
  );

create unique index idx_cash_entries_unique_exchange_boot_settlement
  on public.cash_entries (company_id, exchange_boot_settlement_id)
  where exchange_boot_settlement_id is not null;

create index idx_cash_entries_company_exchange
  on public.cash_entries (company_id, origin_exchange_id)
  where origin_exchange_id is not null;

-- ---------------------------------------------------------------------------
-- 8. Evolução aditiva de public.sale_lines (custo carregado de troca sem duplicar volta)
-- ---------------------------------------------------------------------------
alter table public.sale_lines
  add column if not exists origin_exchange_id uuid null;

alter table public.sale_lines
  drop constraint if exists sale_lines_cost_origin_check,
  drop constraint if exists sale_lines_cost_consistency_check;

alter table public.sale_lines
  add constraint sale_lines_exchange_fkey
    foreign key (company_id, origin_exchange_id)
    references public.exchanges(company_id, id)
    on delete restrict,
  add constraint sale_lines_cost_origin_check check (
    cost_origin in (
      'acquisition_allocation',
      'acquisition_plus_direct_costs',
      'exchange_carried_cost',
      'exchange_carried_plus_direct_costs',
      'direct_costs_without_base',
      'unknown'
    )
  ),
  add constraint sale_lines_cost_consistency_check check (
    (
      cost_state = 'known'
      and allocated_cost_cents is not null
      and total_cost_cents = allocated_cost_cents + direct_cost_cents
      and profit_cents = net_revenue_amount_cents - total_cost_cents
      and (
        (
          origin_exchange_id is null
          and (
            (direct_cost_cents = 0 and cost_origin = 'acquisition_allocation')
            or (direct_cost_cents > 0 and cost_origin = 'acquisition_plus_direct_costs')
          )
        )
        or (
          origin_exchange_id is not null
          and (
            (direct_cost_cents = 0 and cost_origin = 'exchange_carried_cost')
            or (direct_cost_cents > 0 and cost_origin = 'exchange_carried_plus_direct_costs')
          )
        )
      )
    )
    or (
      cost_state = 'unknown'
      and allocated_cost_cents is null
      and total_cost_cents is null
      and profit_cents is null
      and (
        (direct_cost_cents = 0 and cost_origin = 'unknown')
        or (direct_cost_cents > 0 and cost_origin = 'direct_costs_without_base')
      )
    )
  );

create index idx_sale_lines_company_origin_exchange
  on public.sale_lines (company_id, origin_exchange_id)
  where origin_exchange_id is not null;

-- ---------------------------------------------------------------------------
-- 9. RPC 1 (leitura SECURITY INVOKER): public.query_eligible_exchange_items
-- ---------------------------------------------------------------------------
create or replace function public.query_eligible_exchange_items(
  p_company_id uuid,
  p_search text default null,
  p_origin_acquisition_id uuid default null,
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
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
  v_limit integer;
  v_offset integer;
  v_timezone text;
  v_today date;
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
    raise exception 'active company membership required for exchange items query'
      using errcode = '42501';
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

  with direct_costs as (
    select
      ce.item_id,
      pg_catalog.count(*)::integer as entry_count,
      pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
    group by ce.item_id
  ),
  eligible as (
    select
      i.id,
      i.company_id,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      i.chain_depth,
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
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count,
      (i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0))::bigint as total_cost_cents,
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
      'declared'::text as cost_state,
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
      end as age_days
    from public.inventory_items i
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join direct_costs dc
      on dc.item_id = i.id
    where i.company_id = p_company_id
      and i.operational_status = 'available'
      and i.allocated_cost_cents is not null
      and (p_origin_acquisition_id is null or i.origin_acquisition_id = p_origin_acquisition_id)
      and (
        v_search is null
        or not exists (
          select 1
          from pg_catalog.unnest(v_patterns) as t(pat)
          where not (
            i.sku ilike t.pat escape '\'
            or i.category ilike t.pat escape '\'
            or i.title ilike t.pat escape '\'
            or coalesce(i.brand, '') ilike t.pat escape '\'
            or coalesce(i.model, '') ilike t.pat escape '\'
          )
        )
      )
  ),
  paged as (
    select
      e.*,
      pg_catalog.row_number() over (
        order by e.entry_date desc nulls last, e.sku asc, e.id asc
      ) as rn
    from eligible e
  ),
  meta as (
    select pg_catalog.count(*)::integer as total_count from eligible
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'total_count', (select total_count from meta),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', ((v_offset + v_limit) < (select total_count from meta)),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_exchange_id', p.origin_exchange_id,
            'chain_depth', p.chain_depth,
            'sku', p.sku,
            'category', p.category,
            'title', p.title,
            'brand', p.brand,
            'model', p.model,
            'serial_number', p.serial_number,
            'condition', p.condition,
            'operational_status', p.operational_status,
            'entry_date', p.entry_date,
            'currency_code', p.currency_code,
            'allocated_cost_cents', p.allocated_cost_cents,
            'direct_cost_cents', p.direct_cost_cents,
            'direct_cost_entry_count', p.direct_cost_entry_count,
            'total_cost_cents', p.total_cost_cents,
            'listed_price_cents', p.listed_price_cents,
            'notes', p.notes,
            'recorded_by_source', p.recorded_by_source,
            'created_by', p.created_by,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at,
            'version', p.version,
            'origin_title', p.origin_title,
            'origin_type', p.origin_type,
            'origin_competence_date', p.origin_competence_date,
            'origin_contracted_amount_cents', p.origin_contracted_amount_cents,
            'cost_state', p.cost_state,
            'is_physical', p.is_physical,
            'is_available', p.is_available,
            'age_state', p.age_state,
            'age_days', p.age_days
          )
          order by p.rn asc
        )
        from paged p
        where p.rn > v_offset
          and p.rn <= v_offset + v_limit
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_eligible_exchange_items(uuid, text, uuid, integer, integer)
  from public, anon, authenticated;

grant execute on function public.query_eligible_exchange_items(uuid, text, uuid, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 10. RPC 2 (leitura SECURITY INVOKER): public.get_eligible_exchange_items_by_ids
-- ---------------------------------------------------------------------------
create or replace function public.get_eligible_exchange_items_by_ids(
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
  v_unique_ids uuid[] := array[]::uuid[];
  v_id uuid;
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
    raise exception 'active company membership required for exchange items lookup'
      using errcode = '42501';
  end if;

  if p_item_ids is not null then
    foreach v_id in array p_item_ids loop
      if v_id is not null and not (v_id = any(v_unique_ids)) then
        v_unique_ids := pg_catalog.array_append(v_unique_ids, v_id);
      end if;
    end loop;
  end if;

  if coalesce(pg_catalog.array_length(v_unique_ids, 1), 0) > 100 then
    raise exception 'cannot inspect more than 100 item_ids at once'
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

  with requested as (
    select u.item_id, u.ord
    from pg_catalog.unnest(v_unique_ids) with ordinality as u(item_id, ord)
  ),
  direct_costs as (
    select
      ce.item_id,
      pg_catalog.count(*)::integer as entry_count,
      pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
      and ce.item_id = any(v_unique_ids)
    group by ce.item_id
  ),
  joined as (
    select
      r.ord,
      r.item_id as requested_item_id,
      i.id,
      i.company_id,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      i.chain_depth,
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
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count,
      case
        when i.allocated_cost_cents is null then null::bigint
        else (i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0))::bigint
      end as total_cost_cents,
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
        when i.id is null then false
        when i.operational_status = 'available' and i.allocated_cost_cents is not null then true
        else false
      end as is_eligible,
      case
        when i.id is null then 'not_found'
        when i.operational_status = 'reserved' then 'reserved'
        when i.operational_status in ('sold', 'traded', 'discarded') then 'already_exited'
        when i.operational_status <> 'available' then 'not_available'
        when i.allocated_cost_cents is null then 'unknown_cost_pending_decision'
        else null::text
      end as ineligibility_reason,
      case
        when i.id is not null and i.operational_status = 'available' and i.allocated_cost_cents is null
          then 'D-07'::text
        else null::text
      end as pending_decision_id,
      case
        when i.id is null then 'Unidade não encontrada na empresa selecionada'
        when i.operational_status = 'reserved' then 'Unidade reservada (concorre com NEG-01 — libere ou converta a reserva antes)'
        when i.operational_status in ('sold', 'traded', 'discarded') then 'Unidade já possui saída definitiva (vendida, trocada ou descartada)'
        when i.operational_status <> 'available' then 'Unidade precisa estar com situação "Disponível" para sair em troca'
        when i.allocated_cost_cents is null then 'Unidade com custo-base desconhecido/pendente — bloqueada até definição de regra'
        else null::text
      end as ineligibility_message,
      case
        when i.entry_date is null then 'no_entry_date'
        when i.entry_date > v_today then 'future_entry_date'
        else 'known'
      end as age_state,
      case
        when i.entry_date is null or i.entry_date > v_today then null::integer
        else (v_today - i.entry_date)::integer
      end as age_days
    from requested r
    left join public.inventory_items i
      on i.company_id = p_company_id and i.id = r.item_id
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join direct_costs dc
      on dc.item_id = i.id
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', j.id,
            'company_id', j.company_id,
            'origin_acquisition_id', j.origin_acquisition_id,
            'origin_exchange_id', j.origin_exchange_id,
            'chain_depth', j.chain_depth,
            'sku', j.sku,
            'category', j.category,
            'title', j.title,
            'brand', j.brand,
            'model', j.model,
            'serial_number', j.serial_number,
            'condition', j.condition,
            'operational_status', j.operational_status,
            'entry_date', j.entry_date,
            'currency_code', j.currency_code,
            'allocated_cost_cents', j.allocated_cost_cents,
            'direct_cost_cents', j.direct_cost_cents,
            'direct_cost_entry_count', j.direct_cost_entry_count,
            'total_cost_cents', j.total_cost_cents,
            'listed_price_cents', j.listed_price_cents,
            'notes', j.notes,
            'recorded_by_source', j.recorded_by_source,
            'created_by', j.created_by,
            'recorded_at', j.recorded_at,
            'updated_at', j.updated_at,
            'version', j.version,
            'origin_title', j.origin_title,
            'origin_type', j.origin_type,
            'origin_competence_date', j.origin_competence_date,
            'origin_contracted_amount_cents', j.origin_contracted_amount_cents,
            'cost_state', 'declared',
            'is_physical', true,
            'is_available', true,
            'age_state', j.age_state,
            'age_days', j.age_days
          )
          order by j.ord asc
        )
        from joined j
        where j.is_eligible
      ),
      '[]'::jsonb
    ),
    'ineligible_items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'item_id', j.requested_item_id,
            'sku', j.sku,
            'title', j.title,
            'operational_status', j.operational_status,
            'reason', j.ineligibility_reason,
            'pending_decision_id', j.pending_decision_id,
            'message', j.ineligibility_message
          )
          order by j.ord asc
        )
        from joined j
        where not j.is_eligible
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.get_eligible_exchange_items_by_ids(uuid, uuid[])
  from public, anon, authenticated;

grant execute on function public.get_eligible_exchange_items_by_ids(uuid, uuid[])
  to authenticated;

-- ---------------------------------------------------------------------------
-- 11. RPC 3 (leitura SECURITY INVOKER): public.review_exchange
--     Conferência autoritativa no servidor sob RLS (não confia em cálculos do cliente).
-- ---------------------------------------------------------------------------
create or replace function public.review_exchange(
  p_company_id uuid,
  p_exchange_date date,
  p_allocation_mode text default 'proportional',
  p_delivered_items jsonb default '[]'::jsonb,
  p_received_items jsonb default '[]'::jsonb,
  p_boot jsonb default '{"kind":"none"}'::jsonb,
  p_has_shared_exchange_expenses boolean default false
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant bigint := 9007199254740991;
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_now timestamptz;
  v_allocation_mode text;
  v_delivered_count integer;
  v_received_count integer;
  v_is_one_to_one boolean;
  v_idx integer;
  v_entry jsonb;
  v_item_id_text text;
  v_item_id uuid;
  v_expected_version integer;
  v_agreed_cents bigint;
  v_listed_cents bigint;
  v_manual_cost_cents bigint;
  v_manual_boot_cents bigint;
  v_item_row record;
  v_seen_delivered_ids uuid[] := array[]::uuid[];
  v_known_origin_ids uuid[] := array[]::uuid[];
  v_null_origin_count integer := 0;
  v_first_delivered_id uuid := null;
  v_delivered_allocated_sum numeric := 0;
  v_delivered_direct_sum numeric := 0;
  v_delivered_agreed_sum numeric := 0;
  v_received_agreed_sum numeric := 0;
  v_has_unknown_cost boolean := false;
  v_delivered_all_valid boolean := true;
  v_received_all_valid boolean := true;
  v_delivered_json jsonb := '[]'::jsonb;
  v_received_raw jsonb[] := array[]::jsonb[];
  v_received_agreed_arr bigint[] := array[]::bigint[];
  v_received_skus_lower text[] := array[]::text[];
  v_received_manual_costs bigint[] := array[]::bigint[];
  v_received_manual_boots bigint[] := array[]::bigint[];
  v_has_unexpected_manual boolean := false;
  v_boot_kind text;
  v_boot_amount_cents bigint := 0;
  v_boot_effective_date date := null;
  v_boot_date_text text;
  v_issues jsonb := '[]'::jsonb;
  v_origin_cost_total bigint := null;
  v_delivered_alloc_total bigint := null;
  v_delivered_direct_total bigint := null;
  v_delivered_agreed_total bigint := null;
  v_received_agreed_total bigint := null;
  v_preserved_origin_id uuid := null;
  v_traceability_kind text := null;
  v_origin_delivered_item_id uuid := null;
  v_prop_costs bigint[] := null;
  v_prop_boots bigint[] := null;
  v_alloc_costs bigint[] := null;
  v_alloc_boots bigint[] := null;
  v_w_sum numeric;
  v_base_sum numeric;
  v_base bigint;
  v_residual integer;
  v_alloc_idx integer;
  v_manual_cost_sum numeric := 0;
  v_manual_boot_sum numeric := 0;
  v_received_json jsonb := '[]'::jsonb;
  v_received_alloc_json jsonb := '[]'::jsonb;
  v_breakdown_json jsonb := null;
  v_sku text;
  v_sku_lower text;
  v_category text;
  v_title text;
  v_condition text;
  v_initial_status text;
  v_conflicting_item_id uuid;
  v_dup_sku boolean;
  v_sku_available boolean;
  v_line_origin_cost bigint;
  v_line_boot bigint;
  v_line_carried bigint;
  v_num_text text;
  v_eligible boolean;
  v_inelig_reason text;
  v_version_matches boolean;
  v_carried_total bigint;
  v_received_side_agreed numeric;
  v_agreed_diff bigint;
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
    raise exception 'active company membership required for exchange review'
      using errcode = '42501';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  v_now := pg_catalog.now();
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  v_allocation_mode := coalesce(nullif(pg_catalog.btrim(coalesce(p_allocation_mode, '')), ''), 'proportional');
  if v_allocation_mode not in ('proportional', 'manual') then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Modo de rateio inválido; use "proportional" ou "manual".'
      )
    );
    v_allocation_mode := 'proportional';
  end if;

  if p_exchange_date is null or p_exchange_date < date '1970-01-01' then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Data da troca obrigatória e válida (YYYY-MM-DD).'
      )
    );
  elsif p_exchange_date > v_today then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'A data da troca (' || p_exchange_date::text || ') não pode ser futura em relação à data de negócio da empresa (' || v_today::text || ').'
      )
    );
  end if;

  if coalesce(p_has_shared_exchange_expenses, false) then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'pending_decision',
        'reason', 'shared_exchange_expense_pending_d05_d07',
        'pending_decision_id', 'D-07',
        'message', 'Despesas compartilhadas na troca aguardam aprovação de D-05/D-07 por Cássio.'
      )
    );
  end if;

  if p_delivered_items is null or pg_catalog.jsonb_typeof(p_delivered_items) <> 'array' then
    v_delivered_count := 0;
  else
    v_delivered_count := pg_catalog.jsonb_array_length(p_delivered_items);
  end if;

  if p_received_items is null or pg_catalog.jsonb_typeof(p_received_items) <> 'array' then
    v_received_count := 0;
  else
    v_received_count := pg_catalog.jsonb_array_length(p_received_items);
  end if;

  if v_delivered_count < 1 then
    v_delivered_all_valid := false;
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Informe ao menos uma unidade física entregue na troca.'
      )
    );
  end if;

  if v_received_count < 1 then
    v_received_all_valid := false;
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Informe ao menos uma unidade física recebida na troca.'
      )
    );
  end if;

  v_is_one_to_one := (v_delivered_count = 1 and v_received_count = 1);

  -- Valida volta (boot)
  if p_boot is null or pg_catalog.jsonb_typeof(p_boot) <> 'object' then
    v_boot_kind := 'none';
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Dados da volta em dinheiro inválidos.'
      )
    );
  else
    v_boot_kind := pg_catalog.btrim(coalesce(p_boot ->> 'kind', ''));
    if v_boot_kind = 'none' then
      v_boot_amount_cents := 0;
      v_boot_effective_date := null;
    elsif v_boot_kind = 'paid_now' then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'pending_decision',
          'reason', 'boot_paid_pending_decision',
          'pending_decision_id', 'D-22',
          'message', 'Volta paga pelo negócio aguarda definição de composição de capital e tratamento em D-07/D-22.'
        )
      );
    elsif v_boot_kind = 'deferred' then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'pending_decision',
          'reason', 'boot_deferred_pending_d07',
          'pending_decision_id', 'D-07',
          'message', 'Volta pendente ou a receber em data posterior aguarda aprovação dos complementos de D-07 por Cássio.'
        )
      );
    elsif v_boot_kind = 'received_now' then
      v_num_text := p_boot ->> 'amount_cents';
      if v_num_text is null or v_num_text !~ '^[0-9]+$' then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Valor da volta recebida deve ser inteiro em centavos.'
          )
        );
      else
        begin
          v_boot_amount_cents := v_num_text::bigint;
          if v_boot_amount_cents <= 0 or v_boot_amount_cents > c_max_safe_cents then
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Quando houver volta recebida, informe valor maior que zero; para troca sem volta, use boot.kind = "none".'
              )
            );
          end if;
        exception when others then
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Valor da volta recebida fora da faixa segura.'
            )
          );
        end;
      end if;

      v_boot_date_text := pg_catalog.btrim(coalesce(p_boot ->> 'effective_date', ''));
      if v_boot_date_text = '' then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Quando houver volta recebida, a data efetiva de caixa é obrigatória e não é inferida da data da troca.'
          )
        );
      elsif v_boot_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Data efetiva da volta inválida (use YYYY-MM-DD).'
          )
        );
      else
        begin
          v_boot_effective_date := v_boot_date_text::date;
          if v_boot_effective_date < date '1970-01-01' then
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Data efetiva da volta fora do intervalo válido.'
              )
            );
          elsif v_boot_effective_date > v_today then
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'A data efetiva da volta (' || v_boot_effective_date::text || ') não pode ser futura em relação à data de negócio da empresa (' || v_today::text || ').'
              )
            );
          end if;
        exception when others then
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Data efetiva da volta inexistente no calendário.'
            )
          );
        end;
      end if;
    else
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Tipo de volta inválido.'
        )
      );
    end if;
  end if;

  -- Inspeciona unidades entregues a partir do estado real no banco (RLS ativa)
  for v_idx in 1..v_delivered_count loop
    v_entry := p_delivered_items -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      v_delivered_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade entregue ' || v_idx || ' inválida.'
        )
      );
      continue;
    end if;

    v_item_id_text := pg_catalog.btrim(coalesce(v_entry ->> 'item_id', ''));
    begin
      v_item_id := v_item_id_text::uuid;
    exception when others then
      v_delivered_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade entregue ' || v_idx || ' exige UUID válido.'
        )
      );
      continue;
    end;

    if v_idx = 1 then
      v_first_delivered_id := v_item_id;
    end if;

    if v_item_id = any(v_seen_delivered_ids) then
      v_delivered_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'A unidade entregue "' || v_item_id::text || '" foi informada em duplicidade na mesma troca.'
        )
      );
      continue;
    end if;
    v_seen_delivered_ids := pg_catalog.array_append(v_seen_delivered_ids, v_item_id);

    v_num_text := v_entry ->> 'agreed_value_cents';
    v_agreed_cents := 0;
    if v_num_text is null or v_num_text !~ '^[0-9]+$' then
      v_delivered_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Valor atribuído da unidade entregue ' || v_idx || ' inválido.'
        )
      );
    else
      begin
        v_agreed_cents := v_num_text::bigint;
        if v_agreed_cents < 0 or v_agreed_cents > c_max_safe_cents then
          v_delivered_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Valor atribuído da unidade entregue ' || v_idx || ' fora da faixa segura.'
            )
          );
        end if;
      exception when others then
        v_delivered_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Valor atribuído da unidade entregue ' || v_idx || ' fora da faixa segura.'
          )
        );
      end;
    end if;

    v_expected_version := null;
    if (v_entry ? 'expected_version') and pg_catalog.jsonb_typeof(v_entry -> 'expected_version') <> 'null' then
      v_num_text := v_entry ->> 'expected_version';
      if v_num_text ~ '^[0-9]+$' then
        begin
          v_expected_version := v_num_text::integer;
          if v_expected_version < 1 then
            v_delivered_all_valid := false;
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Versão esperada da unidade entregue ' || v_idx || ' deve ser >= 1.'
              )
            );
          end if;
        exception when others then
          v_delivered_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Versão esperada da unidade entregue ' || v_idx || ' inválida.'
            )
          );
        end;
      else
        v_delivered_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Versão esperada da unidade entregue ' || v_idx || ' inválida.'
          )
        );
      end if;
    end if;

    select
      i.id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      i.operational_status,
      i.version,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      i.chain_depth,
      i.entry_date,
      i.allocated_cost_cents,
      i.listed_price_cents,
      a.title as acq_title,
      a.acquisition_type as acq_type,
      a.competence_date as acq_competence_date,
      a.contracted_amount_cents as acq_contracted_amount_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count
    into v_item_row
    from public.inventory_items i
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join lateral (
      select
        coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents,
        pg_catalog.count(*)::integer as entry_count
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    where i.company_id = p_company_id
      and i.id = v_item_id;

    if not found then
      v_delivered_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade entregue não encontrada na empresa selecionada.'
        )
      );
      continue;
    end if;

    v_version_matches := (v_expected_version is null or v_item_row.version = v_expected_version);
    if not v_version_matches then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'A unidade "' || v_item_row.sku || '" foi alterada concorrentemente (versão atual ' || v_item_row.version || '). Recarregue a revisão.'
        )
      );
    end if;

    if v_item_row.operational_status = 'reserved' then
      v_eligible := false;
      v_inelig_reason := 'reserved';
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade "' || v_item_row.sku || '" está reservada (concorre com NEG-01 — libere ou converta a reserva antes).'
        )
      );
    elsif v_item_row.operational_status in ('sold', 'traded', 'discarded') then
      v_eligible := false;
      v_inelig_reason := 'already_exited';
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade "' || v_item_row.sku || '" já possui saída definitiva.'
        )
      );
    elsif v_item_row.operational_status <> 'available' then
      v_eligible := false;
      v_inelig_reason := 'not_available';
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade "' || v_item_row.sku || '" precisa estar com situação "Disponível" para sair em troca.'
        )
      );
    elsif v_item_row.allocated_cost_cents is null then
      v_eligible := false;
      v_inelig_reason := 'unknown_cost_pending_decision';
      v_has_unknown_cost := true;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'pending_decision',
          'reason', 'unknown_origin_cost_pending_decision',
          'pending_decision_id', 'D-07',
          'message', 'Troca de unidade com custo-base nulo/pendente não está fechada no recorte aprovado.'
        )
      );
    else
      v_eligible := true;
      v_inelig_reason := null;
    end if;

    -- Valida saída anterior à entrada conhecida (nunca pressupõe quando entry_date é nula)
    if p_exchange_date is not null and v_item_row.entry_date is not null and p_exchange_date < v_item_row.entry_date then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'A data da troca (' || p_exchange_date::text || ') não pode ser anterior à data de entrada conhecida (' || v_item_row.entry_date::text || ') da unidade "' || v_item_row.sku || '".'
        )
      );
    end if;

    if v_item_row.origin_acquisition_id is null then
      v_null_origin_count := v_null_origin_count + 1;
    elsif not (v_item_row.origin_acquisition_id = any(v_known_origin_ids)) then
      v_known_origin_ids := pg_catalog.array_append(v_known_origin_ids, v_item_row.origin_acquisition_id);
    end if;

    if v_item_row.allocated_cost_cents is not null then
      v_delivered_allocated_sum := v_delivered_allocated_sum + v_item_row.allocated_cost_cents::numeric;
      v_delivered_direct_sum := v_delivered_direct_sum + v_item_row.direct_cost_cents::numeric;
    end if;
    v_delivered_agreed_sum := v_delivered_agreed_sum + v_agreed_cents::numeric;

    v_delivered_json := v_delivered_json || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_row.id,
        'sku', v_item_row.sku,
        'title', v_item_row.title,
        'category', v_item_row.category,
        'condition', v_item_row.condition,
        'operational_status', v_item_row.operational_status,
        'current_version', v_item_row.version,
        'version_matches_expected', v_version_matches,
        'origin_acquisition', case
          when v_item_row.origin_acquisition_id is null then null::jsonb
          else pg_catalog.jsonb_build_object(
            'acquisition_id', v_item_row.origin_acquisition_id,
            'title', v_item_row.acq_title,
            'acquisition_type', v_item_row.acq_type,
            'competence_date', v_item_row.acq_competence_date,
            'contracted_amount_cents', v_item_row.acq_contracted_amount_cents
          )
        end,
        'prior_origin_exchange_id', v_item_row.origin_exchange_id,
        'prior_chain_depth', v_item_row.chain_depth,
        'item_entry_date', v_item_row.entry_date,
        'allocated_cost_cents', v_item_row.allocated_cost_cents,
        'direct_cost_cents', v_item_row.direct_cost_cents,
        'direct_cost_entry_count', v_item_row.direct_cost_entry_count,
        'origin_cost_basis_cents', case
          when v_item_row.allocated_cost_cents is null then null::bigint
          else v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents
        end,
        'listed_price_cents', v_item_row.listed_price_cents,
        'agreed_value_cents', v_agreed_cents,
        'eligible', v_eligible,
        'ineligibility_reason', v_inelig_reason
      )
    );
  end loop;

  -- Regra de origem P1.2
  if not v_is_one_to_one and v_delivered_count > 0 and v_received_count > 0 then
    if v_null_origin_count > 0 then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'pending_decision',
          'reason', 'unknown_origin_acquisition_for_multi_exchange_pending_d07',
          'pending_decision_id', 'D-07',
          'message', 'Troca com múltiplas unidades no recorte aprovado exige origem de aquisição conhecida e idêntica em todas as unidades entregues; origens nulas não são tratadas como um único lote (aguarda complementos de D-07).'
        )
      );
    end if;
    if coalesce(pg_catalog.array_length(v_known_origin_ids, 1), 0) > 1 then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'pending_decision',
          'reason', 'multi_origin_pending_d07',
          'pending_decision_id', 'D-07',
          'message', 'Troca combinando unidades entregues de lotes de aquisição distintos aguarda definição dos complementos de D-07 por Cássio.'
        )
      );
    end if;
    if v_null_origin_count = 0 and coalesce(pg_catalog.array_length(v_known_origin_ids, 1), 0) = 1 then
      v_preserved_origin_id := v_known_origin_ids[1];
      v_traceability_kind := 'acquisition';
      v_origin_delivered_item_id := null;
    end if;
  elsif v_is_one_to_one then
    if coalesce(pg_catalog.array_length(v_known_origin_ids, 1), 0) = 1 then
      v_preserved_origin_id := v_known_origin_ids[1];
      v_traceability_kind := 'acquisition';
      v_origin_delivered_item_id := null;
    elsif v_null_origin_count = 1 and v_first_delivered_id is not null then
      v_preserved_origin_id := null;
      v_traceability_kind := 'delivered_item_only';
      v_origin_delivered_item_id := v_first_delivered_id;
    end if;
  end if;

  -- Inspeciona unidades recebidas e colisões de SKU case-insensitive
  for v_idx in 1..v_received_count loop
    v_entry := p_received_items -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Unidade recebida ' || v_idx || ' inválida.'
        )
      );
      continue;
    end if;

    v_sku := pg_catalog.btrim(coalesce(v_entry ->> 'sku', ''));
    v_sku_lower := pg_catalog.lower(v_sku);
    v_category := pg_catalog.btrim(coalesce(v_entry ->> 'category', ''));
    v_title := pg_catalog.btrim(coalesce(v_entry ->> 'title', ''));
    v_condition := pg_catalog.btrim(coalesce(v_entry ->> 'condition', ''));
    v_initial_status := pg_catalog.btrim(coalesce(v_entry ->> 'initial_operational_status', ''));

    if pg_catalog.char_length(v_sku) not between 1 and 64 then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'SKU da unidade recebida ' || v_idx || ' deve ter entre 1 e 64 caracteres.'
        )
      );
    end if;

    if pg_catalog.char_length(v_category) not between 1 and 80 then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Categoria da unidade recebida ' || v_idx || ' deve ter entre 1 e 80 caracteres.'
        )
      );
    end if;

    if pg_catalog.char_length(v_title) not between 1 and 160 then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Título da unidade recebida ' || v_idx || ' deve ter entre 1 e 160 caracteres.'
        )
      );
    end if;

    if v_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown') then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Condição física da unidade recebida ' || v_idx || ' inválida.'
        )
      );
    end if;

    if v_initial_status not in ('pending_inspection', 'available') then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Situação inicial da unidade recebida ' || v_idx || ' deve ser "pending_inspection" ou "available".'
        )
      );
    end if;

    v_dup_sku := (v_sku_lower <> '' and v_sku_lower = any(v_received_skus_lower));
    if v_dup_sku then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'SKU "' || v_sku || '" repetido entre as unidades recebidas na mesma troca.'
        )
      );
    end if;
    v_received_skus_lower := pg_catalog.array_append(v_received_skus_lower, v_sku_lower);

    v_conflicting_item_id := null;
    if v_sku_lower <> '' then
      select i.id
      into v_conflicting_item_id
      from public.inventory_items i
      where i.company_id = p_company_id
        and pg_catalog.lower(i.sku) = v_sku_lower
      limit 1;
    end if;

    v_sku_available := (v_sku_lower <> '' and v_conflicting_item_id is null and not v_dup_sku);
    if v_conflicting_item_id is not null then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Já existe unidade cadastrada com o SKU "' || v_sku || '" nesta empresa.'
        )
      );
    end if;

    v_num_text := v_entry ->> 'agreed_value_cents';
    v_agreed_cents := 0;
    if v_num_text is null or v_num_text !~ '^[0-9]+$' then
      v_received_all_valid := false;
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Valor atribuído da unidade recebida ' || v_idx || ' inválido.'
        )
      );
    else
      begin
        v_agreed_cents := v_num_text::bigint;
        if v_agreed_cents < 0 or v_agreed_cents > c_max_safe_cents then
          v_received_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Valor atribuído da unidade recebida ' || v_idx || ' fora da faixa segura.'
            )
          );
        end if;
      exception when others then
        v_received_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Valor atribuído da unidade recebida ' || v_idx || ' fora da faixa segura.'
          )
        );
      end;
    end if;

    v_listed_cents := null;
    if (v_entry ? 'listed_price_cents') and pg_catalog.jsonb_typeof(v_entry -> 'listed_price_cents') <> 'null' then
      v_num_text := v_entry ->> 'listed_price_cents';
      if v_num_text !~ '^[0-9]+$' then
        v_received_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Preço anunciado da unidade recebida ' || v_idx || ' inválido.'
          )
        );
      else
        begin
          v_listed_cents := v_num_text::bigint;
          if v_listed_cents < 0 or v_listed_cents > c_max_safe_cents then
            v_received_all_valid := false;
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Preço anunciado da unidade recebida ' || v_idx || ' fora da faixa segura.'
              )
            );
          end if;
        exception when others then
          v_received_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Preço anunciado da unidade recebida ' || v_idx || ' fora da faixa segura.'
            )
          );
        end;
      end if;
    end if;

    v_manual_cost_cents := null;
    if (v_entry ? 'manual_allocated_origin_cost_cents') and pg_catalog.jsonb_typeof(v_entry -> 'manual_allocated_origin_cost_cents') <> 'null' then
      v_num_text := v_entry ->> 'manual_allocated_origin_cost_cents';
      if v_num_text ~ '^[0-9]+$' then
        begin
          v_manual_cost_cents := v_num_text::bigint;
          if v_manual_cost_cents < 0 or v_manual_cost_cents > c_max_safe_cents then
            v_manual_cost_cents := null;
            v_received_all_valid := false;
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Custo manual da unidade recebida ' || v_idx || ' fora da faixa segura.'
              )
            );
          end if;
        exception when others then
          v_manual_cost_cents := null;
          v_received_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Custo manual da unidade recebida ' || v_idx || ' fora da faixa segura.'
            )
          );
        end;
      else
        v_received_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Custo manual da unidade recebida ' || v_idx || ' inválido.'
          )
        );
      end if;
    end if;

    v_manual_boot_cents := null;
    if (v_entry ? 'manual_allocated_boot_received_cents') and pg_catalog.jsonb_typeof(v_entry -> 'manual_allocated_boot_received_cents') <> 'null' then
      v_num_text := v_entry ->> 'manual_allocated_boot_received_cents';
      if v_num_text ~ '^[0-9]+$' then
        begin
          v_manual_boot_cents := v_num_text::bigint;
          if v_manual_boot_cents < 0 or v_manual_boot_cents > c_max_safe_cents then
            v_manual_boot_cents := null;
            v_received_all_valid := false;
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Volta manual da unidade recebida ' || v_idx || ' fora da faixa segura.'
              )
            );
          end if;
        exception when others then
          v_manual_boot_cents := null;
          v_received_all_valid := false;
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Volta manual da unidade recebida ' || v_idx || ' fora da faixa segura.'
            )
          );
        end;
      else
        v_received_all_valid := false;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Volta manual da unidade recebida ' || v_idx || ' inválida.'
          )
        );
      end if;
    end if;

    if v_allocation_mode = 'proportional' and (v_manual_cost_cents is not null or v_manual_boot_cents is not null) then
      v_has_unexpected_manual := true;
    end if;

    v_received_agreed_arr := pg_catalog.array_append(v_received_agreed_arr, v_agreed_cents);
    v_received_manual_costs := pg_catalog.array_append(v_received_manual_costs, v_manual_cost_cents);
    v_received_manual_boots := pg_catalog.array_append(v_received_manual_boots, v_manual_boot_cents);
    v_received_agreed_sum := v_received_agreed_sum + v_agreed_cents::numeric;

    v_received_raw := pg_catalog.array_append(
      v_received_raw,
      pg_catalog.jsonb_build_object(
        'line_index', v_idx - 1,
        'sku', v_sku,
        'sku_available', v_sku_available,
        'conflicting_item_id', v_conflicting_item_id,
        'duplicate_sku_in_draft', v_dup_sku,
        'category', v_category,
        'title', v_title,
        'condition', v_condition,
        'initial_operational_status', v_initial_status,
        'agreed_value_cents', v_agreed_cents,
        'listed_price_cents', v_listed_cents
      )
    );
  end loop;

  if v_has_unexpected_manual then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Para aplicar ajustes manuais de custo ou volta na conferência, selecione allocationMode = "manual".'
      )
    );
  end if;

  -- Totais de custo e valores atribuídos
  if v_delivered_all_valid and not v_has_unknown_cost and v_delivered_count > 0 then
    if v_delivered_allocated_sum > c_max_safe_cents::numeric
      or v_delivered_direct_sum > c_max_safe_cents::numeric
      or (v_delivered_allocated_sum + v_delivered_direct_sum) > c_max_safe_cents::numeric
    then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'Custo total de origem da troca excede a faixa segura em centavos.'
        )
      );
    else
      v_delivered_alloc_total := v_delivered_allocated_sum::bigint;
      v_delivered_direct_total := v_delivered_direct_sum::bigint;
      v_origin_cost_total := (v_delivered_allocated_sum + v_delivered_direct_sum)::bigint;
    end if;
  end if;

  if v_delivered_agreed_sum > c_max_safe_cents::numeric then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Soma dos valores atribuídos entregues excede a faixa segura.'
      )
    );
  else
    v_delivered_agreed_total := v_delivered_agreed_sum::bigint;
  end if;

  if v_received_agreed_sum > c_max_safe_cents::numeric then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'validation',
        'reason', 'validation',
        'pending_decision_id', null,
        'message', 'Soma dos valores atribuídos recebidos excede a faixa segura.'
      )
    );
  else
    v_received_agreed_total := v_received_agreed_sum::bigint;
  end if;

  if v_boot_kind = 'received_now' and v_origin_cost_total is not null and v_boot_amount_cents > v_origin_cost_total then
    v_issues := v_issues || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'kind', 'pending_decision',
        'reason', 'boot_exceeds_origin_cost_pending_d07',
        'pending_decision_id', 'D-07',
        'message', 'Volta recebida superior ao custo de origem (no total ou em uma unidade recebida) aguarda aprovação dos complementos de D-07 por Cássio.'
      )
    );
  end if;

  -- Calcula rateio proporcional padrão (inline por SECURITY INVOKER) e valida manual
  if v_origin_cost_total is not null
    and v_received_all_valid
    and v_received_count > 0
    and v_boot_kind in ('none', 'received_now')
    and v_boot_amount_cents <= v_origin_cost_total
  then
    if v_received_count = 1 or coalesce(v_received_agreed_total, 0) > 0 then
      -- Rateio proporcional de custo
      v_prop_costs := pg_catalog.array_fill(0::bigint, array[v_received_count]);
      v_prop_boots := pg_catalog.array_fill(0::bigint, array[v_received_count]);
      if v_received_count = 1 then
        v_prop_costs[1] := v_origin_cost_total;
        v_prop_boots[1] := v_boot_amount_cents;
      else
        v_w_sum := v_received_agreed_total::numeric;
        if v_origin_cost_total > 0 then
          v_base_sum := 0;
          for v_idx in 1..v_received_count loop
            if v_received_agreed_arr[v_idx] > 0 then
              v_base := pg_catalog.trunc((v_origin_cost_total::numeric * v_received_agreed_arr[v_idx]::numeric) / v_w_sum)::bigint;
              v_prop_costs[v_idx] := v_base;
              v_base_sum := v_base_sum + v_base::numeric;
            end if;
          end loop;
          v_residual := (v_origin_cost_total::numeric - v_base_sum)::integer;
          if v_residual > 0 then
            for v_alloc_idx in
              select u.ord::integer
              from pg_catalog.unnest(v_received_agreed_arr) with ordinality as u(w, ord)
              where u.w > 0
              order by pg_catalog.mod(v_origin_cost_total::numeric * u.w::numeric, v_w_sum) desc, u.ord asc
              limit v_residual
            loop
              v_prop_costs[v_alloc_idx] := v_prop_costs[v_alloc_idx] + 1;
            end loop;
          end if;
        end if;

        if v_boot_amount_cents > 0 then
          v_base_sum := 0;
          for v_idx in 1..v_received_count loop
            if v_received_agreed_arr[v_idx] > 0 then
              v_base := pg_catalog.trunc((v_boot_amount_cents::numeric * v_received_agreed_arr[v_idx]::numeric) / v_w_sum)::bigint;
              v_prop_boots[v_idx] := v_base;
              v_base_sum := v_base_sum + v_base::numeric;
            end if;
          end loop;
          v_residual := (v_boot_amount_cents::numeric - v_base_sum)::integer;
          if v_residual > 0 then
            for v_alloc_idx in
              select u.ord::integer
              from pg_catalog.unnest(v_received_agreed_arr) with ordinality as u(w, ord)
              where u.w > 0
              order by pg_catalog.mod(v_boot_amount_cents::numeric * u.w::numeric, v_w_sum) desc, u.ord asc
              limit v_residual
            loop
              v_prop_boots[v_alloc_idx] := v_prop_boots[v_alloc_idx] + 1;
            end loop;
          end if;
        end if;
      end if;
    end if;

    if v_allocation_mode = 'proportional' then
      if v_prop_costs is null or v_prop_boots is null then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'Para rateio proporcional entre várias unidades recebidas, informe valores atribuídos cuja soma seja maior que zero ou use ajuste manual.'
          )
        );
      else
        v_alloc_costs := v_prop_costs;
        v_alloc_boots := v_prop_boots;
      end if;
    else
      v_alloc_costs := array[]::bigint[];
      v_alloc_boots := array[]::bigint[];
      v_manual_cost_sum := 0;
      v_manual_boot_sum := 0;
      for v_idx in 1..v_received_count loop
        if v_received_manual_costs[v_idx] is null then
          v_alloc_costs := pg_catalog.array_append(v_alloc_costs, null::bigint);
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Informe o custo de origem manual da unidade recebida ' || v_idx || '.'
            )
          );
        else
          v_alloc_costs := pg_catalog.array_append(v_alloc_costs, v_received_manual_costs[v_idx]);
          v_manual_cost_sum := v_manual_cost_sum + v_received_manual_costs[v_idx]::numeric;
        end if;

        if v_boot_kind = 'none' then
          if v_received_manual_boots[v_idx] is not null and v_received_manual_boots[v_idx] <> 0 then
            v_alloc_boots := pg_catalog.array_append(v_alloc_boots, null::bigint);
            v_issues := v_issues || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object(
                'kind', 'validation',
                'reason', 'validation',
                'pending_decision_id', null,
                'message', 'Troca sem volta não admite alocação manual de volta diferente de zero.'
              )
            );
          else
            v_alloc_boots := pg_catalog.array_append(v_alloc_boots, 0::bigint);
          end if;
        elsif v_boot_amount_cents <= 0 then
          v_alloc_boots := pg_catalog.array_append(v_alloc_boots, null::bigint);
        elsif v_received_manual_boots[v_idx] is null then
          v_alloc_boots := pg_catalog.array_append(v_alloc_boots, null::bigint);
          v_issues := v_issues || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'kind', 'validation',
              'reason', 'validation',
              'pending_decision_id', null,
              'message', 'Informe a parcela manual da volta da unidade recebida ' || v_idx || '.'
            )
          );
        else
          v_alloc_boots := pg_catalog.array_append(v_alloc_boots, v_received_manual_boots[v_idx]);
          v_manual_boot_sum := v_manual_boot_sum + v_received_manual_boots[v_idx]::numeric;
        end if;
      end loop;

      if not (null::bigint = any(v_alloc_costs))
        and coalesce(pg_catalog.array_length(v_alloc_costs, 1), 0) = v_received_count
        and v_manual_cost_sum <> v_origin_cost_total::numeric
      then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'A soma manual dos custos atribuídos (' || v_manual_cost_sum::text || ' centavos) deve fechar exatamente o custo de origem total (' || v_origin_cost_total::text || ' centavos).'
          )
        );
        v_alloc_costs := null;
      end if;

      if not (null::bigint = any(v_alloc_boots))
        and coalesce(pg_catalog.array_length(v_alloc_boots, 1), 0) = v_received_count
        and v_manual_boot_sum <> v_boot_amount_cents::numeric
      then
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'validation',
            'reason', 'validation',
            'pending_decision_id', null,
            'message', 'A soma manual da volta atribuída (' || v_manual_boot_sum::text || ' centavos) deve fechar exatamente a volta recebida (' || v_boot_amount_cents::text || ' centavos).'
          )
        );
        v_alloc_boots := null;
      end if;
    end if;
  end if;

  -- Monta linhas recebidas revisadas e verifica excesso de volta por linha
  for v_idx in 1..coalesce(pg_catalog.array_length(v_received_raw, 1), 0) loop
    v_line_origin_cost := case
      when v_alloc_costs is not null and pg_catalog.array_length(v_alloc_costs, 1) >= v_idx then v_alloc_costs[v_idx]
      else null::bigint
    end;
    v_line_boot := case
      when v_alloc_boots is not null and pg_catalog.array_length(v_alloc_boots, 1) >= v_idx then v_alloc_boots[v_idx]
      else null::bigint
    end;

    if v_line_origin_cost is not null and v_line_boot is not null then
      if v_line_boot > v_line_origin_cost then
        v_line_carried := null;
        v_issues := v_issues || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'kind', 'pending_decision',
            'reason', 'boot_exceeds_origin_cost_pending_d07',
            'pending_decision_id', 'D-07',
            'message', 'Unidade recebida ' || v_idx || ': Volta recebida superior ao custo de origem (no total ou em uma unidade recebida) aguarda aprovação dos complementos de D-07 por Cássio.'
          )
        );
      else
        v_line_carried := v_line_origin_cost - v_line_boot;
        v_received_alloc_json := v_received_alloc_json || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'line_index', v_idx - 1,
            'agreed_value_cents', v_received_agreed_arr[v_idx],
            'allocated_origin_cost_cents', v_line_origin_cost,
            'allocated_boot_received_cents', v_line_boot,
            'carried_cost_basis_cents', v_line_carried,
            'proportional_suggested_origin_cost_cents', case when v_prop_costs is not null then v_prop_costs[v_idx] else null::bigint end,
            'proportional_suggested_boot_received_cents', case when v_prop_boots is not null then v_prop_boots[v_idx] else null::bigint end
          )
        );
      end if;
    else
      v_line_carried := null;
    end if;

    v_received_json := v_received_json || pg_catalog.jsonb_build_array(
      v_received_raw[v_idx] || pg_catalog.jsonb_build_object(
        'allocated_origin_cost_cents', v_line_origin_cost,
        'allocated_boot_received_cents', v_line_boot,
        'carried_cost_basis_cents', v_line_carried
      )
    );
  end loop;

  -- Monta breakdown completo se não houver issues bloqueantes
  if pg_catalog.jsonb_array_length(v_issues) = 0
    and v_traceability_kind is not null
    and v_origin_cost_total is not null
    and v_delivered_agreed_total is not null
    and v_received_agreed_total is not null
  then
    v_received_side_agreed := v_received_agreed_total::numeric + v_boot_amount_cents::numeric;
    if v_received_side_agreed > c_max_safe_cents::numeric then
      v_issues := v_issues || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'kind', 'validation',
          'reason', 'validation',
          'pending_decision_id', null,
          'message', 'A soma dos valores atribuídos das unidades recebidas com a volta excede a faixa segura.'
        )
      );
    else
      v_carried_total := v_origin_cost_total - v_boot_amount_cents;
      v_agreed_diff := (v_received_side_agreed - v_delivered_agreed_total::numeric)::bigint;
      v_breakdown_json := pg_catalog.jsonb_build_object(
        'origin_scope', 'single_origin',
        'allocation_mode', v_allocation_mode,
        'allocation_confirmed_by_user', false,
        'is_one_to_one', v_is_one_to_one,
        'exchange_date', p_exchange_date,
        'creates_external_acquisition', false,
        'preserved_origin_acquisition_id', v_preserved_origin_id,
        'origin_traceability', pg_catalog.jsonb_build_object(
          'kind', v_traceability_kind,
          'origin_acquisition_id', v_preserved_origin_id,
          'origin_delivered_item_id', v_origin_delivered_item_id
        ),
        'origin_share_basis_points', 10000,
        'delivered_count', v_delivered_count,
        'received_count', v_received_count,
        'delivered_allocated_cost_total_cents', v_delivered_alloc_total,
        'delivered_direct_cost_total_cents', v_delivered_direct_total,
        'origin_cost_basis_total_cents', v_origin_cost_total,
        'boot_kind', v_boot_kind,
        'boot_received_cents', v_boot_amount_cents,
        'boot_effective_date', v_boot_effective_date,
        'creates_cash_entry', (v_boot_amount_cents > 0),
        'cash_inflow_cents', v_boot_amount_cents,
        'carried_cost_basis_total_cents', v_carried_total,
        'received_allocations', v_received_alloc_json,
        'recognized_revenue_on_exchange_cents', 0,
        'recognized_profit_on_exchange_cents', 0,
        'recovery_delta_on_exchange_cents', v_boot_amount_cents,
        'remaining_cost_to_recover_cents', v_carried_total,
        'definitive_investment_recovery_metric_status', 'pending_d22_approval',
        'post_confirmation_adjustment_policy_status', 'pending_d07_approval',
        'delivered_agreed_total_cents', v_delivered_agreed_total,
        'received_agreed_total_cents', v_received_agreed_total,
        'delivered_side_agreed_total_cents', v_delivered_agreed_total,
        'received_side_agreed_total_cents', v_received_side_agreed::bigint,
        'agreed_balance_difference_cents', v_agreed_diff,
        'agreed_values_reconcile', (v_agreed_diff = 0)
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'reviewed_at', v_now,
    'can_confirm', (pg_catalog.jsonb_array_length(v_issues) = 0 and v_breakdown_json is not null),
    'delivered_items', v_delivered_json,
    'received_items', v_received_json,
    'breakdown', v_breakdown_json,
    'blocking_issues', v_issues
  );
end;
$$;

revoke all on function public.review_exchange(uuid, date, text, jsonb, jsonb, jsonb, boolean)
  from public, anon, authenticated;

grant execute on function public.review_exchange(uuid, date, text, jsonb, jsonb, jsonb, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 12. RPC 4 (escrita atômica SECURITY DEFINER): public.confirm_exchange
-- ---------------------------------------------------------------------------
create or replace function public.confirm_exchange(
  p_company_id uuid,
  p_idempotency_key text,
  p_exchange_date date,
  p_allocation_mode text,
  p_allocation_confirmed_by_user boolean,
  p_delivered_items jsonb,
  p_received_items jsonb,
  p_boot jsonb,
  p_counterparty_name text default null,
  p_counterparty_contact text default null,
  p_evidence_summary text default null,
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
  v_timezone text;
  v_today date;
  v_now timestamptz;
  v_allocation_mode text;
  v_counterparty_name text;
  v_counterparty_contact text;
  v_evidence_summary text;
  v_notes text;
  v_delivered_count integer;
  v_received_count integer;
  v_is_one_to_one boolean;
  v_idx integer;
  v_entry jsonb;
  v_item_id_text text;
  v_item_id uuid;
  v_expected_version integer;
  v_expected_origin_cost bigint;
  v_agreed_cents bigint;
  v_listed_cents bigint;
  v_alloc_origin_input bigint;
  v_alloc_boot_input bigint;
  v_delivered_ids uuid[] := array[]::uuid[];
  v_delivered_expected_versions integer[] := array[]::integer[];
  v_delivered_expected_costs bigint[] := array[]::bigint[];
  v_delivered_agreed bigint[] := array[]::bigint[];
  v_normalized_delivered jsonb := '[]'::jsonb;
  v_rec_skus text[] := array[]::text[];
  v_rec_skus_lower text[] := array[]::text[];
  v_rec_categories text[] := array[]::text[];
  v_rec_titles text[] := array[]::text[];
  v_rec_brands text[] := array[]::text[];
  v_rec_models text[] := array[]::text[];
  v_rec_serials text[] := array[]::text[];
  v_rec_conditions text[] := array[]::text[];
  v_rec_initial_statuses text[] := array[]::text[];
  v_rec_agreed bigint[] := array[]::bigint[];
  v_rec_listed bigint[] := array[]::bigint[];
  v_rec_alloc_origin_input bigint[] := array[]::bigint[];
  v_rec_alloc_boot_input bigint[] := array[]::bigint[];
  v_rec_notes text[] := array[]::text[];
  v_normalized_received jsonb := '[]'::jsonb;
  v_boot_kind text;
  v_boot_amount_cents bigint := 0;
  v_boot_effective_date date := null;
  v_boot_date_text text;
  v_boot_payment_method text := null;
  v_boot_notes text := null;
  v_normalized_boot jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_locked_count integer := 0;
  v_item_row record;
  v_known_origin_ids uuid[] := array[]::uuid[];
  v_null_origin_count integer := 0;
  v_preserved_origin_id uuid := null;
  v_preserved_origin_title text := null;
  v_preserved_origin_comp_date date := null;
  v_traceability_kind text := null;
  v_origin_delivered_item_id uuid := null;
  v_origin_delivered_item_sku text := null;
  v_delivered_alloc_sum numeric := 0;
  v_delivered_direct_sum numeric := 0;
  v_delivered_agreed_sum numeric := 0;
  v_received_agreed_sum numeric := 0;
  v_origin_cost_total bigint;
  v_carried_cost_total bigint;
  v_max_prior_chain_depth integer := 0;
  v_new_chain_depth integer;
  v_prop_costs bigint[];
  v_prop_boots bigint[];
  v_final_costs bigint[];
  v_final_boots bigint[];
  v_manual_cost_sum numeric := 0;
  v_manual_boot_sum numeric := 0;
  v_conflicting_res_id uuid;
  v_conflicting_sku text;
  v_exchange_id uuid;
  v_exchange_recorded_at timestamptz;
  v_traded_out_event_id uuid;
  v_traded_in_event_id uuid;
  v_new_item_id uuid;
  v_boot_settlement_id uuid := null;
  v_cash_entry_id uuid := null;
  v_delivered_receipts jsonb := '[]'::jsonb;
  v_received_receipts jsonb := '[]'::jsonb;
  v_received_side_agreed numeric;
  v_agreed_diff bigint;
  v_response jsonb;
  v_sku text;
  v_sku_lower text;
  v_cat text;
  v_title text;
  v_brand text;
  v_model text;
  v_serial text;
  v_cond text;
  v_init_status text;
  v_line_notes text;
  v_line_origin_cost bigint;
  v_line_boot bigint;
  v_line_carried bigint;
  v_out_skus_label text := '';
  v_in_skus_label text := '';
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
    raise exception 'active company membership required to confirm exchange'
      using errcode = '42501';
  end if;

  if coalesce(p_allocation_confirmed_by_user, false) is not true then
    raise exception 'allocation_confirmation_required: explicit owner confirmation of exchange allocation is required'
      using errcode = 'P0423';
  end if;

  v_allocation_mode := pg_catalog.btrim(coalesce(p_allocation_mode, ''));
  if v_allocation_mode not in ('proportional', 'manual') then
    raise exception 'invalid allocation_mode: %', coalesce(p_allocation_mode, '<null>')
      using errcode = '22023';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  v_now := pg_catalog.now();
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_exchange_date is null or p_exchange_date < date '1970-01-01' then
    raise exception 'exchange_date must be a valid date >= 1970-01-01'
      using errcode = '22023';
  end if;

  if p_exchange_date > v_today then
    raise exception 'exchange_date (%) cannot exceed company business_date (%)',
      p_exchange_date, v_today
      using errcode = '22023';
  end if;

  v_counterparty_name := nullif(pg_catalog.btrim(coalesce(p_counterparty_name, '')), '');
  if v_counterparty_name is not null and pg_catalog.char_length(v_counterparty_name) > 160 then
    raise exception 'counterparty_name cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_counterparty_contact := nullif(pg_catalog.btrim(coalesce(p_counterparty_contact, '')), '');
  if v_counterparty_contact is not null and pg_catalog.char_length(v_counterparty_contact) > 160 then
    raise exception 'counterparty_contact cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_evidence_summary := nullif(pg_catalog.btrim(coalesce(p_evidence_summary, '')), '');
  if v_evidence_summary is not null and pg_catalog.char_length(v_evidence_summary) > 500 then
    raise exception 'evidence_summary cannot exceed 500 characters'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');

  -- Valida delivered_items
  if p_delivered_items is null or pg_catalog.jsonb_typeof(p_delivered_items) <> 'array' then
    raise exception 'delivered_items must be a non-empty JSON array'
      using errcode = '22023';
  end if;
  v_delivered_count := pg_catalog.jsonb_array_length(p_delivered_items);
  if v_delivered_count < 1 then
    raise exception 'delivered_items must contain at least one unit'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_delivered_count loop
    v_entry := p_delivered_items -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      raise exception 'delivered_items[%] must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_item_id_text := pg_catalog.btrim(coalesce(v_entry ->> 'item_id', ''));
    begin
      v_item_id := v_item_id_text::uuid;
    exception when others then
      raise exception 'delivered_items[%] has invalid uuid item_id', v_idx
        using errcode = '22023';
    end;

    if v_item_id = any(v_delivered_ids) then
      raise exception 'delivered_items contains duplicate item_id %', v_item_id
        using errcode = '22023';
    end if;

    v_expected_version := internal.parse_jsonb_safe_bigint(
      v_entry -> 'expected_version',
      'delivered_items[' || v_idx || '].expected_version',
      1,
      2147483647
    )::integer;

    v_expected_origin_cost := null;
    if (v_entry ? 'expected_origin_cost_basis_cents')
      and pg_catalog.jsonb_typeof(v_entry -> 'expected_origin_cost_basis_cents') <> 'null'
    then
      v_expected_origin_cost := internal.parse_jsonb_safe_bigint(
        v_entry -> 'expected_origin_cost_basis_cents',
        'delivered_items[' || v_idx || '].expected_origin_cost_basis_cents',
        0,
        c_max_safe_cents
      );
    end if;

    v_agreed_cents := internal.parse_jsonb_safe_bigint(
      v_entry -> 'agreed_value_cents',
      'delivered_items[' || v_idx || '].agreed_value_cents',
      0,
      c_max_safe_cents
    );

    v_delivered_ids := pg_catalog.array_append(v_delivered_ids, v_item_id);
    v_delivered_expected_versions := pg_catalog.array_append(v_delivered_expected_versions, v_expected_version);
    v_delivered_expected_costs := pg_catalog.array_append(v_delivered_expected_costs, v_expected_origin_cost);
    v_delivered_agreed := pg_catalog.array_append(v_delivered_agreed, v_agreed_cents);
    v_delivered_agreed_sum := v_delivered_agreed_sum + v_agreed_cents::numeric;

    v_normalized_delivered := v_normalized_delivered || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_id,
        'expected_version', v_expected_version,
        'expected_origin_cost_basis_cents', v_expected_origin_cost,
        'agreed_value_cents', v_agreed_cents
      )
    );
  end loop;

  if v_delivered_agreed_sum > c_max_safe_cents::numeric then
    raise exception 'sum of delivered agreed_value_cents exceeds safe integer range'
      using errcode = '22023';
  end if;

  -- Valida received_items
  if p_received_items is null or pg_catalog.jsonb_typeof(p_received_items) <> 'array' then
    raise exception 'received_items must be a non-empty JSON array'
      using errcode = '22023';
  end if;
  v_received_count := pg_catalog.jsonb_array_length(p_received_items);
  if v_received_count < 1 then
    raise exception 'received_items must contain at least one unit'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_received_count loop
    v_entry := p_received_items -> (v_idx - 1);
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      raise exception 'received_items[%] must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_sku := pg_catalog.btrim(coalesce(v_entry ->> 'sku', ''));
    if pg_catalog.char_length(v_sku) not between 1 and 64 then
      raise exception 'received_items[%].sku must have between 1 and 64 characters', v_idx
        using errcode = '22023';
    end if;
    v_sku_lower := pg_catalog.lower(v_sku);
    if v_sku_lower = any(v_rec_skus_lower) then
      raise exception 'sku_conflict: duplicate SKU "%" in received_items', v_sku
        using errcode = '23505', detail = 'conflicting_sku=' || v_sku;
    end if;

    v_cat := pg_catalog.btrim(coalesce(v_entry ->> 'category', ''));
    if pg_catalog.char_length(v_cat) not between 1 and 80 then
      raise exception 'received_items[%].category must have between 1 and 80 characters', v_idx
        using errcode = '22023';
    end if;

    v_title := pg_catalog.btrim(coalesce(v_entry ->> 'title', ''));
    if pg_catalog.char_length(v_title) not between 1 and 160 then
      raise exception 'received_items[%].title must have between 1 and 160 characters', v_idx
        using errcode = '22023';
    end if;

    v_brand := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'brand', '')), '');
    v_model := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'model', '')), '');
    v_serial := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'serial_number', '')), '');

    v_cond := pg_catalog.btrim(coalesce(v_entry ->> 'condition', ''));
    if v_cond not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown') then
      raise exception 'received_items[%].condition invalid: %', v_idx, v_cond
        using errcode = '22023';
    end if;

    v_init_status := pg_catalog.btrim(coalesce(v_entry ->> 'initial_operational_status', ''));
    if v_init_status not in ('pending_inspection', 'available') then
      raise exception 'received_items[%].initial_operational_status invalid: %', v_idx, v_init_status
        using errcode = '22023';
    end if;

    v_agreed_cents := internal.parse_jsonb_safe_bigint(
      v_entry -> 'agreed_value_cents',
      'received_items[' || v_idx || '].agreed_value_cents',
      0,
      c_max_safe_cents
    );

    v_listed_cents := null;
    if (v_entry ? 'listed_price_cents') and pg_catalog.jsonb_typeof(v_entry -> 'listed_price_cents') <> 'null' then
      v_listed_cents := internal.parse_jsonb_safe_bigint(
        v_entry -> 'listed_price_cents',
        'received_items[' || v_idx || '].listed_price_cents',
        0,
        c_max_safe_cents
      );
    end if;

    v_alloc_origin_input := null;
    if (v_entry ? 'allocated_origin_cost_cents')
      and pg_catalog.jsonb_typeof(v_entry -> 'allocated_origin_cost_cents') <> 'null'
    then
      v_alloc_origin_input := internal.parse_jsonb_safe_bigint(
        v_entry -> 'allocated_origin_cost_cents',
        'received_items[' || v_idx || '].allocated_origin_cost_cents',
        0,
        c_max_safe_cents
      );
    end if;

    v_alloc_boot_input := null;
    if (v_entry ? 'allocated_boot_received_cents')
      and pg_catalog.jsonb_typeof(v_entry -> 'allocated_boot_received_cents') <> 'null'
    then
      v_alloc_boot_input := internal.parse_jsonb_safe_bigint(
        v_entry -> 'allocated_boot_received_cents',
        'received_items[' || v_idx || '].allocated_boot_received_cents',
        0,
        c_max_safe_cents
      );
    end if;

    v_line_notes := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'notes', '')), '');

    v_rec_skus := pg_catalog.array_append(v_rec_skus, v_sku);
    v_rec_skus_lower := pg_catalog.array_append(v_rec_skus_lower, v_sku_lower);
    v_rec_categories := pg_catalog.array_append(v_rec_categories, v_cat);
    v_rec_titles := pg_catalog.array_append(v_rec_titles, v_title);
    v_rec_brands := pg_catalog.array_append(v_rec_brands, v_brand);
    v_rec_models := pg_catalog.array_append(v_rec_models, v_model);
    v_rec_serials := pg_catalog.array_append(v_rec_serials, v_serial);
    v_rec_conditions := pg_catalog.array_append(v_rec_conditions, v_cond);
    v_rec_initial_statuses := pg_catalog.array_append(v_rec_initial_statuses, v_init_status);
    v_rec_agreed := pg_catalog.array_append(v_rec_agreed, v_agreed_cents);
    v_rec_listed := pg_catalog.array_append(v_rec_listed, v_listed_cents);
    v_rec_alloc_origin_input := pg_catalog.array_append(v_rec_alloc_origin_input, v_alloc_origin_input);
    v_rec_alloc_boot_input := pg_catalog.array_append(v_rec_alloc_boot_input, v_alloc_boot_input);
    v_rec_notes := pg_catalog.array_append(v_rec_notes, v_line_notes);
    v_received_agreed_sum := v_received_agreed_sum + v_agreed_cents::numeric;

    v_normalized_received := v_normalized_received || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'sku', v_sku,
        'category', v_cat,
        'title', v_title,
        'brand', v_brand,
        'model', v_model,
        'serial_number', v_serial,
        'condition', v_cond,
        'initial_operational_status', v_init_status,
        'agreed_value_cents', v_agreed_cents,
        'listed_price_cents', v_listed_cents,
        'allocated_origin_cost_cents', v_alloc_origin_input,
        'allocated_boot_received_cents', v_alloc_boot_input,
        'notes', v_line_notes
      )
    );
  end loop;

  if v_received_agreed_sum > c_max_safe_cents::numeric then
    raise exception 'sum of received agreed_value_cents exceeds safe integer range'
      using errcode = '22023';
  end if;

  -- Valida volta (boot)
  if p_boot is null or pg_catalog.jsonb_typeof(p_boot) <> 'object' then
    raise exception 'boot must be a JSON object'
      using errcode = '22023';
  end if;

  v_boot_kind := pg_catalog.btrim(coalesce(p_boot ->> 'kind', ''));
  if v_boot_kind = 'paid_now' then
    raise exception 'pending_decision_scope: boot_paid_pending_decision'
      using errcode = 'P0427',
            detail = 'pending_decision_id=D-22 scope_guard_reason=boot_paid_pending_decision';
  elsif v_boot_kind = 'deferred' then
    raise exception 'pending_decision_scope: boot_deferred_pending_d07'
      using errcode = 'P0427',
            detail = 'pending_decision_id=D-07 scope_guard_reason=boot_deferred_pending_d07';
  elsif v_boot_kind = 'none' then
    v_boot_amount_cents := 0;
    v_boot_effective_date := null;
    v_boot_payment_method := null;
    v_boot_notes := null;
    v_normalized_boot := pg_catalog.jsonb_build_object('kind', 'none');
  elsif v_boot_kind = 'received_now' then
    v_boot_amount_cents := internal.parse_jsonb_safe_bigint(
      p_boot -> 'amount_cents',
      'boot.amount_cents',
      1,
      c_max_safe_cents
    );

    v_boot_date_text := pg_catalog.btrim(coalesce(p_boot ->> 'effective_date', ''));
    if v_boot_date_text = '' or v_boot_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'boot.effective_date is required in ISO YYYY-MM-DD format when boot.kind = received_now'
        using errcode = '22023';
    end if;
    begin
      v_boot_effective_date := v_boot_date_text::date;
    exception when others then
      raise exception 'boot.effective_date is not a valid calendar date: %', v_boot_date_text
        using errcode = '22023';
    end;

    if v_boot_effective_date < date '1970-01-01' then
      raise exception 'boot.effective_date (%) must be >= 1970-01-01', v_boot_effective_date
        using errcode = '22023';
    end if;

    if v_boot_effective_date > v_today then
      raise exception 'boot.effective_date (%) cannot exceed company business_date (%)',
        v_boot_effective_date, v_today
        using errcode = '22023';
    end if;

    v_boot_payment_method := nullif(pg_catalog.btrim(coalesce(p_boot ->> 'payment_method', '')), '');
    if v_boot_payment_method is not null
      and v_boot_payment_method not in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    then
      raise exception 'invalid boot.payment_method: %', v_boot_payment_method
        using errcode = '22023';
    end if;

    v_boot_notes := nullif(pg_catalog.btrim(coalesce(p_boot ->> 'notes', '')), '');
    v_normalized_boot := pg_catalog.jsonb_build_object(
      'kind', 'received_now',
      'amount_cents', v_boot_amount_cents,
      'effective_date', v_boot_effective_date,
      'payment_method', v_boot_payment_method,
      'notes', v_boot_notes
    );
  else
    raise exception 'invalid boot.kind: %', coalesce(v_boot_kind, '<null>')
      using errcode = '22023';
  end if;

  v_received_side_agreed := v_received_agreed_sum + v_boot_amount_cents::numeric;
  if v_received_side_agreed > c_max_safe_cents::numeric then
    raise exception 'sum of received agreed values plus boot exceeds safe integer range'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'exchange_date', p_exchange_date,
    'allocation_mode', v_allocation_mode,
    'allocation_confirmed_by_user', true,
    'delivered_items', v_normalized_delivered,
    'received_items', v_normalized_received,
    'boot', v_normalized_boot,
    'counterparty_name', v_counterparty_name,
    'counterparty_contact', v_counterparty_contact,
    'evidence_summary', v_evidence_summary,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'confirm_exchange',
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

  -- Lock determinístico FOR UPDATE nas unidades entregues (ordem crescente de id)
  perform i.id
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = any(v_delivered_ids)
  order by i.id asc
  for update;

  select pg_catalog.count(*)::integer
  into v_locked_count
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = any(v_delivered_ids);

  if v_locked_count <> v_delivered_count then
    raise exception 'one or more delivered inventory items were not found in company %', p_company_id
      using errcode = '23503';
  end if;

  -- Revalida cada unidade entregue a partir do snapshot travado no servidor
  for v_item_row in
    select
      inp.ord::integer as line_order,
      i.id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      i.operational_status,
      i.version,
      i.origin_acquisition_id,
      a.title as origin_acquisition_title,
      a.competence_date as origin_acquisition_competence_date,
      i.origin_exchange_id as prior_origin_exchange_id,
      i.chain_depth as prior_chain_depth,
      i.entry_date,
      i.allocated_cost_cents,
      i.listed_price_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count
    from pg_catalog.unnest(v_delivered_ids) with ordinality as inp(item_id, ord)
    join public.inventory_items i
      on i.company_id = p_company_id and i.id = inp.item_id
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join lateral (
      select
        coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents,
        pg_catalog.count(*)::integer as entry_count
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    order by inp.ord asc
  loop
    v_idx := v_item_row.line_order;

    if v_item_row.operational_status = 'reserved' then
      select r.id
      into v_conflicting_res_id
      from public.reservation_items ri
      join public.reservations r
        on r.company_id = ri.company_id and r.id = ri.reservation_id
      where ri.company_id = p_company_id
        and ri.item_id = v_item_row.id
        and ri.released_at is null
        and r.status = 'open'
      limit 1;

      raise exception 'item_reserved: inventory item % (%) is currently reserved',
        v_item_row.sku, v_item_row.id
        using errcode = 'P0428',
              detail = 'item_ids=' || v_item_row.id::text ||
                case when v_conflicting_res_id is not null then ' reservation_id=' || v_conflicting_res_id::text else '' end;
    end if;

    if v_item_row.operational_status <> 'available' then
      raise exception 'item_unavailable: inventory item % (%) has operational_status %',
        v_item_row.sku, v_item_row.id, v_item_row.operational_status
        using errcode = 'P0422',
              detail = 'item_ids=' || v_item_row.id::text;
    end if;

    if v_item_row.allocated_cost_cents is null then
      raise exception 'cost_unknown_pending_decision: inventory item % (%) has unknown allocated_cost_cents',
        v_item_row.sku, v_item_row.id
        using errcode = 'P0425',
              detail = 'pending_decision_id=D-07 scope_guard_reason=unknown_origin_cost_pending_decision item_ids=' || v_item_row.id::text;
    end if;

    if v_item_row.version <> v_delivered_expected_versions[v_idx] then
      raise exception 'version_conflict: inventory item % (%) expected version %, current version %',
        v_item_row.sku, v_item_row.id, v_delivered_expected_versions[v_idx], v_item_row.version
        using errcode = 'P0411',
              detail = 'current_version=' || v_item_row.version::text || ' item_ids=' || v_item_row.id::text;
    end if;

    if v_delivered_expected_costs[v_idx] is not null
      and (v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents) <> v_delivered_expected_costs[v_idx]
    then
      raise exception 'version_conflict: inventory item % (%) origin cost changed from % to %',
        v_item_row.sku, v_item_row.id, v_delivered_expected_costs[v_idx],
        (v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents)
        using errcode = 'P0411',
              detail = 'current_version=' || v_item_row.version::text || ' item_ids=' || v_item_row.id::text;
    end if;

    if v_item_row.entry_date is not null and p_exchange_date < v_item_row.entry_date then
      raise exception 'exchange_date (%) cannot precede known unit entry_date (%) for item % (%)',
        p_exchange_date, v_item_row.entry_date, v_item_row.sku, v_item_row.id
        using errcode = '22023';
    end if;

    if v_item_row.origin_acquisition_id is null then
      v_null_origin_count := v_null_origin_count + 1;
    elsif not (v_item_row.origin_acquisition_id = any(v_known_origin_ids)) then
      v_known_origin_ids := pg_catalog.array_append(v_known_origin_ids, v_item_row.origin_acquisition_id);
      if v_preserved_origin_id is null then
        v_preserved_origin_id := v_item_row.origin_acquisition_id;
        v_preserved_origin_title := v_item_row.origin_acquisition_title;
        v_preserved_origin_comp_date := v_item_row.origin_acquisition_competence_date;
      end if;
    end if;

    if v_idx = 1 then
      v_origin_delivered_item_id := v_item_row.id;
      v_origin_delivered_item_sku := v_item_row.sku;
    end if;

    if v_item_row.prior_chain_depth > v_max_prior_chain_depth then
      v_max_prior_chain_depth := v_item_row.prior_chain_depth;
    end if;

    v_delivered_alloc_sum := v_delivered_alloc_sum + v_item_row.allocated_cost_cents::numeric;
    v_delivered_direct_sum := v_delivered_direct_sum + v_item_row.direct_cost_cents::numeric;
    v_out_skus_label := case when v_out_skus_label = '' then v_item_row.sku else v_out_skus_label || ', ' || v_item_row.sku end;
  end loop;

  -- Regra de origem P1.2
  v_is_one_to_one := (v_delivered_count = 1 and v_received_count = 1);
  if not v_is_one_to_one then
    if v_null_origin_count > 0 then
      raise exception 'pending_decision_scope: multi-unit exchange requires known identical origin_acquisition_id on all delivered items'
        using errcode = 'P0427',
              detail = 'pending_decision_id=D-07 scope_guard_reason=unknown_origin_acquisition_for_multi_exchange_pending_d07';
    end if;
    if coalesce(pg_catalog.array_length(v_known_origin_ids, 1), 0) > 1 then
      raise exception 'pending_decision_scope: multi-origin exchange is pending D-07 approval'
        using errcode = 'P0427',
              detail = 'pending_decision_id=D-07 scope_guard_reason=multi_origin_pending_d07';
    end if;
    v_traceability_kind := 'acquisition';
    v_origin_delivered_item_id := null;
    v_origin_delivered_item_sku := null;
  else
    if coalesce(pg_catalog.array_length(v_known_origin_ids, 1), 0) = 1 then
      v_traceability_kind := 'acquisition';
      v_origin_delivered_item_id := null;
      v_origin_delivered_item_sku := null;
    else
      v_traceability_kind := 'delivered_item_only';
      v_preserved_origin_id := null;
      v_preserved_origin_title := null;
      v_preserved_origin_comp_date := null;
    end if;
  end if;

  if v_delivered_alloc_sum > c_max_safe_cents::numeric
    or v_delivered_direct_sum > c_max_safe_cents::numeric
    or (v_delivered_alloc_sum + v_delivered_direct_sum) > c_max_safe_cents::numeric
  then
    raise exception 'origin_cost_basis_total_cents exceeds safe integer range'
      using errcode = '22023';
  end if;

  v_origin_cost_total := (v_delivered_alloc_sum + v_delivered_direct_sum)::bigint;
  if v_boot_amount_cents > v_origin_cost_total then
    raise exception 'boot_exceeds_origin_cost: boot_received_cents (%) exceeds origin_cost_basis_total_cents (%)',
      v_boot_amount_cents, v_origin_cost_total
      using errcode = 'P0426',
            detail = 'pending_decision_id=D-07 scope_guard_reason=boot_exceeds_origin_cost_pending_d07';
  end if;

  -- Calcula rateio proporcional determinístico no servidor e valida contra o modo selecionado
  if v_allocation_mode = 'proportional' then
    if v_received_count > 1 and v_received_agreed_sum <= 0 then
      raise exception 'allocation_mismatch: proportional allocation with multiple received units requires positive agreed_value_cents sum'
        using errcode = 'P0424';
    end if;
    v_prop_costs := internal.allocate_exchange_amount_deterministic(v_origin_cost_total, v_rec_agreed);
    v_prop_boots := internal.allocate_exchange_amount_deterministic(v_boot_amount_cents, v_rec_agreed);

    for v_idx in 1..v_received_count loop
      if v_rec_alloc_origin_input[v_idx] is not null and v_rec_alloc_origin_input[v_idx] <> v_prop_costs[v_idx] then
        raise exception 'allocation_mismatch: received_items[%].allocated_origin_cost_cents (%) diverges from authoritative proportional allocation (%)',
          v_idx, v_rec_alloc_origin_input[v_idx], v_prop_costs[v_idx]
          using errcode = 'P0424';
      end if;
      if v_rec_alloc_boot_input[v_idx] is not null and v_rec_alloc_boot_input[v_idx] <> v_prop_boots[v_idx] then
        raise exception 'allocation_mismatch: received_items[%].allocated_boot_received_cents (%) diverges from authoritative proportional allocation (%)',
          v_idx, v_rec_alloc_boot_input[v_idx], v_prop_boots[v_idx]
          using errcode = 'P0424';
      end if;
    end loop;

    v_final_costs := v_prop_costs;
    v_final_boots := v_prop_boots;
  else
    v_final_costs := array[]::bigint[];
    v_final_boots := array[]::bigint[];
    v_manual_cost_sum := 0;
    v_manual_boot_sum := 0;
    for v_idx in 1..v_received_count loop
      if v_rec_alloc_origin_input[v_idx] is null then
        raise exception 'allocation_mismatch: manual mode requires allocated_origin_cost_cents on received_items[%]', v_idx
          using errcode = 'P0424';
      end if;
      v_final_costs := pg_catalog.array_append(v_final_costs, v_rec_alloc_origin_input[v_idx]);
      v_manual_cost_sum := v_manual_cost_sum + v_rec_alloc_origin_input[v_idx]::numeric;

      if v_boot_amount_cents = 0 then
        if v_rec_alloc_boot_input[v_idx] is not null and v_rec_alloc_boot_input[v_idx] <> 0 then
          raise exception 'allocation_mismatch: exchange without boot cannot allocate non-zero boot on received_items[%]', v_idx
            using errcode = 'P0424';
        end if;
        v_final_boots := pg_catalog.array_append(v_final_boots, 0::bigint);
      else
        if v_rec_alloc_boot_input[v_idx] is null then
          raise exception 'allocation_mismatch: manual mode with boot requires allocated_boot_received_cents on received_items[%]', v_idx
            using errcode = 'P0424';
        end if;
        v_final_boots := pg_catalog.array_append(v_final_boots, v_rec_alloc_boot_input[v_idx]);
        v_manual_boot_sum := v_manual_boot_sum + v_rec_alloc_boot_input[v_idx]::numeric;
      end if;
    end loop;

    if v_manual_cost_sum <> v_origin_cost_total::numeric then
      raise exception 'allocation_mismatch: manual allocated_origin_cost_cents sum (%) does not match origin_cost_basis_total_cents (%)',
        v_manual_cost_sum, v_origin_cost_total
        using errcode = 'P0424';
    end if;
    if v_manual_boot_sum <> v_boot_amount_cents::numeric then
      raise exception 'allocation_mismatch: manual allocated_boot_received_cents sum (%) does not match boot_received_cents (%)',
        v_manual_boot_sum, v_boot_amount_cents
        using errcode = 'P0424';
    end if;
  end if;

  -- Verifica excesso de volta por linha recebida (inclusive borda de arredondamento)
  for v_idx in 1..v_received_count loop
    if v_final_boots[v_idx] > v_final_costs[v_idx] then
      raise exception 'boot_exceeds_origin_cost: received_items[%] allocated boot (%) exceeds allocated origin cost (%)',
        v_idx, v_final_boots[v_idx], v_final_costs[v_idx]
        using errcode = 'P0426',
              detail = 'pending_decision_id=D-07 scope_guard_reason=boot_exceeds_origin_cost_pending_d07';
    end if;
  end loop;

  -- Verifica colisões de SKU case-insensitive antes de gravar (e também protegido por índice único)
  select i.sku
  into v_conflicting_sku
  from public.inventory_items i
  where i.company_id = p_company_id
    and pg_catalog.lower(i.sku) = any(v_rec_skus_lower)
  limit 1;

  if v_conflicting_sku is not null then
    raise exception 'sku_conflict: SKU "%" already exists in company %', v_conflicting_sku, p_company_id
      using errcode = '23505', detail = 'conflicting_sku=' || v_conflicting_sku;
  end if;

  v_carried_cost_total := v_origin_cost_total - v_boot_amount_cents;
  v_agreed_diff := (v_received_side_agreed - v_delivered_agreed_sum)::bigint;
  v_new_chain_depth := v_max_prior_chain_depth + 1;

  -- 1. Cabeçalho imutável da troca
  insert into public.exchanges (
    company_id,
    status,
    origin_scope,
    origin_traceability_kind,
    origin_acquisition_id,
    origin_delivered_item_id,
    allocation_mode,
    allocation_confirmed_by_user,
    exchange_date,
    counterparty_name,
    counterparty_contact,
    currency_code,
    delivered_item_count,
    received_item_count,
    delivered_allocated_cost_total_cents,
    delivered_direct_cost_total_cents,
    origin_cost_basis_total_cents,
    boot_kind,
    boot_received_cents,
    boot_effective_date,
    carried_cost_basis_total_cents,
    delivered_agreed_total_cents,
    received_agreed_total_cents,
    agreed_balance_difference_cents,
    evidence_summary,
    notes,
    source_system,
    recorded_by_source,
    created_by,
    command_execution_id,
    recorded_at,
    updated_at,
    version
  )
  values (
    p_company_id,
    'confirmed',
    'single_origin',
    v_traceability_kind,
    v_preserved_origin_id,
    v_origin_delivered_item_id,
    v_allocation_mode,
    true,
    p_exchange_date,
    v_counterparty_name,
    v_counterparty_contact,
    'BRL',
    v_delivered_count,
    v_received_count,
    v_delivered_alloc_sum::bigint,
    v_delivered_direct_sum::bigint,
    v_origin_cost_total,
    v_boot_kind,
    v_boot_amount_cents,
    v_boot_effective_date,
    v_carried_cost_total,
    v_delivered_agreed_sum::bigint,
    v_received_agreed_sum::bigint,
    v_agreed_diff,
    v_evidence_summary,
    v_notes,
    'app',
    'user',
    v_actor_user_id,
    v_begin.execution_id,
    v_now,
    v_now,
    1
  )
  returning id, recorded_at into v_exchange_id, v_exchange_recorded_at;

  -- 2. Retira unidades entregues (available -> traded, version + 1) + evento traded_out + exchange_lines ('out')
  for v_item_row in
    select
      inp.ord::integer as line_order,
      i.id,
      i.sku,
      i.title,
      i.category,
      i.brand,
      i.model,
      i.serial_number,
      i.condition,
      i.operational_status,
      i.version,
      i.origin_acquisition_id,
      a.title as origin_acquisition_title,
      a.competence_date as origin_acquisition_competence_date,
      i.origin_exchange_id as prior_origin_exchange_id,
      i.chain_depth as prior_chain_depth,
      i.entry_date,
      i.allocated_cost_cents,
      i.listed_price_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count
    from pg_catalog.unnest(v_delivered_ids) with ordinality as inp(item_id, ord)
    join public.inventory_items i
      on i.company_id = p_company_id and i.id = inp.item_id
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join lateral (
      select
        coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents,
        pg_catalog.count(*)::integer as entry_count
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    order by inp.ord asc
  loop
    v_idx := v_item_row.line_order;

    update public.inventory_items
    set operational_status = 'traded',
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
      'traded_out',
      v_item_row.operational_status,
      'traded',
      p_exchange_date,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      pg_catalog.left('Saída em troca confirmada (' || v_item_row.sku || ')', 240),
      pg_catalog.jsonb_build_object(
        'exchange_id', v_exchange_id,
        'origin_cost_basis_cents', v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents,
        'agreed_value_cents', v_delivered_agreed[v_idx]
      )
    )
    returning id into v_traded_out_event_id;

    insert into public.exchange_lines (
      company_id,
      exchange_id,
      direction,
      line_order,
      item_id,
      sku,
      title,
      category,
      brand,
      model,
      serial_number,
      condition,
      operational_status_before,
      operational_status_after,
      item_version_before,
      item_version_after,
      inventory_event_id,
      origin_acquisition_id,
      origin_acquisition_title,
      origin_acquisition_competence_date,
      prior_origin_exchange_id,
      chain_depth,
      item_entry_date,
      delivered_allocated_cost_cents,
      delivered_direct_cost_cents,
      delivered_direct_cost_entry_count,
      delivered_origin_cost_basis_cents,
      listed_price_cents,
      agreed_value_cents,
      recorded_at
    )
    values (
      p_company_id,
      v_exchange_id,
      'out',
      v_idx,
      v_item_row.id,
      v_item_row.sku,
      v_item_row.title,
      v_item_row.category,
      v_item_row.brand,
      v_item_row.model,
      v_item_row.serial_number,
      v_item_row.condition,
      v_item_row.operational_status,
      'traded',
      v_item_row.version,
      v_item_row.version + 1,
      v_traded_out_event_id,
      v_item_row.origin_acquisition_id,
      v_item_row.origin_acquisition_title,
      v_item_row.origin_acquisition_competence_date,
      v_item_row.prior_origin_exchange_id,
      v_item_row.prior_chain_depth,
      v_item_row.entry_date,
      v_item_row.allocated_cost_cents,
      v_item_row.direct_cost_cents,
      v_item_row.direct_cost_entry_count,
      v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents,
      v_item_row.listed_price_cents,
      v_delivered_agreed[v_idx],
      v_now
    );

    v_delivered_receipts := v_delivered_receipts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_row.id,
        'sku', v_item_row.sku,
        'version_before', v_item_row.version,
        'version_after', v_item_row.version + 1,
        'previous_status', v_item_row.operational_status,
        'new_status', 'traded',
        'traded_out_event_id', v_traded_out_event_id,
        'origin_acquisition_id', v_item_row.origin_acquisition_id,
        'origin_cost_basis_cents', v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents,
        'agreed_value_cents', v_delivered_agreed[v_idx]
      )
    );
  end loop;

  -- 3. Incorpora unidades recebidas (sem nova aquisição externa) + evento traded_in + exchange_lines ('in')
  for v_idx in 1..v_received_count loop
    v_line_origin_cost := v_final_costs[v_idx];
    v_line_boot := v_final_boots[v_idx];
    v_line_carried := v_line_origin_cost - v_line_boot;

    begin
      insert into public.inventory_items (
        company_id,
        origin_acquisition_id,
        origin_exchange_id,
        chain_depth,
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
        created_by,
        recorded_at,
        updated_at,
        version
      )
      values (
        p_company_id,
        v_preserved_origin_id,
        v_exchange_id,
        v_new_chain_depth,
        v_rec_skus[v_idx],
        v_rec_categories[v_idx],
        v_rec_titles[v_idx],
        v_rec_brands[v_idx],
        v_rec_models[v_idx],
        v_rec_serials[v_idx],
        v_rec_conditions[v_idx],
        v_rec_initial_statuses[v_idx],
        p_exchange_date,
        'BRL',
        v_line_carried,
        v_rec_listed[v_idx],
        v_rec_notes[v_idx],
        'user',
        v_actor_user_id,
        v_now,
        v_now,
        1
      )
      returning id into v_new_item_id;
    exception when unique_violation then
      raise exception 'sku_conflict: SKU "%" already exists in company %', v_rec_skus[v_idx], p_company_id
        using errcode = '23505', detail = 'conflicting_sku=' || v_rec_skus[v_idx];
    end;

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
      v_new_item_id,
      v_preserved_origin_id,
      'traded_in',
      null,
      v_rec_initial_statuses[v_idx],
      p_exchange_date,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      pg_catalog.left('Entrada por troca confirmada (' || v_rec_skus[v_idx] || ')', 240),
      pg_catalog.jsonb_build_object(
        'exchange_id', v_exchange_id,
        'chain_depth', v_new_chain_depth,
        'allocated_origin_cost_cents', v_line_origin_cost,
        'allocated_boot_received_cents', v_line_boot,
        'carried_cost_basis_cents', v_line_carried,
        'agreed_value_cents', v_rec_agreed[v_idx]
      )
    )
    returning id into v_traded_in_event_id;

    insert into public.exchange_lines (
      company_id,
      exchange_id,
      direction,
      line_order,
      item_id,
      sku,
      title,
      category,
      brand,
      model,
      serial_number,
      condition,
      operational_status_before,
      operational_status_after,
      item_version_before,
      item_version_after,
      inventory_event_id,
      origin_acquisition_id,
      origin_acquisition_title,
      origin_acquisition_competence_date,
      prior_origin_exchange_id,
      chain_depth,
      item_entry_date,
      allocated_origin_cost_cents,
      allocated_boot_received_cents,
      carried_cost_basis_cents,
      listed_price_cents,
      agreed_value_cents,
      notes,
      recorded_at
    )
    values (
      p_company_id,
      v_exchange_id,
      'in',
      v_idx,
      v_new_item_id,
      v_rec_skus[v_idx],
      v_rec_titles[v_idx],
      v_rec_categories[v_idx],
      v_rec_brands[v_idx],
      v_rec_models[v_idx],
      v_rec_serials[v_idx],
      v_rec_conditions[v_idx],
      null,
      v_rec_initial_statuses[v_idx],
      null,
      1,
      v_traded_in_event_id,
      v_preserved_origin_id,
      v_preserved_origin_title,
      v_preserved_origin_comp_date,
      null,
      v_new_chain_depth,
      p_exchange_date,
      v_line_origin_cost,
      v_line_boot,
      v_line_carried,
      v_rec_listed[v_idx],
      v_rec_agreed[v_idx],
      v_rec_notes[v_idx],
      v_now
    );

    v_in_skus_label := case when v_in_skus_label = '' then v_rec_skus[v_idx] else v_in_skus_label || ', ' || v_rec_skus[v_idx] end;

    v_received_receipts := v_received_receipts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_new_item_id,
        'sku', v_rec_skus[v_idx],
        'version', 1,
        'operational_status', v_rec_initial_statuses[v_idx],
        'traded_in_event_id', v_traded_in_event_id,
        'origin_acquisition_id', v_preserved_origin_id,
        'origin_exchange_id', v_exchange_id,
        'chain_depth', v_new_chain_depth,
        'allocated_origin_cost_cents', v_line_origin_cost,
        'allocated_boot_received_cents', v_line_boot,
        'carried_cost_basis_cents', v_line_carried,
        'agreed_value_cents', v_rec_agreed[v_idx],
        'listed_price_cents', v_rec_listed[v_idx]
      )
    );
  end loop;

  -- 4. Alocação de origem (100,00% = 10000 basis points no recorte single_origin)
  insert into public.exchange_origin_allocations (
    company_id,
    exchange_id,
    traceability_kind,
    origin_acquisition_id,
    origin_acquisition_title,
    origin_acquisition_competence_date,
    origin_delivered_item_id,
    origin_delivered_item_sku,
    share_basis_points,
    origin_cost_basis_cents,
    carried_cost_basis_cents,
    recorded_at
  )
  values (
    p_company_id,
    v_exchange_id,
    v_traceability_kind,
    v_preserved_origin_id,
    v_preserved_origin_title,
    v_preserved_origin_comp_date,
    v_origin_delivered_item_id,
    v_origin_delivered_item_sku,
    10000,
    v_origin_cost_total,
    v_carried_cost_total,
    v_now
  );

  -- 5. Volta recebida: no máximo 1 settlement + 1 entrada real em cash_entries na boot.effective_date
  if v_boot_kind = 'received_now' then
    insert into public.exchange_boot_settlements (
      company_id,
      exchange_id,
      amount_cents,
      effective_date,
      payment_method,
      notes,
      actor_user_id,
      actor_source,
      command_execution_id,
      recorded_at
    )
    values (
      p_company_id,
      v_exchange_id,
      v_boot_amount_cents,
      v_boot_effective_date,
      v_boot_payment_method,
      v_boot_notes,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_boot_settlement_id;

    insert into public.cash_entries (
      company_id,
      entry_direction,
      entry_origin,
      origin_acquisition_id,
      origin_exchange_id,
      exchange_boot_settlement_id,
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
      'exchange_boot_receipt',
      v_preserved_origin_id,
      v_exchange_id,
      v_boot_settlement_id,
      v_boot_effective_date,
      'BRL',
      v_boot_amount_cents,
      pg_catalog.left('Volta recebida em troca: ' || v_out_skus_label || ' -> ' || v_in_skus_label, 240),
      v_boot_payment_method,
      'unreconciled',
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_cash_entry_id;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'exchange_id', v_exchange_id,
    'status', 'confirmed',
    'origin_scope', 'single_origin',
    'origin_traceability_kind', v_traceability_kind,
    'allocation_mode', v_allocation_mode,
    'allocation_confirmed_by_user', true,
    'version', 1,
    'exchange_date', p_exchange_date,
    'delivered_items', v_delivered_receipts,
    'received_items', v_received_receipts,
    'boot', pg_catalog.jsonb_build_object(
      'kind', v_boot_kind,
      'amount_cents', v_boot_amount_cents,
      'effective_date', v_boot_effective_date,
      'cash_entry_id', v_cash_entry_id,
      'payment_method', v_boot_payment_method
    ),
    'origin_cost_basis_total_cents', v_origin_cost_total,
    'carried_cost_basis_total_cents', v_carried_cost_total,
    'cash_inflow_cents', v_boot_amount_cents,
    'recovery_delta_on_exchange_cents', v_boot_amount_cents,
    'remaining_cost_to_recover_cents', v_carried_cost_total,
    'recognized_revenue_on_exchange_cents', 0,
    'recognized_profit_on_exchange_cents', 0,
    'delivered_agreed_total_cents', v_delivered_agreed_sum::bigint,
    'received_agreed_total_cents', v_received_agreed_sum::bigint,
    'agreed_balance_difference_cents', v_agreed_diff,
    'recorded_at', v_exchange_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'confirm_exchange',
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

revoke all on function public.confirm_exchange(
  uuid, text, date, text, boolean, jsonb, jsonb, jsonb, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.confirm_exchange(
  uuid, text, date, text, boolean, jsonb, jsonb, jsonb, text, text, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 13. RPC 5 (leitura SECURITY INVOKER): public.list_exchanges
-- ---------------------------------------------------------------------------
create or replace function public.list_exchanges(
  p_company_id uuid,
  p_boot_filter text default 'all',
  p_resale_status text default 'all',
  p_date_from date default null,
  p_date_to date default null,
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
  v_boot_filter text;
  v_resale_status text;
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
  v_limit integer;
  v_offset integer;
  v_timezone text;
  v_today date;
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
    raise exception 'active company membership required to list exchanges'
      using errcode = '42501';
  end if;

  v_boot_filter := coalesce(nullif(pg_catalog.btrim(coalesce(p_boot_filter, '')), ''), 'all');
  if v_boot_filter not in ('all', 'with_boot', 'without_boot') then
    raise exception 'invalid boot_filter: %', v_boot_filter
      using errcode = '22023';
  end if;

  v_resale_status := coalesce(nullif(pg_catalog.btrim(coalesce(p_resale_status, '')), ''), 'all');
  if v_resale_status not in ('all', 'in_stock', 'partially_resold', 'fully_resold', 'exited_non_sale') then
    raise exception 'invalid resale_status filter: %', v_resale_status
      using errcode = '22023';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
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

  with ex_enriched as (
    select
      e.id,
      e.company_id,
      e.status,
      e.origin_scope,
      e.origin_traceability_kind,
      e.allocation_mode,
      e.allocation_confirmed_by_user,
      e.version,
      e.exchange_date,
      e.counterparty_name,
      e.counterparty_contact,
      e.currency_code,
      e.origin_acquisition_id,
      a.title as origin_acquisition_title,
      e.delivered_item_count,
      coalesce(del_agg.skus, array[]::text[]) as delivered_item_skus,
      e.received_item_count,
      coalesce(rec_agg.skus, array[]::text[]) as received_item_skus,
      e.origin_cost_basis_total_cents,
      e.boot_kind,
      e.boot_received_cents,
      e.boot_effective_date,
      e.carried_cost_basis_total_cents,
      e.delivered_agreed_total_cents,
      e.received_agreed_total_cents,
      e.agreed_balance_difference_cents,
      coalesce(rec_agg.resold_count, 0)::integer as resold_unit_count,
      coalesce(rec_agg.in_stock_count, 0)::integer as in_stock_unit_count,
      coalesce(rec_agg.accumulated_profit, 0::numeric) as accumulated_realized_profit_cents,
      case
        when coalesce(rec_agg.resold_count, 0) = e.received_item_count then 'fully_resold'
        when coalesce(rec_agg.resold_count, 0) > 0 then 'partially_resold'
        when coalesce(rec_agg.in_stock_count, 0) > 0 then 'in_stock'
        else 'exited_non_sale'
      end as resale_status,
      e.evidence_summary,
      e.notes,
      e.created_by,
      e.recorded_by_source as actor_source,
      e.recorded_at,
      e.updated_at,
      coalesce(del_agg.search_blob, '') || ' ' || coalesce(rec_agg.search_blob, '') as lines_search_blob
    from public.exchanges e
    left join public.acquisitions a
      on a.company_id = e.company_id and a.id = e.origin_acquisition_id
    left join lateral (
      select
        pg_catalog.array_agg(el.sku order by el.line_order asc) as skus,
        pg_catalog.string_agg(el.sku || ' ' || el.title, ' ') as search_blob
      from public.exchange_lines el
      where el.company_id = e.company_id
        and el.exchange_id = e.id
        and el.direction = 'out'
    ) del_agg on true
    left join lateral (
      select
        pg_catalog.array_agg(el.sku order by el.line_order asc) as skus,
        pg_catalog.string_agg(el.sku || ' ' || el.title, ' ') as search_blob,
        pg_catalog.count(*) filter (where sl.id is not null)::integer as resold_count,
        pg_catalog.count(*) filter (
          where sl.id is null and i.operational_status not in ('sold', 'traded', 'discarded')
        )::integer as in_stock_count,
        coalesce(pg_catalog.sum(sl.profit_cents), 0::numeric) as accumulated_profit
      from public.exchange_lines el
      join public.inventory_items i
        on i.company_id = el.company_id and i.id = el.item_id
      left join public.sale_lines sl
        on sl.company_id = el.company_id and sl.item_id = el.item_id
      where el.company_id = e.company_id
        and el.exchange_id = e.id
        and el.direction = 'in'
    ) rec_agg on true
    where e.company_id = p_company_id
  ),
  filtered as (
    select x.*
    from ex_enriched x
    where (
        v_boot_filter = 'all'
        or (v_boot_filter = 'with_boot' and x.boot_kind = 'received_now')
        or (v_boot_filter = 'without_boot' and x.boot_kind = 'none')
      )
      and (v_resale_status = 'all' or x.resale_status = v_resale_status)
      and (p_date_from is null or x.exchange_date >= p_date_from)
      and (p_date_to is null or x.exchange_date <= p_date_to)
      and (
        v_search is null
        or not exists (
          select 1
          from pg_catalog.unnest(v_patterns) as t(pat)
          where not (
            coalesce(x.counterparty_name, '') ilike t.pat escape '\'
            or coalesce(x.origin_acquisition_title, '') ilike t.pat escape '\'
            or coalesce(x.notes, '') ilike t.pat escape '\'
            or coalesce(x.evidence_summary, '') ilike t.pat escape '\'
            or x.lines_search_blob ilike t.pat escape '\'
          )
        )
      )
  ),
  paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.exchange_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from filtered f
  ),
  meta as (
    select pg_catalog.count(*)::integer as filtered_total from filtered
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'totals', (
      select pg_catalog.jsonb_build_object(
        'total_count', pg_catalog.count(*),
        'with_boot_count', pg_catalog.count(*) filter (where f.boot_kind = 'received_now'),
        'without_boot_count', pg_catalog.count(*) filter (where f.boot_kind = 'none'),
        'in_stock_count', pg_catalog.count(*) filter (where f.resale_status = 'in_stock'),
        'partially_resold_count', pg_catalog.count(*) filter (where f.resale_status = 'partially_resold'),
        'fully_resold_count', pg_catalog.count(*) filter (where f.resale_status = 'fully_resold'),
        'exited_non_sale_count', pg_catalog.count(*) filter (where f.resale_status = 'exited_non_sale'),
        'origin_cost_basis_total_cents', coalesce(pg_catalog.sum(f.origin_cost_basis_total_cents), 0::numeric)::text,
        'boot_received_total_cents', coalesce(pg_catalog.sum(f.boot_received_cents), 0::numeric)::text,
        'carried_cost_basis_total_cents', coalesce(pg_catalog.sum(f.carried_cost_basis_total_cents), 0::numeric)::text,
        'delivered_agreed_total_cents', coalesce(pg_catalog.sum(f.delivered_agreed_total_cents), 0::numeric)::text,
        'received_agreed_total_cents', coalesce(pg_catalog.sum(f.received_agreed_total_cents), 0::numeric)::text,
        'accumulated_realized_profit_total_cents', coalesce(pg_catalog.sum(f.accumulated_realized_profit_cents), 0::numeric)::text
      )
      from filtered f
    ),
    'filtered_total_count', (select filtered_total from meta),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', ((v_offset + v_limit) < (select filtered_total from meta)),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'status', p.status,
            'origin_scope', p.origin_scope,
            'origin_traceability_kind', p.origin_traceability_kind,
            'allocation_mode', p.allocation_mode,
            'allocation_confirmed_by_user', p.allocation_confirmed_by_user,
            'version', p.version,
            'exchange_date', p.exchange_date,
            'counterparty_name', p.counterparty_name,
            'counterparty_contact', p.counterparty_contact,
            'currency_code', p.currency_code,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_acquisition_title', p.origin_acquisition_title,
            'delivered_item_count', p.delivered_item_count,
            'delivered_item_skus', pg_catalog.to_jsonb(p.delivered_item_skus),
            'received_item_count', p.received_item_count,
            'received_item_skus', pg_catalog.to_jsonb(p.received_item_skus),
            'origin_cost_basis_total_cents', p.origin_cost_basis_total_cents,
            'boot_kind', p.boot_kind,
            'boot_received_cents', p.boot_received_cents,
            'boot_effective_date', p.boot_effective_date,
            'carried_cost_basis_total_cents', p.carried_cost_basis_total_cents,
            'delivered_agreed_total_cents', p.delivered_agreed_total_cents,
            'received_agreed_total_cents', p.received_agreed_total_cents,
            'agreed_balance_difference_cents', p.agreed_balance_difference_cents,
            'recognized_revenue_on_exchange_cents', 0,
            'recognized_profit_on_exchange_cents', 0,
            'recovery_delta_on_exchange_cents', p.boot_received_cents,
            'remaining_cost_to_recover_cents', p.carried_cost_basis_total_cents,
            'resold_unit_count', p.resold_unit_count,
            'in_stock_unit_count', p.in_stock_unit_count,
            'accumulated_realized_profit_cents', p.accumulated_realized_profit_cents::text,
            'resale_status', p.resale_status,
            'evidence_summary', p.evidence_summary,
            'notes', p.notes,
            'created_by', p.created_by,
            'actor_source', p.actor_source,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at
          )
          order by p.rn asc
        )
        from paged p
        where p.rn > v_offset
          and p.rn <= v_offset + v_limit
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.list_exchanges(uuid, text, text, date, date, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.list_exchanges(uuid, text, text, date, date, text, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 14. RPC 6 (leitura SECURITY INVOKER): public.get_item_lineage
--     Trilha completa multi-salto com deduplicação estrita por cash_entries.id,
--     separação de caixa exclusivo vs kit misto e sinais reaproveitados de NEG-01.
-- ---------------------------------------------------------------------------
create or replace function public.get_item_lineage(
  p_company_id uuid,
  p_item_id uuid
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
  v_anchor_exists boolean;
  v_result jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_item_id is null then
    raise exception 'company_id and item_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for lineage query'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.inventory_items i
    where i.company_id = p_company_id
      and i.id = p_item_id
  )
  into v_anchor_exists;

  if not v_anchor_exists then
    raise exception 'inventory item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with recursive lineage_items(item_id) as (
    select p_item_id
    union
    select el2.item_id
    from lineage_items li
    join public.exchange_lines el1
      on el1.company_id = p_company_id and el1.item_id = li.item_id
    join public.exchange_lines el2
      on el2.company_id = p_company_id and el2.exchange_id = el1.exchange_id
  ),
  lineage_exchanges as (
    select distinct el.exchange_id
    from public.exchange_lines el
    join lineage_items li on li.item_id = el.item_id
    where el.company_id = p_company_id
  ),
  direct_costs as (
    select
      ice.item_id,
      coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents
    from public.item_cost_entries ice
    join lineage_items li on li.item_id = ice.item_id
    where ice.company_id = p_company_id
    group by ice.item_id
  ),
  nodes_data as (
    select
      i.id as item_id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      i.operational_status,
      i.chain_depth,
      i.entry_date,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      i.allocated_cost_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      case
        when i.allocated_cost_cents is null then null::bigint
        else (i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0))::bigint
      end as total_cost_cents,
      sl.sale_id as resale_sale_id,
      sl.delivery_date as resale_delivery_date,
      sl.competence_year as resale_competence_year,
      sl.competence_month as resale_competence_month,
      sl.profit_cents as resale_profit_cents
    from lineage_items li
    join public.inventory_items i
      on i.company_id = p_company_id and i.id = li.item_id
    left join direct_costs dc
      on dc.item_id = i.id
    left join public.sale_lines sl
      on sl.company_id = p_company_id and sl.item_id = i.id
  ),
  root_acq as (
    select distinct n.origin_acquisition_id
    from nodes_data n
    where n.origin_acquisition_id is not null
    limit 1
  ),
  edges_data as (
    select
      e.id as exchange_id,
      e.exchange_date,
      e.allocation_mode,
      e.boot_kind,
      e.boot_received_cents,
      e.boot_effective_date,
      ce.id as cash_entry_id,
      e.origin_cost_basis_total_cents,
      e.carried_cost_basis_total_cents,
      e.recorded_at,
      coalesce(
        (
          select pg_catalog.array_agg(el.item_id order by el.line_order asc)
          from public.exchange_lines el
          where el.company_id = e.company_id and el.exchange_id = e.id and el.direction = 'out'
        ),
        array[]::uuid[]
      ) as delivered_item_ids,
      coalesce(
        (
          select pg_catalog.array_agg(el.item_id order by el.line_order asc)
          from public.exchange_lines el
          where el.company_id = e.company_id and el.exchange_id = e.id and el.direction = 'in'
        ),
        array[]::uuid[]
      ) as received_item_ids
    from lineage_exchanges le
    join public.exchanges e
      on e.company_id = p_company_id and e.id = le.exchange_id
    left join public.cash_entries ce
      on ce.company_id = e.company_id
      and ce.origin_exchange_id = e.id
      and ce.entry_origin = 'exchange_boot_receipt'
  ),
  lineage_sales as (
    select
      sl.sale_id,
      pg_catalog.array_agg(sl.item_id order by sl.line_order asc) as related_item_ids,
      exists (
        select 1
        from public.sale_lines sl_ext
        where sl_ext.company_id = p_company_id
          and sl_ext.sale_id = sl.sale_id
          and not exists (
            select 1 from lineage_items li2 where li2.item_id = sl_ext.item_id
          )
      ) as has_external_items
    from public.sale_lines sl
    join lineage_items li on li.item_id = sl.item_id
    where sl.company_id = p_company_id
    group by sl.sale_id
  ),
  raw_cash_events as (
    -- 1. Voltas efetivamente recebidas nas trocas da linhagem
    select
      ce.id as cash_entry_id,
      'exchange_boot_receipt'::text as kind,
      ce.origin_exchange_id as source_id,
      ed.received_item_ids as related_item_ids,
      'exchange_lineage_only'::text as attribution_scope,
      ce.effective_date,
      ce.amount_cents,
      ce.payment_method,
      ce.reconciliation_status,
      ce.recorded_at
    from edges_data ed
    join public.cash_entries ce
      on ce.company_id = p_company_id
      and ce.origin_exchange_id = ed.exchange_id
      and ce.entry_origin = 'exchange_boot_receipt'

    union all

    -- 2. Recebimentos diretos das vendas que incluem unidades da linhagem (deduplicados por cash_entries.id)
    select
      ce.id as cash_entry_id,
      'sale_receipt'::text as kind,
      ce.origin_sale_id as source_id,
      ls.related_item_ids,
      case when ls.has_external_items then 'shared_kit_sale' else 'exchange_lineage_only' end as attribution_scope,
      ce.effective_date,
      ce.amount_cents,
      ce.payment_method,
      ce.reconciliation_status,
      ce.recorded_at
    from lineage_sales ls
    join public.cash_entries ce
      on ce.company_id = p_company_id
      and ce.origin_sale_id = ls.sale_id
      and ce.entry_origin = 'sale_receipt'

    union all

    -- 3. Sinais reaproveitados de reserva convertida (NEG-01 -> NEG-02) preservando cash_entry_id e effective_date reais
    select
      scrp.cash_entry_id,
      'reservation_deposit_carried'::text as kind,
      scrp.sale_id as source_id,
      ls.related_item_ids,
      case when ls.has_external_items then 'shared_kit_sale' else 'exchange_lineage_only' end as attribution_scope,
      ce.effective_date,
      scrp.net_applied_cents as amount_cents,
      ce.payment_method,
      ce.reconciliation_status,
      ce.recorded_at
    from lineage_sales ls
    join public.sale_carried_reservation_payments scrp
      on scrp.company_id = p_company_id
      and scrp.sale_id = ls.sale_id
      and scrp.net_applied_cents > 0
    join public.cash_entries ce
      on ce.company_id = p_company_id
      and ce.id = scrp.cash_entry_id
  ),
  dedup_cash_events as (
    select distinct on (r.cash_entry_id)
      r.cash_entry_id,
      r.kind,
      r.source_id,
      r.related_item_ids,
      r.attribution_scope,
      r.effective_date,
      r.amount_cents,
      r.payment_method,
      r.reconciliation_status,
      r.recorded_at
    from raw_cash_events r
    order by r.cash_entry_id, r.effective_date asc, r.recorded_at asc
  ),
  monthly_profit as (
    select
      n.resale_competence_year as competence_year,
      n.resale_competence_month as competence_month,
      pg_catalog.count(*)::integer as resold_item_count,
      coalesce(pg_catalog.sum(n.resale_profit_cents), 0::numeric) as realized_profit_cents
    from nodes_data n
    where n.resale_sale_id is not null
      and n.resale_profit_cents is not null
    group by n.resale_competence_year, n.resale_competence_month
    order by n.resale_competence_year asc, n.resale_competence_month asc
  ),
  summary_calc as (
    select
      (select pg_catalog.count(*)::integer from edges_data) as hop_count,
      case
        when exists (select 1 from nodes_data n where n.chain_depth = 0 and n.allocated_cost_cents is null)
          then null::bigint
        else (select coalesce(pg_catalog.sum(n.allocated_cost_cents), 0)::bigint from nodes_data n where n.chain_depth = 0)
      end as root_origin_cost_cents,
      (select coalesce(pg_catalog.sum(n.direct_cost_cents), 0::numeric) from nodes_data n) as cumulative_direct_costs_cents,
      (select coalesce(pg_catalog.sum(c.amount_cents), 0::numeric) from dedup_cash_events c where c.kind = 'exchange_boot_receipt') as total_boot_cash,
      (
        select coalesce(pg_catalog.sum(c.amount_cents), 0::numeric)
        from dedup_cash_events c
        where c.kind in ('sale_receipt', 'reservation_deposit_carried')
          and c.attribution_scope = 'exchange_lineage_only'
      ) as total_sale_cash_exclusive,
      (
        select coalesce(pg_catalog.sum(c.amount_cents), 0::numeric)
        from dedup_cash_events c
        where c.kind in ('sale_receipt', 'reservation_deposit_carried')
          and c.attribution_scope = 'shared_kit_sale'
      ) as shared_kit_sale_cash,
      exists (
        select 1
        from dedup_cash_events c
        where c.attribution_scope = 'shared_kit_sale'
      ) as has_shared_kit_cash,
      (
        select coalesce(pg_catalog.sum(n.allocated_cost_cents), 0::numeric)
        from nodes_data n
        where n.operational_status not in ('sold', 'traded', 'discarded')
          and n.allocated_cost_cents is not null
      ) as in_stock_carried_cost,
      (
        select coalesce(pg_catalog.sum(n.resale_profit_cents), 0::numeric)
        from nodes_data n
        where n.resale_profit_cents is not null
      ) as accumulated_profit,
      not exists (
        select 1
        from nodes_data n
        where n.operational_status not in ('sold', 'traded', 'discarded')
      ) as is_chain_closed
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'root_acquisition', (
      select pg_catalog.jsonb_build_object(
        'acquisition_id', a.id,
        'title', a.title,
        'acquisition_type', a.acquisition_type,
        'competence_date', a.competence_date,
        'contracted_amount_cents', a.contracted_amount_cents
      )
      from root_acq ra
      join public.acquisitions a
        on a.company_id = p_company_id and a.id = ra.origin_acquisition_id
    ),
    'nodes', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'item_id', n.item_id,
            'sku', n.sku,
            'title', n.title,
            'category', n.category,
            'condition', n.condition,
            'operational_status', n.operational_status,
            'chain_depth', n.chain_depth,
            'entry_date', n.entry_date,
            'origin_acquisition_id', n.origin_acquisition_id,
            'origin_exchange_id', n.origin_exchange_id,
            'allocated_cost_cents', n.allocated_cost_cents,
            'direct_cost_cents', n.direct_cost_cents,
            'total_cost_cents', n.total_cost_cents,
            'resale_sale_id', n.resale_sale_id,
            'resale_delivery_date', n.resale_delivery_date,
            'resale_profit_cents', n.resale_profit_cents
          )
          order by n.chain_depth asc, n.sku asc, n.item_id asc
        )
        from nodes_data n
      ),
      '[]'::jsonb
    ),
    'edges', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'exchange_id', ed.exchange_id,
            'exchange_date', ed.exchange_date,
            'allocation_mode', ed.allocation_mode,
            'delivered_item_ids', pg_catalog.to_jsonb(ed.delivered_item_ids),
            'received_item_ids', pg_catalog.to_jsonb(ed.received_item_ids),
            'boot_kind', ed.boot_kind,
            'boot_received_cents', ed.boot_received_cents,
            'boot_effective_date', ed.boot_effective_date,
            'cash_entry_id', ed.cash_entry_id,
            'origin_cost_basis_total_cents', ed.origin_cost_basis_total_cents,
            'carried_cost_basis_total_cents', ed.carried_cost_basis_total_cents
          )
          order by ed.exchange_date asc, ed.recorded_at asc, ed.exchange_id asc
        )
        from edges_data ed
      ),
      '[]'::jsonb
    ),
    'cash_events', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'cash_entry_id', c.cash_entry_id,
            'kind', c.kind,
            'source_id', c.source_id,
            'related_item_ids', pg_catalog.to_jsonb(c.related_item_ids),
            'attribution_scope', c.attribution_scope,
            'effective_date', c.effective_date,
            'amount_cents', c.amount_cents,
            'payment_method', c.payment_method,
            'reconciliation_status', c.reconciliation_status
          )
          order by c.effective_date asc, c.recorded_at asc, c.cash_entry_id asc
        )
        from dedup_cash_events c
      ),
      '[]'::jsonb
    ),
    'summary', (
      select pg_catalog.jsonb_build_object(
        'hop_count', sc.hop_count,
        'root_origin_cost_cents', sc.root_origin_cost_cents,
        'cumulative_direct_costs_cents', sc.cumulative_direct_costs_cents::text,
        'total_capital_basis_cents', case
          when sc.root_origin_cost_cents is null then null::text
          else (sc.root_origin_cost_cents::numeric + sc.cumulative_direct_costs_cents)::text
        end,
        'total_boot_cash_received_cents', sc.total_boot_cash::text,
        'total_sale_cash_collected_cents', sc.total_sale_cash_exclusive::text,
        'shared_kit_sale_cash_collected_cents', sc.shared_kit_sale_cash::text,
        'has_shared_kit_sale_cash_events', sc.has_shared_kit_cash,
        'total_cash_collected_cents', (sc.total_boot_cash + sc.total_sale_cash_exclusive)::text,
        'current_in_stock_carried_cost_total_cents', sc.in_stock_carried_cost::text,
        'accumulated_realized_profit_cents', sc.accumulated_profit::text,
        'realized_profit_by_month', coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'competence_year', mp.competence_year,
                'competence_month', mp.competence_month,
                'resold_item_count', mp.resold_item_count,
                'realized_profit_cents', mp.realized_profit_cents::text
              )
              order by mp.competence_year asc, mp.competence_month asc
            )
            from monthly_profit mp
          ),
          '[]'::jsonb
        ),
        'is_chain_closed', sc.is_chain_closed,
        'definitive_investment_recovery_metric_status', 'pending_d22_approval'
      )
      from summary_calc sc
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.get_item_lineage(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_item_lineage(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 15. RPC 7 (leitura SECURITY INVOKER): public.get_exchange_detail
-- ---------------------------------------------------------------------------
create or replace function public.get_exchange_detail(
  p_company_id uuid,
  p_exchange_id uuid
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
  v_exchange record;
  v_anchor_item_id uuid;
  v_lineage_json jsonb;
  v_delivered_json jsonb;
  v_received_json jsonb;
  v_boot_json jsonb;
  v_origin_alloc_json jsonb;
  v_downstream_json jsonb;
  v_resold_count integer := 0;
  v_in_stock_count integer := 0;
  v_acc_profit numeric := 0;
  v_resale_status text;
  v_del_skus text[];
  v_rec_skus text[];
  v_acq_title text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_exchange_id is null then
    raise exception 'company_id and exchange_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for exchange detail'
      using errcode = '42501';
  end if;

  select e.*
  into v_exchange
  from public.exchanges e
  where e.company_id = p_company_id
    and e.id = p_exchange_id;

  if not found then
    raise exception 'exchange % not found in company %', p_exchange_id, p_company_id
      using errcode = '23503';
  end if;

  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  select a.title
  into v_acq_title
  from public.acquisitions a
  where a.company_id = p_company_id
    and a.id = v_exchange.origin_acquisition_id;

  select el.item_id
  into v_anchor_item_id
  from public.exchange_lines el
  where el.company_id = p_company_id
    and el.exchange_id = p_exchange_id
    and el.direction = 'in'
  order by el.line_order asc
  limit 1;

  v_lineage_json := public.get_item_lineage(p_company_id, v_anchor_item_id);

  select
    coalesce(pg_catalog.array_agg(el.sku order by el.line_order asc), array[]::text[]),
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', el.id,
          'exchange_id', el.exchange_id,
          'line_order', el.line_order,
          'item_id', el.item_id,
          'sku', el.sku,
          'title', el.title,
          'category', el.category,
          'condition', el.condition,
          'operational_status_before', el.operational_status_before,
          'operational_status_after', el.operational_status_after,
          'item_version_before', el.item_version_before,
          'item_version_after', el.item_version_after,
          'traded_out_event_id', el.inventory_event_id,
          'origin_acquisition_id', el.origin_acquisition_id,
          'origin_acquisition_title', el.origin_acquisition_title,
          'origin_acquisition_competence_date', el.origin_acquisition_competence_date,
          'prior_origin_exchange_id', el.prior_origin_exchange_id,
          'prior_chain_depth', el.chain_depth,
          'item_entry_date', el.item_entry_date,
          'allocated_cost_cents', el.delivered_allocated_cost_cents,
          'direct_cost_cents', el.delivered_direct_cost_cents,
          'direct_cost_entry_count', el.delivered_direct_cost_entry_count,
          'origin_cost_basis_cents', el.delivered_origin_cost_basis_cents,
          'listed_price_cents', el.listed_price_cents,
          'agreed_value_cents', el.agreed_value_cents
        )
        order by el.line_order asc
      ),
      '[]'::jsonb
    )
  into v_del_skus, v_delivered_json
  from public.exchange_lines el
  where el.company_id = p_company_id
    and el.exchange_id = p_exchange_id
    and el.direction = 'out';

  with rec_rows as (
    select
      el.id,
      el.exchange_id,
      el.line_order,
      el.item_id,
      el.sku,
      el.title,
      el.category,
      el.brand,
      el.model,
      el.serial_number,
      el.condition,
      el.operational_status_after as initial_operational_status,
      i.operational_status as current_operational_status,
      i.version as current_item_version,
      el.inventory_event_id as traded_in_event_id,
      el.origin_acquisition_id,
      el.origin_acquisition_title,
      el.origin_acquisition_competence_date,
      el.chain_depth,
      el.item_entry_date as entry_date,
      el.allocated_origin_cost_cents,
      el.allocated_boot_received_cents,
      el.carried_cost_basis_cents,
      el.agreed_value_cents,
      i.listed_price_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as post_trade_direct_cost_cents,
      case
        when sl.id is not null then 'resold'
        when i.operational_status in ('traded', 'discarded') then 'exited_non_sale'
        else 'in_stock'
      end as resale_status,
      sl.sale_id as resale_sale_id,
      sl.delivery_date as resale_delivery_date,
      sl.competence_year as resale_competence_year,
      sl.competence_month as resale_competence_month,
      sl.net_revenue_amount_cents as resale_net_revenue_cents,
      sl.profit_cents as resale_profit_cents,
      el.notes
    from public.exchange_lines el
    join public.inventory_items i
      on i.company_id = el.company_id and i.id = el.item_id
    left join lateral (
      select coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents
      from public.item_cost_entries ice
      where ice.company_id = el.company_id and ice.item_id = el.item_id
    ) dc on true
    left join public.sale_lines sl
      on sl.company_id = el.company_id and sl.item_id = el.item_id
    where el.company_id = p_company_id
      and el.exchange_id = p_exchange_id
      and el.direction = 'in'
  )
  select
    coalesce(pg_catalog.array_agg(r.sku order by r.line_order asc), array[]::text[]),
    pg_catalog.count(*) filter (where r.resale_status = 'resold')::integer,
    pg_catalog.count(*) filter (where r.resale_status = 'in_stock')::integer,
    coalesce(pg_catalog.sum(r.resale_profit_cents), 0::numeric),
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', r.id,
          'exchange_id', r.exchange_id,
          'line_order', r.line_order,
          'item_id', r.item_id,
          'sku', r.sku,
          'title', r.title,
          'category', r.category,
          'brand', r.brand,
          'model', r.model,
          'serial_number', r.serial_number,
          'condition', r.condition,
          'initial_operational_status', r.initial_operational_status,
          'current_operational_status', r.current_operational_status,
          'current_item_version', r.current_item_version,
          'traded_in_event_id', r.traded_in_event_id,
          'origin_acquisition_id', r.origin_acquisition_id,
          'origin_acquisition_title', r.origin_acquisition_title,
          'origin_acquisition_competence_date', r.origin_acquisition_competence_date,
          'chain_depth', r.chain_depth,
          'entry_date', r.entry_date,
          'allocated_origin_cost_cents', r.allocated_origin_cost_cents,
          'allocated_boot_received_cents', r.allocated_boot_received_cents,
          'carried_cost_basis_cents', r.carried_cost_basis_cents,
          'agreed_value_cents', r.agreed_value_cents,
          'listed_price_cents', r.listed_price_cents,
          'post_trade_direct_cost_cents', r.post_trade_direct_cost_cents,
          'resale_status', r.resale_status,
          'resale_sale_id', r.resale_sale_id,
          'resale_delivery_date', r.resale_delivery_date,
          'resale_competence_year', r.resale_competence_year,
          'resale_competence_month', r.resale_competence_month,
          'resale_net_revenue_cents', r.resale_net_revenue_cents,
          'resale_profit_cents', r.resale_profit_cents,
          'notes', r.notes
        )
        order by r.line_order asc
      ),
      '[]'::jsonb
    )
  into v_rec_skus, v_resold_count, v_in_stock_count, v_acc_profit, v_received_json
  from rec_rows r;

  v_resale_status := case
    when v_resold_count = v_exchange.received_item_count then 'fully_resold'
    when v_resold_count > 0 then 'partially_resold'
    when v_in_stock_count > 0 then 'in_stock'
    else 'exited_non_sale'
  end;

  select case
    when v_exchange.boot_kind = 'none' then pg_catalog.jsonb_build_object(
      'kind', 'none',
      'amount_cents', 0,
      'effective_date', null,
      'cash_entry_id', null,
      'payment_method', null,
      'reconciliation_status', null,
      'notes', null,
      'recorded_at', null
    )
    else pg_catalog.jsonb_build_object(
      'kind', 'received_now',
      'amount_cents', ebs.amount_cents,
      'effective_date', ebs.effective_date,
      'cash_entry_id', ce.id,
      'payment_method', ebs.payment_method,
      'reconciliation_status', ce.reconciliation_status,
      'notes', ebs.notes,
      'recorded_at', ebs.recorded_at
    )
  end
  into v_boot_json
  from (select 1) as dummy
  left join public.exchange_boot_settlements ebs
    on ebs.company_id = p_company_id and ebs.exchange_id = p_exchange_id
  left join public.cash_entries ce
    on ce.company_id = p_company_id and ce.exchange_boot_settlement_id = ebs.id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'traceability_kind', oa.traceability_kind,
        'origin_acquisition_id', oa.origin_acquisition_id,
        'origin_acquisition_title', oa.origin_acquisition_title,
        'origin_acquisition_competence_date', oa.origin_acquisition_competence_date,
        'origin_delivered_item_id', oa.origin_delivered_item_id,
        'origin_delivered_item_sku', oa.origin_delivered_item_sku,
        'share_basis_points', oa.share_basis_points,
        'origin_cost_basis_cents', oa.origin_cost_basis_cents,
        'carried_cost_basis_cents', oa.carried_cost_basis_cents
      )
      order by oa.recorded_at asc, oa.id asc
    ),
    '[]'::jsonb
  )
  into v_origin_alloc_json
  from public.exchange_origin_allocations oa
  where oa.company_id = p_company_id
    and oa.exchange_id = p_exchange_id;

  with lineage_node_ids as (
    select (elem ->> 'item_id')::uuid as item_id
    from pg_catalog.jsonb_array_elements(coalesce(v_lineage_json -> 'nodes', '[]'::jsonb)) as elem
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'sale_id', sl.sale_id,
        'sale_line_id', sl.id,
        'received_item_id', el.item_id,
        'received_item_sku', el.sku,
        'delivery_date', sl.delivery_date,
        'competence_year', sl.competence_year,
        'competence_month', sl.competence_month,
        'charged_amount_cents', sl.charged_amount_cents,
        'net_revenue_amount_cents', sl.net_revenue_amount_cents,
        'allocated_origin_cost_cents', el.allocated_origin_cost_cents,
        'allocated_boot_received_cents', el.allocated_boot_received_cents,
        'carried_cost_basis_cents', el.carried_cost_basis_cents,
        'post_trade_direct_cost_cents', sl.direct_cost_cents,
        'total_cost_cents', sl.total_cost_cents,
        'profit_cents', sl.profit_cents,
        'sale_line_count', sale_meta.line_count,
        'sale_includes_external_items', sale_meta.includes_external,
        'sale_cash_receipt_count', sale_meta.cash_receipt_count,
        'sale_cash_collected_cents', (s.carried_reservation_deposit_cents + s.direct_receipts_net_cash_cents)::bigint,
        'sale_receivable_remaining_cents', (s.charged_amount_cents - s.carried_reservation_deposit_cents - s.direct_receipts_gross_cents)::bigint
      )
      order by sl.delivery_date asc, el.line_order asc
    ),
    '[]'::jsonb
  )
  into v_downstream_json
  from public.exchange_lines el
  join public.sale_lines sl
    on sl.company_id = el.company_id and sl.item_id = el.item_id
  join public.sales s
    on s.company_id = sl.company_id and s.id = sl.sale_id
  join lateral (
    select
      (
        select pg_catalog.count(*)::integer
        from public.sale_lines sl2
        where sl2.company_id = s.company_id and sl2.sale_id = s.id
      ) as line_count,
      exists (
        select 1
        from public.sale_lines sl2
        where sl2.company_id = s.company_id
          and sl2.sale_id = s.id
          and not exists (select 1 from lineage_node_ids lni where lni.item_id = sl2.item_id)
      ) as includes_external,
      (
        (
          select pg_catalog.count(*)::integer
          from public.cash_entries ce_s
          where ce_s.company_id = s.company_id
            and ce_s.origin_sale_id = s.id
            and ce_s.entry_origin = 'sale_receipt'
        )
        + (
          select pg_catalog.count(*)::integer
          from public.sale_carried_reservation_payments scrp
          where scrp.company_id = s.company_id
            and scrp.sale_id = s.id
            and scrp.net_applied_cents > 0
        )
      )::integer as cash_receipt_count
  ) sale_meta on true
  where el.company_id = p_company_id
    and el.exchange_id = p_exchange_id
    and el.direction = 'in';

  return pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'exchange', pg_catalog.jsonb_build_object(
      'id', v_exchange.id,
      'company_id', v_exchange.company_id,
      'status', v_exchange.status,
      'origin_scope', v_exchange.origin_scope,
      'origin_traceability_kind', v_exchange.origin_traceability_kind,
      'allocation_mode', v_exchange.allocation_mode,
      'allocation_confirmed_by_user', v_exchange.allocation_confirmed_by_user,
      'version', v_exchange.version,
      'exchange_date', v_exchange.exchange_date,
      'counterparty_name', v_exchange.counterparty_name,
      'counterparty_contact', v_exchange.counterparty_contact,
      'currency_code', v_exchange.currency_code,
      'origin_acquisition_id', v_exchange.origin_acquisition_id,
      'origin_acquisition_title', v_acq_title,
      'delivered_item_count', v_exchange.delivered_item_count,
      'delivered_item_skus', pg_catalog.to_jsonb(v_del_skus),
      'received_item_count', v_exchange.received_item_count,
      'received_item_skus', pg_catalog.to_jsonb(v_rec_skus),
      'origin_cost_basis_total_cents', v_exchange.origin_cost_basis_total_cents,
      'boot_kind', v_exchange.boot_kind,
      'boot_received_cents', v_exchange.boot_received_cents,
      'boot_effective_date', v_exchange.boot_effective_date,
      'carried_cost_basis_total_cents', v_exchange.carried_cost_basis_total_cents,
      'delivered_agreed_total_cents', v_exchange.delivered_agreed_total_cents,
      'received_agreed_total_cents', v_exchange.received_agreed_total_cents,
      'agreed_balance_difference_cents', v_exchange.agreed_balance_difference_cents,
      'recognized_revenue_on_exchange_cents', 0,
      'recognized_profit_on_exchange_cents', 0,
      'recovery_delta_on_exchange_cents', v_exchange.boot_received_cents,
      'remaining_cost_to_recover_cents', v_exchange.carried_cost_basis_total_cents,
      'resold_unit_count', v_resold_count,
      'in_stock_unit_count', v_in_stock_count,
      'accumulated_realized_profit_cents', v_acc_profit::text,
      'resale_status', v_resale_status,
      'evidence_summary', v_exchange.evidence_summary,
      'notes', v_exchange.notes,
      'created_by', v_exchange.created_by,
      'actor_source', v_exchange.recorded_by_source,
      'recorded_at', v_exchange.recorded_at,
      'updated_at', v_exchange.updated_at
    ),
    'delivered_lines', v_delivered_json,
    'received_lines', v_received_json,
    'boot_settlement', v_boot_json,
    'origin_allocations', v_origin_alloc_json,
    'lineage', v_lineage_json,
    'downstream_resales', v_downstream_json,
    'post_confirmation_adjustment_status', 'pending_d07_approval'
  );
end;
$$;

revoke all on function public.get_exchange_detail(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_exchange_detail(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 16. Atualiza EST-01 complete_acquisition_cost_allocation: exclui descendentes de troca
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
    and i.origin_exchange_id is null
  order by i.id asc
  for update;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where i.allocated_cost_cents is not null)::integer,
    pg_catalog.count(*) filter (where i.id = any(v_item_ids))::integer
  into v_locked_count, v_already_allocated_count, v_matched_count
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.origin_acquisition_id = p_acquisition_id
    and i.origin_exchange_id is null;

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
      and origin_exchange_id is null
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
-- 17. Atualiza EST-01 list_company_acquisitions_summary: exclui descendentes de troca
-- ---------------------------------------------------------------------------
create or replace function public.list_company_acquisitions_summary(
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
        and i.origin_exchange_id is null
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
-- 18. Atualiza EST-02/EST-03 query_company_inventory: expõe origin_exchange_id e chain_depth
-- ---------------------------------------------------------------------------
create or replace function public.query_company_inventory(
  p_company_id uuid,
  p_search text default null,
  p_origin_acquisition_id uuid default null,
  p_origin_missing boolean default false,
  p_condition text default null,
  p_status text default null,
  p_age_mode text default 'any',
  p_age_min_days integer default null,
  p_age_max_days integer default null,
  p_price_mode text default 'any',
  p_price_min_cents bigint default null,
  p_price_max_cents bigint default null,
  p_sort text default 'entry_desc',
  p_item_id uuid default null,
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
  c_max_safe_cents constant bigint := 9007199254740991;
  c_max_age_days constant integer := 36500;
  v_actor_user_id uuid;
  v_search text;
  v_terms text[];
  v_patterns text[] := array[]::text[];
  v_term text;
  v_limit integer;
  v_offset integer;
  v_sort text;
  v_age_mode text;
  v_price_mode text;
  v_timezone text;
  v_today date;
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
    raise exception 'active company membership required for inventory query'
      using errcode = '42501';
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

  if p_origin_acquisition_id is not null and coalesce(p_origin_missing, false) then
    raise exception 'origin filter accepts either an acquisition or the missing-origin option, not both'
      using errcode = '22023';
  end if;

  if p_condition is not null
    and p_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  then
    raise exception 'invalid condition filter: %', p_condition
      using errcode = '22023';
  end if;

  if p_status is not null
    and p_status not in (
      'physical',
      'pending_inspection',
      'available',
      'reserved',
      'in_maintenance',
      'sold',
      'returned_for_inspection',
      'traded',
      'discarded'
    )
  then
    raise exception 'invalid status filter: %', p_status
      using errcode = '22023';
  end if;

  v_age_mode := coalesce(p_age_mode, 'any');
  if v_age_mode not in ('any', 'range', 'unavailable') then
    raise exception 'invalid age_mode: %', v_age_mode
      using errcode = '22023';
  end if;
  if v_age_mode = 'range' then
    if p_age_min_days is null and p_age_max_days is null then
      raise exception 'age range requires at least one bound'
        using errcode = '22023';
    end if;
    if p_age_min_days is not null and (p_age_min_days < 0 or p_age_min_days > c_max_age_days) then
      raise exception 'age_min_days must be between 0 and %', c_max_age_days
        using errcode = '22023';
    end if;
    if p_age_max_days is not null and (p_age_max_days < 0 or p_age_max_days > c_max_age_days) then
      raise exception 'age_max_days must be between 0 and %', c_max_age_days
        using errcode = '22023';
    end if;
    if p_age_min_days is not null and p_age_max_days is not null and p_age_min_days > p_age_max_days then
      raise exception 'age_min_days cannot exceed age_max_days'
        using errcode = '22023';
    end if;
  elsif p_age_min_days is not null or p_age_max_days is not null then
    raise exception 'age bounds require age_mode range'
      using errcode = '22023';
  end if;

  v_price_mode := coalesce(p_price_mode, 'any');
  if v_price_mode not in ('any', 'range', 'missing', 'zero') then
    raise exception 'invalid price_mode: %', v_price_mode
      using errcode = '22023';
  end if;
  if v_price_mode = 'range' then
    if p_price_min_cents is null and p_price_max_cents is null then
      raise exception 'price range requires at least one bound'
        using errcode = '22023';
    end if;
    if p_price_min_cents is not null and (p_price_min_cents < 0 or p_price_min_cents > c_max_safe_cents) then
      raise exception 'price_min_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if p_price_max_cents is not null and (p_price_max_cents < 0 or p_price_max_cents > c_max_safe_cents) then
      raise exception 'price_max_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if p_price_min_cents is not null and p_price_max_cents is not null and p_price_min_cents > p_price_max_cents then
      raise exception 'price_min_cents cannot exceed price_max_cents'
        using errcode = '22023';
    end if;
  elsif p_price_min_cents is not null or p_price_max_cents is not null then
    raise exception 'price bounds require price_mode range'
      using errcode = '22023';
  end if;

  v_sort := coalesce(p_sort, 'entry_desc');
  if v_sort not in ('entry_desc', 'entry_asc', 'sku_asc', 'sku_desc', 'price_asc', 'price_desc', 'title_asc') then
    raise exception 'invalid sort: %', v_sort
      using errcode = '22023';
  end if;

  select c.timezone
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with direct_costs as (
    select
      ce.item_id,
      pg_catalog.count(*)::integer as entry_count,
      pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
    group by ce.item_id
  ),
  derived as (
    select
      i.id,
      i.company_id,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      i.chain_depth,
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
      coalesce(dc.entry_count, 0) as direct_cost_entry_count,
      dc.direct_cost_cents as direct_cost_cents,
      case
        when i.allocated_cost_cents is not null
          then i.allocated_cost_cents + coalesce(dc.direct_cost_cents, 0)
        else null
      end as total_cost_cents,
      (i.operational_status in (
        'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection'
      )) as is_physical,
      (i.operational_status = 'available') as is_available,
      (i.operational_status in ('sold', 'traded', 'discarded')) as is_exited,
      ex.exit_date,
      case
        when i.allocated_cost_cents is not null then 'declared'
        when a.contracted_amount_cents is not null then 'pending'
        else 'unknown'
      end as cost_state
    from public.inventory_items i
    left join public.acquisitions a
      on a.company_id = i.company_id
     and a.id = i.origin_acquisition_id
    left join direct_costs dc
      on dc.item_id = i.id
    left join lateral (
      select pg_catalog.max(e.business_date) as exit_date
      from public.inventory_item_events e
      where e.company_id = i.company_id
        and e.item_id = i.id
        and e.new_status = i.operational_status
        and e.previous_status is distinct from e.new_status
    ) ex on i.operational_status in ('sold', 'traded', 'discarded')
    where i.company_id = p_company_id
  ),
  base as (
    select
      d.*,
      case
        when d.entry_date is null then 'no_entry_date'
        when d.entry_date > v_today then 'future_entry_date'
        when d.is_exited and d.exit_date is null then 'exit_not_recorded'
        when d.is_exited and d.exit_date < d.entry_date then 'invalid_exit_date'
        when d.is_exited and d.exit_date > v_today then 'future_exit_date'
        else 'known'
      end as age_state
    from derived d
  ),
  measured as (
    select
      b.*,
      case
        when b.age_state = 'known'
          then (case when b.is_exited then b.exit_date else v_today end) - b.entry_date
        else null
      end as age_days
    from base b
  ),
  filtered as (
    select m.*
    from measured m
    where (p_item_id is null or m.id = p_item_id)
      and (p_origin_acquisition_id is null or m.origin_acquisition_id = p_origin_acquisition_id)
      and (not coalesce(p_origin_missing, false) or m.origin_acquisition_id is null)
      and (p_condition is null or m.condition = p_condition)
      and (
        p_status is null
        or (p_status = 'physical' and m.is_physical)
        or (p_status <> 'physical' and m.operational_status = p_status)
      )
      and (
        v_age_mode = 'any'
        or (v_age_mode = 'unavailable' and m.age_days is null)
        or (
          v_age_mode = 'range'
          and m.age_days is not null
          and (p_age_min_days is null or m.age_days >= p_age_min_days)
          and (p_age_max_days is null or m.age_days <= p_age_max_days)
        )
      )
      and (
        v_price_mode = 'any'
        or (v_price_mode = 'missing' and m.listed_price_cents is null)
        or (v_price_mode = 'zero' and m.listed_price_cents = 0)
        or (
          v_price_mode = 'range'
          and m.listed_price_cents is not null
          and (p_price_min_cents is null or m.listed_price_cents >= p_price_min_cents)
          and (p_price_max_cents is null or m.listed_price_cents <= p_price_max_cents)
        )
      )
      and (
        v_search is null
        or not exists (
          select 1
          from pg_catalog.unnest(v_patterns) as t(pat)
          where not (
            m.sku ilike t.pat escape '\'
            or m.category ilike t.pat escape '\'
            or m.title ilike t.pat escape '\'
            or coalesce(m.brand, '') ilike t.pat escape '\'
            or coalesce(m.model, '') ilike t.pat escape '\'
          )
        )
      )
  ),
  paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when v_sort = 'entry_asc' then f.entry_date end asc nulls last,
          case when v_sort = 'entry_desc' then f.entry_date end desc nulls last,
          case when v_sort = 'price_asc' then f.listed_price_cents end asc nulls last,
          case when v_sort = 'price_desc' then f.listed_price_cents end desc nulls last,
          case when v_sort = 'sku_desc' then f.sku end desc,
          case when v_sort = 'title_asc' then f.title end asc,
          f.sku asc,
          f.id asc
      ) as rn
    from filtered f
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'sort', v_sort,
    'limit', v_limit,
    'offset', v_offset,
    'filtered', (
      select pg_catalog.jsonb_build_object(
        'total', pg_catalog.count(*),
        'physical', pg_catalog.count(*) filter (where f.is_physical),
        'available', pg_catalog.count(*) filter (where f.is_available),
        'cost_missing', pg_catalog.count(*) filter (where f.allocated_cost_cents is null),
        'price_missing', pg_catalog.count(*) filter (where f.listed_price_cents is null),
        'age_unavailable', pg_catalog.count(*) filter (where f.age_days is null)
      )
      from filtered f
    ),
    'company', (
      select pg_catalog.jsonb_build_object(
        'total', pg_catalog.count(*),
        'physical', pg_catalog.count(*) filter (where m.is_physical),
        'available', pg_catalog.count(*) filter (where m.is_available),
        'cost_missing', pg_catalog.count(*) filter (where m.allocated_cost_cents is null),
        'price_missing', pg_catalog.count(*) filter (where m.listed_price_cents is null),
        'age_unavailable', pg_catalog.count(*) filter (where m.age_days is null)
      )
      from measured m
    ),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'origin_acquisition_id', p.origin_acquisition_id,
            'origin_exchange_id', p.origin_exchange_id,
            'chain_depth', p.chain_depth,
            'sku', p.sku,
            'category', p.category,
            'title', p.title,
            'brand', p.brand,
            'model', p.model,
            'serial_number', p.serial_number,
            'condition', p.condition,
            'operational_status', p.operational_status,
            'entry_date', p.entry_date,
            'currency_code', p.currency_code,
            'allocated_cost_cents', p.allocated_cost_cents,
            'direct_cost_cents', p.direct_cost_cents,
            'direct_cost_entry_count', p.direct_cost_entry_count,
            'total_cost_cents', p.total_cost_cents,
            'listed_price_cents', p.listed_price_cents,
            'notes', p.notes,
            'recorded_by_source', p.recorded_by_source,
            'created_by', p.created_by,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at,
            'version', p.version,
            'origin_title', p.origin_title,
            'origin_type', p.origin_type,
            'origin_competence_date', p.origin_competence_date,
            'origin_contracted_amount_cents', p.origin_contracted_amount_cents,
            'cost_state', p.cost_state,
            'is_physical', p.is_physical,
            'is_available', p.is_available,
            'age_state', p.age_state,
            'age_days', p.age_days
          )
          order by p.rn
        )
        from paged p
        where p.rn > v_offset
          and p.rn <= v_offset + v_limit
      ),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_company_inventory(
  uuid, text, uuid, boolean, text, text, text, integer, integer, text, bigint, bigint, text, uuid, integer, integer
) from public, anon, authenticated;

grant execute on function public.query_company_inventory(
  uuid, text, uuid, boolean, text, text, text, integer, integer, text, bigint, bigint, text, uuid, integer, integer
) to authenticated;

-- ---------------------------------------------------------------------------
-- 19. Atualiza FIN-01 query_company_financial_overview: suporta exchange_boot_receipt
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
    'reservation_refund',
    'sale_receipt',
    'sale_fee_settlement',
    'sale_freight_settlement',
    'exchange_boot_receipt'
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
      ce.origin_sale_id,
      ce.sale_receipt_id,
      ce.sale_charge_settlement_id,
      ce.origin_exchange_id,
      ce.exchange_boot_settlement_id,
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      coalesce(o.counterparty_name, r.customer_name, s.customer_name, ex.counterparty_name) as counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title,
      r.customer_name as reservation_customer_name,
      s.customer_name as sale_customer_name,
      ex.counterparty_name as exchange_counterparty_name
    from public.cash_entries ce
    left join public.financial_obligations o
      on o.company_id = ce.company_id and o.id = ce.obligation_id
    left join public.acquisitions a
      on a.company_id = ce.company_id and a.id = ce.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = ce.company_id and i.id = ce.origin_item_id
    left join public.reservations r
      on r.company_id = ce.company_id and r.id = ce.origin_reservation_id
    left join public.sales s
      on s.company_id = ce.company_id and s.id = ce.origin_sale_id
    left join public.exchanges ex
      on ex.company_id = ce.company_id and ex.id = ce.origin_exchange_id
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
          'reservation_refund', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'reservation_refund' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'sale_receipt', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'sale_receipt' and c.entry_direction = 'inflow'), 0::numeric)::text,
          'sale_fee_settlement', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'sale_fee_settlement' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'sale_freight_settlement', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'sale_freight_settlement' and c.entry_direction = 'outflow'), 0::numeric)::text,
          'exchange_boot_receipt', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'exchange_boot_receipt' and c.entry_direction = 'inflow'), 0::numeric)::text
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
            'origin_sale_id', p.origin_sale_id,
            'sale_receipt_id', p.sale_receipt_id,
            'sale_charge_settlement_id', p.sale_charge_settlement_id,
            'origin_exchange_id', p.origin_exchange_id,
            'exchange_boot_settlement_id', p.exchange_boot_settlement_id,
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
            'reservation_customer_name', p.reservation_customer_name,
            'sale_customer_name', p.sale_customer_name,
            'exchange_counterparty_name', p.exchange_counterparty_name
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
-- 20. Atualiza NEG-02 confirm_sale: registra origin_exchange_id e cost_origin de troca
-- ---------------------------------------------------------------------------
create or replace function public.confirm_sale(
  p_company_id uuid,
  p_idempotency_key text,
  p_origin_kind text,
  p_delivery_date date,
  p_items jsonb,
  p_discount_amount_cents bigint default 0,
  p_fee_amount_cents bigint default 0,
  p_fee_counterparty_name text default null,
  p_fee_due_date date default null,
  p_seller_freight_amount_cents bigint default 0,
  p_seller_freight_counterparty_name text default null,
  p_seller_freight_due_date date default null,
  p_customer_name text default null,
  p_customer_contact text default null,
  p_sales_channel text default null,
  p_sales_channel_note text default null,
  p_notes text default null,
  p_reservation_id uuid default null,
  p_expected_reservation_version integer default null,
  p_expected_net_deposit_cents bigint default null,
  p_installments jsonb default null,
  p_initial_receipt jsonb default null,
  p_initial_charge_settlements jsonb default null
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
  v_origin_kind text;
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_discount_cents bigint;
  v_fee_cents bigint;
  v_freight_cents bigint;
  v_total_charges_cents bigint;
  v_fee_counterparty text;
  v_freight_counterparty text;
  v_customer_name text;
  v_customer_contact text;
  v_sales_channel text;
  v_sales_channel_note text;
  v_notes text;
  v_competence_year integer;
  v_competence_month integer;
  v_item_count integer;
  v_idx integer;
  v_entry jsonb;
  v_item_id uuid;
  v_expected_version bigint;
  v_line_gross bigint;
  v_line_discount bigint;
  v_line_fee bigint;
  v_line_freight bigint;
  v_item_ids uuid[] := array[]::uuid[];
  v_expected_versions integer[] := array[]::integer[];
  v_gross_arr bigint[] := array[]::bigint[];
  v_manual_discount_arr bigint[] := array[]::bigint[];
  v_manual_fee_arr bigint[] := array[]::bigint[];
  v_manual_freight_arr bigint[] := array[]::bigint[];
  v_has_any_manual_discount boolean := false;
  v_has_any_missing_discount boolean := false;
  v_has_any_manual_fee boolean := false;
  v_has_any_missing_fee boolean := false;
  v_has_any_manual_freight boolean := false;
  v_has_any_missing_freight boolean := false;
  v_discount_arr bigint[];
  v_charged_arr bigint[] := array[]::bigint[];
  v_fee_arr bigint[];
  v_freight_arr bigint[];
  v_distinct_item_count integer;
  v_gross_sum numeric := 0;
  v_gross_total_cents bigint;
  v_charged_total_cents bigint;
  v_net_revenue_total_cents bigint;
  v_sum_check numeric;
  v_normalized_items jsonb := '[]'::jsonb;
  v_installment_count integer := 0;
  v_inst_due date;
  v_inst_amount bigint;
  v_inst_label text;
  v_inst_notes text;
  v_inst_sum numeric := 0;
  v_normalized_installments jsonb := '[]'::jsonb;
  v_has_init_receipt boolean := false;
  v_ir_gross bigint := null;
  v_ir_date date := null;
  v_ir_withheld_fee bigint := 0;
  v_ir_withheld_freight bigint := 0;
  v_ir_net_cash bigint := null;
  v_ir_method text := null;
  v_ir_seq integer := null;
  v_ir_notes text := null;
  v_normalized_init_receipt jsonb := null;
  v_init_cs_count integer := 0;
  v_cs_kind text;
  v_cs_amount bigint;
  v_cs_date date;
  v_cs_method text;
  v_cs_notes text;
  v_cs_fee_sum numeric := 0;
  v_cs_freight_sum numeric := 0;
  v_normalized_init_cs jsonb := '[]'::jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_res_row record;
  v_res_net_deposit_cents bigint := 0;
  v_res_customer_name text := null;
  v_res_customer_contact text := null;
  v_res_version_before integer := null;
  v_res_version_after integer := null;
  v_res_expires_on date := null;
  v_res_agreed_cents bigint := null;
  v_res_total_received_cents numeric(38, 0) := null;
  v_res_total_refunded_cents numeric(38, 0) := null;
  v_effective_customer_name text := null;
  v_effective_customer_contact text := null;
  v_res_active_item_ids uuid[];
  v_res_active_match_count integer;
  v_receivable_after_deposit bigint;
  v_unscheduled_cents numeric;
  v_locked_count integer;
  v_unavailable_ids uuid[] := array[]::uuid[];
  v_version_conflict_ids uuid[] := array[]::uuid[];
  v_item_row record;
  v_known_cost_count integer := 0;
  v_unknown_cost_count integer := 0;
  v_known_cost_sum numeric := 0;
  v_cost_completeness text;
  v_total_cost_cents bigint := null;
  v_profit_cents bigint := null;
  v_line_cost_state text;
  v_line_cost_origin text;
  v_line_total_cost bigint;
  v_line_profit bigint;
  v_line_net_revenue bigint;
  v_sale_id uuid;
  v_sale_recorded_at timestamptz;
  v_carried_count integer := 0;
  v_fee_charge_id uuid := null;
  v_freight_charge_id uuid := null;
  v_installment_ids uuid[] := array[]::uuid[];
  v_inst_id uuid;
  v_ir_installment_id uuid := null;
  v_ir_id uuid := null;
  v_ir_cash_entry_id uuid := null;
  v_cs_id uuid;
  v_cs_ids uuid[] := array[]::uuid[];
  v_cs_charge_id uuid;
  v_cs_cash_origin text;
  v_cash_desc text;
  v_direct_receipts_gross bigint := 0;
  v_direct_receipts_net_cash bigint := 0;
  v_charges_withheld_total bigint := 0;
  v_charges_paid_sep_total bigint := 0;
  v_receivable_remaining bigint;
  v_receivable_status text;
  v_charges_remaining bigint;
  v_charge_summary_status text;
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
    raise exception 'active company membership required to confirm sale'
      using errcode = '42501';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  v_origin_kind := pg_catalog.btrim(coalesce(p_origin_kind, ''));
  if v_origin_kind not in ('direct', 'reservation_conversion') then
    raise exception 'invalid sale origin_kind: %', v_origin_kind
      using errcode = '22023';
  end if;

  if v_origin_kind = 'direct' then
    if p_reservation_id is not null
      or p_expected_reservation_version is not null
      or p_expected_net_deposit_cents is not null
    then
      raise exception 'direct sale cannot specify reservation conversion fields'
        using errcode = '22023';
    end if;
  else
    if p_reservation_id is null
      or p_expected_reservation_version is null
      or p_expected_reservation_version < 1
      or p_expected_net_deposit_cents is null
      or p_expected_net_deposit_cents < 0
      or p_expected_net_deposit_cents > c_max_safe_cents
    then
      raise exception 'reservation_conversion requires reservation_id, expected_reservation_version and expected_net_deposit_cents'
        using errcode = '22023';
    end if;
  end if;

  if p_delivery_date is null or p_delivery_date < date '1970-01-01' then
    raise exception 'delivery_date must be a valid ISO date'
      using errcode = '22023';
  end if;

  v_competence_year := extract(year from p_delivery_date)::integer;
  v_competence_month := extract(month from p_delivery_date)::integer;

  v_discount_cents := coalesce(p_discount_amount_cents, 0);
  v_fee_cents := coalesce(p_fee_amount_cents, 0);
  v_freight_cents := coalesce(p_seller_freight_amount_cents, 0);

  if v_discount_cents < 0 or v_discount_cents > c_max_safe_cents then
    raise exception 'discount_amount_cents out of range'
      using errcode = '22023';
  end if;
  if v_fee_cents < 0 or v_fee_cents > c_max_safe_cents then
    raise exception 'fee_amount_cents out of range'
      using errcode = '22023';
  end if;
  if v_freight_cents < 0 or v_freight_cents > c_max_safe_cents then
    raise exception 'seller_freight_amount_cents out of range'
      using errcode = '22023';
  end if;
  if (v_fee_cents::numeric + v_freight_cents::numeric) > c_max_safe_cents::numeric then
    raise exception 'total charges exceed safe monetary range'
      using errcode = '22023';
  end if;
  v_total_charges_cents := v_fee_cents + v_freight_cents;

  v_fee_counterparty := nullif(pg_catalog.btrim(coalesce(p_fee_counterparty_name, '')), '');
  if v_fee_counterparty is not null and pg_catalog.char_length(v_fee_counterparty) > 160 then
    raise exception 'fee_counterparty_name cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_freight_counterparty := nullif(pg_catalog.btrim(coalesce(p_seller_freight_counterparty_name, '')), '');
  if v_freight_counterparty is not null and pg_catalog.char_length(v_freight_counterparty) > 160 then
    raise exception 'seller_freight_counterparty_name cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  if p_fee_due_date is not null and p_fee_due_date < date '1970-01-01' then
    raise exception 'fee_due_date must be a valid ISO date'
      using errcode = '22023';
  end if;
  if p_seller_freight_due_date is not null and p_seller_freight_due_date < date '1970-01-01' then
    raise exception 'seller_freight_due_date must be a valid ISO date'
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

  v_sales_channel := nullif(pg_catalog.btrim(coalesce(p_sales_channel, '')), '');
  if v_sales_channel is not null and v_sales_channel not in (
    'direct_local', 'whatsapp', 'olx', 'mercado_livre',
    'marketplace_other', 'instagram', 'referral', 'other'
  ) then
    raise exception 'invalid sales_channel: %', v_sales_channel
      using errcode = '22023';
  end if;

  v_sales_channel_note := nullif(pg_catalog.btrim(coalesce(p_sales_channel_note, '')), '');
  if v_sales_channel_note is not null and pg_catalog.char_length(v_sales_channel_note) > 160 then
    raise exception 'sales_channel_note cannot exceed 160 characters'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 1000 then
    raise exception 'notes cannot exceed 1000 characters'
      using errcode = '22023';
  end if;

  -- Valida e normaliza itens da venda
  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be a non-empty JSON array'
      using errcode = '22023';
  end if;

  v_item_count := pg_catalog.jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 100 then
    raise exception 'sale must include between 1 and 100 items'
      using errcode = '22023';
  end if;

  for v_idx in 0..(v_item_count - 1) loop
    v_entry := p_items -> v_idx;
    if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
      raise exception 'each item entry must be a JSON object'
        using errcode = '22023';
    end if;

    begin
      v_item_id := (v_entry ->> 'item_id')::uuid;
    exception when others then
      raise exception 'invalid item_id at index %', v_idx + 1
        using errcode = '22023';
    end;
    if v_item_id is null then
      raise exception 'item_id is required at index %', v_idx + 1
        using errcode = '22023';
    end if;

    begin
      v_expected_version := (v_entry ->> 'expected_version')::bigint;
    exception when others then
      raise exception 'invalid expected_version at index %', v_idx + 1
        using errcode = '22023';
    end;
    if v_expected_version is null or v_expected_version < 1 or v_expected_version > 2147483647 then
      raise exception 'expected_version must be a positive integer at index %', v_idx + 1
        using errcode = '22023';
    end if;

    begin
      v_line_gross := (v_entry ->> 'gross_amount_cents')::bigint;
    exception when others then
      raise exception 'invalid gross_amount_cents at index %', v_idx + 1
        using errcode = '22023';
    end;
    if v_line_gross is null or v_line_gross < 0 or v_line_gross > c_max_safe_cents then
      raise exception 'gross_amount_cents out of range at index %', v_idx + 1
        using errcode = '22023';
    end if;

    if v_entry ? 'discount_amount_cents' and (v_entry -> 'discount_amount_cents') is not null
       and pg_catalog.jsonb_typeof(v_entry -> 'discount_amount_cents') <> 'null'
    then
      begin
        v_line_discount := (v_entry ->> 'discount_amount_cents')::bigint;
      exception when others then
        raise exception 'invalid line discount_amount_cents at index %', v_idx + 1
          using errcode = '22023';
      end;
      if v_line_discount < 0 or v_line_discount > c_max_safe_cents then
        raise exception 'line discount_amount_cents out of range at index %', v_idx + 1
          using errcode = '22023';
      end if;
      v_has_any_manual_discount := true;
    else
      v_line_discount := null;
      v_has_any_missing_discount := true;
    end if;

    if v_entry ? 'fee_amount_cents' and (v_entry -> 'fee_amount_cents') is not null
       and pg_catalog.jsonb_typeof(v_entry -> 'fee_amount_cents') <> 'null'
    then
      begin
        v_line_fee := (v_entry ->> 'fee_amount_cents')::bigint;
      exception when others then
        raise exception 'invalid line fee_amount_cents at index %', v_idx + 1
          using errcode = '22023';
      end;
      if v_line_fee < 0 or v_line_fee > c_max_safe_cents then
        raise exception 'line fee_amount_cents out of range at index %', v_idx + 1
          using errcode = '22023';
      end if;
      v_has_any_manual_fee := true;
    else
      v_line_fee := null;
      v_has_any_missing_fee := true;
    end if;

    if v_entry ? 'seller_freight_amount_cents' and (v_entry -> 'seller_freight_amount_cents') is not null
       and pg_catalog.jsonb_typeof(v_entry -> 'seller_freight_amount_cents') <> 'null'
    then
      begin
        v_line_freight := (v_entry ->> 'seller_freight_amount_cents')::bigint;
      exception when others then
        raise exception 'invalid line seller_freight_amount_cents at index %', v_idx + 1
          using errcode = '22023';
      end;
      if v_line_freight < 0 or v_line_freight > c_max_safe_cents then
        raise exception 'line seller_freight_amount_cents out of range at index %', v_idx + 1
          using errcode = '22023';
      end if;
      v_has_any_manual_freight := true;
    else
      v_line_freight := null;
      v_has_any_missing_freight := true;
    end if;

    v_item_ids := pg_catalog.array_append(v_item_ids, v_item_id);
    v_expected_versions := pg_catalog.array_append(v_expected_versions, v_expected_version::integer);
    v_gross_arr := pg_catalog.array_append(v_gross_arr, v_line_gross);
    v_manual_discount_arr := pg_catalog.array_append(v_manual_discount_arr, v_line_discount);
    v_manual_fee_arr := pg_catalog.array_append(v_manual_fee_arr, v_line_fee);
    v_manual_freight_arr := pg_catalog.array_append(v_manual_freight_arr, v_line_freight);
    v_gross_sum := v_gross_sum + v_line_gross::numeric;

    v_normalized_items := v_normalized_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'item_id', v_item_id,
        'expected_version', v_expected_version::integer,
        'gross_amount_cents', v_line_gross,
        'discount_amount_cents', v_line_discount,
        'fee_amount_cents', v_line_fee,
        'seller_freight_amount_cents', v_line_freight
      )
    );
  end loop;

  select pg_catalog.count(distinct x)::integer
  into v_distinct_item_count
  from pg_catalog.unnest(v_item_ids) as x;

  if v_distinct_item_count <> v_item_count then
    raise exception 'duplicate item_id in sale items list'
      using errcode = '22023';
  end if;

  if v_gross_sum <= 0 or v_gross_sum > c_max_safe_cents::numeric then
    raise exception 'total gross_amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;
  v_gross_total_cents := v_gross_sum::bigint;

  if v_discount_cents >= v_gross_total_cents then
    raise exception 'discount_amount_cents must be strictly less than total gross_amount_cents'
      using errcode = '22023';
  end if;

  v_charged_total_cents := v_gross_total_cents - v_discount_cents;
  if (v_charged_total_cents::numeric - v_total_charges_cents::numeric) < (-c_max_safe_cents)::numeric
     or (v_charged_total_cents::numeric - v_total_charges_cents::numeric) > c_max_safe_cents::numeric
  then
    raise exception 'net_revenue_amount_cents out of safe monetary range'
      using errcode = '22023';
  end if;
  v_net_revenue_total_cents := v_charged_total_cents - v_total_charges_cents;

  -- Resolve rateio de desconto (todos manuais fechando o total OU rateio determinístico)
  if v_has_any_manual_discount and v_has_any_missing_discount then
    raise exception 'specify line discount_amount_cents for all items or omit for all'
      using errcode = '22023';
  elsif v_has_any_manual_discount then
    select coalesce(pg_catalog.sum(x::numeric), 0) into v_sum_check
    from pg_catalog.unnest(v_manual_discount_arr) as x;
    if v_sum_check <> v_discount_cents::numeric then
      raise exception 'sum of line discounts (%) does not equal sale discount (%)', v_sum_check, v_discount_cents
        using errcode = '22023';
    end if;
    v_discount_arr := v_manual_discount_arr;
  else
    v_discount_arr := internal.allocate_sale_amount_deterministic(v_discount_cents, v_gross_arr);
  end if;

  for v_idx in 1..v_item_count loop
    if v_discount_arr[v_idx] > v_gross_arr[v_idx] then
      raise exception 'line discount exceeds line gross at index %', v_idx
        using errcode = '22023';
    end if;
    v_charged_arr := pg_catalog.array_append(v_charged_arr, v_gross_arr[v_idx] - v_discount_arr[v_idx]);
  end loop;

  -- Resolve rateio de taxa
  if v_has_any_manual_fee and v_has_any_missing_fee then
    raise exception 'specify line fee_amount_cents for all items or omit for all'
      using errcode = '22023';
  elsif v_has_any_manual_fee then
    select coalesce(pg_catalog.sum(x::numeric), 0) into v_sum_check
    from pg_catalog.unnest(v_manual_fee_arr) as x;
    if v_sum_check <> v_fee_cents::numeric then
      raise exception 'sum of line fees (%) does not equal sale fee (%)', v_sum_check, v_fee_cents
        using errcode = '22023';
    end if;
    v_fee_arr := v_manual_fee_arr;
  else
    v_fee_arr := internal.allocate_sale_amount_deterministic(v_fee_cents, v_charged_arr);
  end if;

  -- Resolve rateio de frete suportado
  if v_has_any_manual_freight and v_has_any_missing_freight then
    raise exception 'specify line seller_freight_amount_cents for all items or omit for all'
      using errcode = '22023';
  elsif v_has_any_manual_freight then
    select coalesce(pg_catalog.sum(x::numeric), 0) into v_sum_check
    from pg_catalog.unnest(v_manual_freight_arr) as x;
    if v_sum_check <> v_freight_cents::numeric then
      raise exception 'sum of line seller_freight (%) does not equal sale seller_freight (%)', v_sum_check, v_freight_cents
        using errcode = '22023';
    end if;
    v_freight_arr := v_manual_freight_arr;
  else
    v_freight_arr := internal.allocate_sale_amount_deterministic(v_freight_cents, v_charged_arr);
  end if;

  -- Valida parcelas previstas opcionais (vencimentos futuros são válidos e nunca geram caixa)
  if p_installments is not null and pg_catalog.jsonb_typeof(p_installments) <> 'null' then
    if pg_catalog.jsonb_typeof(p_installments) <> 'array' then
      raise exception 'installments must be a JSON array when provided'
        using errcode = '22023';
    end if;
    v_installment_count := pg_catalog.jsonb_array_length(p_installments);
    if v_installment_count > 60 then
      raise exception 'installments cannot exceed 60 entries'
        using errcode = '22023';
    end if;

    for v_idx in 0..(v_installment_count - 1) loop
      v_entry := p_installments -> v_idx;
      if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
        raise exception 'installment entry at index % must be an object', v_idx + 1
          using errcode = '22023';
      end if;

      begin
        v_inst_due := (v_entry ->> 'due_date')::date;
      exception when others then
        raise exception 'invalid due_date in installment %', v_idx + 1
          using errcode = '22023';
      end;
      if v_inst_due is null or v_inst_due < date '1970-01-01' then
        raise exception 'due_date is required in installment %', v_idx + 1
          using errcode = '22023';
      end if;

      begin
        v_inst_amount := (v_entry ->> 'expected_amount_cents')::bigint;
      exception when others then
        raise exception 'invalid expected_amount_cents in installment %', v_idx + 1
          using errcode = '22023';
      end;
      if v_inst_amount is null or v_inst_amount < 1 or v_inst_amount > c_max_safe_cents then
        raise exception 'expected_amount_cents out of range in installment %', v_idx + 1
          using errcode = '22023';
      end if;

      v_inst_label := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'label', '')), '');
      if v_inst_label is not null and pg_catalog.char_length(v_inst_label) > 120 then
        raise exception 'installment label cannot exceed 120 characters'
          using errcode = '22023';
      end if;
      v_inst_notes := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'notes', '')), '');

      v_inst_sum := v_inst_sum + v_inst_amount::numeric;
      v_normalized_installments := v_normalized_installments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'sequence_number', v_idx + 1,
          'due_date', v_inst_due,
          'expected_amount_cents', v_inst_amount,
          'label', v_inst_label,
          'notes', v_inst_notes
        )
      );
    end loop;
  end if;

  -- Valida recebimento inicial opcional
  if p_initial_receipt is not null and pg_catalog.jsonb_typeof(p_initial_receipt) <> 'null' then
    if pg_catalog.jsonb_typeof(p_initial_receipt) <> 'object' then
      raise exception 'initial_receipt must be a JSON object'
        using errcode = '22023';
    end if;
    v_has_init_receipt := true;

    begin
      v_ir_gross := (p_initial_receipt ->> 'gross_amount_cents')::bigint;
    exception when others then
      raise exception 'invalid initial_receipt.gross_amount_cents'
        using errcode = '22023';
    end;
    if v_ir_gross is null or v_ir_gross < 1 or v_ir_gross > c_max_safe_cents then
      raise exception 'initial_receipt.gross_amount_cents must be positive'
        using errcode = '22023';
    end if;

    begin
      v_ir_date := (p_initial_receipt ->> 'effective_date')::date;
    exception when others then
      raise exception 'invalid initial_receipt.effective_date'
        using errcode = '22023';
    end;
    if v_ir_date is null or v_ir_date < date '1970-01-01' then
      raise exception 'initial_receipt.effective_date is required'
        using errcode = '22023';
    end if;

    begin
      v_ir_withheld_fee := coalesce((p_initial_receipt ->> 'withheld_fee_cents')::bigint, 0);
      v_ir_withheld_freight := coalesce((p_initial_receipt ->> 'withheld_freight_cents')::bigint, 0);
    exception when others then
      raise exception 'invalid withholding amounts in initial_receipt'
        using errcode = '22023';
    end;

    if v_ir_withheld_fee < 0 or v_ir_withheld_freight < 0 then
      raise exception 'withholding amounts cannot be negative'
        using errcode = '22023';
    end if;
    if v_ir_withheld_fee > v_fee_cents then
      raise exception 'charge_overpayment: initial_receipt withheld_fee_cents exceeds sale fee_amount_cents'
        using errcode = 'P0427';
    end if;
    if v_ir_withheld_freight > v_freight_cents then
      raise exception 'charge_overpayment: initial_receipt withheld_freight_cents exceeds sale seller_freight_amount_cents'
        using errcode = 'P0427';
    end if;
    if (v_ir_withheld_fee::numeric + v_ir_withheld_freight::numeric) > v_ir_gross::numeric then
      raise exception 'initial_receipt total withholding cannot exceed gross_amount_cents'
        using errcode = '22023';
    end if;
    v_ir_net_cash := v_ir_gross - v_ir_withheld_fee - v_ir_withheld_freight;

    v_ir_method := nullif(pg_catalog.btrim(coalesce(p_initial_receipt ->> 'payment_method', '')), '');
    if v_ir_method is not null and v_ir_method not in (
      'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
    ) then
      raise exception 'invalid initial_receipt.payment_method: %', v_ir_method
        using errcode = '22023';
    end if;

    if p_initial_receipt ? 'installment_sequence'
       and (p_initial_receipt -> 'installment_sequence') is not null
       and pg_catalog.jsonb_typeof(p_initial_receipt -> 'installment_sequence') <> 'null'
    then
      begin
        v_ir_seq := (p_initial_receipt ->> 'installment_sequence')::integer;
      exception when others then
        raise exception 'invalid initial_receipt.installment_sequence'
          using errcode = '22023';
      end;
      if v_ir_seq < 1 or v_ir_seq > v_installment_count then
        raise exception 'initial_receipt.installment_sequence out of bounds'
          using errcode = '22023';
      end if;
      if v_ir_gross > ((v_normalized_installments -> (v_ir_seq - 1) ->> 'expected_amount_cents')::bigint) then
        raise exception 'overpayment: initial_receipt exceeds linked installment expected_amount_cents'
          using errcode = 'P0426';
      end if;
    end if;

    v_ir_notes := nullif(pg_catalog.btrim(coalesce(p_initial_receipt ->> 'notes', '')), '');
    v_normalized_init_receipt := pg_catalog.jsonb_build_object(
      'gross_amount_cents', v_ir_gross,
      'effective_date', v_ir_date,
      'withheld_fee_cents', v_ir_withheld_fee,
      'withheld_freight_cents', v_ir_withheld_freight,
      'payment_method', v_ir_method,
      'installment_sequence', v_ir_seq,
      'notes', v_ir_notes
    );
  end if;

  -- Valida liquidações iniciais separadas de encargos opcionais
  if p_initial_charge_settlements is not null and pg_catalog.jsonb_typeof(p_initial_charge_settlements) <> 'null' then
    if pg_catalog.jsonb_typeof(p_initial_charge_settlements) <> 'array' then
      raise exception 'initial_charge_settlements must be a JSON array'
        using errcode = '22023';
    end if;
    v_init_cs_count := pg_catalog.jsonb_array_length(p_initial_charge_settlements);
    if v_init_cs_count > 10 then
      raise exception 'initial_charge_settlements cannot exceed 10 entries'
        using errcode = '22023';
    end if;

    for v_idx in 0..(v_init_cs_count - 1) loop
      v_entry := p_initial_charge_settlements -> v_idx;
      if v_entry is null or pg_catalog.jsonb_typeof(v_entry) <> 'object' then
        raise exception 'initial_charge_settlement at index % must be an object', v_idx + 1
          using errcode = '22023';
      end if;

      v_cs_kind := pg_catalog.btrim(coalesce(v_entry ->> 'charge_kind', ''));
      if v_cs_kind not in ('sale_fee', 'seller_freight') then
        raise exception 'invalid charge_kind in initial_charge_settlement: %', v_cs_kind
          using errcode = '22023';
      end if;

      begin
        v_cs_amount := (v_entry ->> 'amount_cents')::bigint;
      exception when others then
        raise exception 'invalid amount_cents in initial_charge_settlement %', v_idx + 1
          using errcode = '22023';
      end;
      if v_cs_amount is null or v_cs_amount < 1 or v_cs_amount > c_max_safe_cents then
        raise exception 'amount_cents out of range in initial_charge_settlement %', v_idx + 1
          using errcode = '22023';
      end if;

      begin
        v_cs_date := (v_entry ->> 'effective_date')::date;
      exception when others then
        raise exception 'invalid effective_date in initial_charge_settlement %', v_idx + 1
          using errcode = '22023';
      end;
      if v_cs_date is null or v_cs_date < date '1970-01-01' then
        raise exception 'effective_date is required in initial_charge_settlement %', v_idx + 1
          using errcode = '22023';
      end if;

      v_cs_method := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'payment_method', '')), '');
      if v_cs_method is not null and v_cs_method not in (
        'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
      ) then
        raise exception 'invalid payment_method in initial_charge_settlement: %', v_cs_method
          using errcode = '22023';
      end if;

      v_cs_notes := nullif(pg_catalog.btrim(coalesce(v_entry ->> 'notes', '')), '');

      if v_cs_kind = 'sale_fee' then
        v_cs_fee_sum := v_cs_fee_sum + v_cs_amount::numeric;
      else
        v_cs_freight_sum := v_cs_freight_sum + v_cs_amount::numeric;
      end if;

      v_normalized_init_cs := v_normalized_init_cs || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'charge_kind', v_cs_kind,
          'amount_cents', v_cs_amount,
          'effective_date', v_cs_date,
          'payment_method', v_cs_method,
          'notes', v_cs_notes
        )
      );
    end loop;

    if (v_ir_withheld_fee::numeric + v_cs_fee_sum) > v_fee_cents::numeric then
      raise exception 'charge_overpayment: combined withheld and separate fee settlements exceed sale fee'
        using errcode = 'P0427';
    end if;
    if (v_ir_withheld_freight::numeric + v_cs_freight_sum) > v_freight_cents::numeric then
      raise exception 'charge_overpayment: combined withheld and separate freight settlements exceed seller freight'
        using errcode = 'P0427';
    end if;
  end if;

  -- Monta payload canônico e inicia coordenação idempotente (replay válido retorna antes de checar relógio)
  v_request_payload := pg_catalog.jsonb_build_object(
    'origin_kind', v_origin_kind,
    'delivery_date', p_delivery_date,
    'items', v_normalized_items,
    'discount_amount_cents', v_discount_cents,
    'fee_amount_cents', v_fee_cents,
    'fee_counterparty_name', v_fee_counterparty,
    'fee_due_date', p_fee_due_date,
    'seller_freight_amount_cents', v_freight_cents,
    'seller_freight_counterparty_name', v_freight_counterparty,
    'seller_freight_due_date', p_seller_freight_due_date,
    'customer_name', v_customer_name,
    'customer_contact', v_customer_contact,
    'sales_channel', v_sales_channel,
    'sales_channel_note', v_sales_channel_note,
    'notes', v_notes,
    'reservation_id', p_reservation_id,
    'expected_reservation_version', p_expected_reservation_version,
    'expected_net_deposit_cents', p_expected_net_deposit_cents,
    'installments', v_normalized_installments,
    'initial_receipt', v_normalized_init_receipt,
    'initial_charge_settlements', v_normalized_init_cs
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'confirm_sale',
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

  -- Resolve data de negócio no fuso da empresa (fallback igual a FIN-01/NEG-01)
  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  -- P1.1: fatos efetivos (entrega, recebimento inicial, liquidações iniciais) não podem ser futuros
  if p_delivery_date > v_today then
    raise exception 'delivery_date (%) cannot exceed company business_date (%)', p_delivery_date, v_today
      using errcode = '22023';
  end if;

  if v_has_init_receipt and v_ir_date > v_today then
    raise exception 'initial_receipt.effective_date (%) cannot exceed company business_date (%)', v_ir_date, v_today
      using errcode = '22023';
  end if;

  if v_init_cs_count > 0 then
    for v_idx in 0..(v_init_cs_count - 1) loop
      v_entry := v_normalized_init_cs -> v_idx;
      v_cs_date := (v_entry ->> 'effective_date')::date;
      if v_cs_date > v_today then
        raise exception 'initial_charge_settlement effective_date (%) cannot exceed company business_date (%)', v_cs_date, v_today
          using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Se for conversão de reserva, trava e valida a reserva vigente inteira
  if v_origin_kind = 'reservation_conversion' then
    select r.*
    into v_res_row
    from public.reservations r
    where r.company_id = p_company_id
      and r.id = p_reservation_id
    for update;

    if not found then
      raise exception 'reservation % not found in company %', p_reservation_id, p_company_id
        using errcode = '23503';
    end if;

    if v_res_row.status <> 'open' then
      raise exception 'reservation_ineligible: reservation % is already %', p_reservation_id, v_res_row.status
        using errcode = 'P0424',
              detail = 'current_reservation_version=' || v_res_row.version::text;
    end if;

    if v_today > v_res_row.expires_on then
      raise exception 'reservation_expired: reservation % expired on % and must be handled in NEG-01', p_reservation_id, v_res_row.expires_on
        using errcode = 'P0423',
              detail = 'current_reservation_version=' || v_res_row.version::text;
    end if;

    v_res_net_deposit_cents := (v_res_row.total_received_cents - v_res_row.total_refunded_cents)::bigint;

    if v_res_row.version <> p_expected_reservation_version then
      raise exception 'version_conflict: reservation version changed'
        using errcode = 'P0411',
              detail = 'current_reservation_version=' || v_res_row.version::text
                || ' current_net_deposit_cents=' || v_res_net_deposit_cents::text;
    end if;

    if v_res_net_deposit_cents <> p_expected_net_deposit_cents then
      raise exception 'version_conflict: reservation net deposit changed since review'
        using errcode = 'P0411',
              detail = 'current_reservation_version=' || v_res_row.version::text
                || ' current_net_deposit_cents=' || v_res_net_deposit_cents::text;
    end if;

    if v_charged_total_cents < v_res_net_deposit_cents then
      raise exception 'deposit_exceeds_sale_charged: net deposit (%) exceeds sale charged amount (%)', v_res_net_deposit_cents, v_charged_total_cents
        using errcode = 'P0425',
              detail = 'current_net_deposit_cents=' || v_res_net_deposit_cents::text;
    end if;

    -- Confere que o conjunto de unidades corresponde EXATAMENTE à reserva inteira
    select coalesce(pg_catalog.array_agg(ri.item_id order by ri.item_id asc), array[]::uuid[])
    into v_res_active_item_ids
    from public.reservation_items ri
    where ri.company_id = p_company_id
      and ri.reservation_id = p_reservation_id
      and ri.released_at is null;

    if coalesce(pg_catalog.array_length(v_res_active_item_ids, 1), 0) <> v_item_count then
      raise exception 'reservation_ineligible: conversion must include the entire active reservation unit set'
        using errcode = 'P0424',
              detail = 'current_reservation_version=' || v_res_row.version::text;
    end if;

    select pg_catalog.count(*)::integer
    into v_res_active_match_count
    from pg_catalog.unnest(v_res_active_item_ids) as r_id
    join pg_catalog.unnest(v_item_ids) as i_id on i_id = r_id;

    if v_res_active_match_count <> v_item_count then
      raise exception 'reservation_ineligible: selected item IDs do not match the active reservation items'
        using errcode = 'P0424',
              detail = 'current_reservation_version=' || v_res_row.version::text;
    end if;

    v_res_customer_name := v_res_row.customer_name;
    v_res_customer_contact := v_res_row.customer_contact;
    v_res_version_before := v_res_row.version;
    v_res_version_after := v_res_row.version + 1;
    v_res_expires_on := v_res_row.expires_on;
    v_res_agreed_cents := v_res_row.agreed_amount_cents;
    v_res_total_received_cents := v_res_row.total_received_cents;
    v_res_total_refunded_cents := v_res_row.total_refunded_cents;
  end if;

  v_effective_customer_name := coalesce(v_customer_name, v_res_customer_name);
  v_effective_customer_contact := coalesce(v_customer_contact, v_res_customer_contact);

  -- Valida saldo de parcelas previstas e recebimento inicial frente ao saldo após sinal reaproveitado
  v_receivable_after_deposit := v_charged_total_cents - v_res_net_deposit_cents;

  if v_inst_sum > v_receivable_after_deposit::numeric then
    raise exception 'sum of planned installments exceeds remaining receivable after carried deposit'
      using errcode = '22023';
  end if;

  if v_has_init_receipt and v_ir_gross > v_receivable_after_deposit then
    raise exception 'overpayment: initial_receipt exceeds remaining receivable after carried deposit'
      using errcode = 'P0426';
  end if;

  -- P1.2: recebimento inicial sem vínculo só pode consumir o saldo não comprometido pelas previsões
  if v_has_init_receipt and v_ir_seq is null and v_inst_sum > 0 then
    v_unscheduled_cents := v_receivable_after_deposit::numeric - v_inst_sum;
    if v_ir_gross::numeric > v_unscheduled_cents then
      raise exception 'unlinked_receipt_exceeds_unscheduled_balance: initial_receipt without installment_sequence (%) exceeds unscheduled receivable balance (%)',
        v_ir_gross, v_unscheduled_cents::bigint
        using errcode = '22023';
    end if;
  end if;

  -- Trava determinística das unidades físicas em ordem crescente de ID (previne deadlocks)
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

  -- Confere disponibilidade, controle otimista de versão e cronologia de entrada conhecida de CADA unidade
  for v_item_row in
    select
      i.id,
      i.sku,
      i.operational_status,
      i.version,
      i.entry_date,
      v_expected_versions[inp.ord] as expected_version,
      exists (
        select 1
        from public.reservation_items ri
        where ri.company_id = i.company_id
          and ri.item_id = i.id
          and ri.released_at is null
      ) as has_any_active_reservation,
      exists (
        select 1
        from public.reservation_items ri
        where ri.company_id = i.company_id
          and ri.item_id = i.id
          and ri.reservation_id = p_reservation_id
          and ri.released_at is null
      ) as belongs_to_target_reservation,
      exists (
        select 1
        from public.sale_lines sl
        where sl.company_id = i.company_id
          and sl.item_id = i.id
      ) as already_sold
    from public.inventory_items i
    join pg_catalog.unnest(v_item_ids) with ordinality as inp(item_id, ord)
      on inp.item_id = i.id
    where i.company_id = p_company_id
    order by i.id asc
  loop
    if v_origin_kind = 'direct' then
      if v_item_row.operational_status <> 'available'
         or v_item_row.has_any_active_reservation
         or v_item_row.already_sold
      then
        v_unavailable_ids := pg_catalog.array_append(v_unavailable_ids, v_item_row.id);
      elsif v_item_row.version <> v_item_row.expected_version then
        v_version_conflict_ids := pg_catalog.array_append(v_version_conflict_ids, v_item_row.id);
      end if;
    else
      if v_item_row.operational_status <> 'reserved'
         or not v_item_row.belongs_to_target_reservation
         or v_item_row.already_sold
      then
        v_unavailable_ids := pg_catalog.array_append(v_unavailable_ids, v_item_row.id);
      elsif v_item_row.version <> v_item_row.expected_version then
        v_version_conflict_ids := pg_catalog.array_append(v_version_conflict_ids, v_item_row.id);
      end if;
    end if;
  end loop;

  if pg_catalog.array_length(v_unavailable_ids, 1) is not null then
    raise exception 'item_unavailable: one or more selected units are no longer eligible for sale'
      using errcode = 'P0422',
            detail = 'item_ids=' || pg_catalog.array_to_string(v_unavailable_ids, ',');
  end if;

  if pg_catalog.array_length(v_version_conflict_ids, 1) is not null then
    raise exception 'version_conflict: one or more units changed since review'
      using errcode = 'P0411',
            detail = 'item_ids=' || pg_catalog.array_to_string(v_version_conflict_ids, ',');
  end if;

  -- P1.1: saída/entrega não pode preceder a data de entrada real conhecida da unidade (nunca presume quando entry_date é nula)
  for v_item_row in
    select i.id, i.sku, i.entry_date
    from public.inventory_items i
    join pg_catalog.unnest(v_item_ids) with ordinality as inp(item_id, ord)
      on inp.item_id = i.id
    where i.company_id = p_company_id
    order by inp.ord asc
  loop
    if v_item_row.entry_date is not null and p_delivery_date < v_item_row.entry_date then
      raise exception 'delivery_date (%) cannot precede known unit entry_date (%) for item % (%)',
        p_delivery_date, v_item_row.entry_date, v_item_row.sku, v_item_row.id
        using errcode = '22023';
    end if;
  end loop;

  -- Apura completude de custo vigente (preservando null != 0)
  for v_item_row in
    select
      i.id,
      i.allocated_cost_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents
    from public.inventory_items i
    join pg_catalog.unnest(v_item_ids) with ordinality as inp(item_id, ord)
      on inp.item_id = i.id
    left join lateral (
      select coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    where i.company_id = p_company_id
    order by inp.ord asc
  loop
    if v_item_row.allocated_cost_cents is null then
      v_unknown_cost_count := v_unknown_cost_count + 1;
    else
      if (v_item_row.allocated_cost_cents::numeric + v_item_row.direct_cost_cents::numeric) > c_max_safe_cents::numeric then
        raise exception 'unit total cost exceeds safe monetary range'
          using errcode = '22023';
      end if;
      v_known_cost_count := v_known_cost_count + 1;
      v_known_cost_sum := v_known_cost_sum + v_item_row.allocated_cost_cents::numeric + v_item_row.direct_cost_cents::numeric;
    end if;
  end loop;

  if v_unknown_cost_count = 0 then
    if v_known_cost_sum > c_max_safe_cents::numeric then
      raise exception 'sale total cost exceeds safe monetary range'
        using errcode = '22023';
    end if;
    v_cost_completeness := 'complete';
    v_total_cost_cents := v_known_cost_sum::bigint;
    if (v_net_revenue_total_cents::numeric - v_total_cost_cents::numeric) < (-c_max_safe_cents)::numeric
       or (v_net_revenue_total_cents::numeric - v_total_cost_cents::numeric) > c_max_safe_cents::numeric
    then
      raise exception 'sale profit out of safe monetary range'
        using errcode = '22023';
    end if;
    v_profit_cents := v_net_revenue_total_cents - v_total_cost_cents;
  elsif v_known_cost_count = 0 then
    v_cost_completeness := 'unknown';
    v_total_cost_cents := null;
    v_profit_cents := null;
  else
    v_cost_completeness := 'partial';
    v_total_cost_cents := null;
    v_profit_cents := null;
  end if;

  -- Insere cabeçalho da venda (contadores de recebimentos/encargos iniciais atualizados abaixo)
  insert into public.sales (
    company_id,
    status,
    origin_kind,
    origin_reservation_id,
    delivery_date,
    competence_year,
    competence_month,
    customer_name,
    customer_contact,
    sales_channel,
    sales_channel_note,
    currency_code,
    gross_amount_cents,
    discount_amount_cents,
    charged_amount_cents,
    fee_amount_cents,
    seller_freight_amount_cents,
    total_charges_cents,
    net_revenue_amount_cents,
    cost_completeness,
    known_cost_item_count,
    unknown_cost_item_count,
    total_cost_cents,
    profit_cents,
    carried_reservation_deposit_cents,
    direct_receipts_gross_cents,
    direct_receipts_net_cash_cents,
    charges_withheld_total_cents,
    charges_paid_separately_total_cents,
    conversion_res_version_before,
    conversion_res_version_after,
    conversion_res_expires_on,
    conversion_res_agreed_cents,
    conversion_res_total_received_cents,
    conversion_res_total_refunded_cents,
    notes,
    source_system,
    recorded_by_source,
    created_by,
    command_execution_id,
    recorded_at,
    updated_at,
    version
  )
  values (
    p_company_id,
    'confirmed',
    v_origin_kind,
    case when v_origin_kind = 'reservation_conversion' then p_reservation_id else null end,
    p_delivery_date,
    v_competence_year,
    v_competence_month,
    v_effective_customer_name,
    v_effective_customer_contact,
    v_sales_channel,
    v_sales_channel_note,
    'BRL',
    v_gross_total_cents,
    v_discount_cents,
    v_charged_total_cents,
    v_fee_cents,
    v_freight_cents,
    v_total_charges_cents,
    v_net_revenue_total_cents,
    v_cost_completeness,
    v_known_cost_count,
    v_unknown_cost_count,
    v_total_cost_cents,
    v_profit_cents,
    v_res_net_deposit_cents,
    0,
    0,
    0,
    0,
    v_res_version_before,
    v_res_version_after,
    v_res_expires_on,
    v_res_agreed_cents,
    v_res_total_received_cents,
    v_res_total_refunded_cents,
    v_notes,
    'app',
    'user',
    v_actor_user_id,
    v_begin.execution_id,
    v_now,
    v_now,
    1
  )
  returning id, recorded_at into v_sale_id, v_sale_recorded_at;

  -- Grava snapshot imutável das linhas, marca unidades como 'sold' (+version) e registra evento de saída física
  for v_item_row in
    select
      inp.ord::integer as line_order,
      i.id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      i.operational_status as previous_status,
      i.version as previous_version,
      i.origin_acquisition_id,
      i.origin_exchange_id,
      a.title as origin_acquisition_title,
      a.competence_date as origin_acquisition_competence_date,
      i.entry_date as item_entry_date,
      i.listed_price_cents,
      i.allocated_cost_cents,
      coalesce(dc.direct_cost_cents, 0)::bigint as direct_cost_cents,
      coalesce(dc.direct_cost_count, 0)::integer as direct_cost_count
    from pg_catalog.unnest(v_item_ids) with ordinality as inp(item_id, ord)
    join public.inventory_items i
      on i.company_id = p_company_id and i.id = inp.item_id
    left join public.acquisitions a
      on a.company_id = i.company_id and a.id = i.origin_acquisition_id
    left join lateral (
      select
        coalesce(pg_catalog.sum(ice.amount_cents), 0)::bigint as direct_cost_cents,
        pg_catalog.count(*)::integer as direct_cost_count
      from public.item_cost_entries ice
      where ice.company_id = i.company_id
        and ice.item_id = i.id
    ) dc on true
    order by inp.ord asc
  loop
    v_idx := v_item_row.line_order;
    v_line_net_revenue := v_charged_arr[v_idx] - (v_fee_arr[v_idx] + v_freight_arr[v_idx]);

    if v_item_row.allocated_cost_cents is null then
      v_line_cost_state := 'unknown';
      v_line_cost_origin := case when v_item_row.direct_cost_cents > 0 then 'direct_costs_without_base' else 'unknown' end;
      v_line_total_cost := null;
      v_line_profit := null;
    else
      v_line_cost_state := 'known';
      v_line_cost_origin := case
        when v_item_row.origin_exchange_id is not null then
          case when v_item_row.direct_cost_cents > 0 then 'exchange_carried_plus_direct_costs' else 'exchange_carried_cost' end
        else
          case when v_item_row.direct_cost_cents > 0 then 'acquisition_plus_direct_costs' else 'acquisition_allocation' end
      end;
      v_line_total_cost := v_item_row.allocated_cost_cents + v_item_row.direct_cost_cents;
      v_line_profit := v_line_net_revenue - v_line_total_cost;
    end if;

    update public.inventory_items
    set operational_status = 'sold',
        version = version + 1,
        updated_at = v_now
    where company_id = p_company_id
      and id = v_item_row.id;

    insert into public.sale_lines (
      company_id,
      sale_id,
      line_order,
      item_id,
      sku,
      title,
      category,
      condition,
      item_version_after_sale,
      origin_acquisition_id,
      origin_exchange_id,
      origin_acquisition_title,
      origin_acquisition_competence_date,
      item_entry_date,
      listed_price_cents,
      gross_amount_cents,
      discount_amount_cents,
      charged_amount_cents,
      fee_amount_cents,
      seller_freight_amount_cents,
      allocated_charges_cents,
      net_revenue_amount_cents,
      cost_state,
      cost_origin,
      allocated_cost_cents,
      direct_cost_cents,
      direct_cost_entry_count,
      total_cost_cents,
      profit_cents,
      delivery_date,
      competence_year,
      competence_month,
      recorded_at
    )
    values (
      p_company_id,
      v_sale_id,
      v_idx,
      v_item_row.id,
      v_item_row.sku,
      v_item_row.title,
      v_item_row.category,
      v_item_row.condition,
      v_item_row.previous_version + 1,
      v_item_row.origin_acquisition_id,
      v_item_row.origin_exchange_id,
      v_item_row.origin_acquisition_title,
      v_item_row.origin_acquisition_competence_date,
      v_item_row.item_entry_date,
      v_item_row.listed_price_cents,
      v_gross_arr[v_idx],
      v_discount_arr[v_idx],
      v_charged_arr[v_idx],
      v_fee_arr[v_idx],
      v_freight_arr[v_idx],
      v_fee_arr[v_idx] + v_freight_arr[v_idx],
      v_line_net_revenue,
      v_line_cost_state,
      v_line_cost_origin,
      v_item_row.allocated_cost_cents,
      v_item_row.direct_cost_cents,
      v_item_row.direct_cost_count,
      v_line_total_cost,
      v_line_profit,
      p_delivery_date,
      v_competence_year,
      v_competence_month,
      v_now
    );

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
      'sold',
      v_item_row.previous_status,
      'sold',
      p_delivery_date,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      pg_catalog.left(
        case
          when v_origin_kind = 'reservation_conversion' then 'Vendida por conversão de reserva'
          else 'Vendida'
        end
        || coalesce(' · ' || v_effective_customer_name, '')
        || ' · entrega ' || p_delivery_date::text,
        240
      ),
      pg_catalog.jsonb_build_object(
        'sale_id', v_sale_id,
        'origin_kind', v_origin_kind,
        'origin_reservation_id', p_reservation_id,
        'delivery_date', p_delivery_date,
        'gross_amount_cents', v_gross_arr[v_idx],
        'charged_amount_cents', v_charged_arr[v_idx],
        'net_revenue_amount_cents', v_line_net_revenue,
        'total_cost_cents', v_line_total_cost,
        'profit_cents', v_line_profit
      )
    );
  end loop;

  -- Se conversão de reserva: consome a reserva uma vez, libera vínculo ativo e conserva recibos originais sem novo caixa
  if v_origin_kind = 'reservation_conversion' then
    update public.reservations
    set status = 'converted',
        converted_sale_id = v_sale_id,
        converted_at = v_now,
        converted_by = v_actor_user_id,
        version = version + 1,
        updated_at = v_now
    where company_id = p_company_id
      and id = p_reservation_id;

    update public.reservation_items
    set released_at = v_now
    where company_id = p_company_id
      and reservation_id = p_reservation_id
      and released_at is null;

    insert into public.sale_carried_reservation_payments (
      company_id,
      sale_id,
      reservation_id,
      reservation_payment_id,
      cash_entry_id,
      payment_kind,
      effective_date,
      original_amount_cents,
      refunded_amount_cents,
      net_applied_cents,
      payment_method,
      notes,
      original_recorded_at,
      carried_at
    )
    select
      p.company_id,
      v_sale_id,
      p.reservation_id,
      p.id,
      ce.id,
      p.payment_kind,
      p.effective_date,
      p.amount_cents,
      coalesce(rf_agg.refunded_amount_cents, 0)::bigint,
      (p.amount_cents - coalesce(rf_agg.refunded_amount_cents, 0)::bigint),
      p.payment_method,
      p.notes,
      p.recorded_at,
      v_now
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
      and p.reservation_id = p_reservation_id
    order by p.effective_date asc, p.recorded_at asc, p.id asc;

    get diagnostics v_carried_count = row_count;
  end if;

  -- Cria encargos da venda quando > 0
  if v_fee_cents > 0 then
    insert into public.sale_charges (
      company_id,
      sale_id,
      charge_kind,
      description,
      counterparty_name,
      due_date,
      original_amount_cents,
      withheld_amount_cents,
      paid_separately_cents,
      recorded_at,
      updated_at
    )
    values (
      p_company_id,
      v_sale_id,
      'sale_fee',
      'Taxa de venda / intermediação',
      v_fee_counterparty,
      p_fee_due_date,
      v_fee_cents,
      0,
      0,
      v_now,
      v_now
    )
    returning id into v_fee_charge_id;
  end if;

  if v_freight_cents > 0 then
    insert into public.sale_charges (
      company_id,
      sale_id,
      charge_kind,
      description,
      counterparty_name,
      due_date,
      original_amount_cents,
      withheld_amount_cents,
      paid_separately_cents,
      recorded_at,
      updated_at
    )
    values (
      p_company_id,
      v_sale_id,
      'seller_freight',
      'Frete suportado pelo negócio na venda',
      v_freight_counterparty,
      p_seller_freight_due_date,
      v_freight_cents,
      0,
      0,
      v_now,
      v_now
    )
    returning id into v_freight_charge_id;
  end if;

  -- Cria parcelas previstas opcionais (sem gerar caixa)
  if v_installment_count > 0 then
    for v_idx in 0..(v_installment_count - 1) loop
      v_entry := v_normalized_installments -> v_idx;
      insert into public.sale_installments (
        company_id,
        sale_id,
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
        v_sale_id,
        v_idx + 1,
        v_entry ->> 'label',
        (v_entry ->> 'due_date')::date,
        (v_entry ->> 'expected_amount_cents')::bigint,
        0,
        v_entry ->> 'notes',
        v_now,
        v_now
      )
      returning id into v_inst_id;

      v_installment_ids := pg_catalog.array_append(v_installment_ids, v_inst_id);
    end loop;
  end if;

  -- Processa recebimento inicial opcional (com eventual retenção na fonte e 1 único caixa líquido se net > 0)
  if v_has_init_receipt then
    if v_ir_seq is not null then
      v_ir_installment_id := v_installment_ids[v_ir_seq];
      update public.sale_installments
      set received_amount_cents = received_amount_cents + v_ir_gross,
          updated_at = v_now
      where company_id = p_company_id
        and id = v_ir_installment_id;
    end if;

    if v_ir_withheld_fee > 0 then
      update public.sale_charges
      set withheld_amount_cents = withheld_amount_cents + v_ir_withheld_fee,
          updated_at = v_now
      where company_id = p_company_id
        and id = v_fee_charge_id;
    end if;

    if v_ir_withheld_freight > 0 then
      update public.sale_charges
      set withheld_amount_cents = withheld_amount_cents + v_ir_withheld_freight,
          updated_at = v_now
      where company_id = p_company_id
        and id = v_freight_charge_id;
    end if;

    insert into public.sale_receipts (
      company_id,
      sale_id,
      installment_id,
      gross_amount_cents,
      withheld_fee_cents,
      withheld_fee_charge_id,
      withheld_freight_cents,
      withheld_freight_charge_id,
      net_cash_inflow_cents,
      effective_date,
      payment_method,
      notes,
      actor_user_id,
      actor_source,
      command_execution_id,
      recorded_at
    )
    values (
      p_company_id,
      v_sale_id,
      v_ir_installment_id,
      v_ir_gross,
      v_ir_withheld_fee,
      case when v_ir_withheld_fee > 0 then v_fee_charge_id else null end,
      v_ir_withheld_freight,
      case when v_ir_withheld_freight > 0 then v_freight_charge_id else null end,
      v_ir_net_cash,
      v_ir_date,
      v_ir_method,
      v_ir_notes,
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_ir_id;

    if v_ir_net_cash > 0 then
      v_cash_desc := pg_catalog.left(
        'Recebimento de venda'
        || case when (v_ir_withheld_fee + v_ir_withheld_freight) > 0 then ' (líquido após retenção)' else '' end
        || coalesce(' · ' || v_effective_customer_name, ''),
        200
      );

      insert into public.cash_entries (
        company_id,
        entry_direction,
        entry_origin,
        origin_sale_id,
        sale_receipt_id,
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
        'sale_receipt',
        v_sale_id,
        v_ir_id,
        v_ir_date,
        'BRL',
        v_ir_net_cash,
        v_cash_desc,
        v_ir_method,
        'unreconciled',
        v_actor_user_id,
        'user',
        v_begin.execution_id,
        v_now
      )
      returning id into v_ir_cash_entry_id;
    end if;

    v_direct_receipts_gross := v_ir_gross;
    v_direct_receipts_net_cash := v_ir_net_cash;
    v_charges_withheld_total := v_ir_withheld_fee + v_ir_withheld_freight;
  end if;

  -- Processa liquidações iniciais separadas de encargos opcionais
  if v_init_cs_count > 0 then
    for v_idx in 0..(v_init_cs_count - 1) loop
      v_entry := v_normalized_init_cs -> v_idx;
      v_cs_kind := v_entry ->> 'charge_kind';
      v_cs_amount := (v_entry ->> 'amount_cents')::bigint;
      v_cs_date := (v_entry ->> 'effective_date')::date;
      v_cs_method := v_entry ->> 'payment_method';
      v_cs_notes := v_entry ->> 'notes';
      v_cs_charge_id := case when v_cs_kind = 'sale_fee' then v_fee_charge_id else v_freight_charge_id end;
      v_cs_cash_origin := case when v_cs_kind = 'sale_fee' then 'sale_fee_settlement' else 'sale_freight_settlement' end;

      update public.sale_charges
      set paid_separately_cents = paid_separately_cents + v_cs_amount,
          updated_at = v_now
      where company_id = p_company_id
        and id = v_cs_charge_id;

      insert into public.sale_charge_settlements (
        company_id,
        sale_id,
        charge_id,
        charge_kind,
        amount_cents,
        effective_date,
        payment_method,
        notes,
        actor_user_id,
        actor_source,
        command_execution_id,
        recorded_at
      )
      values (
        p_company_id,
        v_sale_id,
        v_cs_charge_id,
        v_cs_kind,
        v_cs_amount,
        v_cs_date,
        v_cs_method,
        v_cs_notes,
        v_actor_user_id,
        'user',
        v_begin.execution_id,
        v_now
      )
      returning id into v_cs_id;

      v_cash_desc := pg_catalog.left(
        case when v_cs_kind = 'sale_fee' then 'Liquidação de taxa de venda' else 'Liquidação de frete de venda' end
        || coalesce(' · ' || v_effective_customer_name, ''),
        200
      );

      insert into public.cash_entries (
        company_id,
        entry_direction,
        entry_origin,
        origin_sale_id,
        sale_charge_settlement_id,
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
        v_cs_cash_origin,
        v_sale_id,
        v_cs_id,
        v_cs_date,
        'BRL',
        v_cs_amount,
        v_cash_desc,
        v_cs_method,
        'unreconciled',
        v_actor_user_id,
        'user',
        v_begin.execution_id,
        v_now
      );

      v_cs_ids := pg_catalog.array_append(v_cs_ids, v_cs_id);
      v_charges_paid_sep_total := v_charges_paid_sep_total + v_cs_amount;
    end loop;
  end if;

  if v_direct_receipts_gross > 0 or v_charges_paid_sep_total > 0 then
    update public.sales
    set direct_receipts_gross_cents = v_direct_receipts_gross,
        direct_receipts_net_cash_cents = v_direct_receipts_net_cash,
        charges_withheld_total_cents = v_charges_withheld_total,
        charges_paid_separately_total_cents = v_charges_paid_sep_total,
        updated_at = v_now
    where company_id = p_company_id
      and id = v_sale_id;
  end if;

  v_receivable_remaining := v_charged_total_cents - (v_res_net_deposit_cents + v_direct_receipts_gross);
  v_receivable_status := case
    when v_receivable_remaining = 0 then 'received'
    when (v_res_net_deposit_cents + v_direct_receipts_gross) = 0 then 'open'
    else 'partially_received'
  end;

  v_charges_remaining := v_total_charges_cents - (v_charges_withheld_total + v_charges_paid_sep_total);
  v_charge_summary_status := case
    when v_total_charges_cents = 0 then 'none'
    when v_charges_remaining = 0 then 'settled'
    when (v_charges_withheld_total + v_charges_paid_sep_total) = 0 then 'open'
    else 'partially_settled'
  end;

  v_response := pg_catalog.jsonb_build_object(
    'sale_id', v_sale_id,
    'origin_kind', v_origin_kind,
    'origin_reservation_id', case when v_origin_kind = 'reservation_conversion' then p_reservation_id else null end,
    'status', 'confirmed',
    'version', 1,
    'delivery_date', p_delivery_date,
    'competence_year', v_competence_year,
    'competence_month', v_competence_month,
    'item_count', v_item_count,
    'item_ids', (select pg_catalog.jsonb_agg(u.item_id order by u.ord) from pg_catalog.unnest(v_item_ids) with ordinality as u(item_id, ord)),
    'gross_amount_cents', v_gross_total_cents,
    'discount_amount_cents', v_discount_cents,
    'charged_amount_cents', v_charged_total_cents,
    'fee_amount_cents', v_fee_cents,
    'seller_freight_amount_cents', v_freight_cents,
    'net_revenue_amount_cents', v_net_revenue_total_cents,
    'cost_completeness', v_cost_completeness,
    'total_cost_cents', v_total_cost_cents,
    'profit_cents', v_profit_cents,
    'carried_reservation_deposit_cents', v_res_net_deposit_cents,
    'carried_reservation_payment_count', v_carried_count,
    'initial_receipt_id', v_ir_id,
    'initial_receipt_cash_entry_id', v_ir_cash_entry_id,
    'initial_receipt_gross_cents', v_ir_gross,
    'initial_receipt_net_cash_cents', v_ir_net_cash,
    'initial_charge_settlement_ids', coalesce((select pg_catalog.jsonb_agg(x) from pg_catalog.unnest(v_cs_ids) as x), '[]'::jsonb),
    'receivable_remaining_cents', v_receivable_remaining,
    'receivable_status', v_receivable_status,
    'charges_remaining_total_cents', v_charges_remaining,
    'charge_settlement_status', v_charge_summary_status,
    'recorded_at', v_sale_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'confirm_sale',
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

revoke all on function public.confirm_sale(
  uuid, text, text, date, jsonb, bigint, bigint, text, date, bigint, text, date,
  text, text, text, text, text, uuid, integer, bigint, jsonb, jsonb, jsonb
) from public, anon, authenticated;

grant execute on function public.confirm_sale(
  uuid, text, text, date, jsonb, bigint, bigint, text, date, bigint, text, date,
  text, text, text, text, text, uuid, integer, bigint, jsonb, jsonb, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 21. Atualiza NEG-02 get_sale_detail: expõe origin_exchange_id em sale_lines
-- ---------------------------------------------------------------------------
create or replace function public.get_sale_detail(
  p_company_id uuid,
  p_sale_id uuid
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
  v_sale record;
  v_total_settled bigint;
  v_receivable_remaining bigint;
  v_receivable_status text;
  v_charges_remaining bigint;
  v_charge_summary_status text;
  v_total_cash_collected bigint;
  v_net_cash_effect bigint;
  v_lines_agg record;
  v_inst_agg record;
  v_lines_json jsonb;
  v_conversion_json jsonb := null;
  v_carried_json jsonb;
  v_installments_json jsonb;
  v_receipts_json jsonb;
  v_charges_json jsonb;
  v_charge_settlements_json jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_sale_id is null then
    raise exception 'company_id and sale_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for sale detail'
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

  select s.*
  into v_sale
  from public.sales s
  where s.company_id = p_company_id
    and s.id = p_sale_id;

  if not found then
    raise exception 'sale % not found in company %', p_sale_id, p_company_id
      using errcode = '23503';
  end if;

  v_total_settled := v_sale.carried_reservation_deposit_cents + v_sale.direct_receipts_gross_cents;
  v_receivable_remaining := v_sale.charged_amount_cents - v_total_settled;
  v_receivable_status := case
    when v_receivable_remaining = 0 then 'received'
    when v_total_settled = 0 then 'open'
    else 'partially_received'
  end;

  v_charges_remaining :=
    v_sale.total_charges_cents - (v_sale.charges_withheld_total_cents + v_sale.charges_paid_separately_total_cents);
  v_charge_summary_status := case
    when v_sale.total_charges_cents = 0 then 'none'
    when v_charges_remaining = 0 then 'settled'
    when (v_sale.charges_withheld_total_cents + v_sale.charges_paid_separately_total_cents) = 0 then 'open'
    else 'partially_settled'
  end;

  v_total_cash_collected := v_sale.carried_reservation_deposit_cents + v_sale.direct_receipts_net_cash_cents;
  v_net_cash_effect := v_total_cash_collected - v_sale.charges_paid_separately_total_cents;

  select
    pg_catalog.count(*)::integer as item_count,
    coalesce(pg_catalog.jsonb_agg(sl.sku order by sl.line_order asc), '[]'::jsonb) as item_skus
  into v_lines_agg
  from public.sale_lines sl
  where sl.company_id = p_company_id
    and sl.sale_id = p_sale_id;

  -- P1.2: saldo efetivo e atraso das previsões respeitam o saldo real da venda (incluindo registros pré-001500)
  with inst_raw as (
    select
      inst.id,
      inst.sale_id,
      inst.sequence_number,
      inst.label,
      inst.due_date,
      inst.expected_amount_cents,
      inst.received_amount_cents,
      inst.notes,
      greatest(inst.expected_amount_cents - inst.received_amount_cents, 0)::bigint as raw_rem
    from public.sale_installments inst
    where inst.company_id = p_company_id
      and inst.sale_id = p_sale_id
  ),
  inst_calc as (
    select
      r.*,
      pg_catalog.sum(r.raw_rem::numeric) over () as total_raw_rem,
      pg_catalog.sum(r.raw_rem::numeric) over (
        order by r.due_date asc, r.sequence_number asc, r.id asc
        rows between unbounded preceding and current row
      ) - r.raw_rem::numeric as prev_cum_raw_rem
    from inst_raw r
  ),
  inst_eff as (
    select
      c.*,
      least(
        c.raw_rem::numeric,
        greatest(
          greatest(c.total_raw_rem - v_receivable_remaining::numeric, 0::numeric) - c.prev_cum_raw_rem,
          0::numeric
        )
      )::bigint as covered_by_unlinked,
      (
        c.raw_rem::numeric - least(
          c.raw_rem::numeric,
          greatest(
            greatest(c.total_raw_rem - v_receivable_remaining::numeric, 0::numeric) - c.prev_cum_raw_rem,
            0::numeric
          )
        )
      )::bigint as eff_rem
    from inst_calc c
  )
  select
    pg_catalog.count(*)::integer as installment_count,
    pg_catalog.count(*) filter (
      where ie.eff_rem > 0
        and ie.due_date < v_today
    )::integer as overdue_installment_count,
    pg_catalog.min(ie.due_date) filter (
      where ie.eff_rem > 0
    ) as next_due_date,
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', ie.id,
          'sale_id', ie.sale_id,
          'sequence_number', ie.sequence_number,
          'label', ie.label,
          'due_date', ie.due_date,
          'expected_amount_cents', ie.expected_amount_cents,
          'received_amount_cents', ie.received_amount_cents,
          'remaining_amount_cents', ie.eff_rem,
          'status', case
            when ie.eff_rem = 0 then 'received'
            when ie.due_date < v_today then 'overdue'
            when ie.received_amount_cents > 0 or ie.covered_by_unlinked > 0 then 'partially_received'
            else 'pending'
          end,
          'is_overdue', (ie.eff_rem > 0 and ie.due_date < v_today),
          'notes', ie.notes
        )
        order by ie.sequence_number asc
      ),
      '[]'::jsonb
    ) as installments_json
  into v_inst_agg
  from inst_eff ie;

  v_installments_json := v_inst_agg.installments_json;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', sl.id,
        'sale_id', sl.sale_id,
        'line_order', sl.line_order,
        'item_id', sl.item_id,
        'sku', sl.sku,
        'title', sl.title,
        'category', sl.category,
        'condition', sl.condition,
        'operational_status_after_sale', i.operational_status,
        'item_version_after_sale', sl.item_version_after_sale,
        'origin_acquisition_id', sl.origin_acquisition_id,
        'origin_exchange_id', sl.origin_exchange_id,
        'origin_acquisition_title', sl.origin_acquisition_title,
        'origin_acquisition_competence_date', sl.origin_acquisition_competence_date,
        'item_entry_date', sl.item_entry_date,
        'listed_price_cents', sl.listed_price_cents,
        'gross_amount_cents', sl.gross_amount_cents,
        'discount_amount_cents', sl.discount_amount_cents,
        'charged_amount_cents', sl.charged_amount_cents,
        'fee_amount_cents', sl.fee_amount_cents,
        'seller_freight_amount_cents', sl.seller_freight_amount_cents,
        'allocated_charges_cents', sl.allocated_charges_cents,
        'net_revenue_amount_cents', sl.net_revenue_amount_cents,
        'cost_state', sl.cost_state,
        'cost_origin', sl.cost_origin,
        'allocated_cost_cents', sl.allocated_cost_cents,
        'direct_cost_cents', sl.direct_cost_cents,
        'direct_cost_entry_count', sl.direct_cost_entry_count,
        'total_cost_cents', sl.total_cost_cents,
        'profit_cents', sl.profit_cents,
        'delivery_date', sl.delivery_date,
        'competence_year', sl.competence_year,
        'competence_month', sl.competence_month
      )
      order by sl.line_order asc
    ),
    '[]'::jsonb
  )
  into v_lines_json
  from public.sale_lines sl
  join public.inventory_items i
    on i.company_id = sl.company_id and i.id = sl.item_id
  where sl.company_id = p_company_id
    and sl.sale_id = p_sale_id;

  if v_sale.origin_kind = 'reservation_conversion' then
    v_conversion_json := pg_catalog.jsonb_build_object(
      'reservation_id', v_sale.origin_reservation_id,
      'reservation_version_before_conversion', v_sale.conversion_res_version_before,
      'reservation_version_after_conversion', v_sale.conversion_res_version_after,
      'reservation_expires_on', v_sale.conversion_res_expires_on,
      'reservation_agreed_amount_cents', v_sale.conversion_res_agreed_cents,
      'reservation_total_received_cents', v_sale.conversion_res_total_received_cents::text,
      'reservation_total_refunded_cents', v_sale.conversion_res_total_refunded_cents::text,
      'reservation_net_deposit_cents', v_sale.carried_reservation_deposit_cents,
      'converted_at', v_sale.recorded_at
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'reservation_payment_id', cp.reservation_payment_id,
        'reservation_id', cp.reservation_id,
        'cash_entry_id', cp.cash_entry_id,
        'payment_kind', cp.payment_kind,
        'effective_date', cp.effective_date,
        'original_amount_cents', cp.original_amount_cents,
        'refunded_amount_cents', cp.refunded_amount_cents,
        'net_applied_cents', cp.net_applied_cents,
        'payment_method', cp.payment_method,
        'reconciliation_status', ce.reconciliation_status,
        'notes', cp.notes,
        'recorded_at', cp.original_recorded_at
      )
      order by cp.effective_date asc, cp.original_recorded_at asc, cp.id asc
    ),
    '[]'::jsonb
  )
  into v_carried_json
  from public.sale_carried_reservation_payments cp
  join public.cash_entries ce
    on ce.company_id = cp.company_id and ce.id = cp.cash_entry_id
  where cp.company_id = p_company_id
    and cp.sale_id = p_sale_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', rc.id,
        'sale_id', rc.sale_id,
        'cash_entry_id', ce.id,
        'installment_id', rc.installment_id,
        'gross_amount_cents', rc.gross_amount_cents,
        'withheld_fee_cents', rc.withheld_fee_cents,
        'withheld_fee_charge_id', rc.withheld_fee_charge_id,
        'withheld_freight_cents', rc.withheld_freight_cents,
        'withheld_freight_charge_id', rc.withheld_freight_charge_id,
        'net_cash_inflow_cents', rc.net_cash_inflow_cents,
        'effective_date', rc.effective_date,
        'payment_method', rc.payment_method,
        'reconciliation_status', coalesce(ce.reconciliation_status, 'unreconciled'),
        'notes', rc.notes,
        'actor_user_id', rc.actor_user_id,
        'actor_source', rc.actor_source,
        'recorded_at', rc.recorded_at
      )
      order by rc.effective_date desc, rc.recorded_at desc, rc.id desc
    ),
    '[]'::jsonb
  )
  into v_receipts_json
  from public.sale_receipts rc
  left join public.cash_entries ce
    on ce.company_id = rc.company_id and ce.sale_receipt_id = rc.id
  where rc.company_id = p_company_id
    and rc.sale_id = p_sale_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', ch.id,
        'sale_id', ch.sale_id,
        'charge_kind', ch.charge_kind,
        'description', ch.description,
        'counterparty_name', ch.counterparty_name,
        'due_date', ch.due_date,
        'original_amount_cents', ch.original_amount_cents,
        'withheld_amount_cents', ch.withheld_amount_cents,
        'paid_separately_cents', ch.paid_separately_cents,
        'settled_amount_cents', (ch.withheld_amount_cents + ch.paid_separately_cents),
        'remaining_amount_cents', (ch.original_amount_cents - ch.withheld_amount_cents - ch.paid_separately_cents),
        'status', case
          when (ch.withheld_amount_cents + ch.paid_separately_cents) >= ch.original_amount_cents then 'settled'
          when (ch.withheld_amount_cents + ch.paid_separately_cents) = 0 then 'open'
          else 'partially_settled'
        end,
        'is_overdue', (
          (ch.withheld_amount_cents + ch.paid_separately_cents) < ch.original_amount_cents
          and ch.due_date is not null
          and ch.due_date < v_today
        ),
        'settlement_count', coalesce(sc.settlement_count, 0)
      )
      order by ch.charge_kind asc
    ),
    '[]'::jsonb
  )
  into v_charges_json
  from public.sale_charges ch
  left join lateral (
    select pg_catalog.count(*)::integer as settlement_count
    from public.sale_charge_settlements cs
    where cs.company_id = ch.company_id
      and cs.charge_id = ch.id
  ) sc on true
  where ch.company_id = p_company_id
    and ch.sale_id = p_sale_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', cs.id,
        'sale_id', cs.sale_id,
        'charge_id', cs.charge_id,
        'charge_kind', cs.charge_kind,
        'cash_entry_id', ce.id,
        'amount_cents', cs.amount_cents,
        'effective_date', cs.effective_date,
        'payment_method', cs.payment_method,
        'reconciliation_status', ce.reconciliation_status,
        'notes', cs.notes,
        'actor_user_id', cs.actor_user_id,
        'actor_source', cs.actor_source,
        'recorded_at', cs.recorded_at
      )
      order by cs.effective_date desc, cs.recorded_at desc, cs.id desc
    ),
    '[]'::jsonb
  )
  into v_charge_settlements_json
  from public.sale_charge_settlements cs
  join public.cash_entries ce
    on ce.company_id = cs.company_id and ce.sale_charge_settlement_id = cs.id
  where cs.company_id = p_company_id
    and cs.sale_id = p_sale_id;

  return pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'sale', pg_catalog.jsonb_build_object(
      'id', v_sale.id,
      'company_id', v_sale.company_id,
      'status', v_sale.status,
      'origin_kind', v_sale.origin_kind,
      'origin_reservation_id', v_sale.origin_reservation_id,
      'version', v_sale.version,
      'delivery_date', v_sale.delivery_date,
      'competence_year', v_sale.competence_year,
      'competence_month', v_sale.competence_month,
      'customer_name', v_sale.customer_name,
      'customer_contact', v_sale.customer_contact,
      'sales_channel', v_sale.sales_channel,
      'sales_channel_note', v_sale.sales_channel_note,
      'currency_code', v_sale.currency_code,
      'gross_amount_cents', v_sale.gross_amount_cents,
      'discount_amount_cents', v_sale.discount_amount_cents,
      'charged_amount_cents', v_sale.charged_amount_cents,
      'fee_amount_cents', v_sale.fee_amount_cents,
      'seller_freight_amount_cents', v_sale.seller_freight_amount_cents,
      'total_charges_cents', v_sale.total_charges_cents,
      'net_revenue_amount_cents', v_sale.net_revenue_amount_cents,
      'cost_completeness', v_sale.cost_completeness,
      'known_cost_item_count', v_sale.known_cost_item_count,
      'unknown_cost_item_count', v_sale.unknown_cost_item_count,
      'total_cost_cents', v_sale.total_cost_cents,
      'profit_cents', v_sale.profit_cents,
      'carried_reservation_deposit_cents', v_sale.carried_reservation_deposit_cents,
      'direct_receipts_gross_cents', v_sale.direct_receipts_gross_cents,
      'direct_receipts_net_cash_cents', v_sale.direct_receipts_net_cash_cents,
      'total_receivable_settled_cents', v_total_settled,
      'receivable_remaining_cents', v_receivable_remaining,
      'receivable_status', v_receivable_status,
      'charges_withheld_total_cents', v_sale.charges_withheld_total_cents,
      'charges_paid_separately_total_cents', v_sale.charges_paid_separately_total_cents,
      'charges_remaining_total_cents', v_charges_remaining,
      'charge_settlement_status', v_charge_summary_status,
      'total_cash_collected_cents', v_total_cash_collected,
      'net_cash_effect_cents', v_net_cash_effect,
      'item_count', coalesce(v_lines_agg.item_count, 0),
      'item_skus', coalesce(v_lines_agg.item_skus, '[]'::jsonb),
      'installment_count', coalesce(v_inst_agg.installment_count, 0),
      'overdue_installment_count', coalesce(v_inst_agg.overdue_installment_count, 0),
      'next_due_date', v_inst_agg.next_due_date,
      'notes', v_sale.notes,
      'created_by', v_sale.created_by,
      'recorded_at', v_sale.recorded_at,
      'updated_at', v_sale.updated_at
    ),
    'lines', v_lines_json,
    'conversion_source', v_conversion_json,
    'carried_reservation_payments', v_carried_json,
    'installments', v_installments_json,
    'receipts', v_receipts_json,
    'charges', v_charges_json,
    'charge_settlements', v_charge_settlements_json
  );
end;
$$;

revoke all on function public.get_sale_detail(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_sale_detail(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 22. Estende reconciliação e abandono idempotente para confirm_exchange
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
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'confirm_exchange'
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
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'confirm_exchange'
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
