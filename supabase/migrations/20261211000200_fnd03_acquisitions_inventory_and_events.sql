-- FND-03 (1/2): Base relacional aditiva para aquisições, unidades físicas e histórico de eventos.
-- Preserva integralmente a migration da FND-02 (20261211000100_fnd02_companies_and_memberships.sql).
-- Não antecipa tabelas de preparação de migração (MIG-*), negociações financeiras nem regras em aberto
-- (D-04, D-05, D-07, D-14, D-22).

-- Schema interno dedicado fora da API pública PostgREST (api.schemas = ["public", "graphql_public"]).
create schema if not exists internal;

revoke all on schema internal from public, anon, authenticated;

alter default privileges in schema internal
  revoke all on tables from public, anon, authenticated;
alter default privileges in schema internal
  revoke all on functions from public, anon, authenticated;
alter default privileges in schema internal
  revoke all on sequences from public, anon, authenticated;

-- Impede alteração silenciosa de company_id ou recorded_at após a criação do registro.
create or replace function internal.prevent_immutable_identity_change()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.company_id is distinct from old.company_id then
    raise exception 'company_id is immutable after creation'
      using errcode = '42501';
  end if;

  if new.recorded_at is distinct from old.recorded_at then
    raise exception 'recorded_at is immutable after creation'
      using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function internal.prevent_immutable_identity_change() from public, anon, authenticated;

-- Garante comportamento append-only para registros históricos imutáveis.
create or replace function internal.prevent_append_only_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'append-only historical table % cannot be modified with %', tg_table_name, tg_op
    using errcode = '42501';
end;
$$;

revoke all on function internal.prevent_append_only_mutation() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. public.acquisitions — raiz analítica de lote (PC, kit, lote ou peça avulsa)
-- ---------------------------------------------------------------------------
create table public.acquisitions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  acquisition_type text not null check (acquisition_type in ('pc', 'kit', 'lot', 'single_item')),
  title text not null check (pg_catalog.char_length(pg_catalog.btrim(title)) between 1 and 160),
  status text not null default 'open' check (status in ('draft', 'open', 'closed', 'cancelled')),
  competence_date date not null,
  currency_code char(3) not null default 'BRL' check (currency_code = 'BRL'),
  contracted_amount_cents bigint check (contracted_amount_cents is null or contracted_amount_cents >= 0),
  notes text,
  source_system text not null default 'app' check (source_system in ('app', 'migration', 'system')),
  recorded_by_source text not null default 'user' check (recorded_by_source in ('user', 'system', 'migration')),
  created_by uuid,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint acquisitions_company_id_id_unique unique (company_id, id),
  constraint acquisitions_actor_fk
    foreign key (company_id, created_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint acquisitions_actor_consistency_check check (
    (recorded_by_source = 'user' and created_by is not null)
    or (recorded_by_source <> 'user')
  )
);

create index idx_acquisitions_company_competence_date
  on public.acquisitions (company_id, competence_date desc, id);

create index idx_acquisitions_company_status
  on public.acquisitions (company_id, status);

create trigger trg_acquisitions_prevent_immutable_change
  before update on public.acquisitions
  for each row
  execute function internal.prevent_immutable_identity_change();

create trigger trg_acquisitions_set_updated_at
  before update on public.acquisitions
  for each row
  execute function public.set_updated_at();

alter table public.acquisitions enable row level security;
alter table public.acquisitions force row level security;

revoke all on table public.acquisitions from public, anon, authenticated;
grant select on table public.acquisitions to authenticated;

create policy "acquisitions_select_authorized_member"
  on public.acquisitions
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = acquisitions.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. public.inventory_items — unidade física individual com SKU único por empresa
-- ---------------------------------------------------------------------------
create table public.inventory_items (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  origin_acquisition_id uuid,
  sku text not null check (
    pg_catalog.char_length(pg_catalog.btrim(sku)) between 1 and 64
    and sku = pg_catalog.btrim(sku)
  ),
  category text not null check (pg_catalog.char_length(pg_catalog.btrim(category)) between 1 and 80),
  title text not null check (pg_catalog.char_length(pg_catalog.btrim(title)) between 1 and 160),
  brand text,
  model text,
  serial_number text,
  condition text not null default 'used' check (
    condition in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  ),
  operational_status text not null default 'pending_inspection' check (
    operational_status in (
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
  entry_date date,
  currency_code char(3) not null default 'BRL' check (currency_code = 'BRL'),
  allocated_cost_cents bigint check (allocated_cost_cents is null or allocated_cost_cents >= 0),
  listed_price_cents bigint check (listed_price_cents is null or listed_price_cents >= 0),
  notes text,
  recorded_by_source text not null default 'user' check (recorded_by_source in ('user', 'system', 'migration')),
  created_by uuid,
  recorded_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  version integer not null default 1 check (version >= 1),
  constraint inventory_items_company_id_id_unique unique (company_id, id),
  constraint inventory_items_company_sku_unique unique (company_id, sku),
  constraint inventory_items_origin_acquisition_fk
    foreign key (company_id, origin_acquisition_id)
    references public.acquisitions (company_id, id)
    on delete restrict,
  constraint inventory_items_actor_fk
    foreign key (company_id, created_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint inventory_items_actor_consistency_check check (
    (recorded_by_source = 'user' and created_by is not null)
    or (recorded_by_source <> 'user')
  )
);

-- Unicidade de SKU por empresa também insensível a maiúsculas/minúsculas.
create unique index idx_inventory_items_company_sku_ci
  on public.inventory_items (company_id, pg_catalog.lower(sku));

create index idx_inventory_items_company_origin
  on public.inventory_items (company_id, origin_acquisition_id)
  where origin_acquisition_id is not null;

create index idx_inventory_items_company_status
  on public.inventory_items (company_id, operational_status);

create index idx_inventory_items_company_entry_date
  on public.inventory_items (company_id, entry_date desc)
  where entry_date is not null;

create trigger trg_inventory_items_prevent_immutable_change
  before update on public.inventory_items
  for each row
  execute function internal.prevent_immutable_identity_change();

create trigger trg_inventory_items_set_updated_at
  before update on public.inventory_items
  for each row
  execute function public.set_updated_at();

alter table public.inventory_items enable row level security;
alter table public.inventory_items force row level security;

revoke all on table public.inventory_items from public, anon, authenticated;
grant select on table public.inventory_items to authenticated;

create policy "inventory_items_select_authorized_member"
  on public.inventory_items
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = inventory_items.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. public.inventory_item_events — trilha imutável (append-only) de eventos físicos
-- ---------------------------------------------------------------------------
create table public.inventory_item_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  item_id uuid not null,
  acquisition_id uuid,
  event_type text not null check (
    event_type in (
      'acquired',
      'inspected',
      'status_changed',
      'maintenance_started',
      'maintenance_completed',
      'reserved',
      'reservation_cancelled',
      'sold',
      'traded_out',
      'traded_in',
      'returned',
      'discarded',
      'adjustment_note'
    )
  ),
  previous_status text check (
    previous_status is null
    or previous_status in (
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
  new_status text check (
    new_status is null
    or new_status in (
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
  business_date date not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  actor_user_id uuid,
  actor_source text not null default 'user' check (actor_source in ('user', 'system', 'migration')),
  command_execution_id uuid,
  summary text not null check (pg_catalog.char_length(pg_catalog.btrim(summary)) between 1 and 240),
  details jsonb not null default '{}'::jsonb check (pg_catalog.jsonb_typeof(details) = 'object'),
  constraint inventory_item_events_item_fk
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  constraint inventory_item_events_acquisition_fk
    foreign key (company_id, acquisition_id)
    references public.acquisitions (company_id, id)
    on delete restrict,
  constraint inventory_item_events_actor_fk
    foreign key (company_id, actor_user_id)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint inventory_item_events_actor_consistency_check check (
    (actor_source = 'user' and actor_user_id is not null)
    or (actor_source <> 'user')
  )
);

create index idx_inventory_item_events_company_item_timeline
  on public.inventory_item_events (company_id, item_id, business_date desc, recorded_at desc);

create index idx_inventory_item_events_company_acquisition
  on public.inventory_item_events (company_id, acquisition_id)
  where acquisition_id is not null;

create index idx_inventory_item_events_company_command
  on public.inventory_item_events (company_id, command_execution_id)
  where command_execution_id is not null;

create trigger trg_inventory_item_events_append_only
  before update or delete on public.inventory_item_events
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.inventory_item_events enable row level security;
alter table public.inventory_item_events force row level security;

revoke all on table public.inventory_item_events from public, anon, authenticated;
grant select on table public.inventory_item_events to authenticated;

create policy "inventory_item_events_select_authorized_member"
  on public.inventory_item_events
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = inventory_item_events.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );
