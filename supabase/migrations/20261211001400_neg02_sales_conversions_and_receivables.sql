-- NEG-02: Vendas diretas, conversão integral de reserva vigente, saídas físicas,
-- snapshot imutável de custos/origem/competência, rateio determinístico em kits,
-- parcelas previstas, recebimentos com retenção na fonte sem caixa duplicado,
-- encargos (taxa e frete suportado) e evolução aditiva da trilha central de caixa
-- (public.cash_entries) e de reservas (public.reservations).
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001300.
-- Preserva integralmente EST-01..EST-03, FIN-01, NEG-01, dados preexistentes, RLS e histórico.
-- Trocas (NEG-03) e devoluções/estornos pós-venda (NEG-04) permanecem fora deste escopo.

-- ---------------------------------------------------------------------------
-- 1. Helper interno: rateio determinístico de venda (maior resto + menor índice)
--    Espelha exatamente `allocateSaleAmountDeterministically` em src/domain/sales.ts.
--    Pesos podem ser >= 0 (soma > 0 quando total > 0); peso 0 recebe sempre 0.
-- ---------------------------------------------------------------------------
create or replace function internal.allocate_sale_amount_deterministic(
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

  if p_total_cents = 0 then
    return v_bases;
  end if;

  if v_weight_sum <= 0 then
    raise exception 'sum of weights must be positive when total_cents > 0'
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

revoke all on function internal.allocate_sale_amount_deterministic(bigint, bigint[])
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tabela aditiva: public.sales
-- ---------------------------------------------------------------------------
create table public.sales (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  status text not null default 'confirmed'
    check (status in ('confirmed')),
  origin_kind text not null
    check (origin_kind in ('direct', 'reservation_conversion')),
  origin_reservation_id uuid null,
  delivery_date date not null
    check (delivery_date >= date '1970-01-01'),
  competence_year integer not null
    check (competence_year between 1970 and 2100),
  competence_month integer not null
    check (competence_month between 1 and 12),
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
  sales_channel text null
    check (
      sales_channel is null
      or sales_channel in (
        'direct_local',
        'whatsapp',
        'olx',
        'mercado_livre',
        'marketplace_other',
        'instagram',
        'referral',
        'other'
      )
    ),
  sales_channel_note text null
    check (
      sales_channel_note is null
      or pg_catalog.char_length(pg_catalog.btrim(sales_channel_note)) between 1 and 160
    ),
  currency_code char(3) not null default 'BRL'
    check (currency_code = 'BRL'),
  gross_amount_cents bigint not null
    check (gross_amount_cents > 0 and gross_amount_cents <= 9007199254740991),
  discount_amount_cents bigint not null default 0
    check (discount_amount_cents >= 0 and discount_amount_cents < gross_amount_cents),
  charged_amount_cents bigint not null
    check (charged_amount_cents = gross_amount_cents - discount_amount_cents and charged_amount_cents > 0),
  fee_amount_cents bigint not null default 0
    check (fee_amount_cents >= 0 and fee_amount_cents <= 9007199254740991),
  seller_freight_amount_cents bigint not null default 0
    check (seller_freight_amount_cents >= 0 and seller_freight_amount_cents <= 9007199254740991),
  total_charges_cents bigint not null
    check (
      total_charges_cents = fee_amount_cents + seller_freight_amount_cents
      and total_charges_cents <= 9007199254740991
    ),
  net_revenue_amount_cents bigint not null
    check (
      net_revenue_amount_cents = charged_amount_cents - total_charges_cents
      and net_revenue_amount_cents between -9007199254740991 and 9007199254740991
    ),
  cost_completeness text not null
    check (cost_completeness in ('complete', 'partial', 'unknown')),
  known_cost_item_count integer not null check (known_cost_item_count >= 0),
  unknown_cost_item_count integer not null check (unknown_cost_item_count >= 0),
  total_cost_cents bigint null
    check (total_cost_cents is null or (total_cost_cents >= 0 and total_cost_cents <= 9007199254740991)),
  profit_cents bigint null
    check (profit_cents is null or profit_cents between -9007199254740991 and 9007199254740991),
  carried_reservation_deposit_cents bigint not null default 0
    check (carried_reservation_deposit_cents >= 0 and carried_reservation_deposit_cents <= charged_amount_cents),
  direct_receipts_gross_cents bigint not null default 0
    check (
      direct_receipts_gross_cents >= 0
      and (carried_reservation_deposit_cents::numeric + direct_receipts_gross_cents::numeric) <= charged_amount_cents::numeric
    ),
  direct_receipts_net_cash_cents bigint not null default 0
    check (direct_receipts_net_cash_cents >= 0 and direct_receipts_net_cash_cents <= direct_receipts_gross_cents),
  charges_withheld_total_cents bigint not null default 0
    check (charges_withheld_total_cents >= 0 and charges_withheld_total_cents <= total_charges_cents),
  charges_paid_separately_total_cents bigint not null default 0
    check (
      charges_paid_separately_total_cents >= 0
      and (charges_withheld_total_cents::numeric + charges_paid_separately_total_cents::numeric) <= total_charges_cents::numeric
    ),
  conversion_res_version_before integer null check (conversion_res_version_before is null or conversion_res_version_before >= 1),
  conversion_res_version_after integer null check (conversion_res_version_after is null or conversion_res_version_after >= 2),
  conversion_res_expires_on date null,
  conversion_res_agreed_cents bigint null check (conversion_res_agreed_cents is null or conversion_res_agreed_cents > 0),
  conversion_res_total_received_cents numeric(38, 0) null check (conversion_res_total_received_cents is null or conversion_res_total_received_cents >= 0),
  conversion_res_total_refunded_cents numeric(38, 0) null check (conversion_res_total_refunded_cents is null or conversion_res_total_refunded_cents >= 0),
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

  constraint sales_company_id_id_key unique (company_id, id),
  constraint sales_competence_matches_delivery_check check (
    competence_year = extract(year from delivery_date)::integer
    and competence_month = extract(month from delivery_date)::integer
  ),
  constraint sales_cost_completeness_consistency_check check (
    (
      cost_completeness = 'complete'
      and known_cost_item_count > 0
      and unknown_cost_item_count = 0
      and total_cost_cents is not null
      and profit_cents = net_revenue_amount_cents - total_cost_cents
    )
    or (
      cost_completeness = 'partial'
      and known_cost_item_count > 0
      and unknown_cost_item_count > 0
      and total_cost_cents is null
      and profit_cents is null
    )
    or (
      cost_completeness = 'unknown'
      and known_cost_item_count = 0
      and unknown_cost_item_count > 0
      and total_cost_cents is null
      and profit_cents is null
    )
  ),
  constraint sales_receipts_withholding_balance_check check (
    direct_receipts_net_cash_cents::numeric + charges_withheld_total_cents::numeric = direct_receipts_gross_cents::numeric
  ),
  constraint sales_origin_consistency_check check (
    (
      origin_kind = 'direct'
      and origin_reservation_id is null
      and carried_reservation_deposit_cents = 0
      and conversion_res_version_before is null
      and conversion_res_version_after is null
      and conversion_res_expires_on is null
      and conversion_res_agreed_cents is null
      and conversion_res_total_received_cents is null
      and conversion_res_total_refunded_cents is null
    )
    or (
      origin_kind = 'reservation_conversion'
      and origin_reservation_id is not null
      and conversion_res_version_before is not null
      and conversion_res_version_after = conversion_res_version_before + 1
      and conversion_res_expires_on is not null
      and conversion_res_agreed_cents is not null
      and conversion_res_total_received_cents is not null
      and conversion_res_total_refunded_cents is not null
      and (conversion_res_total_received_cents - conversion_res_total_refunded_cents) = carried_reservation_deposit_cents::numeric
    )
  ),
  constraint sales_origin_reservation_fkey
    foreign key (company_id, origin_reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  constraint sales_creator_membership_fkey
    foreign key (company_id, created_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint sales_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

-- Garantia estrutural: uma reserva vigente pode ser convertida em venda no máximo uma vez.
create unique index idx_sales_unique_origin_reservation
  on public.sales (company_id, origin_reservation_id)
  where origin_reservation_id is not null;

create index idx_sales_company_delivery
  on public.sales (company_id, delivery_date desc, recorded_at desc, id desc);

create index idx_sales_company_competence
  on public.sales (company_id, competence_year desc, competence_month desc);

create or replace function internal.protect_sale_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.sales does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.status is distinct from old.status
    or new.origin_kind is distinct from old.origin_kind
    or new.origin_reservation_id is distinct from old.origin_reservation_id
    or new.delivery_date is distinct from old.delivery_date
    or new.competence_year is distinct from old.competence_year
    or new.competence_month is distinct from old.competence_month
    or new.customer_name is distinct from old.customer_name
    or new.customer_contact is distinct from old.customer_contact
    or new.sales_channel is distinct from old.sales_channel
    or new.sales_channel_note is distinct from old.sales_channel_note
    or new.currency_code is distinct from old.currency_code
    or new.gross_amount_cents is distinct from old.gross_amount_cents
    or new.discount_amount_cents is distinct from old.discount_amount_cents
    or new.charged_amount_cents is distinct from old.charged_amount_cents
    or new.fee_amount_cents is distinct from old.fee_amount_cents
    or new.seller_freight_amount_cents is distinct from old.seller_freight_amount_cents
    or new.total_charges_cents is distinct from old.total_charges_cents
    or new.net_revenue_amount_cents is distinct from old.net_revenue_amount_cents
    or new.cost_completeness is distinct from old.cost_completeness
    or new.known_cost_item_count is distinct from old.known_cost_item_count
    or new.unknown_cost_item_count is distinct from old.unknown_cost_item_count
    or new.total_cost_cents is distinct from old.total_cost_cents
    or new.profit_cents is distinct from old.profit_cents
    or new.carried_reservation_deposit_cents is distinct from old.carried_reservation_deposit_cents
    or new.conversion_res_version_before is distinct from old.conversion_res_version_before
    or new.conversion_res_version_after is distinct from old.conversion_res_version_after
    or new.conversion_res_expires_on is distinct from old.conversion_res_expires_on
    or new.conversion_res_agreed_cents is distinct from old.conversion_res_agreed_cents
    or new.conversion_res_total_received_cents is distinct from old.conversion_res_total_received_cents
    or new.conversion_res_total_refunded_cents is distinct from old.conversion_res_total_refunded_cents
    or new.notes is distinct from old.notes
    or new.source_system is distinct from old.source_system
    or new.recorded_by_source is distinct from old.recorded_by_source
    or new.created_by is distinct from old.created_by
    or new.command_execution_id is distinct from old.command_execution_id
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on sale % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.direct_receipts_gross_cents < old.direct_receipts_gross_cents
    or new.direct_receipts_net_cash_cents < old.direct_receipts_net_cash_cents
    or new.charges_withheld_total_cents < old.charges_withheld_total_cents
    or new.charges_paid_separately_total_cents < old.charges_paid_separately_total_cents
    or new.version < old.version
  then
    raise exception 'monetary progress counters on sale % cannot decrease', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_sale_immutables()
  from public, anon, authenticated;

create trigger trg_sales_protect_immutables
  before update or delete on public.sales
  for each row
  execute function internal.protect_sale_immutables();

alter table public.sales enable row level security;
alter table public.sales force row level security;

revoke all on table public.sales from public, anon, authenticated;
grant select on table public.sales to authenticated;

create policy sales_select_active_member
  on public.sales
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sales.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Tabela append-only: public.sale_lines (snapshot imutável por unidade)
-- ---------------------------------------------------------------------------
create table public.sale_lines (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  line_order integer not null check (line_order >= 1),
  item_id uuid not null,
  sku text not null,
  title text not null,
  category text not null,
  condition text not null
    check (condition in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')),
  item_version_after_sale integer not null check (item_version_after_sale >= 2),
  origin_acquisition_id uuid null,
  origin_acquisition_title text null,
  origin_acquisition_competence_date date null,
  item_entry_date date null,
  listed_price_cents bigint null
    check (listed_price_cents is null or (listed_price_cents >= 0 and listed_price_cents <= 9007199254740991)),
  gross_amount_cents bigint not null
    check (gross_amount_cents >= 0 and gross_amount_cents <= 9007199254740991),
  discount_amount_cents bigint not null default 0
    check (discount_amount_cents >= 0 and discount_amount_cents <= gross_amount_cents),
  charged_amount_cents bigint not null
    check (charged_amount_cents = gross_amount_cents - discount_amount_cents),
  fee_amount_cents bigint not null default 0
    check (fee_amount_cents >= 0 and fee_amount_cents <= 9007199254740991),
  seller_freight_amount_cents bigint not null default 0
    check (seller_freight_amount_cents >= 0 and seller_freight_amount_cents <= 9007199254740991),
  allocated_charges_cents bigint not null
    check (allocated_charges_cents = fee_amount_cents + seller_freight_amount_cents),
  net_revenue_amount_cents bigint not null
    check (
      net_revenue_amount_cents = charged_amount_cents - allocated_charges_cents
      and net_revenue_amount_cents between -9007199254740991 and 9007199254740991
    ),
  cost_state text not null
    check (cost_state in ('known', 'unknown')),
  cost_origin text not null
    check (cost_origin in ('acquisition_allocation', 'acquisition_plus_direct_costs', 'direct_costs_without_base', 'unknown')),
  allocated_cost_cents bigint null
    check (allocated_cost_cents is null or (allocated_cost_cents >= 0 and allocated_cost_cents <= 9007199254740991)),
  direct_cost_cents bigint not null default 0
    check (direct_cost_cents >= 0 and direct_cost_cents <= 9007199254740991),
  direct_cost_entry_count integer not null default 0 check (direct_cost_entry_count >= 0),
  total_cost_cents bigint null
    check (total_cost_cents is null or (total_cost_cents >= 0 and total_cost_cents <= 9007199254740991)),
  profit_cents bigint null
    check (profit_cents is null or profit_cents between -9007199254740991 and 9007199254740991),
  delivery_date date not null check (delivery_date >= date '1970-01-01'),
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  recorded_at timestamptz not null default pg_catalog.now(),

  constraint sale_lines_company_sale_order_key unique (company_id, sale_id, line_order),
  constraint sale_lines_company_sale_item_key unique (company_id, sale_id, item_id),
  -- Garantia estrutural na NEG-02: uma unidade física não pode ser vendida duas vezes.
  constraint sale_lines_company_item_unique_sale_key unique (company_id, item_id),
  constraint sale_lines_cost_consistency_check check (
    (
      cost_state = 'known'
      and allocated_cost_cents is not null
      and total_cost_cents = allocated_cost_cents + direct_cost_cents
      and profit_cents = net_revenue_amount_cents - total_cost_cents
      and (
        (direct_cost_cents = 0 and cost_origin = 'acquisition_allocation')
        or (direct_cost_cents > 0 and cost_origin = 'acquisition_plus_direct_costs')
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
  ),
  constraint sale_lines_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict,
  constraint sale_lines_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items(company_id, id)
    on delete restrict,
  constraint sale_lines_acquisition_fkey
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions(company_id, id)
    on delete restrict
);

create index idx_sale_lines_company_sale
  on public.sale_lines (company_id, sale_id, line_order asc);

create index idx_sale_lines_company_origin_acquisition
  on public.sale_lines (company_id, origin_acquisition_id, competence_year, competence_month)
  where origin_acquisition_id is not null;

create trigger trg_sale_lines_append_only
  before update or delete on public.sale_lines
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.sale_lines enable row level security;
alter table public.sale_lines force row level security;

revoke all on table public.sale_lines from public, anon, authenticated;
grant select on table public.sale_lines to authenticated;

create policy sale_lines_select_active_member
  on public.sale_lines
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_lines.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Tabela append-only: public.sale_carried_reservation_payments
--    Conserva os vínculos e datas efetivas dos recibos originais da reserva
--    convertida, sem criar novos lançamentos de caixa.
-- ---------------------------------------------------------------------------
create table public.sale_carried_reservation_payments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  reservation_id uuid not null,
  reservation_payment_id uuid not null,
  cash_entry_id uuid not null,
  payment_kind text not null check (payment_kind in ('deposit', 'complement')),
  effective_date date not null check (effective_date >= date '1970-01-01'),
  original_amount_cents bigint not null check (original_amount_cents > 0 and original_amount_cents <= 9007199254740991),
  refunded_amount_cents bigint not null default 0 check (refunded_amount_cents >= 0 and refunded_amount_cents <= original_amount_cents),
  net_applied_cents bigint not null check (net_applied_cents = original_amount_cents - refunded_amount_cents),
  payment_method text null
    check (
      payment_method is null
      or payment_method in ('pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other')
    ),
  notes text null,
  original_recorded_at timestamptz not null,
  carried_at timestamptz not null default pg_catalog.now(),

  constraint sale_carried_res_payments_unique_payment_key unique (company_id, reservation_payment_id),
  constraint sale_carried_res_payments_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict,
  constraint sale_carried_res_payments_reservation_fkey
    foreign key (company_id, reservation_id)
    references public.reservations(company_id, id)
    on delete restrict,
  constraint sale_carried_res_payments_payment_fkey
    foreign key (company_id, reservation_payment_id)
    references public.reservation_payments(company_id, id)
    on delete restrict
);

create index idx_sale_carried_res_payments_company_sale
  on public.sale_carried_reservation_payments (company_id, sale_id, effective_date asc, original_recorded_at asc);

create trigger trg_sale_carried_res_payments_append_only
  before update or delete on public.sale_carried_reservation_payments
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.sale_carried_reservation_payments enable row level security;
alter table public.sale_carried_reservation_payments force row level security;

revoke all on table public.sale_carried_reservation_payments from public, anon, authenticated;
grant select on table public.sale_carried_reservation_payments to authenticated;

create policy sale_carried_res_payments_select_active_member
  on public.sale_carried_reservation_payments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_carried_reservation_payments.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Tabela aditiva: public.sale_installments (previsões — nunca geram caixa)
-- ---------------------------------------------------------------------------
create table public.sale_installments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  sequence_number integer not null check (sequence_number >= 1),
  label text null
    check (
      label is null
      or pg_catalog.char_length(pg_catalog.btrim(label)) between 1 and 120
    ),
  due_date date not null check (due_date >= date '1970-01-01'),
  expected_amount_cents bigint not null
    check (expected_amount_cents > 0 and expected_amount_cents <= 9007199254740991),
  received_amount_cents bigint not null default 0
    check (received_amount_cents >= 0 and received_amount_cents <= expected_amount_cents),
  notes text null,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint sale_installments_company_id_id_key unique (company_id, id),
  constraint sale_installments_company_sale_seq_key unique (company_id, sale_id, sequence_number),
  constraint sale_installments_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict
);

create index idx_sale_installments_company_sale_seq
  on public.sale_installments (company_id, sale_id, sequence_number asc);

create or replace function internal.protect_sale_installment_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.sale_installments does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.sale_id is distinct from old.sale_id
    or new.sequence_number is distinct from old.sequence_number
    or new.due_date is distinct from old.due_date
    or new.expected_amount_cents is distinct from old.expected_amount_cents
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on sale_installment % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.received_amount_cents < old.received_amount_cents then
    raise exception 'received_amount_cents on sale_installment % cannot decrease', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_sale_installment_immutables()
  from public, anon, authenticated;

create trigger trg_sale_installments_protect_immutables
  before update or delete on public.sale_installments
  for each row
  execute function internal.protect_sale_installment_immutables();

alter table public.sale_installments enable row level security;
alter table public.sale_installments force row level security;

revoke all on table public.sale_installments from public, anon, authenticated;
grant select on table public.sale_installments to authenticated;

create policy sale_installments_select_active_member
  on public.sale_installments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_installments.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Tabela aditiva: public.sale_charges (taxa e frete suportado)
-- ---------------------------------------------------------------------------
create table public.sale_charges (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  charge_kind text not null check (charge_kind in ('sale_fee', 'seller_freight')),
  description text not null
    check (pg_catalog.char_length(pg_catalog.btrim(description)) between 1 and 200),
  counterparty_name text null
    check (
      counterparty_name is null
      or pg_catalog.char_length(pg_catalog.btrim(counterparty_name)) between 1 and 160
    ),
  due_date date null check (due_date is null or due_date >= date '1970-01-01'),
  original_amount_cents bigint not null
    check (original_amount_cents > 0 and original_amount_cents <= 9007199254740991),
  withheld_amount_cents bigint not null default 0
    check (withheld_amount_cents >= 0 and withheld_amount_cents <= original_amount_cents),
  paid_separately_cents bigint not null default 0
    check (
      paid_separately_cents >= 0
      and (withheld_amount_cents::numeric + paid_separately_cents::numeric) <= original_amount_cents::numeric
    ),
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint sale_charges_company_id_id_key unique (company_id, id),
  constraint sale_charges_company_sale_kind_key unique (company_id, sale_id, charge_kind),
  constraint sale_charges_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict
);

create index idx_sale_charges_company_sale
  on public.sale_charges (company_id, sale_id, charge_kind asc);

create or replace function internal.protect_sale_charge_immutables()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'public.sale_charges does not allow DELETE'
      using errcode = '42501';
  end if;

  if new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.sale_id is distinct from old.sale_id
    or new.charge_kind is distinct from old.charge_kind
    or new.description is distinct from old.description
    or new.counterparty_name is distinct from old.counterparty_name
    or new.due_date is distinct from old.due_date
    or new.original_amount_cents is distinct from old.original_amount_cents
    or new.recorded_at is distinct from old.recorded_at
  then
    raise exception 'immutable columns on sale_charge % cannot be modified', old.id
      using errcode = '42501';
  end if;

  if new.withheld_amount_cents < old.withheld_amount_cents
    or new.paid_separately_cents < old.paid_separately_cents
  then
    raise exception 'settled amounts on sale_charge % cannot decrease', old.id
      using errcode = '42501';
  end if;

  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_sale_charge_immutables()
  from public, anon, authenticated;

create trigger trg_sale_charges_protect_immutables
  before update or delete on public.sale_charges
  for each row
  execute function internal.protect_sale_charge_immutables();

alter table public.sale_charges enable row level security;
alter table public.sale_charges force row level security;

revoke all on table public.sale_charges from public, anon, authenticated;
grant select on table public.sale_charges to authenticated;

create policy sale_charges_select_active_member
  on public.sale_charges
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_charges.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Tabela append-only: public.sale_receipts (recebimentos e retenções na fonte)
-- ---------------------------------------------------------------------------
create table public.sale_receipts (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  installment_id uuid null,
  gross_amount_cents bigint not null
    check (gross_amount_cents > 0 and gross_amount_cents <= 9007199254740991),
  withheld_fee_cents bigint not null default 0
    check (withheld_fee_cents >= 0 and withheld_fee_cents <= gross_amount_cents),
  withheld_fee_charge_id uuid null,
  withheld_freight_cents bigint not null default 0
    check (withheld_freight_cents >= 0 and withheld_freight_cents <= gross_amount_cents),
  withheld_freight_charge_id uuid null,
  net_cash_inflow_cents bigint not null
    check (
      net_cash_inflow_cents = gross_amount_cents - withheld_fee_cents - withheld_freight_cents
      and net_cash_inflow_cents >= 0
    ),
  effective_date date not null check (effective_date >= date '1970-01-01'),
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

  constraint sale_receipts_company_id_id_key unique (company_id, id),
  constraint sale_receipts_withholding_links_check check (
    (
      (withheld_fee_cents = 0 and withheld_fee_charge_id is null)
      or (withheld_fee_cents > 0 and withheld_fee_charge_id is not null)
    )
    and (
      (withheld_freight_cents = 0 and withheld_freight_charge_id is null)
      or (withheld_freight_cents > 0 and withheld_freight_charge_id is not null)
    )
  ),
  constraint sale_receipts_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict,
  constraint sale_receipts_installment_fkey
    foreign key (company_id, installment_id)
    references public.sale_installments(company_id, id)
    on delete restrict,
  constraint sale_receipts_fee_charge_fkey
    foreign key (company_id, withheld_fee_charge_id)
    references public.sale_charges(company_id, id)
    on delete restrict,
  constraint sale_receipts_freight_charge_fkey
    foreign key (company_id, withheld_freight_charge_id)
    references public.sale_charges(company_id, id)
    on delete restrict,
  constraint sale_receipts_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint sale_receipts_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_sale_receipts_company_sale_date
  on public.sale_receipts (company_id, sale_id, effective_date desc, recorded_at desc);

create trigger trg_sale_receipts_append_only
  before update or delete on public.sale_receipts
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.sale_receipts enable row level security;
alter table public.sale_receipts force row level security;

revoke all on table public.sale_receipts from public, anon, authenticated;
grant select on table public.sale_receipts to authenticated;

create policy sale_receipts_select_active_member
  on public.sale_receipts
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_receipts.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 8. Tabela append-only: public.sale_charge_settlements (liquidação separada)
-- ---------------------------------------------------------------------------
create table public.sale_charge_settlements (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  charge_id uuid not null,
  charge_kind text not null check (charge_kind in ('sale_fee', 'seller_freight')),
  amount_cents bigint not null
    check (amount_cents > 0 and amount_cents <= 9007199254740991),
  effective_date date not null check (effective_date >= date '1970-01-01'),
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

  constraint sale_charge_settlements_company_id_id_key unique (company_id, id),
  constraint sale_charge_settlements_sale_fkey
    foreign key (company_id, sale_id)
    references public.sales(company_id, id)
    on delete restrict,
  constraint sale_charge_settlements_charge_fkey
    foreign key (company_id, charge_id)
    references public.sale_charges(company_id, id)
    on delete restrict,
  constraint sale_charge_settlements_actor_membership_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships(company_id, user_id)
    on delete restrict,
  constraint sale_charge_settlements_command_execution_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions(company_id, id)
    on delete restrict
    deferrable initially deferred
);

create index idx_sale_charge_settlements_company_sale_date
  on public.sale_charge_settlements (company_id, sale_id, effective_date desc, recorded_at desc);

create trigger trg_sale_charge_settlements_append_only
  before update or delete on public.sale_charge_settlements
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.sale_charge_settlements enable row level security;
alter table public.sale_charge_settlements force row level security;

revoke all on table public.sale_charge_settlements from public, anon, authenticated;
grant select on table public.sale_charge_settlements to authenticated;

create policy sale_charge_settlements_select_active_member
  on public.sale_charge_settlements
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = sale_charge_settlements.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 9. Evolução aditiva de public.reservations (estado 'converted' + vínculo à venda)
-- ---------------------------------------------------------------------------
alter table public.reservations
  add column if not exists converted_sale_id uuid null,
  add column if not exists converted_at timestamptz null,
  add column if not exists converted_by uuid null;

alter table public.reservations
  drop constraint if exists reservations_status_check,
  drop constraint if exists reservations_lifecycle_consistency_check;

alter table public.reservations
  add constraint reservations_status_check check (
    status in ('open', 'converted', 'cancelled', 'expired')
  ),
  add constraint reservations_lifecycle_consistency_check check (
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
      and converted_sale_id is null
      and converted_at is null
      and converted_by is null
    )
    or (
      status = 'converted'
      and converted_sale_id is not null
      and converted_at is not null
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
      and converted_sale_id is null
      and converted_at is null
      and converted_by is null
      and (
        (status = 'cancelled' and closed_action = 'cancel')
        or (status = 'expired' and closed_action = 'expire')
      )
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
  add constraint reservations_converted_sale_fkey
    foreign key (company_id, converted_sale_id)
    references public.sales(company_id, id)
    on delete restrict
    deferrable initially deferred,
  add constraint reservations_converted_by_membership_fkey
    foreign key (company_id, converted_by)
    references public.company_memberships(company_id, user_id)
    on delete restrict;

create unique index idx_reservations_unique_converted_sale
  on public.reservations (company_id, converted_sale_id)
  where converted_sale_id is not null;

-- ---------------------------------------------------------------------------
-- 10. Evolução aditiva da trilha central public.cash_entries
--     Vínculos tipados e exclusivos: FIN-01 OU NEG-01 OU NEG-02.
-- ---------------------------------------------------------------------------
alter table public.cash_entries
  add column if not exists origin_sale_id uuid null,
  add column if not exists sale_receipt_id uuid null,
  add column if not exists sale_charge_settlement_id uuid null;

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
      'sale_freight_settlement'
    )
  ),
  add constraint cash_entries_sale_fkey
    foreign key (company_id, origin_sale_id)
    references public.sales(company_id, id)
    on delete restrict,
  add constraint cash_entries_sale_receipt_fkey
    foreign key (company_id, sale_receipt_id)
    references public.sale_receipts(company_id, id)
    on delete restrict,
  add constraint cash_entries_sale_charge_settlement_fkey
    foreign key (company_id, sale_charge_settlement_id)
    references public.sale_charge_settlements(company_id, id)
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
    )
  );

create unique index idx_cash_entries_unique_sale_receipt
  on public.cash_entries (company_id, sale_receipt_id)
  where sale_receipt_id is not null;

create unique index idx_cash_entries_unique_sale_charge_settlement
  on public.cash_entries (company_id, sale_charge_settlement_id)
  where sale_charge_settlement_id is not null;

create index idx_cash_entries_company_sale
  on public.cash_entries (company_id, origin_sale_id)
  where origin_sale_id is not null;

-- ---------------------------------------------------------------------------
-- 11. RPC 1 (escrita atômica): public.confirm_sale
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

  -- Valida parcelas previstas opcionais (nunca geram caixa)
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

  -- Monta payload canônico e inicia coordenação idempotente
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

  -- Resolve data de negócio no fuso da empresa (para conferir validade inclusiva da reserva)
  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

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
  if v_inst_sum > (v_charged_total_cents - v_res_net_deposit_cents)::numeric then
    raise exception 'sum of planned installments exceeds remaining receivable after carried deposit'
      using errcode = '22023';
  end if;

  if v_has_init_receipt and v_ir_gross > (v_charged_total_cents - v_res_net_deposit_cents) then
    raise exception 'overpayment: initial_receipt exceeds remaining receivable after carried deposit'
      using errcode = 'P0426';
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

  -- Confere disponibilidade e controle otimista de versão de CADA unidade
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
      v_line_cost_origin := case when v_item_row.direct_cost_cents > 0 then 'acquisition_plus_direct_costs' else 'acquisition_allocation' end;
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
-- 12. RPC 2 (escrita atômica): public.record_sale_receipt
-- ---------------------------------------------------------------------------
create or replace function public.record_sale_receipt(
  p_company_id uuid,
  p_idempotency_key text,
  p_sale_id uuid,
  p_expected_version integer,
  p_gross_amount_cents bigint,
  p_effective_date date,
  p_withheld_fee_cents bigint default 0,
  p_withheld_freight_cents bigint default 0,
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
  v_now timestamptz := pg_catalog.now();
  v_withheld_fee bigint;
  v_withheld_freight bigint;
  v_net_cash_inflow bigint;
  v_method text;
  v_notes text;
  v_request_payload jsonb;
  v_begin record;
  v_sale record;
  v_inst record;
  v_fee_charge record;
  v_freight_charge record;
  v_fee_charge_id uuid := null;
  v_freight_charge_id uuid := null;
  v_receivable_remaining_before bigint;
  v_receipt_id uuid;
  v_cash_entry_id uuid := null;
  v_cash_desc text;
  v_new_direct_gross bigint;
  v_new_direct_net bigint;
  v_new_withheld_total bigint;
  v_total_settled bigint;
  v_receivable_remaining_after bigint;
  v_receivable_status text;
  v_charges_remaining_after bigint;
  v_charge_summary_status text;
  v_new_version integer;
  v_response jsonb;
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
    raise exception 'active company membership required to record sale receipt'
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

  if p_gross_amount_cents is null or p_gross_amount_cents < 1 or p_gross_amount_cents > c_max_safe_cents then
    raise exception 'gross_amount_cents must be between 1 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  if p_effective_date is null or p_effective_date < date '1970-01-01' then
    raise exception 'effective_date must be a valid ISO date'
      using errcode = '22023';
  end if;

  v_withheld_fee := coalesce(p_withheld_fee_cents, 0);
  v_withheld_freight := coalesce(p_withheld_freight_cents, 0);
  if v_withheld_fee < 0 or v_withheld_fee > c_max_safe_cents
     or v_withheld_freight < 0 or v_withheld_freight > c_max_safe_cents
  then
    raise exception 'withholding amounts out of range'
      using errcode = '22023';
  end if;

  if (v_withheld_fee::numeric + v_withheld_freight::numeric) > p_gross_amount_cents::numeric then
    raise exception 'total withholding cannot exceed gross_amount_cents'
      using errcode = '22023';
  end if;
  v_net_cash_inflow := p_gross_amount_cents - v_withheld_fee - v_withheld_freight;

  v_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_method is not null and v_method not in (
    'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
  ) then
    raise exception 'invalid payment_method: %', v_method
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 1000 then
    raise exception 'notes cannot exceed 1000 characters'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'sale_id', p_sale_id,
    'expected_version', p_expected_version,
    'gross_amount_cents', p_gross_amount_cents,
    'effective_date', p_effective_date,
    'withheld_fee_cents', v_withheld_fee,
    'withheld_freight_cents', v_withheld_freight,
    'payment_method', v_method,
    'installment_id', p_installment_id,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_sale_receipt',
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

  -- Trava a venda para garantir validação de versão e saldo sob concorrência
  select s.*
  into v_sale
  from public.sales s
  where s.company_id = p_company_id
    and s.id = p_sale_id
  for update;

  if not found then
    raise exception 'sale % not found in company %', p_sale_id, p_company_id
      using errcode = '23503';
  end if;

  if v_sale.version <> p_expected_version then
    raise exception 'version_conflict: sale version changed'
      using errcode = 'P0411',
            detail = 'current_version=' || v_sale.version::text;
  end if;

  v_receivable_remaining_before :=
    v_sale.charged_amount_cents - (v_sale.carried_reservation_deposit_cents + v_sale.direct_receipts_gross_cents);

  if p_gross_amount_cents > v_receivable_remaining_before then
    raise exception 'overpayment: receipt gross (%) exceeds remaining receivable (%)', p_gross_amount_cents, v_receivable_remaining_before
      using errcode = 'P0426';
  end if;

  -- Valida parcela prevista opcional
  if p_installment_id is not null then
    select inst.*
    into v_inst
    from public.sale_installments inst
    where inst.company_id = p_company_id
      and inst.sale_id = p_sale_id
      and inst.id = p_installment_id
    for update;

    if not found then
      raise exception 'sale installment % not found for sale %', p_installment_id, p_sale_id
        using errcode = '23503';
    end if;

    if p_gross_amount_cents > (v_inst.expected_amount_cents - v_inst.received_amount_cents) then
      raise exception 'overpayment: receipt exceeds remaining amount on selected installment'
        using errcode = 'P0426';
    end if;
  end if;

  -- Valida retenções na fonte contra os encargos da venda (ordem fixa: sale_fee depois seller_freight)
  if v_withheld_fee > 0 then
    select ch.*
    into v_fee_charge
    from public.sale_charges ch
    where ch.company_id = p_company_id
      and ch.sale_id = p_sale_id
      and ch.charge_kind = 'sale_fee'
    for update;

    if not found then
      raise exception 'charge_overpayment: sale has no sale_fee charge for withholding'
        using errcode = 'P0427';
    end if;

    if v_withheld_fee > (v_fee_charge.original_amount_cents - v_fee_charge.withheld_amount_cents - v_fee_charge.paid_separately_cents) then
      raise exception 'charge_overpayment: withheld_fee_cents exceeds remaining fee charge balance'
        using errcode = 'P0427';
    end if;
    v_fee_charge_id := v_fee_charge.id;
  end if;

  if v_withheld_freight > 0 then
    select ch.*
    into v_freight_charge
    from public.sale_charges ch
    where ch.company_id = p_company_id
      and ch.sale_id = p_sale_id
      and ch.charge_kind = 'seller_freight'
    for update;

    if not found then
      raise exception 'charge_overpayment: sale has no seller_freight charge for withholding'
        using errcode = 'P0427';
    end if;

    if v_withheld_freight > (v_freight_charge.original_amount_cents - v_freight_charge.withheld_amount_cents - v_freight_charge.paid_separately_cents) then
      raise exception 'charge_overpayment: withheld_freight_cents exceeds remaining freight charge balance'
        using errcode = 'P0427';
    end if;
    v_freight_charge_id := v_freight_charge.id;
  end if;

  -- Aplica atualizações atômicas
  if p_installment_id is not null then
    update public.sale_installments
    set received_amount_cents = received_amount_cents + p_gross_amount_cents,
        updated_at = v_now
    where company_id = p_company_id
      and id = p_installment_id;
  end if;

  if v_fee_charge_id is not null then
    update public.sale_charges
    set withheld_amount_cents = withheld_amount_cents + v_withheld_fee,
        updated_at = v_now
    where company_id = p_company_id
      and id = v_fee_charge_id;
  end if;

  if v_freight_charge_id is not null then
    update public.sale_charges
    set withheld_amount_cents = withheld_amount_cents + v_withheld_freight,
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
    p_sale_id,
    p_installment_id,
    p_gross_amount_cents,
    v_withheld_fee,
    v_fee_charge_id,
    v_withheld_freight,
    v_freight_charge_id,
    v_net_cash_inflow,
    p_effective_date,
    v_method,
    v_notes,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_receipt_id;

  -- Cria movimento único líquido em cash_entries SOMENTE quando net_cash_inflow > 0 (isenção em retenção integral)
  if v_net_cash_inflow > 0 then
    v_cash_desc := pg_catalog.left(
      'Recebimento de venda'
      || case when (v_withheld_fee + v_withheld_freight) > 0 then ' (líquido após retenção)' else '' end
      || coalesce(' · ' || v_sale.customer_name, ''),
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
      p_sale_id,
      v_receipt_id,
      p_effective_date,
      'BRL',
      v_net_cash_inflow,
      v_cash_desc,
      v_method,
      'unreconciled',
      v_actor_user_id,
      'user',
      v_begin.execution_id,
      v_now
    )
    returning id into v_cash_entry_id;
  end if;

  v_new_direct_gross := v_sale.direct_receipts_gross_cents + p_gross_amount_cents;
  v_new_direct_net := v_sale.direct_receipts_net_cash_cents + v_net_cash_inflow;
  v_new_withheld_total := v_sale.charges_withheld_total_cents + v_withheld_fee + v_withheld_freight;
  v_new_version := v_sale.version + 1;

  update public.sales
  set direct_receipts_gross_cents = v_new_direct_gross,
      direct_receipts_net_cash_cents = v_new_direct_net,
      charges_withheld_total_cents = v_new_withheld_total,
      version = v_new_version,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_sale_id;

  v_total_settled := v_sale.carried_reservation_deposit_cents + v_new_direct_gross;
  v_receivable_remaining_after := v_sale.charged_amount_cents - v_total_settled;
  v_receivable_status := case
    when v_receivable_remaining_after = 0 then 'received'
    when v_total_settled = 0 then 'open'
    else 'partially_received'
  end;

  v_charges_remaining_after :=
    v_sale.total_charges_cents - (v_new_withheld_total + v_sale.charges_paid_separately_total_cents);
  v_charge_summary_status := case
    when v_sale.total_charges_cents = 0 then 'none'
    when v_charges_remaining_after = 0 then 'settled'
    when (v_new_withheld_total + v_sale.charges_paid_separately_total_cents) = 0 then 'open'
    else 'partially_settled'
  end;

  v_response := pg_catalog.jsonb_build_object(
    'receipt_id', v_receipt_id,
    'cash_entry_id', v_cash_entry_id,
    'sale_id', p_sale_id,
    'installment_id', p_installment_id,
    'gross_amount_cents', p_gross_amount_cents,
    'withheld_fee_cents', v_withheld_fee,
    'withheld_freight_cents', v_withheld_freight,
    'net_cash_inflow_cents', v_net_cash_inflow,
    'effective_date', p_effective_date,
    'payment_method', v_method,
    'total_receivable_settled_cents', v_total_settled,
    'receivable_remaining_cents', v_receivable_remaining_after,
    'receivable_status', v_receivable_status,
    'charges_remaining_total_cents', v_charges_remaining_after,
    'charge_settlement_status', v_charge_summary_status,
    'previous_version', v_sale.version,
    'version', v_new_version,
    'recorded_at', v_now
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_sale_receipt',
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

revoke all on function public.record_sale_receipt(
  uuid, text, uuid, integer, bigint, date, bigint, bigint, text, uuid, text
) from public, anon, authenticated;

grant execute on function public.record_sale_receipt(
  uuid, text, uuid, integer, bigint, date, bigint, bigint, text, uuid, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 13. RPC 3 (escrita atômica): public.record_sale_charge_settlement
-- ---------------------------------------------------------------------------
create or replace function public.record_sale_charge_settlement(
  p_company_id uuid,
  p_idempotency_key text,
  p_sale_id uuid,
  p_expected_version integer,
  p_charge_id uuid,
  p_amount_cents bigint,
  p_effective_date date,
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
  v_idempotency_key text;
  v_now timestamptz := pg_catalog.now();
  v_method text;
  v_notes text;
  v_request_payload jsonb;
  v_begin record;
  v_sale record;
  v_charge record;
  v_charge_remaining_before bigint;
  v_settlement_id uuid;
  v_cash_entry_id uuid;
  v_cash_origin text;
  v_cash_desc text;
  v_charge_settled_after bigint;
  v_charge_remaining_after bigint;
  v_charge_status text;
  v_new_paid_sep_total bigint;
  v_sale_charges_remaining bigint;
  v_sale_charge_status text;
  v_new_version integer;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null or p_sale_id is null or p_charge_id is null then
    raise exception 'company_id, sale_id and charge_id are required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to settle sale charge'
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

  if p_effective_date is null or p_effective_date < date '1970-01-01' then
    raise exception 'effective_date must be a valid ISO date'
      using errcode = '22023';
  end if;

  v_method := nullif(pg_catalog.btrim(coalesce(p_payment_method, '')), '');
  if v_method is not null and v_method not in (
    'pix', 'cash', 'debit_card', 'credit_card', 'bank_transfer', 'boleto', 'other'
  ) then
    raise exception 'invalid payment_method: %', v_method
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 1000 then
    raise exception 'notes cannot exceed 1000 characters'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'sale_id', p_sale_id,
    'expected_version', p_expected_version,
    'charge_id', p_charge_id,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_method', v_method,
    'notes', v_notes
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_sale_charge_settlement',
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

  select s.*
  into v_sale
  from public.sales s
  where s.company_id = p_company_id
    and s.id = p_sale_id
  for update;

  if not found then
    raise exception 'sale % not found in company %', p_sale_id, p_company_id
      using errcode = '23503';
  end if;

  if v_sale.version <> p_expected_version then
    raise exception 'version_conflict: sale version changed'
      using errcode = 'P0411',
            detail = 'current_version=' || v_sale.version::text;
  end if;

  select ch.*
  into v_charge
  from public.sale_charges ch
  where ch.company_id = p_company_id
    and ch.sale_id = p_sale_id
    and ch.id = p_charge_id
  for update;

  if not found then
    raise exception 'sale charge % not found for sale %', p_charge_id, p_sale_id
      using errcode = '23503';
  end if;

  v_charge_remaining_before :=
    v_charge.original_amount_cents - v_charge.withheld_amount_cents - v_charge.paid_separately_cents;

  if p_amount_cents > v_charge_remaining_before then
    raise exception 'charge_overpayment: settlement amount (%) exceeds remaining charge balance (%)', p_amount_cents, v_charge_remaining_before
      using errcode = 'P0427';
  end if;

  update public.sale_charges
  set paid_separately_cents = paid_separately_cents + p_amount_cents,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_charge_id;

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
    p_sale_id,
    p_charge_id,
    v_charge.charge_kind,
    p_amount_cents,
    p_effective_date,
    v_method,
    v_notes,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_settlement_id;

  v_cash_origin := case
    when v_charge.charge_kind = 'sale_fee' then 'sale_fee_settlement'
    else 'sale_freight_settlement'
  end;
  v_cash_desc := pg_catalog.left(
    case when v_charge.charge_kind = 'sale_fee' then 'Liquidação de taxa de venda' else 'Liquidação de frete de venda' end
    || coalesce(' · ' || v_sale.customer_name, ''),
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
    v_cash_origin,
    p_sale_id,
    v_settlement_id,
    p_effective_date,
    'BRL',
    p_amount_cents,
    v_cash_desc,
    v_method,
    'unreconciled',
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_now
  )
  returning id into v_cash_entry_id;

  v_new_paid_sep_total := v_sale.charges_paid_separately_total_cents + p_amount_cents;
  v_new_version := v_sale.version + 1;

  update public.sales
  set charges_paid_separately_total_cents = v_new_paid_sep_total,
      version = v_new_version,
      updated_at = v_now
  where company_id = p_company_id
    and id = p_sale_id;

  v_charge_settled_after := v_charge.withheld_amount_cents + v_charge.paid_separately_cents + p_amount_cents;
  v_charge_remaining_after := v_charge.original_amount_cents - v_charge_settled_after;
  v_charge_status := case
    when v_charge_remaining_after = 0 then 'settled'
    when v_charge_settled_after = 0 then 'open'
    else 'partially_settled'
  end;

  v_sale_charges_remaining :=
    v_sale.total_charges_cents - (v_sale.charges_withheld_total_cents + v_new_paid_sep_total);
  v_sale_charge_status := case
    when v_sale.total_charges_cents = 0 then 'none'
    when v_sale_charges_remaining = 0 then 'settled'
    when (v_sale.charges_withheld_total_cents + v_new_paid_sep_total) = 0 then 'open'
    else 'partially_settled'
  end;

  v_response := pg_catalog.jsonb_build_object(
    'settlement_id', v_settlement_id,
    'cash_entry_id', v_cash_entry_id,
    'sale_id', p_sale_id,
    'charge_id', p_charge_id,
    'charge_kind', v_charge.charge_kind,
    'amount_cents', p_amount_cents,
    'effective_date', p_effective_date,
    'payment_method', v_method,
    'charge_settled_total_cents', v_charge_settled_after,
    'charge_remaining_cents', v_charge_remaining_after,
    'charge_status', v_charge_status,
    'sale_charges_remaining_total_cents', v_sale_charges_remaining,
    'sale_charge_settlement_status', v_sale_charge_status,
    'previous_version', v_sale.version,
    'version', v_new_version,
    'recorded_at', v_now
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_sale_charge_settlement',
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

revoke all on function public.record_sale_charge_settlement(
  uuid, text, uuid, integer, uuid, bigint, date, text, text
) from public, anon, authenticated;

grant execute on function public.record_sale_charge_settlement(
  uuid, text, uuid, integer, uuid, bigint, date, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 14. RPC 4 (leitura SECURITY INVOKER): public.query_company_sales
-- ---------------------------------------------------------------------------
create or replace function public.query_company_sales(
  p_company_id uuid,
  p_receivable_status text default null,
  p_origin_kind text default null,
  p_charge_status text default null,
  p_cost_completeness text default null,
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
  v_timezone text;
  v_today date;
  v_rec_filter text;
  v_origin_filter text;
  v_charge_filter text;
  v_cost_filter text;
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
    raise exception 'active company membership required for sales query'
      using errcode = '42501';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
      using errcode = '22023';
  end if;

  v_rec_filter := nullif(pg_catalog.btrim(coalesce(p_receivable_status, '')), '');
  if v_rec_filter = 'all' then v_rec_filter := null; end if;
  if v_rec_filter is not null and v_rec_filter not in ('open_or_partial', 'open', 'partially_received', 'received', 'overdue') then
    raise exception 'invalid receivable_status filter: %', v_rec_filter
      using errcode = '22023';
  end if;

  v_origin_filter := nullif(pg_catalog.btrim(coalesce(p_origin_kind, '')), '');
  if v_origin_filter = 'all' then v_origin_filter := null; end if;
  if v_origin_filter is not null and v_origin_filter not in ('direct', 'reservation_conversion') then
    raise exception 'invalid origin_kind filter: %', v_origin_filter
      using errcode = '22023';
  end if;

  v_charge_filter := nullif(pg_catalog.btrim(coalesce(p_charge_status, '')), '');
  if v_charge_filter = 'all' then v_charge_filter := null; end if;
  if v_charge_filter is not null and v_charge_filter not in ('pending', 'settled', 'none') then
    raise exception 'invalid charge_status filter: %', v_charge_filter
      using errcode = '22023';
  end if;

  v_cost_filter := nullif(pg_catalog.btrim(coalesce(p_cost_completeness, '')), '');
  if v_cost_filter = 'all' then v_cost_filter := null; end if;
  if v_cost_filter is not null and v_cost_filter not in ('complete', 'incomplete') then
    raise exception 'invalid cost_completeness filter: %', v_cost_filter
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

  with sales_base as (
    select
      s.id,
      s.company_id,
      s.status,
      s.origin_kind,
      s.origin_reservation_id,
      s.version,
      s.delivery_date,
      s.competence_year,
      s.competence_month,
      s.customer_name,
      s.customer_contact,
      s.sales_channel,
      s.sales_channel_note,
      s.currency_code,
      s.gross_amount_cents,
      s.discount_amount_cents,
      s.charged_amount_cents,
      s.fee_amount_cents,
      s.seller_freight_amount_cents,
      s.total_charges_cents,
      s.net_revenue_amount_cents,
      s.cost_completeness,
      s.known_cost_item_count,
      s.unknown_cost_item_count,
      s.total_cost_cents,
      s.profit_cents,
      s.carried_reservation_deposit_cents,
      s.direct_receipts_gross_cents,
      s.direct_receipts_net_cash_cents,
      (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents)::bigint as total_receivable_settled_cents,
      (s.charged_amount_cents - (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents))::bigint as receivable_remaining_cents,
      case
        when (s.charged_amount_cents - (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents)) = 0 then 'received'
        when (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents) = 0 then 'open'
        else 'partially_received'
      end as receivable_status,
      s.charges_withheld_total_cents,
      s.charges_paid_separately_total_cents,
      (s.total_charges_cents - (s.charges_withheld_total_cents + s.charges_paid_separately_total_cents))::bigint as charges_remaining_total_cents,
      case
        when s.total_charges_cents = 0 then 'none'
        when (s.total_charges_cents - (s.charges_withheld_total_cents + s.charges_paid_separately_total_cents)) = 0 then 'settled'
        when (s.charges_withheld_total_cents + s.charges_paid_separately_total_cents) = 0 then 'open'
        else 'partially_settled'
      end as charge_settlement_status,
      (s.carried_reservation_deposit_cents + s.direct_receipts_net_cash_cents)::bigint as total_cash_collected_cents,
      ((s.carried_reservation_deposit_cents + s.direct_receipts_net_cash_cents) - s.charges_paid_separately_total_cents)::bigint as net_cash_effect_cents,
      coalesce(lines_agg.item_count, 0)::integer as item_count,
      coalesce(lines_agg.item_skus, '[]'::jsonb) as item_skus,
      coalesce(lines_agg.search_blob, '') as lines_search_blob,
      coalesce(inst_agg.installment_count, 0)::integer as installment_count,
      coalesce(inst_agg.overdue_installment_count, 0)::integer as overdue_installment_count,
      inst_agg.next_due_date,
      s.notes,
      s.created_by,
      s.recorded_at,
      s.updated_at
    from public.sales s
    left join lateral (
      select
        pg_catalog.count(*)::integer as item_count,
        pg_catalog.jsonb_agg(sl.sku order by sl.line_order asc) as item_skus,
        pg_catalog.string_agg(sl.sku || ' ' || sl.title, ' ') as search_blob
      from public.sale_lines sl
      where sl.company_id = s.company_id
        and sl.sale_id = s.id
    ) lines_agg on true
    left join lateral (
      select
        pg_catalog.count(*)::integer as installment_count,
        pg_catalog.count(*) filter (
          where inst.received_amount_cents < inst.expected_amount_cents
            and inst.due_date < v_today
        )::integer as overdue_installment_count,
        pg_catalog.min(inst.due_date) filter (
          where inst.received_amount_cents < inst.expected_amount_cents
        ) as next_due_date
      from public.sale_installments inst
      where inst.company_id = s.company_id
        and inst.sale_id = s.id
    ) inst_agg on true
    where s.company_id = p_company_id
  ),
  sales_filtered as (
    select b.*
    from sales_base b
    where (p_date_from is null or b.delivery_date >= p_date_from)
      and (p_date_to is null or b.delivery_date <= p_date_to)
      and (v_origin_filter is null or b.origin_kind = v_origin_filter)
      and (
        v_rec_filter is null
        or (v_rec_filter = 'open_or_partial' and b.receivable_status in ('open', 'partially_received'))
        or (v_rec_filter = 'overdue' and b.overdue_installment_count > 0)
        or (v_rec_filter in ('open', 'partially_received', 'received') and b.receivable_status = v_rec_filter)
      )
      and (
        v_charge_filter is null
        or (v_charge_filter = 'pending' and b.charge_settlement_status in ('open', 'partially_settled'))
        or (v_charge_filter = 'settled' and b.charge_settlement_status = 'settled')
        or (v_charge_filter = 'none' and b.charge_settlement_status = 'none')
      )
      and (
        v_cost_filter is null
        or (v_cost_filter = 'complete' and b.cost_completeness = 'complete')
        or (v_cost_filter = 'incomplete' and b.cost_completeness in ('partial', 'unknown'))
      )
      and (
        v_search is null
        or not exists (
          select 1
          from pg_catalog.unnest(v_patterns) as pat(p)
          where not (
            coalesce(b.customer_name, '') ilike pat.p escape '\'
            or coalesce(b.customer_contact, '') ilike pat.p escape '\'
            or coalesce(b.sales_channel_note, '') ilike pat.p escape '\'
            or coalesce(b.notes, '') ilike pat.p escape '\'
            or b.lines_search_blob ilike pat.p escape '\'
          )
        )
      )
  ),
  sales_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.delivery_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from sales_filtered f
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', v_today,
    'timezone', v_timezone,
    'totals', (
      select pg_catalog.jsonb_build_object(
        'total_count', pg_catalog.count(*)::integer,
        'direct_count', pg_catalog.count(*) filter (where b.origin_kind = 'direct')::integer,
        'reservation_conversion_count', pg_catalog.count(*) filter (where b.origin_kind = 'reservation_conversion')::integer,
        'open_receivable_count', pg_catalog.count(*) filter (where b.receivable_status = 'open')::integer,
        'partially_received_count', pg_catalog.count(*) filter (where b.receivable_status = 'partially_received')::integer,
        'received_count', pg_catalog.count(*) filter (where b.receivable_status = 'received')::integer,
        'overdue_receivable_count', pg_catalog.count(*) filter (where b.overdue_installment_count > 0)::integer,
        'pending_charge_count', pg_catalog.count(*) filter (where b.charge_settlement_status in ('open', 'partially_settled'))::integer,
        'complete_cost_sale_count', pg_catalog.count(*) filter (where b.cost_completeness = 'complete')::integer,
        'incomplete_cost_sale_count', pg_catalog.count(*) filter (where b.cost_completeness in ('partial', 'unknown'))::integer,
        'gross_total_cents', coalesce(pg_catalog.sum(b.gross_amount_cents::numeric), 0::numeric)::text,
        'discount_total_cents', coalesce(pg_catalog.sum(b.discount_amount_cents::numeric), 0::numeric)::text,
        'charged_total_cents', coalesce(pg_catalog.sum(b.charged_amount_cents::numeric), 0::numeric)::text,
        'fee_total_cents', coalesce(pg_catalog.sum(b.fee_amount_cents::numeric), 0::numeric)::text,
        'seller_freight_total_cents', coalesce(pg_catalog.sum(b.seller_freight_amount_cents::numeric), 0::numeric)::text,
        'net_revenue_total_cents', coalesce(pg_catalog.sum(b.net_revenue_amount_cents::numeric), 0::numeric)::text,
        'known_profit_total_cents', coalesce(pg_catalog.sum(b.profit_cents::numeric) filter (where b.cost_completeness = 'complete'), 0::numeric)::text,
        'receivable_remaining_total_cents', coalesce(pg_catalog.sum(b.receivable_remaining_cents::numeric), 0::numeric)::text,
        'charge_remaining_total_cents', coalesce(pg_catalog.sum(b.charges_remaining_total_cents::numeric), 0::numeric)::text
      )
      from sales_filtered b
    ),
    'filtered_total_count', (select pg_catalog.count(*)::integer from sales_filtered),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + v_limit) < (select pg_catalog.count(*)::integer from sales_filtered),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', p.id,
            'company_id', p.company_id,
            'status', p.status,
            'origin_kind', p.origin_kind,
            'origin_reservation_id', p.origin_reservation_id,
            'version', p.version,
            'delivery_date', p.delivery_date,
            'competence_year', p.competence_year,
            'competence_month', p.competence_month,
            'customer_name', p.customer_name,
            'customer_contact', p.customer_contact,
            'sales_channel', p.sales_channel,
            'sales_channel_note', p.sales_channel_note,
            'currency_code', p.currency_code,
            'gross_amount_cents', p.gross_amount_cents,
            'discount_amount_cents', p.discount_amount_cents,
            'charged_amount_cents', p.charged_amount_cents,
            'fee_amount_cents', p.fee_amount_cents,
            'seller_freight_amount_cents', p.seller_freight_amount_cents,
            'total_charges_cents', p.total_charges_cents,
            'net_revenue_amount_cents', p.net_revenue_amount_cents,
            'cost_completeness', p.cost_completeness,
            'known_cost_item_count', p.known_cost_item_count,
            'unknown_cost_item_count', p.unknown_cost_item_count,
            'total_cost_cents', p.total_cost_cents,
            'profit_cents', p.profit_cents,
            'carried_reservation_deposit_cents', p.carried_reservation_deposit_cents,
            'direct_receipts_gross_cents', p.direct_receipts_gross_cents,
            'direct_receipts_net_cash_cents', p.direct_receipts_net_cash_cents,
            'total_receivable_settled_cents', p.total_receivable_settled_cents,
            'receivable_remaining_cents', p.receivable_remaining_cents,
            'receivable_status', p.receivable_status,
            'charges_withheld_total_cents', p.charges_withheld_total_cents,
            'charges_paid_separately_total_cents', p.charges_paid_separately_total_cents,
            'charges_remaining_total_cents', p.charges_remaining_total_cents,
            'charge_settlement_status', p.charge_settlement_status,
            'total_cash_collected_cents', p.total_cash_collected_cents,
            'net_cash_effect_cents', p.net_cash_effect_cents,
            'item_count', p.item_count,
            'item_skus', p.item_skus,
            'installment_count', p.installment_count,
            'overdue_installment_count', p.overdue_installment_count,
            'next_due_date', p.next_due_date,
            'notes', p.notes,
            'created_by', p.created_by,
            'recorded_at', p.recorded_at,
            'updated_at', p.updated_at
          )
          order by p.rn
        )
        from sales_paged p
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

revoke all on function public.query_company_sales(
  uuid, text, text, text, text, date, date, text, integer, integer
) from public, anon, authenticated;

grant execute on function public.query_company_sales(
  uuid, text, text, text, text, date, date, text, integer, integer
) to authenticated;

-- ---------------------------------------------------------------------------
-- 15. RPC 5 (leitura SECURITY INVOKER): public.get_sale_detail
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

  select
    pg_catalog.count(*)::integer as installment_count,
    pg_catalog.count(*) filter (
      where inst.received_amount_cents < inst.expected_amount_cents
        and inst.due_date < v_today
    )::integer as overdue_installment_count,
    pg_catalog.min(inst.due_date) filter (
      where inst.received_amount_cents < inst.expected_amount_cents
    ) as next_due_date
  into v_inst_agg
  from public.sale_installments inst
  where inst.company_id = p_company_id
    and inst.sale_id = p_sale_id;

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
        'id', inst.id,
        'sale_id', inst.sale_id,
        'sequence_number', inst.sequence_number,
        'label', inst.label,
        'due_date', inst.due_date,
        'expected_amount_cents', inst.expected_amount_cents,
        'received_amount_cents', inst.received_amount_cents,
        'remaining_amount_cents', (inst.expected_amount_cents - inst.received_amount_cents),
        'status', case
          when inst.received_amount_cents >= inst.expected_amount_cents then 'received'
          when inst.due_date < v_today then 'overdue'
          when inst.received_amount_cents > 0 then 'partially_received'
          else 'pending'
        end,
        'is_overdue', (inst.received_amount_cents < inst.expected_amount_cents and inst.due_date < v_today),
        'notes', inst.notes
      )
      order by inst.sequence_number asc
    ),
    '[]'::jsonb
  )
  into v_installments_json
  from public.sale_installments inst
  where inst.company_id = p_company_id
    and inst.sale_id = p_sale_id;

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
-- 16. RPC 6 (leitura SECURITY INVOKER): public.query_eligible_sale_reservations
-- ---------------------------------------------------------------------------
create or replace function public.query_eligible_sale_reservations(
  p_company_id uuid,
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
    raise exception 'active company membership required for eligible reservations query'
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

  with eligible as (
    select
      r.id as reservation_id,
      r.version,
      r.expires_on,
      r.customer_name,
      r.customer_contact,
      r.agreed_amount_cents,
      r.total_received_cents,
      r.total_refunded_cents,
      (r.total_received_cents - r.total_refunded_cents)::bigint as net_deposit_cents,
      items_agg.item_count,
      items_agg.item_skus,
      items_agg.search_blob,
      coalesce(pay_agg.payment_count, 0)::integer as payment_count,
      r.notes,
      r.recorded_at
    from public.reservations r
    join lateral (
      select
        pg_catalog.count(*)::integer as item_count,
        pg_catalog.jsonb_agg(i.sku order by i.sku asc) as item_skus,
        pg_catalog.string_agg(i.sku || ' ' || i.title, ' ') as search_blob
      from public.reservation_items ri
      join public.inventory_items i
        on i.company_id = ri.company_id and i.id = ri.item_id
      where ri.company_id = r.company_id
        and ri.reservation_id = r.id
        and ri.released_at is null
        and i.operational_status = 'reserved'
    ) items_agg on items_agg.item_count > 0
    left join lateral (
      select pg_catalog.count(*)::integer as payment_count
      from public.reservation_payments rp
      where rp.company_id = r.company_id
        and rp.reservation_id = r.id
    ) pay_agg on true
    where r.company_id = p_company_id
      and r.status = 'open'
      and v_today <= r.expires_on
  ),
  filtered as (
    select e.*
    from eligible e
    where (
      v_search is null
      or not exists (
        select 1
        from pg_catalog.unnest(v_patterns) as pat(p)
        where not (
          coalesce(e.customer_name, '') ilike pat.p escape '\'
          or coalesce(e.customer_contact, '') ilike pat.p escape '\'
          or coalesce(e.notes, '') ilike pat.p escape '\'
          or coalesce(e.search_blob, '') ilike pat.p escape '\'
        )
      )
    )
  ),
  paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.expires_on asc, f.recorded_at desc, f.reservation_id desc
      ) as rn
    from filtered f
  )
  select pg_catalog.jsonb_build_object(
    'business_date', v_today,
    'timezone', v_timezone,
    'total_count', (select pg_catalog.count(*)::integer from filtered),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + v_limit) < (select pg_catalog.count(*)::integer from filtered),
    'items', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'reservation_id', p.reservation_id,
            'version', p.version,
            'expires_on', p.expires_on,
            'customer_name', p.customer_name,
            'customer_contact', p.customer_contact,
            'agreed_amount_cents', p.agreed_amount_cents,
            'total_received_cents', p.total_received_cents::text,
            'total_refunded_cents', p.total_refunded_cents::text,
            'net_deposit_cents', p.net_deposit_cents,
            'item_count', p.item_count,
            'item_skus', p.item_skus,
            'payment_count', p.payment_count,
            'notes', p.notes,
            'recorded_at', p.recorded_at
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

revoke all on function public.query_eligible_sale_reservations(uuid, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.query_eligible_sale_reservations(uuid, text, integer, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 17. RPC 7 (leitura SECURITY INVOKER): public.get_eligible_sale_reservation_detail
-- ---------------------------------------------------------------------------
create or replace function public.get_eligible_sale_reservation_detail(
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
  v_detail jsonb;
  v_status text;
  v_is_expired_pending boolean;
  v_active_item_count integer;
  v_is_eligible boolean;
  v_reason text := null;
  v_carried_json jsonb;
begin
  -- Reutiliza integralmente get_reservation_detail (que já valida auth.uid, vínculo ativo, empresa e existência)
  v_detail := public.get_reservation_detail(p_company_id, p_reservation_id);

  v_status := v_detail -> 'reservation' ->> 'status';
  v_is_expired_pending := coalesce((v_detail -> 'reservation' ->> 'is_expired_pending')::boolean, false);

  select pg_catalog.count(*)::integer
  into v_active_item_count
  from public.reservation_items ri
  join public.inventory_items i
    on i.company_id = ri.company_id and i.id = ri.item_id
  where ri.company_id = p_company_id
    and ri.reservation_id = p_reservation_id
    and ri.released_at is null
    and i.operational_status = 'reserved';

  if v_status <> 'open' then
    v_is_eligible := false;
    v_reason := 'not_open';
  elsif v_is_expired_pending then
    v_is_eligible := false;
    v_reason := 'expired_pending';
  elsif v_active_item_count < 1 then
    v_is_eligible := false;
    v_reason := 'missing_items';
  else
    v_is_eligible := true;
    v_reason := null;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'reservation_payment_id', p.id,
        'reservation_id', p.reservation_id,
        'cash_entry_id', ce.id,
        'payment_kind', p.payment_kind,
        'effective_date', p.effective_date,
        'original_amount_cents', p.amount_cents,
        'refunded_amount_cents', coalesce(rf_agg.refunded_amount_cents, 0),
        'net_applied_cents', (p.amount_cents - coalesce(rf_agg.refunded_amount_cents, 0)),
        'payment_method', p.payment_method,
        'reconciliation_status', ce.reconciliation_status,
        'notes', p.notes,
        'recorded_at', p.recorded_at
      )
      order by p.effective_date asc, p.recorded_at asc, p.id asc
    ),
    '[]'::jsonb
  )
  into v_carried_json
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

  return pg_catalog.jsonb_build_object(
    'business_date', v_detail -> 'business_date',
    'timezone', v_detail -> 'timezone',
    'is_eligible_for_conversion', v_is_eligible,
    'ineligibility_reason', v_reason,
    'reservation', v_detail -> 'reservation',
    'items', v_detail -> 'items',
    'payments', v_detail -> 'payments',
    'refunds', v_detail -> 'refunds',
    'installments', v_detail -> 'installments',
    'carried_payments', v_carried_json
  );
end;
$$;

revoke all on function public.get_eligible_sale_reservation_detail(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.get_eligible_sale_reservation_detail(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 18. Evolução aditiva de public.query_company_reservations (coexistência NEG-01 + NEG-02)
--     Adiciona filtro/contagem/campos de reserva convertida preservando assinatura exata.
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
  if v_status is not null and v_status not in ('open', 'expired_pending', 'converted', 'cancelled', 'expired') then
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
      case
        when r.status = 'converted' then 0::bigint
        else ((r.total_received_cents - r.total_refunded_cents) - r.retained_amount_cents::numeric)::bigint
      end as unsettled_deposit_cents,
      case
        when coalesce(r.total_received_cents, 0) = 0 then 'none'
        when (r.total_received_cents - r.total_refunded_cents) = 0 then 'fully_refunded'
        when r.status = 'converted' then 'applied_to_sale'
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
      r.converted_sale_id,
      r.converted_at,
      r.converted_by,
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
      or (v_status in ('converted', 'cancelled', 'expired') and b.status = v_status)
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
        'converted_count', pg_catalog.count(*) filter (where b.status = 'converted')::integer,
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
            'converted_sale_id', p.converted_sale_id,
            'converted_at', p.converted_at,
            'converted_by', p.converted_by,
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
-- 19. Evolução aditiva de public.get_reservation_detail (leitura de convertida)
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
  v_unsettled_cents := case
    when v_res.status = 'converted' then 0::bigint
    else (v_net_cents::numeric - v_res.retained_amount_cents::numeric)::bigint
  end;
  v_handling_status := case
    when coalesce(v_res.total_received_cents, 0) = 0 then 'none'
    when (v_res.total_received_cents - v_res.total_refunded_cents) = 0 then 'fully_refunded'
    when v_res.status = 'converted' then 'applied_to_sale'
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
      'converted_sale_id', v_res.converted_sale_id,
      'converted_at', v_res.converted_at,
      'converted_by', v_res.converted_by,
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
-- 20. Evolução aditiva de public.query_company_financial_overview
--     Inclui origens de venda (sale_receipt, sale_fee_settlement, sale_freight_settlement)
--     nos totais exatos do caixa, filtro de origem e vínculos de cash_entries.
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
    'sale_freight_settlement'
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
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      coalesce(o.counterparty_name, r.customer_name, s.customer_name) as counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title,
      r.customer_name as reservation_customer_name,
      s.customer_name as sale_customer_name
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
          'sale_freight_settlement', coalesce(pg_catalog.sum(c.amount_cents) filter (where c.entry_origin = 'sale_freight_settlement' and c.entry_direction = 'outflow'), 0::numeric)::text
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
            'sale_customer_name', p.sale_customer_name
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
-- 21. Estende reconciliação e abandono idempotente para os 3 comandos NEG-02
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
    'record_sale_charge_settlement'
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
    'record_sale_charge_settlement'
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
