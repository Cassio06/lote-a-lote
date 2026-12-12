-- NEG-04 (estoque): ciclos de unidade, devolução para avaliação, custo por ciclo e descarte gerencial (D-14).
-- Migration estritamente aditiva sobre 20261211000100..20261211001800 (base aceita 4a059bd).
-- Preserva o registro original da unidade (SKU, série, origem de aquisição ou troca, allocated_cost_cents),
-- os eventos e a semântica anterior para o ciclo 1. Não altera vendas, caixa, recebíveis nem reembolsos
-- (migration 20261211002000, de outra frente) e não cria lançamentos de caixa.

-- ---------------------------------------------------------------------------
-- 1. Ciclo vigente da unidade e ciclo em eventos e custos diretos
--    Todo registro existente pertence ao ciclo 1 (padrão). Eventos e custos novos herdam o ciclo
--    vigente da unidade por gatilho interno, sem exigir mudança nos comandos de outras frentes.
-- ---------------------------------------------------------------------------
alter table public.inventory_items
  add column if not exists current_cycle_number integer not null default 1;

alter table public.inventory_items
  drop constraint if exists inventory_items_current_cycle_number_check;
alter table public.inventory_items
  add constraint inventory_items_current_cycle_number_check check (current_cycle_number >= 1);

alter table public.inventory_item_events
  add column if not exists cycle_number integer not null default 1;

alter table public.inventory_item_events
  drop constraint if exists inventory_item_events_cycle_number_check;
alter table public.inventory_item_events
  add constraint inventory_item_events_cycle_number_check check (cycle_number >= 1);

alter table public.item_cost_entries
  add column if not exists cycle_number integer not null default 1;

alter table public.item_cost_entries
  drop constraint if exists item_cost_entries_cycle_number_check;
alter table public.item_cost_entries
  add constraint item_cost_entries_cycle_number_check check (cycle_number >= 1);

create index if not exists idx_inventory_item_events_company_item_cycle
  on public.inventory_item_events (company_id, item_id, cycle_number, business_date desc, recorded_at desc);

create index if not exists idx_item_cost_entries_company_item_cycle
  on public.item_cost_entries (company_id, item_id, cycle_number);

-- ---------------------------------------------------------------------------
-- 2. public.inventory_item_cycles — base histórica dos ciclos 2 em diante (append-only)
--    O ciclo 1 é implícito: usa entry_date, allocated_cost_cents e os custos diretos da própria unidade.
--    Cada linha congela o custo total da venda de origem (sale_lines) como custo base do novo ciclo.
-- ---------------------------------------------------------------------------
create table public.inventory_item_cycles (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  item_id uuid not null,
  cycle_number integer not null check (cycle_number >= 2),
  entry_date date not null check (entry_date >= date '1970-01-01'),
  origin_sale_id uuid not null,
  base_cost_state text not null check (base_cost_state in ('known', 'unknown')),
  base_cost_cents bigint null
    check (base_cost_cents is null or (base_cost_cents >= 0 and base_cost_cents <= 9007199254740991)),
  base_allocated_cost_cents bigint null
    check (base_allocated_cost_cents is null or (base_allocated_cost_cents >= 0 and base_allocated_cost_cents <= 9007199254740991)),
  base_direct_cost_cents bigint not null default 0
    check (base_direct_cost_cents >= 0 and base_direct_cost_cents <= 9007199254740991),
  base_direct_cost_entry_count integer not null default 0 check (base_direct_cost_entry_count >= 0),
  base_cost_origin text not null
    check (base_cost_origin in ('acquisition_allocation', 'acquisition_plus_direct_costs', 'direct_costs_without_base', 'unknown')),
  previous_item_version integer not null check (previous_item_version >= 1),
  actor_user_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  constraint inventory_item_cycles_company_id_id_key unique (company_id, id),
  constraint inventory_item_cycles_item_cycle_key unique (company_id, item_id, cycle_number),
  -- Um único ciclo por devolução da mesma linha de venda.
  constraint inventory_item_cycles_origin_line_key unique (company_id, origin_sale_id, item_id),
  constraint inventory_item_cycles_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  constraint inventory_item_cycles_origin_sale_line_fkey
    foreign key (company_id, origin_sale_id, item_id)
    references public.sale_lines (company_id, sale_id, item_id)
    on delete restrict,
  constraint inventory_item_cycles_actor_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint inventory_item_cycles_base_consistency_check check (
    (base_cost_state = 'known' and base_cost_cents is not null)
    or (base_cost_state = 'unknown' and base_cost_cents is null)
  )
);

create index idx_inventory_item_cycles_company_item
  on public.inventory_item_cycles (company_id, item_id, cycle_number desc);

create trigger trg_inventory_item_cycles_append_only
  before update or delete on public.inventory_item_cycles
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.inventory_item_cycles enable row level security;
alter table public.inventory_item_cycles force row level security;

revoke all on table public.inventory_item_cycles from public, anon, authenticated;
grant select on table public.inventory_item_cycles to authenticated;

create policy inventory_item_cycles_select_active_member
  on public.inventory_item_cycles
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = inventory_item_cycles.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Gatilhos internos de ciclo
-- ---------------------------------------------------------------------------
-- 3.1 Eventos e custos diretos novos herdam o ciclo vigente da unidade. A devolução atualiza a unidade
--     antes de gravar o evento "returned", que portanto já nasce no ciclo novo.
create or replace function internal.assign_inventory_cycle_number()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_cycle integer;
begin
  select i.current_cycle_number
  into v_cycle
  from public.inventory_items i
  where i.company_id = new.company_id
    and i.id = new.item_id;

  new.cycle_number := coalesce(v_cycle, 1);
  return new;
end;
$$;

revoke all on function internal.assign_inventory_cycle_number() from public, anon, authenticated;

create trigger trg_inventory_item_events_assign_cycle
  before insert on public.inventory_item_events
  for each row
  execute function internal.assign_inventory_cycle_number();

create trigger trg_item_cost_entries_assign_cycle
  before insert on public.item_cost_entries
  for each row
  execute function internal.assign_inventory_cycle_number();

-- 3.2 O ciclo vigente só avança de uma unidade vendida para devolvida, com a base histórica já gravada.
create or replace function internal.protect_inventory_cycle_number()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.current_cycle_number <> 1 then
      raise exception 'a new inventory unit must start at cycle 1'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.current_cycle_number is distinct from old.current_cycle_number then
    if new.current_cycle_number <> old.current_cycle_number + 1
      or old.operational_status <> 'sold'
      or new.operational_status <> 'returned_for_inspection'
      or not exists (
        select 1
        from public.inventory_item_cycles c
        where c.company_id = new.company_id
          and c.item_id = new.id
          and c.cycle_number = new.current_cycle_number
      )
    then
      raise exception 'current_cycle_number of inventory_item % can only advance through a registered return', old.id
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function internal.protect_inventory_cycle_number() from public, anon, authenticated;

create trigger trg_inventory_items_protect_cycle_number
  before insert or update of current_cycle_number on public.inventory_items
  for each row
  execute function internal.protect_inventory_cycle_number();

-- 3.3 Limite numérico seguro do custo unitário passa a considerar somente o ciclo vigente.
create or replace function internal.validate_inventory_item_total_cost_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant numeric := 9007199254740991;
  v_direct_sum numeric;
begin
  if new.allocated_cost_cents is null or new.current_cycle_number > 1 then
    return new;
  end if;

  select coalesce(pg_catalog.sum(ce.amount_cents), 0)
  into v_direct_sum
  from public.item_cost_entries ce
  where ce.company_id = new.company_id
    and ce.item_id = new.id
    and ce.cycle_number = 1;

  if (new.allocated_cost_cents::numeric + v_direct_sum) > c_max_safe_cents then
    raise exception 'accumulated unit cost exceeds safe integer range'
      using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function internal.validate_inventory_item_total_cost_limit()
  from public, anon, authenticated;

create or replace function internal.validate_cost_entry_total_cost_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant numeric := 9007199254740991;
  v_base bigint;
  v_direct_sum numeric;
begin
  select i.allocated_cost_cents
  into v_base
  from public.inventory_items i
  where i.company_id = new.company_id
    and i.id = new.item_id
  for update;

  if new.cycle_number > 1 then
    select c.base_cost_cents
    into v_base
    from public.inventory_item_cycles c
    where c.company_id = new.company_id
      and c.item_id = new.item_id
      and c.cycle_number = new.cycle_number;
  end if;

  select coalesce(pg_catalog.sum(ce.amount_cents), 0)
  into v_direct_sum
  from public.item_cost_entries ce
  where ce.company_id = new.company_id
    and ce.item_id = new.item_id
    and ce.cycle_number = new.cycle_number;

  if (v_direct_sum + new.amount_cents::numeric) > c_max_safe_cents
    or (
      v_base is not null
      and (v_base::numeric + v_direct_sum + new.amount_cents::numeric) > c_max_safe_cents
    )
  then
    raise exception 'accumulated unit cost exceeds safe integer range'
      using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function internal.validate_cost_entry_total_cost_limit()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. public.inventory_item_disposals — fatos de descarte (append-only), perda gerencial sem caixa
-- ---------------------------------------------------------------------------
create table public.inventory_item_disposals (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  item_id uuid not null,
  cycle_number integer not null check (cycle_number >= 1),
  disposal_date date not null check (disposal_date >= date '1970-01-01'),
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  reason_code text not null
    check (reason_code in ('irreparable_defect', 'physical_damage', 'obsolete', 'lost_or_theft', 'other')),
  reason_note text null
    check (reason_note is null or pg_catalog.char_length(pg_catalog.btrim(reason_note)) between 1 and 240),
  previous_status text not null
    check (previous_status in ('pending_inspection', 'available', 'in_maintenance', 'returned_for_inspection')),
  previous_item_version integer not null check (previous_item_version >= 1),
  cost_state text not null check (cost_state in ('known', 'unknown')),
  base_cost_cents bigint null
    check (base_cost_cents is null or (base_cost_cents >= 0 and base_cost_cents <= 9007199254740991)),
  direct_cost_cents bigint not null default 0
    check (direct_cost_cents >= 0 and direct_cost_cents <= 9007199254740991),
  direct_cost_entry_count integer not null default 0 check (direct_cost_entry_count >= 0),
  management_loss_cents bigint null
    check (management_loss_cents is null or (management_loss_cents >= 0 and management_loss_cents <= 9007199254740991)),
  loss_state text not null check (loss_state in ('recognized', 'unavailable')),
  -- Descarte nunca move caixa: a perda é gerencial e o campo existe para tornar a garantia auditável.
  cash_movement_cents bigint not null default 0 check (cash_movement_cents = 0),
  event_id uuid not null,
  command_execution_id uuid not null,
  actor_user_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  constraint inventory_item_disposals_company_id_id_key unique (company_id, id),
  -- Cada ciclo é descartado no máximo uma vez.
  constraint inventory_item_disposals_item_cycle_key unique (company_id, item_id, cycle_number),
  constraint inventory_item_disposals_event_key unique (company_id, event_id),
  constraint inventory_item_disposals_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  constraint inventory_item_disposals_event_fkey
    foreign key (company_id, event_id)
    references public.inventory_item_events (company_id, id)
    on delete restrict,
  constraint inventory_item_disposals_command_fkey
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint inventory_item_disposals_actor_fkey
    foreign key (company_id, actor_user_id)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint inventory_item_disposals_loss_consistency_check check (
    (
      cost_state = 'known'
      and base_cost_cents is not null
      and loss_state = 'recognized'
      and management_loss_cents = base_cost_cents + direct_cost_cents
    )
    or (
      cost_state = 'unknown'
      and base_cost_cents is null
      and loss_state = 'unavailable'
      and management_loss_cents is null
    )
  ),
  constraint inventory_item_disposals_other_note_check check (
    reason_code <> 'other' or reason_note is not null
  ),
  constraint inventory_item_disposals_competence_check check (
    competence_year = extract(year from disposal_date)::integer
    and competence_month = extract(month from disposal_date)::integer
  )
);

create index idx_inventory_item_disposals_company_competence
  on public.inventory_item_disposals (company_id, competence_year desc, competence_month desc);

create trigger trg_inventory_item_disposals_append_only
  before update or delete on public.inventory_item_disposals
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.inventory_item_disposals enable row level security;
alter table public.inventory_item_disposals force row level security;

revoke all on table public.inventory_item_disposals from public, anon, authenticated;
grant select on table public.inventory_item_disposals to authenticated;

create policy inventory_item_disposals_select_active_member
  on public.inventory_item_disposals
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = inventory_item_disposals.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. internal.get_inventory_cycle_cost — custo do ciclo vigente
--    Ciclo 1: valores atuais (custo atribuído + custos diretos). Demais ciclos: custo base congelado
--    na devolução + somente custos diretos do ciclo corrente. Base desconhecida mantém o total desconhecido
--    (nulo, nunca zero). direct_cost_cents é 0 quando direct_cost_entry_count é 0.
-- ---------------------------------------------------------------------------
create or replace function internal.get_inventory_cycle_cost(
  p_company_id uuid,
  p_item_id uuid
)
returns table (
  cycle_number integer,
  cycle_entry_date date,
  base_cost_cents bigint,
  direct_cost_cents bigint,
  direct_cost_entry_count integer,
  total_cost_cents bigint
)
language sql
stable
set search_path = pg_catalog
as $$
  select
    i.current_cycle_number as cycle_number,
    case when i.current_cycle_number = 1 then i.entry_date else cy.entry_date end as cycle_entry_date,
    b.base_cost_cents,
    coalesce(dc.direct_sum, 0)::bigint as direct_cost_cents,
    coalesce(dc.entry_count, 0)::integer as direct_cost_entry_count,
    case
      when b.base_cost_cents is null then null::bigint
      else b.base_cost_cents + coalesce(dc.direct_sum, 0)::bigint
    end as total_cost_cents
  from public.inventory_items i
  left join public.inventory_item_cycles cy
    on cy.company_id = i.company_id
   and cy.item_id = i.id
   and cy.cycle_number = i.current_cycle_number
  cross join lateral (
    select case
      when i.current_cycle_number = 1 then i.allocated_cost_cents
      else cy.base_cost_cents
    end as base_cost_cents
  ) b
  left join lateral (
    select
      pg_catalog.sum(ce.amount_cents) as direct_sum,
      pg_catalog.count(*) as entry_count
    from public.item_cost_entries ce
    where ce.company_id = i.company_id
      and ce.item_id = i.id
      and ce.cycle_number = i.current_cycle_number
  ) dc on true
  where i.company_id = p_company_id
    and i.id = p_item_id;
$$;

revoke all on function internal.get_inventory_cycle_cost(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. internal.open_returned_inventory_cycle — entrada da devolução
--    Chamado na mesma transação do evento de ajuste da venda. Parte de uma unidade vendida, confere empresa,
--    unidade, venda de origem (chave composta de sale_lines), versão, data e estado, recupera o custo total
--    original diretamente de sale_lines, move a unidade para avaliação e abre o novo ciclo uma única vez.
--    Retorna o número do novo ciclo.
-- ---------------------------------------------------------------------------
create or replace function internal.open_returned_inventory_cycle(
  p_company_id uuid,
  p_item_id uuid,
  p_sale_id uuid,
  p_expected_item_version integer,
  p_return_date date,
  p_actor_user_id uuid
)
returns integer
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_today date;
  v_item record;
  v_line record;
  v_current_cycle record;
  v_new_cycle integer;
  v_new_version integer;
  v_base_cost bigint;
  v_base_state text;
begin
  if p_company_id is null or p_item_id is null or p_sale_id is null or p_actor_user_id is null then
    raise exception 'company_id, item_id, sale_id and actor_user_id are required'
      using errcode = '22023';
  end if;

  if p_expected_item_version is null or p_expected_item_version < 1 then
    raise exception 'expected_item_version must be a positive integer'
      using errcode = '22023';
  end if;

  if p_return_date is null then
    raise exception 'return_date is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = p_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to open a return cycle'
      using errcode = '42501';
  end if;

  select c.timezone
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_return_date < date '1970-01-01' or p_return_date > v_today then
    raise exception 'return_date cannot be before 1970-01-01 or in the future'
      using errcode = '22023';
  end if;

  -- Bloqueia a unidade antes de qualquer leitura decisória: devoluções concorrentes se serializam aqui.
  select
    i.id,
    i.sku,
    i.origin_acquisition_id,
    i.operational_status,
    i.version,
    i.current_cycle_number
  into v_item
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = p_item_id
  for update;

  if not found then
    raise exception 'inventory_item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
  end if;

  select
    sl.sale_id,
    sl.cost_state,
    sl.cost_origin,
    sl.allocated_cost_cents,
    sl.direct_cost_cents,
    sl.direct_cost_entry_count,
    sl.total_cost_cents,
    sl.delivery_date,
    sl.recorded_at
  into v_line
  from public.sale_lines sl
  where sl.company_id = p_company_id
    and sl.sale_id = p_sale_id
    and sl.item_id = p_item_id;

  if not found then
    raise exception 'sale line for item % not found in sale % of company %', p_item_id, p_sale_id, p_company_id
      using errcode = '23503';
  end if;

  if exists (
    select 1
    from public.inventory_item_cycles c
    where c.company_id = p_company_id
      and c.origin_sale_id = p_sale_id
      and c.item_id = p_item_id
  ) then
    raise exception 'inventory_cycle_already_opened: return of item % from sale % already opened a new cycle', p_item_id, p_sale_id
      using errcode = '23505';
  end if;

  if v_item.version <> p_expected_item_version then
    raise exception 'version_conflict: inventory_item % is at version % but version % was expected',
      p_item_id, v_item.version, p_expected_item_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_item.version::text;
  end if;

  if v_item.operational_status <> 'sold' then
    raise exception 'only a sold unit can be returned for inspection (current status %)', v_item.operational_status
      using errcode = '22023';
  end if;

  if p_return_date < v_line.delivery_date then
    raise exception 'return_date cannot precede the delivery date of the origin sale'
      using errcode = '22023';
  end if;

  -- A linha devolvida deve ser a venda do ciclo vigente, nunca uma saída de ciclo anterior.
  if v_item.current_cycle_number > 1 then
    select c.recorded_at, c.entry_date
    into v_current_cycle
    from public.inventory_item_cycles c
    where c.company_id = p_company_id
      and c.item_id = p_item_id
      and c.cycle_number = v_item.current_cycle_number;

    if not found or v_line.recorded_at <= v_current_cycle.recorded_at then
      raise exception 'sale % does not belong to the current sold cycle of item %', p_sale_id, p_item_id
        using errcode = '22023';
    end if;
  end if;

  if v_line.cost_state = 'known' then
    v_base_state := 'known';
    v_base_cost := v_line.total_cost_cents;
  else
    v_base_state := 'unknown';
    v_base_cost := null;
  end if;

  v_new_cycle := v_item.current_cycle_number + 1;

  insert into public.inventory_item_cycles (
    company_id,
    item_id,
    cycle_number,
    entry_date,
    origin_sale_id,
    base_cost_state,
    base_cost_cents,
    base_allocated_cost_cents,
    base_direct_cost_cents,
    base_direct_cost_entry_count,
    base_cost_origin,
    previous_item_version,
    actor_user_id
  )
  values (
    p_company_id,
    p_item_id,
    v_new_cycle,
    p_return_date,
    p_sale_id,
    v_base_state,
    v_base_cost,
    v_line.allocated_cost_cents,
    v_line.direct_cost_cents,
    v_line.direct_cost_entry_count,
    v_line.cost_origin,
    v_item.version,
    p_actor_user_id
  );

  update public.inventory_items
  set operational_status = 'returned_for_inspection',
      current_cycle_number = v_new_cycle,
      version = version + 1
  where company_id = p_company_id
    and id = p_item_id
  returning version into v_new_version;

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
    summary,
    details
  )
  values (
    p_company_id,
    p_item_id,
    v_item.origin_acquisition_id,
    'returned',
    'sold',
    'returned_for_inspection',
    p_return_date,
    p_actor_user_id,
    'user',
    pg_catalog.format('Devolução física recebida: unidade em avaliação (ciclo %s)', v_new_cycle),
    pg_catalog.jsonb_build_object(
      'kind', 'return_for_inspection',
      'cycle_number', v_new_cycle,
      'previous_cycle_number', v_item.current_cycle_number,
      'origin_sale_id', p_sale_id,
      'base_cost_state', v_base_state,
      'base_cost_cents', v_base_cost,
      'previous_version', v_item.version,
      'new_version', v_new_version
    )
  );

  return v_new_cycle;
end;
$$;

revoke all on function internal.open_returned_inventory_cycle(uuid, uuid, uuid, integer, date, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. public.query_company_inventory — leitura de estoque por ciclo (idade, custo e saída do ciclo vigente)
--    Preserva assinatura, filtros e RLS. allocated_cost_cents continua sendo o valor original da unidade;
--    direct_cost_cents e total_cost_cents passam a refletir somente o ciclo vigente. Novos campos:
--    current_cycle_number, cycle_entry_date, cycle_base_cost_cents e cycle_origin_sale_id.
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
      ce.cycle_number,
      pg_catalog.count(*)::integer as entry_count,
      pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
    group by ce.item_id, ce.cycle_number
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
      i.current_cycle_number,
      case when i.current_cycle_number = 1 then i.entry_date else cy.entry_date end as cycle_entry_date,
      case
        when i.current_cycle_number = 1 then i.allocated_cost_cents
        else cy.base_cost_cents
      end as cycle_base_cost_cents,
      cy.origin_sale_id as cycle_origin_sale_id,
      a.title as origin_title,
      a.acquisition_type as origin_type,
      a.competence_date as origin_competence_date,
      a.contracted_amount_cents as origin_contracted_amount_cents,
      coalesce(dc.entry_count, 0) as direct_cost_entry_count,
      dc.direct_cost_cents as direct_cost_cents,
      case
        when (case
          when i.current_cycle_number = 1 then i.allocated_cost_cents
          else cy.base_cost_cents
        end) is not null
          then (case
            when i.current_cycle_number = 1 then i.allocated_cost_cents
            else cy.base_cost_cents
          end) + coalesce(dc.direct_cost_cents, 0)
        else null
      end as total_cost_cents,
      (i.operational_status in (
        'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection'
      )) as is_physical,
      (i.operational_status = 'available') as is_available,
      (i.operational_status in ('sold', 'traded', 'discarded')) as is_exited,
      ex.exit_date,
      case
        when i.current_cycle_number > 1 then
          case when cy.base_cost_cents is not null then 'declared' else 'unknown' end
        when i.allocated_cost_cents is not null then 'declared'
        when a.contracted_amount_cents is not null then 'pending'
        else 'unknown'
      end as cost_state
    from public.inventory_items i
    left join public.acquisitions a
      on a.company_id = i.company_id
     and a.id = i.origin_acquisition_id
    left join public.inventory_item_cycles cy
      on cy.company_id = i.company_id
     and cy.item_id = i.id
     and cy.cycle_number = i.current_cycle_number
    left join direct_costs dc
      on dc.item_id = i.id
     and dc.cycle_number = i.current_cycle_number
    left join lateral (
      select pg_catalog.max(e.business_date) as exit_date
      from public.inventory_item_events e
      where e.company_id = i.company_id
        and e.item_id = i.id
        and e.cycle_number = i.current_cycle_number
        and e.new_status = i.operational_status
        and e.previous_status is distinct from e.new_status
    ) ex on i.operational_status in ('sold', 'traded', 'discarded')
    where i.company_id = p_company_id
  ),
  base as (
    select
      d.*,
      case
        when d.cycle_entry_date is null then 'no_entry_date'
        when d.cycle_entry_date > v_today then 'future_entry_date'
        when d.is_exited and d.exit_date is null then 'exit_not_recorded'
        when d.is_exited and d.exit_date < d.cycle_entry_date then 'invalid_exit_date'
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
          then (case when b.is_exited then b.exit_date else v_today end) - b.cycle_entry_date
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
          case when v_sort = 'entry_asc' then f.cycle_entry_date end asc nulls last,
          case when v_sort = 'entry_desc' then f.cycle_entry_date end desc nulls last,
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
        'cost_missing', pg_catalog.count(*) filter (where f.cycle_base_cost_cents is null),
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
        'cost_missing', pg_catalog.count(*) filter (where m.cycle_base_cost_cents is null),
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
            'current_cycle_number', p.current_cycle_number,
            'cycle_entry_date', p.cycle_entry_date,
            'cycle_base_cost_cents', p.cycle_base_cost_cents,
            'cycle_origin_sale_id', p.cycle_origin_sale_id,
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
-- 8. public.record_inventory_item_technical_event — custos diretos e disponibilidade por ciclo (EST-03)
--    Gastos técnicos pertencem ao ciclo vigente. No ciclo 2 em diante a unidade só fica disponível após
--    inspeção ou conclusão de manutenção com inspection_result approved. Semântica do ciclo 1 preservada.
-- ---------------------------------------------------------------------------
create or replace function public.record_inventory_item_technical_event(
  p_company_id uuid,
  p_idempotency_key text,
  p_item_id uuid,
  p_expected_version integer,
  p_record_kind text,
  p_business_date date,
  p_summary text,
  p_target_status text default null,
  p_new_condition text default null,
  p_related_event_id uuid default null,
  p_direct_cost_cents bigint default null,
  p_cost_description text default null,
  p_details jsonb default '{}'::jsonb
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
  v_record_kind text;
  v_summary text;
  v_cost_description text;
  v_details jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_item record;
  v_timezone text;
  v_today date;
  v_event_type text;
  v_new_status text;
  v_new_condition text;
  v_new_version integer;
  v_cost_origin text;
  v_cost_entry_id uuid;
  v_event_id uuid;
  v_recorded_at timestamptz;
  v_event_details jsonb;
  v_existing_direct_sum numeric;
  v_direct_cost_sum bigint;
  v_total_cost_cents bigint;
  v_tested_status text;
  v_inspection_result text;
  v_physical_opening text;
  v_defect_category text;
  v_defect_severity text;
  v_defect_description text;
  v_resolution_action text;
  v_test_result text;
  v_duration_num numeric;
  v_temp_num numeric;
  v_response jsonb;
  v_cycle_number integer;
  v_cycle_base bigint;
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
    raise exception 'active company membership required for technical event'
      using errcode = '42501';
  end if;

  if p_item_id is null then
    raise exception 'item_id is required'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer'
      using errcode = '22023';
  end if;

  v_record_kind := pg_catalog.btrim(coalesce(p_record_kind, ''));
  if v_record_kind is null or v_record_kind not in (
    'inspection',
    'defect_reported',
    'defect_update',
    'maintenance_start',
    'maintenance_complete'
  ) then
    raise exception 'invalid record_kind: %', coalesce(v_record_kind, '<null>')
      using errcode = '22023';
  end if;

  v_summary := pg_catalog.btrim(coalesce(p_summary, ''));
  if pg_catalog.char_length(v_summary) not between 1 and 240 then
    raise exception 'summary must have between 1 and 240 non-blank characters'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'business_date is required'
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
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_business_date < date '1970-01-01' or p_business_date > v_today then
    raise exception 'business_date cannot be before 1970-01-01 or in the future'
      using errcode = '22023';
  end if;

  if p_target_status is not null
    and p_target_status not in ('pending_inspection', 'available', 'in_maintenance')
  then
    raise exception 'target_status % is not allowed in EST-03 technical workflow', p_target_status
      using errcode = '22023';
  end if;

  if p_new_condition is not null
    and p_new_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  then
    raise exception 'invalid new_condition: %', p_new_condition
      using errcode = '22023';
  end if;

  if p_direct_cost_cents is not null then
    if p_direct_cost_cents < 0 or p_direct_cost_cents > c_max_safe_cents then
      raise exception 'direct_cost_cents must be between 0 and %', c_max_safe_cents
        using errcode = '22023';
    end if;
    if v_record_kind not in ('inspection', 'maintenance_start', 'maintenance_complete') then
      raise exception 'direct_cost_cents is only allowed for pre-sale testing or maintenance events'
        using errcode = '22023';
    end if;
  end if;

  v_cost_description := nullif(pg_catalog.btrim(coalesce(p_cost_description, '')), '');
  if v_cost_description is not null and pg_catalog.char_length(v_cost_description) > 240 then
    raise exception 'cost_description cannot exceed 240 characters'
      using errcode = '22023';
  end if;

  v_details := coalesce(p_details, '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_details) <> 'object' then
    raise exception 'details must be a JSON object'
      using errcode = '22023';
  end if;

  -- Valida metadados estruturados por tipo de registro
  v_physical_opening := nullif(pg_catalog.btrim(coalesce(v_details->>'physical_opening', '')), '');
  if v_physical_opening is not null and v_physical_opening not in ('yes', 'no', 'not_evaluated') then
    raise exception 'invalid physical_opening: %', v_physical_opening
      using errcode = '22023';
  end if;

  v_tested_status := nullif(pg_catalog.btrim(coalesce(v_details->>'tested_status', '')), '');
  if v_tested_status is not null and v_tested_status not in ('tested', 'not_tested', 'not_evaluated') then
    raise exception 'invalid tested_status: %', v_tested_status
      using errcode = '22023';
  end if;

  v_inspection_result := nullif(pg_catalog.btrim(coalesce(v_details->>'inspection_result', '')), '');
  if v_inspection_result is not null and v_inspection_result not in ('approved', 'rejected', 'inconclusive') then
    raise exception 'invalid inspection_result: %', v_inspection_result
      using errcode = '22023';
  end if;

  if v_details ? 'test' and v_details->'test' is not null and pg_catalog.jsonb_typeof(v_details->'test') <> 'null' then
    if pg_catalog.jsonb_typeof(v_details->'test') <> 'object' then
      raise exception 'details.test must be a JSON object'
        using errcode = '22023';
    end if;
    v_test_result := nullif(pg_catalog.btrim(coalesce(v_details->'test'->>'result', '')), '');
    if v_test_result is not null and v_test_result not in ('approved', 'rejected', 'inconclusive') then
      raise exception 'invalid details.test.result: %', v_test_result
        using errcode = '22023';
    end if;
    if (v_details->'test') ? 'duration_minutes'
      and pg_catalog.jsonb_typeof(v_details->'test'->'duration_minutes') <> 'null'
    then
      if pg_catalog.jsonb_typeof(v_details->'test'->'duration_minutes') <> 'number' then
        raise exception 'details.test.duration_minutes must be numeric'
          using errcode = '22023';
      end if;
      v_duration_num := (v_details->'test'->>'duration_minutes')::numeric;
      if v_duration_num < 0 or v_duration_num > 10080 then
        raise exception 'details.test.duration_minutes out of range (0..10080)'
          using errcode = '22023';
      end if;
    end if;
    if (v_details->'test') ? 'temperature_celsius'
      and pg_catalog.jsonb_typeof(v_details->'test'->'temperature_celsius') <> 'null'
    then
      if pg_catalog.jsonb_typeof(v_details->'test'->'temperature_celsius') <> 'number' then
        raise exception 'details.test.temperature_celsius must be numeric'
          using errcode = '22023';
      end if;
      v_temp_num := (v_details->'test'->>'temperature_celsius')::numeric;
      if v_temp_num < -50 or v_temp_num > 200 then
        raise exception 'details.test.temperature_celsius out of range (-50..200)'
          using errcode = '22023';
      end if;
    end if;
  end if;

  if v_record_kind = 'defect_reported' then
    if p_related_event_id is not null then
      raise exception 'defect_reported cannot set related_event_id'
        using errcode = '22023';
    end if;

    if not (v_details ? 'defect_category')
      or pg_catalog.jsonb_typeof(v_details->'defect_category') <> 'string'
    then
      raise exception 'defect_reported requires valid defect_category'
        using errcode = '22023';
    end if;
    v_defect_category := nullif(pg_catalog.btrim(v_details->>'defect_category'), '');
    if v_defect_category is null or v_defect_category not in ('aesthetic', 'functional', 'both') then
      raise exception 'defect_reported requires valid defect_category'
        using errcode = '22023';
    end if;

    if not (v_details ? 'defect_severity')
      or pg_catalog.jsonb_typeof(v_details->'defect_severity') <> 'string'
    then
      raise exception 'defect_reported requires valid defect_severity'
        using errcode = '22023';
    end if;
    v_defect_severity := nullif(pg_catalog.btrim(v_details->>'defect_severity'), '');
    if v_defect_severity is null or v_defect_severity not in ('low', 'medium', 'high', 'critical') then
      raise exception 'defect_reported requires valid defect_severity'
        using errcode = '22023';
    end if;

    if not (v_details ? 'defect_description')
      or pg_catalog.jsonb_typeof(v_details->'defect_description') <> 'string'
    then
      raise exception 'defect_reported requires non-empty defect_description'
        using errcode = '22023';
    end if;
    v_defect_description := nullif(pg_catalog.btrim(v_details->>'defect_description'), '');
    if v_defect_description is null then
      raise exception 'defect_reported requires non-empty defect_description'
        using errcode = '22023';
    end if;
  elsif v_record_kind = 'defect_update' then
    if p_related_event_id is null then
      raise exception 'defect_update requires related_event_id'
        using errcode = '22023';
    end if;

    if not (v_details ? 'resolution_action')
      or pg_catalog.jsonb_typeof(v_details->'resolution_action') <> 'string'
    then
      raise exception 'defect_update requires resolution_action resolved or reclassified'
        using errcode = '22023';
    end if;
    v_resolution_action := nullif(pg_catalog.btrim(v_details->>'resolution_action'), '');
    if v_resolution_action is null or v_resolution_action not in ('resolved', 'reclassified') then
      raise exception 'defect_update requires resolution_action resolved or reclassified'
        using errcode = '22023';
    end if;

    if v_resolution_action = 'reclassified' then
      if not (v_details ? 'defect_category')
        or pg_catalog.jsonb_typeof(v_details->'defect_category') <> 'string'
      then
        raise exception 'reclassified defect requires valid defect_category'
          using errcode = '22023';
      end if;
      v_defect_category := nullif(pg_catalog.btrim(v_details->>'defect_category'), '');
      if v_defect_category is null or v_defect_category not in ('aesthetic', 'functional', 'both') then
        raise exception 'reclassified defect requires valid defect_category'
          using errcode = '22023';
      end if;

      if not (v_details ? 'defect_severity')
        or pg_catalog.jsonb_typeof(v_details->'defect_severity') <> 'string'
      then
        raise exception 'reclassified defect requires valid defect_severity'
          using errcode = '22023';
      end if;
      v_defect_severity := nullif(pg_catalog.btrim(v_details->>'defect_severity'), '');
      if v_defect_severity is null or v_defect_severity not in ('low', 'medium', 'high', 'critical') then
        raise exception 'reclassified defect requires valid defect_severity'
          using errcode = '22023';
      end if;
    end if;
  elsif p_related_event_id is not null then
    raise exception 'related_event_id is only accepted for defect_update'
      using errcode = '22023';
  end if;

  if v_record_kind = 'maintenance_start' then
    if p_target_status is not null and p_target_status <> 'in_maintenance' then
      raise exception 'maintenance_start must transition to in_maintenance'
        using errcode = '22023';
    end if;
  elsif v_record_kind = 'maintenance_complete' then
    if p_target_status is null or p_target_status not in ('available', 'pending_inspection') then
      raise exception 'maintenance_complete requires explicit target_status available or pending_inspection'
        using errcode = '22023';
    end if;
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'expected_version', p_expected_version,
    'record_kind', v_record_kind,
    'business_date', p_business_date,
    'summary', v_summary,
    'target_status', p_target_status,
    'new_condition', p_new_condition,
    'related_event_id', p_related_event_id,
    'direct_cost_cents', p_direct_cost_cents,
    'cost_description', v_cost_description,
    'details', v_details
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_inventory_item_technical_event',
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
    i.id,
    i.sku,
    i.origin_acquisition_id,
    i.condition,
    i.operational_status,
    i.allocated_cost_cents,
    i.version,
    i.current_cycle_number
  into v_item
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = p_item_id
  for update;

  if not found then
    raise exception 'inventory_item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
  end if;

  if v_item.version <> p_expected_version then
    raise exception 'version_conflict: inventory_item % is at version % but version % was expected',
      p_item_id, v_item.version, p_expected_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_item.version::text;
  end if;

  if v_item.operational_status in ('sold', 'traded', 'discarded', 'reserved') then
    raise exception 'technical workflow is not permitted for unit in status %', v_item.operational_status
      using errcode = '22023';
  end if;

  if v_record_kind = 'maintenance_start' and v_item.operational_status = 'in_maintenance' then
    raise exception 'unit is already in_maintenance'
      using errcode = '22023';
  end if;

  if v_record_kind = 'defect_update' then
    if not exists (
      select 1
      from public.inventory_item_events e
      where e.company_id = p_company_id
        and e.item_id = p_item_id
        and e.id = p_related_event_id
        and e.details->>'kind' = 'defect_reported'
    ) then
      raise exception 'related defect event % not found for item % in company %',
        p_related_event_id, p_item_id, p_company_id
        using errcode = '23503';
    end if;
  end if;

  v_new_status := case
    when v_record_kind = 'maintenance_start' then 'in_maintenance'
    when p_target_status is not null then p_target_status
    else v_item.operational_status
  end;

  v_new_condition := coalesce(p_new_condition, v_item.condition);

  -- NEG-04: custos e disponibilidade passam a seguir o ciclo vigente da unidade.
  v_cycle_number := v_item.current_cycle_number;
  if v_cycle_number = 1 then
    v_cycle_base := v_item.allocated_cost_cents;
  else
    select cy.base_cost_cents
    into v_cycle_base
    from public.inventory_item_cycles cy
    where cy.company_id = p_company_id
      and cy.item_id = p_item_id
      and cy.cycle_number = v_cycle_number;

    -- Unidade devolvida só volta a ficar disponível após avaliação explícita aprovada.
    if v_new_status = 'available'
      and v_item.operational_status <> 'available'
      and (
        v_record_kind not in ('inspection', 'maintenance_complete')
        or v_inspection_result is distinct from 'approved'
      )
    then
      raise exception 'returned unit requires an explicit approved evaluation before becoming available'
        using errcode = '22023';
    end if;
  end if;

  v_event_type := case v_record_kind
    when 'inspection' then 'inspected'
    when 'defect_reported' then 'inspected'
    when 'defect_update' then 'adjustment_note'
    when 'maintenance_start' then 'maintenance_started'
    when 'maintenance_complete' then 'maintenance_completed'
  end;

  v_cost_origin := case
    when p_direct_cost_cents is null then null
    when v_record_kind = 'inspection' then 'pre_sale_testing'
    else 'pre_sale_maintenance'
  end;

  if p_direct_cost_cents is not null then
    select coalesce(pg_catalog.sum(ce.amount_cents), 0)
    into v_existing_direct_sum
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
      and ce.item_id = p_item_id
      and ce.cycle_number = v_cycle_number;

    if (v_existing_direct_sum + p_direct_cost_cents::numeric) > c_max_safe_cents::numeric
      or (
        v_cycle_base is not null
        and (
          v_cycle_base::numeric
          + v_existing_direct_sum
          + p_direct_cost_cents::numeric
        ) > c_max_safe_cents::numeric
      )
    then
      raise exception 'accumulated unit cost exceeds safe integer range'
        using errcode = '22023';
    end if;

    v_cost_entry_id := pg_catalog.gen_random_uuid();
  else
    v_cost_entry_id := null;
  end if;

  -- Atualiza somente situação, condição e versão; allocated_cost_cents permanece intacto.
  update public.inventory_items
  set operational_status = v_new_status,
      condition = v_new_condition,
      version = version + 1
  where company_id = p_company_id
    and id = p_item_id
  returning version into v_new_version;

  v_event_details := v_details || pg_catalog.jsonb_build_object(
    'kind', v_record_kind,
    'previous_condition', v_item.condition,
    'new_condition', v_new_condition,
    'previous_version', v_item.version,
    'new_version', v_new_version,
    'related_event_id', p_related_event_id,
    'direct_cost_cents', p_direct_cost_cents,
    'cost_origin', v_cost_origin,
    'cost_entry_id', v_cost_entry_id,
    'cycle_number', v_cycle_number
  );

  if v_record_kind = 'defect_reported' then
    v_event_details := v_event_details || pg_catalog.jsonb_build_object(
      'defect_category', v_defect_category,
      'defect_severity', v_defect_severity,
      'defect_description', v_defect_description
    );
  elsif v_record_kind = 'defect_update' then
    v_event_details := v_event_details || pg_catalog.jsonb_build_object(
      'resolution_action', v_resolution_action
    );
    if v_resolution_action = 'reclassified' then
      v_event_details := v_event_details || pg_catalog.jsonb_build_object(
        'defect_category', v_defect_category,
        'defect_severity', v_defect_severity
      );
    end if;
  end if;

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
    p_item_id,
    v_item.origin_acquisition_id,
    v_event_type,
    v_item.operational_status,
    v_new_status,
    p_business_date,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    v_summary,
    v_event_details
  )
  returning id, recorded_at into v_event_id, v_recorded_at;

  if p_direct_cost_cents is not null then
    insert into public.item_cost_entries (
      id,
      company_id,
      item_id,
      source_event_id,
      cost_origin,
      currency_code,
      amount_cents,
      business_date,
      description,
      actor_user_id,
      actor_source,
      command_execution_id
    )
    values (
      v_cost_entry_id,
      p_company_id,
      p_item_id,
      v_event_id,
      v_cost_origin,
      'BRL',
      p_direct_cost_cents,
      p_business_date,
      coalesce(v_cost_description, v_summary),
      v_actor_user_id,
      'user',
      v_begin.execution_id
    );
  end if;

  select pg_catalog.sum(ce.amount_cents)::bigint
  into v_direct_cost_sum
  from public.item_cost_entries ce
  where ce.company_id = p_company_id
    and ce.item_id = p_item_id
    and ce.cycle_number = v_cycle_number;

  if v_cycle_base is not null then
    v_total_cost_cents := v_cycle_base + coalesce(v_direct_cost_sum, 0);
  else
    v_total_cost_cents := null;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'company_id', p_company_id,
    'sku', v_item.sku,
    'record_kind', v_record_kind,
    'event_type', v_event_type,
    'event_id', v_event_id,
    'cost_entry_id', v_cost_entry_id,
    'direct_cost_cents', p_direct_cost_cents,
    'allocated_cost_cents', v_item.allocated_cost_cents,
    'cycle_number', v_cycle_number,
    'cycle_base_cost_cents', v_cycle_base,
    'direct_cost_total_cents', v_direct_cost_sum,
    'total_cost_cents', v_total_cost_cents,
    'previous_status', v_item.operational_status,
    'new_status', v_new_status,
    'previous_condition', v_item.condition,
    'new_condition', v_new_condition,
    'previous_version', v_item.version,
    'version', v_new_version,
    'actor_user_id', v_actor_user_id,
    'business_date', p_business_date,
    'recorded_at', v_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_inventory_item_technical_event',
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

revoke all on function public.record_inventory_item_technical_event(
  uuid, text, uuid, integer, text, date, text, text, text, uuid, bigint, text, jsonb
) from public, anon, authenticated;

grant execute on function public.record_inventory_item_technical_event(
  uuid, text, uuid, integer, text, date, text, text, text, uuid, bigint, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. public.record_inventory_disposal — descarte com motivo, data e perda gerencial do ciclo (D-14)
--    Comando transacional e idempotente (tipo de idempotência: record_inventory_disposal). Reconhece o custo
--    remanescente do ciclo como perda gerencial no mês do descarte, sem nenhum lançamento de caixa.
--    Custo base desconhecido registra a baixa física e deixa a perda indisponível (nunca zero).
--    A inclusão de record_inventory_disposal nas funções de reconciliação e abandono fica na migration
--    20261211002000 (Antigravity).
-- ---------------------------------------------------------------------------
create or replace function public.record_inventory_disposal(
  p_company_id uuid,
  p_idempotency_key text,
  p_item_id uuid,
  p_expected_version integer,
  p_disposal_date date,
  p_reason_code text,
  p_reason_note text default null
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
  v_reason_code text;
  v_reason_note text;
  v_reason_label text;
  v_timezone text;
  v_today date;
  v_request_payload jsonb;
  v_begin record;
  v_item record;
  v_cost record;
  v_cost_state text;
  v_loss_cents bigint;
  v_loss_state text;
  v_new_version integer;
  v_event_id uuid;
  v_disposal_id uuid;
  v_recorded_at timestamptz;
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
    raise exception 'active company membership required for inventory disposal'
      using errcode = '42501';
  end if;

  if p_item_id is null then
    raise exception 'item_id is required'
      using errcode = '22023';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer'
      using errcode = '22023';
  end if;

  v_reason_code := pg_catalog.btrim(coalesce(p_reason_code, ''));
  v_reason_label := case v_reason_code
    when 'irreparable_defect' then 'defeito sem reparo'
    when 'physical_damage' then 'dano físico'
    when 'obsolete' then 'obsolescência'
    when 'lost_or_theft' then 'perda ou furto'
    when 'other' then 'outro motivo'
    else null
  end;
  if v_reason_label is null then
    raise exception 'invalid reason_code: %', v_reason_code
      using errcode = '22023';
  end if;

  v_reason_note := nullif(pg_catalog.btrim(coalesce(p_reason_note, '')), '');
  if v_reason_note is not null and pg_catalog.char_length(v_reason_note) > 240 then
    raise exception 'reason_note cannot exceed 240 characters'
      using errcode = '22023';
  end if;
  if v_reason_code = 'other' and v_reason_note is null then
    raise exception 'reason_note is required when reason_code is other'
      using errcode = '22023';
  end if;

  if p_disposal_date is null then
    raise exception 'disposal_date is required'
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
    v_today := (pg_catalog.now() at time zone 'America/Sao_Paulo')::date;
  end;

  if p_disposal_date < date '1970-01-01' or p_disposal_date > v_today then
    raise exception 'disposal_date cannot be before 1970-01-01 or in the future'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'expected_version', p_expected_version,
    'disposal_date', p_disposal_date,
    'reason_code', v_reason_code,
    'reason_note', v_reason_note
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_inventory_disposal',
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
    i.id,
    i.sku,
    i.origin_acquisition_id,
    i.operational_status,
    i.version,
    i.current_cycle_number
  into v_item
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = p_item_id
  for update;

  if not found then
    raise exception 'inventory_item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
  end if;

  if v_item.version <> p_expected_version then
    raise exception 'version_conflict: inventory_item % is at version % but version % was expected',
      p_item_id, v_item.version, p_expected_version
      using errcode = 'P0411',
            detail = 'current_version=' || v_item.version::text;
  end if;

  if v_item.operational_status not in (
    'pending_inspection', 'available', 'in_maintenance', 'returned_for_inspection'
  ) then
    raise exception 'disposal is not permitted for unit in status %', v_item.operational_status
      using errcode = '22023';
  end if;

  select cc.*
  into v_cost
  from internal.get_inventory_cycle_cost(p_company_id, p_item_id) cc;

  if v_cost.cycle_entry_date is not null and p_disposal_date < v_cost.cycle_entry_date then
    raise exception 'disposal_date cannot precede the entry date of the current cycle'
      using errcode = '22023';
  end if;

  if v_cost.total_cost_cents is not null then
    v_cost_state := 'known';
    v_loss_cents := v_cost.total_cost_cents;
    v_loss_state := 'recognized';
  else
    v_cost_state := 'unknown';
    v_loss_cents := null;
    v_loss_state := 'unavailable';
  end if;

  update public.inventory_items
  set operational_status = 'discarded',
      version = version + 1
  where company_id = p_company_id
    and id = p_item_id
  returning version into v_new_version;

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
    p_item_id,
    v_item.origin_acquisition_id,
    'discarded',
    v_item.operational_status,
    'discarded',
    p_disposal_date,
    v_actor_user_id,
    'user',
    v_begin.execution_id,
    pg_catalog.format('Descarte registrado: %s (ciclo %s)', v_reason_label, v_item.current_cycle_number),
    pg_catalog.jsonb_build_object(
      'kind', 'disposal',
      'cycle_number', v_item.current_cycle_number,
      'reason_code', v_reason_code,
      'reason_note', v_reason_note,
      'cost_state', v_cost_state,
      'base_cost_cents', v_cost.base_cost_cents,
      'direct_cost_cents', v_cost.direct_cost_cents,
      'management_loss_cents', v_loss_cents,
      'loss_state', v_loss_state,
      'cash_movement_cents', 0,
      'previous_version', v_item.version,
      'new_version', v_new_version
    )
  )
  returning id, recorded_at into v_event_id, v_recorded_at;

  insert into public.inventory_item_disposals (
    company_id,
    item_id,
    cycle_number,
    disposal_date,
    competence_year,
    competence_month,
    reason_code,
    reason_note,
    previous_status,
    previous_item_version,
    cost_state,
    base_cost_cents,
    direct_cost_cents,
    direct_cost_entry_count,
    management_loss_cents,
    loss_state,
    cash_movement_cents,
    event_id,
    command_execution_id,
    actor_user_id
  )
  values (
    p_company_id,
    p_item_id,
    v_item.current_cycle_number,
    p_disposal_date,
    extract(year from p_disposal_date)::integer,
    extract(month from p_disposal_date)::integer,
    v_reason_code,
    v_reason_note,
    v_item.operational_status,
    v_item.version,
    v_cost_state,
    v_cost.base_cost_cents,
    v_cost.direct_cost_cents,
    v_cost.direct_cost_entry_count,
    v_loss_cents,
    v_loss_state,
    0,
    v_event_id,
    v_begin.execution_id,
    v_actor_user_id
  )
  returning id into v_disposal_id;

  v_response := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'company_id', p_company_id,
    'sku', v_item.sku,
    'cycle_number', v_item.current_cycle_number,
    'event_id', v_event_id,
    'disposal_id', v_disposal_id,
    'disposal_date', p_disposal_date,
    'competence_year', extract(year from p_disposal_date)::integer,
    'competence_month', extract(month from p_disposal_date)::integer,
    'reason_code', v_reason_code,
    'reason_note', v_reason_note,
    'previous_status', v_item.operational_status,
    'new_status', 'discarded',
    'previous_version', v_item.version,
    'version', v_new_version,
    'cost_state', v_cost_state,
    'base_cost_cents', v_cost.base_cost_cents,
    'direct_cost_cents', v_cost.direct_cost_cents,
    'direct_cost_entry_count', v_cost.direct_cost_entry_count,
    'management_loss_cents', v_loss_cents,
    'loss_state', v_loss_state,
    'cash_movement_cents', 0,
    'actor_user_id', v_actor_user_id,
    'recorded_at', v_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_inventory_disposal',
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

revoke all on function public.record_inventory_disposal(uuid, text, uuid, integer, date, text, text)
  from public, anon, authenticated;

grant execute on function public.record_inventory_disposal(uuid, text, uuid, integer, date, text, text)
  to authenticated;
