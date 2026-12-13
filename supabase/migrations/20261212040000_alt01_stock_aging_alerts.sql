-- ALT-01: Alertas internos de estoque parado e capital parado (RF-09, CA-13, CA-14, D-08).
--
-- Migration estritamente aditiva sobre 20261212030000. Não altera tabelas, colunas, constraints,
-- comandos ou leitores existentes. Reaproveita os contratos EST-02 (idade e custo) e NEG-04 (ciclos).
--
-- Decisões de backend:
-- - Estado canônico: toda avaliação lê o estoque inteiro da empresa no banco (status, ciclo vigente,
--   data de entrada do ciclo, custo do ciclo e preço anunciado). Nenhuma RPC recebe lista de unidades,
--   portanto a ausência de uma unidade em um recorte de tela nunca comprova saída.
-- - Fuso: o dia de negócio vem de public.companies.timezone, com fallback America/Sao_Paulo (mesma
--   convenção das migrations BI-01 e MIG-03) e nunca do relógio do cliente.
-- - Deduplicação durável: UNIQUE (company_id, item_id, cycle_number, band) em public.stock_alerts.
--   Avisos lidos, adiados ou resolvidos permanecem na tabela; resolvidos são imutáveis.
-- - Atomicidade: a avaliação toma um advisory lock transacional por empresa e insere com
--   ON CONFLICT DO NOTHING; avaliações concorrentes se serializam e nunca duplicam a mesma faixa/ciclo.
-- - D-08: a suspensão de reservadas e em manutenção é DERIVADA em leitura (status atual da unidade e
--   política da categoria) e nunca persistida como resolução. Ao voltar a disponível, o aviso reaparece
--   na fila sem nova linha. A política da categoria pode habilitar cada estado.
-- - Saída (venda, saída em troca e descarte) resolve avisos ativos no mesmo commit da mudança de status
--   da unidade, por gatilho interno; a avaliação repete a regra como rede de segurança.
-- - Sem push, sem rotina em segundo plano: a verificação ocorre ao abrir o app e sob demanda.

-- =============================================================================
-- 1. Auxiliares internos
-- =============================================================================

create or replace function internal.stock_aging_category_key(p_category text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.lower(pg_catalog.btrim(coalesce(p_category, '')));
$$;

revoke all on function internal.stock_aging_category_key(text) from public, anon, authenticated;

-- Fuso válido da empresa (fallback America/Sao_Paulo) e dia de negócio correspondente.
create or replace function internal.stock_aging_company_timezone(p_company_id uuid)
returns text
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_timezone text;
begin
  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(nullif(pg_catalog.btrim(v_timezone), ''), 'America/Sao_Paulo');
  begin
    perform (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
  end;
  return v_timezone;
end;
$$;

revoke all on function internal.stock_aging_company_timezone(uuid) from public, anon, authenticated;

create or replace function internal.stock_aging_band_rank(p_band text)
returns integer
language sql
immutable
set search_path = pg_catalog
as $$
  select case p_band
    when 'healthy' then 0
    when 'attention' then 1
    when 'stalled' then 2
    when 'critical' then 3
    else null
  end;
$$;

revoke all on function internal.stock_aging_band_rank(text) from public, anon, authenticated;

-- =============================================================================
-- 2. Políticas por categoria
-- =============================================================================

create table public.stock_aging_category_policies (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  category_key text not null check (pg_catalog.char_length(category_key) between 1 and 80),
  category text not null check (pg_catalog.char_length(pg_catalog.btrim(category)) between 1 and 80),
  attention_min_days integer not null,
  stalled_min_days integer not null,
  critical_min_days integer not null,
  alert_on_reserved boolean not null default false,
  alert_on_in_maintenance boolean not null default false,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  updated_by uuid not null,
  constraint stock_aging_category_policies_company_id_id_key unique (company_id, id),
  constraint stock_aging_category_policies_company_category_key unique (company_id, category_key),
  constraint stock_aging_category_policies_key_consistency_check check (
    category_key = pg_catalog.lower(pg_catalog.btrim(category))
  ),
  constraint stock_aging_category_policies_thresholds_check check (
    attention_min_days >= 1
    and attention_min_days < stalled_min_days
    and stalled_min_days < critical_min_days
    and critical_min_days <= 36500
  ),
  constraint stock_aging_category_policies_actor_fkey
    foreign key (company_id, updated_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict
);

alter table public.stock_aging_category_policies enable row level security;
alter table public.stock_aging_category_policies force row level security;

revoke all on table public.stock_aging_category_policies from public, anon, authenticated;
grant select on table public.stock_aging_category_policies to authenticated;

create policy stock_aging_category_policies_select_active_member
  on public.stock_aging_category_policies
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = stock_aging_category_policies.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- =============================================================================
-- 3. Avisos de estoque parado (deduplicação durável e histórico)
-- =============================================================================

create table public.stock_alerts (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  item_id uuid not null,
  cycle_number integer not null check (cycle_number >= 1),
  band text not null check (band in ('attention', 'stalled', 'critical')),
  deduplication_key text not null,
  item_sku text not null,
  item_title text not null,
  item_category text not null,
  status text not null default 'unread' check (status in ('unread', 'read', 'snoozed', 'resolved')),
  triggered_at timestamptz not null default pg_catalog.now(),
  triggered_business_date date not null,
  triggered_age_days integer not null check (triggered_age_days >= 0 and triggered_age_days <= 36500),
  skipped_lower_bands text[] not null default array[]::text[],
  policy_snapshot jsonb not null,
  read_at timestamptz null,
  snoozed_at timestamptz null,
  snoozed_until_business_date date null,
  snooze_count integer not null default 0 check (snooze_count >= 0),
  resolved_at timestamptz null,
  resolved_business_date date null,
  resolution_reason text null check (
    resolution_reason is null
    or resolution_reason in (
      'sold',
      'traded_out',
      'discarded',
      'manual',
      'superseded_by_higher_band',
      'superseded_by_new_cycle',
      'superseded_by_policy_change',
      'reclassified_healthy'
    )
  ),
  resolution_note text null check (resolution_note is null or pg_catalog.char_length(resolution_note) <= 240),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint stock_alerts_company_id_id_key unique (company_id, id),
  -- Deduplicação durável por empresa, unidade, ciclo e faixa.
  constraint stock_alerts_dedup_unique unique (company_id, item_id, cycle_number, band),
  constraint stock_alerts_item_fkey
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  constraint stock_alerts_deduplication_key_check check (
    deduplication_key = company_id::text || ':' || item_id::text || ':c' || cycle_number::text || ':' || band
  ),
  constraint stock_alerts_resolution_consistency_check check (
    (
      status = 'resolved'
      and resolved_at is not null
      and resolved_business_date is not null
      and resolution_reason is not null
    )
    or (
      status <> 'resolved'
      and resolved_at is null
      and resolved_business_date is null
      and resolution_reason is null
      and resolution_note is null
    )
  ),
  constraint stock_alerts_snooze_consistency_check check (
    (status = 'snoozed' and snoozed_until_business_date is not null and snoozed_at is not null)
    or status <> 'snoozed'
  ),
  constraint stock_alerts_read_consistency_check check (
    status <> 'read' or read_at is not null
  )
);

create index idx_stock_alerts_company_open
  on public.stock_alerts (company_id, band, triggered_at desc, id)
  where status <> 'resolved';

create index idx_stock_alerts_company_item
  on public.stock_alerts (company_id, item_id, cycle_number, band);

create index idx_stock_alerts_company_triggered
  on public.stock_alerts (company_id, triggered_at desc, id);

-- Histórico imutável: nada é apagado, identidade e disparo não mudam, resolvido não se altera
-- e as transições seguem o fluxo unread/read/snoozed -> resolved.
create or replace function internal.protect_stock_alert_history()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'stock alerts are historical records and cannot be deleted'
      using errcode = '42501';
  end if;

  if old.status = 'resolved' then
    raise exception 'resolved stock alert is immutable'
      using errcode = '42501';
  end if;

  if new.id <> old.id
    or new.company_id <> old.company_id
    or new.item_id <> old.item_id
    or new.cycle_number <> old.cycle_number
    or new.band <> old.band
    or new.deduplication_key <> old.deduplication_key
    or new.triggered_at <> old.triggered_at
    or new.triggered_business_date <> old.triggered_business_date
    or new.triggered_age_days <> old.triggered_age_days
    or new.skipped_lower_bands is distinct from old.skipped_lower_bands
    or new.policy_snapshot is distinct from old.policy_snapshot
    or new.item_sku <> old.item_sku
    or new.item_title <> old.item_title
    or new.item_category <> old.item_category
  then
    raise exception 'stock alert identity and trigger facts are immutable'
      using errcode = '42501';
  end if;

  if new.snooze_count < old.snooze_count then
    raise exception 'stock alert snooze history cannot decrease'
      using errcode = '42501';
  end if;

  if old.read_at is not null and new.read_at is distinct from old.read_at then
    raise exception 'stock alert read history cannot be rewritten'
      using errcode = '42501';
  end if;

  if new.status = 'unread' and old.status not in ('snoozed', 'unread') then
    raise exception 'stock alert can return to unread only from snooze'
      using errcode = '42501';
  end if;

  new.version := old.version + 1;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function internal.protect_stock_alert_history() from public, anon, authenticated;

create trigger trg_stock_alerts_protect_history
  before update or delete on public.stock_alerts
  for each row
  execute function internal.protect_stock_alert_history();

alter table public.stock_alerts enable row level security;
alter table public.stock_alerts force row level security;

revoke all on table public.stock_alerts from public, anon, authenticated;
grant select on table public.stock_alerts to authenticated;

create policy stock_alerts_select_active_member
  on public.stock_alerts
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = stock_alerts.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- Trilha append-only de transições dos avisos.
create table public.stock_alert_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  alert_id uuid not null,
  item_id uuid not null,
  cycle_number integer not null check (cycle_number >= 1),
  band text not null check (band in ('attention', 'stalled', 'critical')),
  event_type text not null check (event_type in ('created', 'read', 'snoozed', 'reopened', 'resolved')),
  business_date date not null,
  occurred_at timestamptz not null default pg_catalog.now(),
  actor_user_id uuid null,
  actor_source text not null check (actor_source in ('user', 'system')),
  details jsonb not null default '{}'::jsonb,
  constraint stock_alert_events_alert_fkey
    foreign key (company_id, alert_id)
    references public.stock_alerts (company_id, id)
    on delete restrict
);

create index idx_stock_alert_events_company_alert
  on public.stock_alert_events (company_id, alert_id, occurred_at, id);

create trigger trg_stock_alert_events_append_only
  before update or delete on public.stock_alert_events
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.stock_alert_events enable row level security;
alter table public.stock_alert_events force row level security;

revoke all on table public.stock_alert_events from public, anon, authenticated;
grant select on table public.stock_alert_events to authenticated;

create policy stock_alert_events_select_active_member
  on public.stock_alert_events
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = stock_alert_events.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- Última verificação por empresa (abertura do app, atualização manual ou mudança de política).
create table public.stock_alert_evaluations (
  company_id uuid primary key references public.companies(id) on delete restrict,
  last_evaluated_at timestamptz not null,
  last_business_date date not null,
  last_timezone text not null,
  last_trigger text not null check (last_trigger in ('app_open', 'manual_refresh', 'policy_change')),
  evaluation_count bigint not null default 1 check (evaluation_count >= 1),
  last_created_count integer not null default 0,
  last_resolved_count integer not null default 0,
  last_reopened_count integer not null default 0
);

alter table public.stock_alert_evaluations enable row level security;
alter table public.stock_alert_evaluations force row level security;

revoke all on table public.stock_alert_evaluations from public, anon, authenticated;
grant select on table public.stock_alert_evaluations to authenticated;

create policy stock_alert_evaluations_select_active_member
  on public.stock_alert_evaluations
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = stock_alert_evaluations.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- =============================================================================
-- 4. Estado canônico das unidades (EST-02 / NEG-04), fonte única de avaliação e relatório
-- =============================================================================

create or replace function internal.stock_aging_units(p_company_id uuid, p_today date)
returns table (
  item_id uuid,
  sku text,
  title text,
  category text,
  category_key text,
  operational_status text,
  is_physical boolean,
  cycle_number integer,
  cycle_entry_date date,
  age_state text,
  age_days integer,
  total_cost_cents bigint,
  listed_price_cents bigint,
  policy_source text,
  policy_category text,
  attention_min_days integer,
  stalled_min_days integer,
  critical_min_days integer,
  alert_on_reserved boolean,
  alert_on_in_maintenance boolean,
  band text,
  eligibility text
)
language sql
stable
set search_path = pg_catalog
as $$
  with direct_costs as (
    select ce.item_id, ce.cycle_number, pg_catalog.sum(ce.amount_cents)::bigint as direct_cost_cents
    from public.item_cost_entries ce
    where ce.company_id = p_company_id
    group by ce.item_id, ce.cycle_number
  ),
  base as (
    select
      i.id as item_id,
      i.sku,
      i.title,
      i.category,
      internal.stock_aging_category_key(i.category) as category_key,
      i.operational_status,
      (i.operational_status in (
        'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection'
      )) as is_physical,
      i.current_cycle_number as cycle_number,
      case when i.current_cycle_number = 1 then i.entry_date else cy.entry_date end as cycle_entry_date,
      case
        when i.current_cycle_number = 1 then i.allocated_cost_cents
        else cy.base_cost_cents
      end as cycle_base_cost_cents,
      coalesce(dc.direct_cost_cents, 0) as direct_cost_cents,
      i.listed_price_cents,
      p.category as policy_category,
      coalesce(p.attention_min_days, 16) as attention_min_days,
      coalesce(p.stalled_min_days, 31) as stalled_min_days,
      coalesce(p.critical_min_days, 46) as critical_min_days,
      coalesce(p.alert_on_reserved, false) as alert_on_reserved,
      coalesce(p.alert_on_in_maintenance, false) as alert_on_in_maintenance,
      case when p.id is null then 'default' else 'category' end as policy_source
    from public.inventory_items i
    left join public.inventory_item_cycles cy
      on cy.company_id = i.company_id
     and cy.item_id = i.id
     and cy.cycle_number = i.current_cycle_number
    left join direct_costs dc
      on dc.item_id = i.id
     and dc.cycle_number = i.current_cycle_number
    left join public.stock_aging_category_policies p
      on p.company_id = i.company_id
     and p.category_key = internal.stock_aging_category_key(i.category)
    where i.company_id = p_company_id
  ),
  aged as (
    select
      b.*,
      case
        when not b.is_physical then null
        when b.cycle_entry_date is null then 'no_entry_date'
        when b.cycle_entry_date > p_today then 'future_entry_date'
        else 'known'
      end as age_state,
      case
        when b.is_physical and b.cycle_entry_date is not null and b.cycle_entry_date <= p_today
          then (p_today - b.cycle_entry_date)
        else null
      end as age_days
    from base b
  )
  select
    a.item_id,
    a.sku,
    a.title,
    a.category,
    a.category_key,
    a.operational_status,
    a.is_physical,
    a.cycle_number,
    a.cycle_entry_date,
    a.age_state,
    a.age_days,
    case
      when a.cycle_base_cost_cents is not null then a.cycle_base_cost_cents + a.direct_cost_cents
      else null
    end as total_cost_cents,
    a.listed_price_cents,
    a.policy_source,
    a.policy_category,
    a.attention_min_days,
    a.stalled_min_days,
    a.critical_min_days,
    a.alert_on_reserved,
    a.alert_on_in_maintenance,
    case
      when a.age_days is null then null
      when a.age_days < a.attention_min_days then 'healthy'
      when a.age_days < a.stalled_min_days then 'attention'
      when a.age_days < a.critical_min_days then 'stalled'
      else 'critical'
    end as band,
    case
      when not a.is_physical then 'exited'
      when a.operational_status = 'reserved' and not a.alert_on_reserved then 'suspended_reserved'
      when a.operational_status = 'in_maintenance' and not a.alert_on_in_maintenance then 'suspended_in_maintenance'
      else 'eligible'
    end as eligibility
  from aged a;
$$;

revoke all on function internal.stock_aging_units(uuid, date) from public, anon, authenticated;

-- =============================================================================
-- 5. Resolução compartilhada (gatilho de saída, avaliação e resolução manual)
-- =============================================================================

create or replace function internal.resolve_stock_alerts(
  p_company_id uuid,
  p_alert_ids uuid[],
  p_reason text,
  p_business_date date,
  p_actor_user_id uuid,
  p_actor_source text,
  p_note text default null
)
returns integer
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_count integer;
begin
  if p_alert_ids is null or pg_catalog.cardinality(p_alert_ids) = 0 then
    return 0;
  end if;

  with resolved as (
    update public.stock_alerts a
       set status = 'resolved',
           resolved_at = pg_catalog.now(),
           resolved_business_date = p_business_date,
           resolution_reason = p_reason,
           resolution_note = p_note
     where a.company_id = p_company_id
       and a.id = any (p_alert_ids)
       and a.status <> 'resolved'
    returning a.id, a.item_id, a.cycle_number, a.band
  ),
  logged as (
    insert into public.stock_alert_events (
      company_id, alert_id, item_id, cycle_number, band, event_type, business_date,
      actor_user_id, actor_source, details
    )
    select
      p_company_id, r.id, r.item_id, r.cycle_number, r.band, 'resolved', p_business_date,
      p_actor_user_id, p_actor_source,
      pg_catalog.jsonb_build_object('reason', p_reason)
    from resolved r
    returning 1
  )
  select pg_catalog.count(*)::integer into v_count from logged;

  return coalesce(v_count, 0);
end;
$$;

revoke all on function internal.resolve_stock_alerts(uuid, uuid[], text, date, uuid, text, text)
  from public, anon, authenticated;

-- Venda, saída em troca e descarte resolvem os avisos ativos da unidade na mesma transação.
create or replace function internal.resolve_stock_alerts_on_inventory_exit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_reason text;
  v_timezone text;
  v_ids uuid[];
begin
  if new.operational_status is not distinct from old.operational_status then
    return new;
  end if;

  v_reason := case new.operational_status
    when 'sold' then 'sold'
    when 'traded' then 'traded_out'
    when 'discarded' then 'discarded'
    else null
  end;
  if v_reason is null then
    return new;
  end if;

  select pg_catalog.array_agg(a.id)
    into v_ids
  from public.stock_alerts a
  where a.company_id = new.company_id
    and a.item_id = new.id
    and a.status <> 'resolved';

  if v_ids is null then
    return new;
  end if;

  v_timezone := internal.stock_aging_company_timezone(new.company_id);

  perform internal.resolve_stock_alerts(
    new.company_id,
    v_ids,
    v_reason,
    (pg_catalog.now() at time zone v_timezone)::date,
    null,
    'system',
    null
  );
  return new;
end;
$$;

revoke all on function internal.resolve_stock_alerts_on_inventory_exit() from public, anon, authenticated;

create trigger trg_inventory_items_resolve_stock_alerts_on_exit
  after update of operational_status on public.inventory_items
  for each row
  execute function internal.resolve_stock_alerts_on_inventory_exit();

-- =============================================================================
-- 6. Serialização JSON dos avisos (suspensão derivada, nunca persistida)
-- =============================================================================

create or replace function internal.stock_alert_json(
  p_company_id uuid,
  p_today date,
  p_alert_id uuid
)
returns jsonb
language sql
stable
set search_path = pg_catalog
as $$
  select pg_catalog.jsonb_build_object(
    'id', a.id,
    'company_id', a.company_id,
    'item_id', a.item_id,
    'item_sku', a.item_sku,
    'item_title', a.item_title,
    'item_category', a.item_category,
    'cycle_number', a.cycle_number,
    'band', a.band,
    'deduplication_key', a.deduplication_key,
    'status', a.status,
    'triggered_at', a.triggered_at,
    'triggered_business_date', a.triggered_business_date,
    'triggered_age_days', a.triggered_age_days,
    'skipped_lower_bands', pg_catalog.to_jsonb(a.skipped_lower_bands),
    'policy_snapshot', a.policy_snapshot,
    'read_at', a.read_at,
    'snoozed_at', a.snoozed_at,
    'snoozed_until_business_date', a.snoozed_until_business_date,
    'snooze_count', a.snooze_count,
    'resolved_at', a.resolved_at,
    'resolved_business_date', a.resolved_business_date,
    'resolution_reason', a.resolution_reason,
    'resolution_note', a.resolution_note,
    'version', a.version,
    'item_operational_status', i.operational_status,
    'suspension_reason', s.suspension_reason,
    'is_actionable', (a.status in ('unread', 'read') and s.suspension_reason is null)
  )
  from public.stock_alerts a
  join public.inventory_items i
    on i.company_id = a.company_id
   and i.id = a.item_id
  left join public.stock_aging_category_policies p
    on p.company_id = i.company_id
   and p.category_key = internal.stock_aging_category_key(i.category)
  cross join lateral (
    select case
      when a.status = 'resolved' then null
      when i.operational_status = 'reserved' and not coalesce(p.alert_on_reserved, false) then 'reserved'
      when i.operational_status = 'in_maintenance' and not coalesce(p.alert_on_in_maintenance, false) then 'in_maintenance'
      else null
    end as suspension_reason
  ) s
  where a.company_id = p_company_id
    and a.id = p_alert_id;
$$;

revoke all on function internal.stock_alert_json(uuid, date, uuid) from public, anon, authenticated;

-- =============================================================================
-- 7. Núcleo da avaliação (chamado pela RPC pública e pelas mudanças de política)
-- =============================================================================

create or replace function internal.run_stock_aging_evaluation(
  p_company_id uuid,
  p_actor_user_id uuid,
  p_trigger text
)
returns jsonb
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_ids uuid[];
  v_created integer := 0;
  v_resolved integer := 0;
  v_reopened integer := 0;
  v_step integer;
  v_actionable integer;
  v_unread integer;
  v_suspended integer;
  v_evaluation_count bigint;
begin
  -- Serializa avaliações da mesma empresa; a segunda enxerga as linhas da primeira e não duplica.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('alt01:stock_aging_alerts:' || p_company_id::text, 0)
  );

  v_timezone := internal.stock_aging_company_timezone(p_company_id);
  v_today := (v_now at time zone v_timezone)::date;

  -- 7.1 Saída definitiva no estado canônico (rede de segurança do gatilho).
  for v_step in 1..3 loop
    select pg_catalog.array_agg(a.id)
      into v_ids
    from public.stock_alerts a
    join public.inventory_items i
      on i.company_id = a.company_id
     and i.id = a.item_id
    where a.company_id = p_company_id
      and a.status <> 'resolved'
      and i.operational_status = (array['sold', 'traded', 'discarded'])[v_step];

    v_resolved := v_resolved + internal.resolve_stock_alerts(
      p_company_id, v_ids,
      (array['sold', 'traded_out', 'discarded'])[v_step],
      v_today, p_actor_user_id, 'system', null
    );
  end loop;

  -- 7.2 Ciclo novo recomeça a avaliação: avisos abertos de ciclos anteriores são encerrados.
  select pg_catalog.array_agg(a.id)
    into v_ids
  from public.stock_alerts a
  join internal.stock_aging_units(p_company_id, v_today) u
    on u.item_id = a.item_id
  where a.company_id = p_company_id
    and a.status <> 'resolved'
    and u.is_physical
    and a.cycle_number < u.cycle_number;

  v_resolved := v_resolved + internal.resolve_stock_alerts(
    p_company_id, v_ids, 'superseded_by_new_cycle', v_today, p_actor_user_id, 'system', null
  );

  -- 7.3 Unidades elegíveis com idade conhecida: reclassificação para saudável.
  select pg_catalog.array_agg(a.id)
    into v_ids
  from public.stock_alerts a
  join internal.stock_aging_units(p_company_id, v_today) u
    on u.item_id = a.item_id
   and u.cycle_number = a.cycle_number
  where a.company_id = p_company_id
    and a.status <> 'resolved'
    and u.eligibility = 'eligible'
    and u.band = 'healthy';

  v_resolved := v_resolved + internal.resolve_stock_alerts(
    p_company_id, v_ids, 'reclassified_healthy', v_today, p_actor_user_id, 'system', null
  );

  -- 7.4 Faixa atual vence: faixas inferiores abertas são substituídas; faixas superiores (política
  --     afrouxada) deixam a fila e permanecem no histórico.
  select pg_catalog.array_agg(a.id)
    into v_ids
  from public.stock_alerts a
  join internal.stock_aging_units(p_company_id, v_today) u
    on u.item_id = a.item_id
   and u.cycle_number = a.cycle_number
  where a.company_id = p_company_id
    and a.status <> 'resolved'
    and u.eligibility = 'eligible'
    and u.band in ('attention', 'stalled', 'critical')
    and internal.stock_aging_band_rank(a.band) < internal.stock_aging_band_rank(u.band);

  v_resolved := v_resolved + internal.resolve_stock_alerts(
    p_company_id, v_ids, 'superseded_by_higher_band', v_today, p_actor_user_id, 'system', null
  );

  select pg_catalog.array_agg(a.id)
    into v_ids
  from public.stock_alerts a
  join internal.stock_aging_units(p_company_id, v_today) u
    on u.item_id = a.item_id
   and u.cycle_number = a.cycle_number
  where a.company_id = p_company_id
    and a.status <> 'resolved'
    and u.eligibility = 'eligible'
    and u.band in ('attention', 'stalled', 'critical')
    and internal.stock_aging_band_rank(a.band) > internal.stock_aging_band_rank(u.band);

  v_resolved := v_resolved + internal.resolve_stock_alerts(
    p_company_id, v_ids, 'superseded_by_policy_change', v_today, p_actor_user_id, 'system', null
  );

  -- 7.5 Adiamento vencido na faixa atual reabre o mesmo aviso (sem criar outro).
  with reopened as (
    update public.stock_alerts a
       set status = case when a.read_at is not null then 'read' else 'unread' end
      from internal.stock_aging_units(p_company_id, v_today) u
     where a.company_id = p_company_id
       and a.status = 'snoozed'
       and a.snoozed_until_business_date <= v_today
       and u.item_id = a.item_id
       and u.cycle_number = a.cycle_number
       and u.eligibility = 'eligible'
       and u.band = a.band
    returning a.id, a.item_id, a.cycle_number, a.band
  ),
  logged as (
    insert into public.stock_alert_events (
      company_id, alert_id, item_id, cycle_number, band, event_type, business_date,
      actor_user_id, actor_source, details
    )
    select p_company_id, r.id, r.item_id, r.cycle_number, r.band, 'reopened', v_today,
           p_actor_user_id, 'system', '{}'::jsonb
    from reopened r
    returning 1
  )
  select pg_catalog.count(*)::integer into v_reopened from logged;

  -- 7.6 Cria somente o aviso da faixa atual (sem sequência retroativa após ausência longa).
  -- Uma saída concorrente resolve os avisos em um gatilho do estoque. Protege as unidades
  -- candidatas até a inserção terminar e deixa as já bloqueadas para a próxima avaliação.
  with candidates as (
    select
      u.*,
      coalesce((
        select pg_catalog.array_agg(b.band order by b.rank)
        from (values ('attention', 1), ('stalled', 2), ('critical', 3)) b(band, rank)
        where b.rank < internal.stock_aging_band_rank(u.band)
          and not exists (
            select 1
            from public.stock_alerts x
            where x.company_id = p_company_id
              and x.item_id = u.item_id
              and x.cycle_number = u.cycle_number
              and x.band = b.band
          )
      ), array[]::text[]) as skipped
    from internal.stock_aging_units(p_company_id, v_today) u
    join public.inventory_items i
      on i.company_id = p_company_id
     and i.id = u.item_id
     and i.current_cycle_number = u.cycle_number
     and i.operational_status = u.operational_status
    where u.is_physical
      and u.eligibility = 'eligible'
      and u.band in ('attention', 'stalled', 'critical')
    for share of i skip locked
  ),
  inserted as (
    insert into public.stock_alerts (
      company_id, item_id, cycle_number, band, deduplication_key,
      item_sku, item_title, item_category,
      status, triggered_at, triggered_business_date, triggered_age_days,
      skipped_lower_bands, policy_snapshot
    )
    select
      p_company_id, c.item_id, c.cycle_number, c.band,
      p_company_id::text || ':' || c.item_id::text || ':c' || c.cycle_number::text || ':' || c.band,
      c.sku, c.title, pg_catalog.btrim(c.category),
      'unread', v_now, v_today, c.age_days,
      c.skipped,
      pg_catalog.jsonb_build_object(
        'policy_source', c.policy_source,
        'matched_category', c.policy_category,
        'thresholds', pg_catalog.jsonb_build_object(
          'attention_min_days', c.attention_min_days,
          'stalled_min_days', c.stalled_min_days,
          'critical_min_days', c.critical_min_days
        ),
        'alert_on_reserved', c.alert_on_reserved,
        'alert_on_in_maintenance', c.alert_on_in_maintenance
      )
    from candidates c
    on conflict (company_id, item_id, cycle_number, band) do nothing
    returning id, item_id, cycle_number, band, triggered_age_days
  ),
  logged as (
    insert into public.stock_alert_events (
      company_id, alert_id, item_id, cycle_number, band, event_type, business_date,
      actor_user_id, actor_source, details
    )
    select p_company_id, i.id, i.item_id, i.cycle_number, i.band, 'created', v_today,
           p_actor_user_id, 'system',
           pg_catalog.jsonb_build_object('age_days', i.triggered_age_days)
    from inserted i
    returning 1
  )
  select pg_catalog.count(*)::integer into v_created from logged;

  -- 7.7 Totais da fila acionável (suspensão derivada do estado atual).
  select
    pg_catalog.count(*) filter (where a.status in ('unread', 'read') and u.eligibility = 'eligible'),
    pg_catalog.count(*) filter (where a.status = 'unread' and u.eligibility = 'eligible'),
    pg_catalog.count(*) filter (
      where a.status <> 'resolved' and u.eligibility in ('suspended_reserved', 'suspended_in_maintenance')
    )
    into v_actionable, v_unread, v_suspended
  from public.stock_alerts a
  join internal.stock_aging_units(p_company_id, v_today) u
    on u.item_id = a.item_id
  where a.company_id = p_company_id
    and a.status <> 'resolved';

  insert into public.stock_alert_evaluations as e (
    company_id, last_evaluated_at, last_business_date, last_timezone, last_trigger,
    evaluation_count, last_created_count, last_resolved_count, last_reopened_count
  )
  values (
    p_company_id, v_now, v_today, v_timezone, p_trigger, 1, v_created, v_resolved, v_reopened
  )
  on conflict (company_id) do update
    set last_evaluated_at = excluded.last_evaluated_at,
        last_business_date = excluded.last_business_date,
        last_timezone = excluded.last_timezone,
        last_trigger = excluded.last_trigger,
        evaluation_count = e.evaluation_count + 1,
        last_created_count = excluded.last_created_count,
        last_resolved_count = excluded.last_resolved_count,
        last_reopened_count = excluded.last_reopened_count
  returning e.evaluation_count into v_evaluation_count;

  return pg_catalog.jsonb_build_object(
    'contract_version', 'alt-01-contract.v1',
    'company_id', p_company_id,
    'timezone', v_timezone,
    'business_date', v_today,
    'evaluated_at', v_now,
    'trigger', p_trigger,
    'evaluation_count', v_evaluation_count,
    'created_count', v_created,
    'resolved_count', v_resolved,
    'reopened_count', v_reopened,
    'actionable_count', coalesce(v_actionable, 0),
    'unread_count', coalesce(v_unread, 0),
    'suspended_count', coalesce(v_suspended, 0)
  );
end;
$$;

revoke all on function internal.run_stock_aging_evaluation(uuid, uuid, text) from public, anon, authenticated;

-- Autorização comum das RPCs públicas: sessão autenticada e vínculo ativo na empresa.
create or replace function internal.require_stock_alert_member(p_company_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
begin
  v_actor := auth.uid();
  if v_actor is null then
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
      and m.user_id = v_actor
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for stock alerts'
      using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

revoke all on function internal.require_stock_alert_member(uuid) from public, anon, authenticated;

-- =============================================================================
-- 8. RPCs públicas
-- =============================================================================

create or replace function public.evaluate_stock_aging_alerts(
  p_company_id uuid,
  p_trigger text default 'app_open'
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);
  if p_trigger is null or p_trigger not in ('app_open', 'manual_refresh') then
    raise exception 'trigger must be app_open or manual_refresh'
      using errcode = '22023';
  end if;
  return internal.run_stock_aging_evaluation(p_company_id, v_actor, p_trigger);
end;
$$;

revoke all on function public.evaluate_stock_aging_alerts(uuid, text) from public, anon, authenticated;
grant execute on function public.evaluate_stock_aging_alerts(uuid, text) to authenticated;

create or replace function public.list_stock_aging_alerts(
  p_company_id uuid,
  p_status text default 'actionable',
  p_band text default 'all',
  p_category text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_today date;
  v_limit integer;
  v_offset integer;
  v_category_key text;
  v_total integer;
  v_items jsonb;
  v_counts jsonb;
begin
  perform internal.require_stock_alert_member(p_company_id);

  p_status := coalesce(p_status, 'actionable');
  if p_status not in ('actionable', 'all', 'unread', 'read', 'snoozed', 'resolved', 'suspended') then
    raise exception 'invalid status filter: %', p_status
      using errcode = '22023';
  end if;
  p_band := coalesce(p_band, 'all');
  if p_band not in ('all', 'attention', 'stalled', 'critical') then
    raise exception 'invalid band filter: %', p_band
      using errcode = '22023';
  end if;
  v_category_key := nullif(internal.stock_aging_category_key(p_category), '');
  if p_category is not null and pg_catalog.char_length(pg_catalog.btrim(p_category)) > 80 then
    raise exception 'category filter exceeds 80 characters'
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

  v_timezone := internal.stock_aging_company_timezone(p_company_id);
  v_today := (pg_catalog.now() at time zone v_timezone)::date;

  with rows as (
    select
      a.id,
      a.status,
      a.band,
      internal.stock_aging_category_key(i.category) as category_key,
      a.triggered_at,
      (
        a.status <> 'resolved'
        and (
          (i.operational_status = 'reserved' and not coalesce(p.alert_on_reserved, false))
          or (i.operational_status = 'in_maintenance' and not coalesce(p.alert_on_in_maintenance, false))
        )
      ) as suspended
    from public.stock_alerts a
    join public.inventory_items i
      on i.company_id = a.company_id
     and i.id = a.item_id
    left join public.stock_aging_category_policies p
      on p.company_id = i.company_id
     and p.category_key = internal.stock_aging_category_key(i.category)
    where a.company_id = p_company_id
  ),
  filtered as (
    select r.*
    from rows r
    where (p_band = 'all' or r.band = p_band)
      and (v_category_key is null or r.category_key = v_category_key)
      and case p_status
        when 'actionable' then r.status in ('unread', 'read') and not r.suspended
        when 'all' then true
        when 'suspended' then r.suspended
        when 'snoozed' then r.status = 'snoozed' and not r.suspended
        else r.status = p_status and not r.suspended
      end
  ),
  page as (
    select f.id, f.band, f.triggered_at
    from filtered f
    order by internal.stock_aging_band_rank(f.band) desc, f.triggered_at desc, f.id
    limit v_limit offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(
        internal.stock_alert_json(p_company_id, v_today, pg.id)
        order by internal.stock_aging_band_rank(pg.band) desc, pg.triggered_at desc, pg.id
      )
      from page pg
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'actionable_count', pg_catalog.count(*) filter (where r.status in ('unread', 'read') and not r.suspended),
        'unread_count', pg_catalog.count(*) filter (where r.status = 'unread' and not r.suspended),
        'snoozed_count', pg_catalog.count(*) filter (where r.status = 'snoozed' and not r.suspended),
        'suspended_count', pg_catalog.count(*) filter (where r.suspended),
        'resolved_count', pg_catalog.count(*) filter (where r.status = 'resolved'),
        'total_count', pg_catalog.count(*),
        'actionable_by_band', pg_catalog.jsonb_build_object(
          'attention', pg_catalog.count(*) filter (where r.status in ('unread', 'read') and not r.suspended and r.band = 'attention'),
          'stalled', pg_catalog.count(*) filter (where r.status in ('unread', 'read') and not r.suspended and r.band = 'stalled'),
          'critical', pg_catalog.count(*) filter (where r.status in ('unread', 'read') and not r.suspended and r.band = 'critical')
        )
      )
      from rows r
    )
  into v_total, v_items, v_counts;

  return pg_catalog.jsonb_build_object(
    'contract_version', 'alt-01-contract.v1',
    'company_id', p_company_id,
    'timezone', v_timezone,
    'business_date', v_today,
    'status', p_status,
    'band', p_band,
    'category', v_category_key,
    'limit', v_limit,
    'offset', v_offset,
    'total', v_total,
    'items', v_items,
    'counts', v_counts
  );
end;
$$;

revoke all on function public.list_stock_aging_alerts(uuid, text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.list_stock_aging_alerts(uuid, text, text, text, integer, integer)
  to authenticated;

-- Relatório físico e de capital parado: custo e preço anunciado em eixos separados, com cobertura.
create or replace function public.query_stock_aging_report(
  p_company_id uuid,
  p_category text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_today date;
  v_category_key text;
  v_buckets jsonb;
  v_categories jsonb;
begin
  perform internal.require_stock_alert_member(p_company_id);
  v_category_key := nullif(internal.stock_aging_category_key(p_category), '');
  if p_category is not null and pg_catalog.char_length(pg_catalog.btrim(p_category)) > 80 then
    raise exception 'category filter exceeds 80 characters'
      using errcode = '22023';
  end if;

  v_timezone := internal.stock_aging_company_timezone(p_company_id);
  v_today := (pg_catalog.now() at time zone v_timezone)::date;

  with units as (
    select u.*
    from internal.stock_aging_units(p_company_id, v_today) u
    where u.is_physical
      and (v_category_key is null or u.category_key = v_category_key)
  ),
  membership as (
    select u.*, b.bucket
    from units u
    cross join lateral unnest(pg_catalog.array_remove(array[
      'all_physical',
      case when u.band in ('attention', 'stalled', 'critical') then 'attention_or_older' end,
      case when u.band in ('stalled', 'critical') then 'stalled_or_critical' end,
      case when u.band = 'critical' then 'critical_only' end,
      case when u.eligibility in ('suspended_reserved', 'suspended_in_maintenance') then 'suspended_by_status' end,
      case when u.age_days is null then 'unavailable_age' end,
      case when u.band is not null then 'band:' || u.band end,
      'category:' || u.category_key
    ], null)) as b(bucket)
  )
  select pg_catalog.jsonb_object_agg(m.bucket, m.summary)
    into v_buckets
  from (
    select
      g.bucket,
      pg_catalog.jsonb_build_object(
        'item_count', pg_catalog.count(*),
        'counts_by_status', pg_catalog.jsonb_build_object(
          'pending_inspection', pg_catalog.count(*) filter (where g.operational_status = 'pending_inspection'),
          'available', pg_catalog.count(*) filter (where g.operational_status = 'available'),
          'reserved', pg_catalog.count(*) filter (where g.operational_status = 'reserved'),
          'in_maintenance', pg_catalog.count(*) filter (where g.operational_status = 'in_maintenance'),
          'returned_for_inspection', pg_catalog.count(*) filter (where g.operational_status = 'returned_for_inspection')
        ),
        'cost', pg_catalog.jsonb_build_object(
          'known_item_count', pg_catalog.count(g.total_cost_cents),
          'declared_zero_item_count', pg_catalog.count(*) filter (where g.total_cost_cents = 0),
          'known_subtotal_cents', (pg_catalog.sum(g.total_cost_cents))::text
        ),
        'sale_value', pg_catalog.jsonb_build_object(
          'known_item_count', pg_catalog.count(g.listed_price_cents),
          'declared_zero_item_count', pg_catalog.count(*) filter (where g.listed_price_cents = 0),
          'known_subtotal_cents', (pg_catalog.sum(g.listed_price_cents))::text
        ),
        'unavailable_reasons', pg_catalog.jsonb_build_object(
          'no_entry_date', pg_catalog.count(*) filter (where g.age_state = 'no_entry_date'),
          'future_entry_date', pg_catalog.count(*) filter (where g.age_state = 'future_entry_date')
        ),
        'category', pg_catalog.min(pg_catalog.btrim(g.category)),
        'policy', pg_catalog.jsonb_build_object(
          'policy_source', pg_catalog.min(g.policy_source),
          'matched_category', pg_catalog.min(g.policy_category),
          'thresholds', pg_catalog.jsonb_build_object(
            'attention_min_days', pg_catalog.min(g.attention_min_days),
            'stalled_min_days', pg_catalog.min(g.stalled_min_days),
            'critical_min_days', pg_catalog.min(g.critical_min_days)
          ),
          'alert_on_reserved', pg_catalog.bool_or(g.alert_on_reserved),
          'alert_on_in_maintenance', pg_catalog.bool_or(g.alert_on_in_maintenance)
        ),
        'counts_by_band', pg_catalog.jsonb_build_object(
          'healthy', pg_catalog.count(*) filter (where g.band = 'healthy'),
          'attention', pg_catalog.count(*) filter (where g.band = 'attention'),
          'stalled', pg_catalog.count(*) filter (where g.band = 'stalled'),
          'critical', pg_catalog.count(*) filter (where g.band = 'critical')
        ),
        'age_unavailable_count', pg_catalog.count(*) filter (where g.age_days is null),
        'suspended_count', pg_catalog.count(*) filter (
          where g.eligibility in ('suspended_reserved', 'suspended_in_maintenance')
        )
      ) as summary
    from membership g
    group by g.bucket
  ) m;

  return pg_catalog.jsonb_build_object(
    'contract_version', 'alt-01-contract.v1',
    'company_id', p_company_id,
    'timezone', v_timezone,
    'business_date', v_today,
    'evaluated_at', pg_catalog.now(),
    'category', v_category_key,
    'buckets', coalesce(v_buckets, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.query_stock_aging_report(uuid, text) from public, anon, authenticated;
grant execute on function public.query_stock_aging_report(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Transições do aviso: leitura, adiamento e resolução manual (histórico preservado).
-- ---------------------------------------------------------------------------

create or replace function public.mark_stock_alert_read(
  p_company_id uuid,
  p_alert_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
  v_alert public.stock_alerts%rowtype;
  v_today date;
  v_changed boolean := false;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);
  if p_alert_id is null then
    raise exception 'alert_id is required' using errcode = '22023';
  end if;

  select * into v_alert
  from public.stock_alerts a
  where a.company_id = p_company_id and a.id = p_alert_id
  for update;
  if not found then
    raise exception 'stock_alert_not_found: alert % is not available in this company', p_alert_id
      using errcode = 'P0420';
  end if;
  if v_alert.status = 'resolved' then
    raise exception 'stock_alert_already_resolved: resolved alert is immutable'
      using errcode = 'P0421';
  end if;

  v_today := (pg_catalog.now() at time zone internal.stock_aging_company_timezone(p_company_id))::date;

  if v_alert.read_at is null then
    update public.stock_alerts a
       set read_at = pg_catalog.now(),
           status = case when a.status = 'snoozed' then 'snoozed' else 'read' end
     where a.id = v_alert.id;
    insert into public.stock_alert_events (
      company_id, alert_id, item_id, cycle_number, band, event_type, business_date, actor_user_id, actor_source
    )
    values (
      p_company_id, v_alert.id, v_alert.item_id, v_alert.cycle_number, v_alert.band, 'read', v_today, v_actor, 'user'
    );
    v_changed := true;
  end if;

  return pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'alert', internal.stock_alert_json(p_company_id, v_today, p_alert_id)
  );
end;
$$;

revoke all on function public.mark_stock_alert_read(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_stock_alert_read(uuid, uuid) to authenticated;

create or replace function public.snooze_stock_alert(
  p_company_id uuid,
  p_alert_id uuid,
  p_snoozed_until date
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_max_snooze_days constant integer := 365;
  v_actor uuid;
  v_alert public.stock_alerts%rowtype;
  v_today date;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);
  if p_alert_id is null then
    raise exception 'alert_id is required' using errcode = '22023';
  end if;
  if p_snoozed_until is null then
    raise exception 'snoozed_until is required' using errcode = '22023';
  end if;

  select * into v_alert
  from public.stock_alerts a
  where a.company_id = p_company_id and a.id = p_alert_id
  for update;
  if not found then
    raise exception 'stock_alert_not_found: alert % is not available in this company', p_alert_id
      using errcode = 'P0420';
  end if;
  if v_alert.status = 'resolved' then
    raise exception 'stock_alert_already_resolved: resolved alert cannot be snoozed'
      using errcode = 'P0421';
  end if;

  v_today := (pg_catalog.now() at time zone internal.stock_aging_company_timezone(p_company_id))::date;
  if p_snoozed_until <= v_today then
    raise exception 'snooze date must be after the company business date'
      using errcode = '22023';
  end if;
  if p_snoozed_until - v_today > c_max_snooze_days then
    raise exception 'snooze date cannot exceed % days ahead', c_max_snooze_days
      using errcode = '22023';
  end if;

  update public.stock_alerts a
     set status = 'snoozed',
         snoozed_at = pg_catalog.now(),
         snoozed_until_business_date = p_snoozed_until,
         snooze_count = a.snooze_count + 1
   where a.id = v_alert.id;

  insert into public.stock_alert_events (
    company_id, alert_id, item_id, cycle_number, band, event_type, business_date, actor_user_id, actor_source, details
  )
  values (
    p_company_id, v_alert.id, v_alert.item_id, v_alert.cycle_number, v_alert.band, 'snoozed', v_today, v_actor, 'user',
    pg_catalog.jsonb_build_object('snoozed_until', p_snoozed_until)
  );

  return pg_catalog.jsonb_build_object(
    'changed', true,
    'alert', internal.stock_alert_json(p_company_id, v_today, p_alert_id)
  );
end;
$$;

revoke all on function public.snooze_stock_alert(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.snooze_stock_alert(uuid, uuid, date) to authenticated;

create or replace function public.resolve_stock_alert(
  p_company_id uuid,
  p_alert_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
  v_alert public.stock_alerts%rowtype;
  v_today date;
  v_note text;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);
  if p_alert_id is null then
    raise exception 'alert_id is required' using errcode = '22023';
  end if;
  v_note := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  if v_note is not null and pg_catalog.char_length(v_note) > 240 then
    raise exception 'resolution note cannot exceed 240 characters' using errcode = '22023';
  end if;

  select * into v_alert
  from public.stock_alerts a
  where a.company_id = p_company_id and a.id = p_alert_id
  for update;
  if not found then
    raise exception 'stock_alert_not_found: alert % is not available in this company', p_alert_id
      using errcode = 'P0420';
  end if;
  if v_alert.status = 'resolved' then
    raise exception 'stock_alert_already_resolved: resolved alert is immutable'
      using errcode = 'P0421';
  end if;

  v_today := (pg_catalog.now() at time zone internal.stock_aging_company_timezone(p_company_id))::date;

  perform internal.resolve_stock_alerts(
    p_company_id, array[p_alert_id], 'manual', v_today, v_actor, 'user', v_note
  );

  return pg_catalog.jsonb_build_object(
    'changed', true,
    'alert', internal.stock_alert_json(p_company_id, v_today, p_alert_id)
  );
end;
$$;

revoke all on function public.resolve_stock_alert(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.resolve_stock_alert(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Políticas por categoria. Cada mudança reavalia a fila na mesma transação, para que ela aponte
-- para a faixa atual, preservando registros históricos e a deduplicação.
-- ---------------------------------------------------------------------------

create or replace function internal.stock_aging_policy_json(p public.stock_aging_category_policies)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.jsonb_build_object(
    'id', p.id,
    'company_id', p.company_id,
    'category', p.category,
    'category_key', p.category_key,
    'attention_min_days', p.attention_min_days,
    'stalled_min_days', p.stalled_min_days,
    'critical_min_days', p.critical_min_days,
    'alert_on_reserved', p.alert_on_reserved,
    'alert_on_in_maintenance', p.alert_on_in_maintenance,
    'version', p.version,
    'updated_at', p.updated_at,
    'updated_by', p.updated_by
  );
$$;

revoke all on function internal.stock_aging_policy_json(public.stock_aging_category_policies)
  from public, anon, authenticated;

create or replace function public.list_stock_aging_category_policies(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform internal.require_stock_alert_member(p_company_id);
  return coalesce((
    select pg_catalog.jsonb_agg(internal.stock_aging_policy_json(p) order by p.category_key)
    from public.stock_aging_category_policies p
    where p.company_id = p_company_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_stock_aging_category_policies(uuid) from public, anon, authenticated;
grant execute on function public.list_stock_aging_category_policies(uuid) to authenticated;

create or replace function public.upsert_stock_aging_category_policy(
  p_company_id uuid,
  p_category text,
  p_attention_min_days integer,
  p_stalled_min_days integer,
  p_critical_min_days integer,
  p_alert_on_reserved boolean,
  p_alert_on_in_maintenance boolean,
  p_expected_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
  v_category text;
  v_key text;
  v_existing public.stock_aging_category_policies%rowtype;
  v_policy public.stock_aging_category_policies%rowtype;
  v_evaluation jsonb;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);

  v_category := pg_catalog.btrim(coalesce(p_category, ''));
  if pg_catalog.char_length(v_category) not between 1 and 80 then
    raise exception 'category must have between 1 and 80 characters' using errcode = '22023';
  end if;
  v_key := internal.stock_aging_category_key(v_category);

  if p_attention_min_days is null or p_stalled_min_days is null or p_critical_min_days is null
    or p_attention_min_days < 1
    or p_attention_min_days >= p_stalled_min_days
    or p_stalled_min_days >= p_critical_min_days
    or p_critical_min_days > 36500
  then
    raise exception 'thresholds must be strictly increasing integers between 1 and 36500 days'
      using errcode = '22023';
  end if;
  if p_alert_on_reserved is null or p_alert_on_in_maintenance is null then
    raise exception 'alert_on_reserved and alert_on_in_maintenance are required' using errcode = '22023';
  end if;
  if p_expected_version is not null and p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('alt01:stock_aging_alerts:' || p_company_id::text, 0)
  );

  select * into v_existing
  from public.stock_aging_category_policies p
  where p.company_id = p_company_id and p.category_key = v_key
  for update;

  if found then
    if p_expected_version is distinct from v_existing.version then
      raise exception 'version_conflict: category policy % is at version % but version % was expected',
        v_key, v_existing.version, p_expected_version
        using errcode = 'P0411', detail = 'current_version=' || v_existing.version::text;
    end if;
    update public.stock_aging_category_policies p
       set category = v_category,
           attention_min_days = p_attention_min_days,
           stalled_min_days = p_stalled_min_days,
           critical_min_days = p_critical_min_days,
           alert_on_reserved = p_alert_on_reserved,
           alert_on_in_maintenance = p_alert_on_in_maintenance,
           version = p.version + 1,
           updated_at = pg_catalog.now(),
           updated_by = v_actor
     where p.id = v_existing.id
    returning * into v_policy;
  else
    if p_expected_version is not null then
      raise exception 'version_conflict: category policy % does not exist', v_key
        using errcode = 'P0411';
    end if;
    insert into public.stock_aging_category_policies (
      company_id, category_key, category, attention_min_days, stalled_min_days, critical_min_days,
      alert_on_reserved, alert_on_in_maintenance, updated_by
    )
    values (
      p_company_id, v_key, v_category, p_attention_min_days, p_stalled_min_days, p_critical_min_days,
      p_alert_on_reserved, p_alert_on_in_maintenance, v_actor
    )
    returning * into v_policy;
  end if;

  v_evaluation := internal.run_stock_aging_evaluation(p_company_id, v_actor, 'policy_change');

  return pg_catalog.jsonb_build_object(
    'policy', internal.stock_aging_policy_json(v_policy),
    'evaluation', v_evaluation
  );
end;
$$;

revoke all on function public.upsert_stock_aging_category_policy(uuid, text, integer, integer, integer, boolean, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.upsert_stock_aging_category_policy(uuid, text, integer, integer, integer, boolean, boolean, integer)
  to authenticated;

create or replace function public.delete_stock_aging_category_policy(
  p_company_id uuid,
  p_category text,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor uuid;
  v_key text;
  v_existing public.stock_aging_category_policies%rowtype;
  v_evaluation jsonb;
begin
  v_actor := internal.require_stock_alert_member(p_company_id);
  v_key := nullif(internal.stock_aging_category_key(p_category), '');
  if v_key is null then
    raise exception 'category is required' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'expected_version must be a positive integer' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('alt01:stock_aging_alerts:' || p_company_id::text, 0)
  );

  select * into v_existing
  from public.stock_aging_category_policies p
  where p.company_id = p_company_id and p.category_key = v_key
  for update;
  if not found then
    raise exception 'stock_alert_not_found: category policy % does not exist', v_key
      using errcode = 'P0420';
  end if;
  if v_existing.version <> p_expected_version then
    raise exception 'version_conflict: category policy % is at version % but version % was expected',
      v_key, v_existing.version, p_expected_version
      using errcode = 'P0411', detail = 'current_version=' || v_existing.version::text;
  end if;

  delete from public.stock_aging_category_policies p where p.id = v_existing.id;

  v_evaluation := internal.run_stock_aging_evaluation(p_company_id, v_actor, 'policy_change');

  return pg_catalog.jsonb_build_object(
    'deleted_category', v_existing.category,
    'evaluation', v_evaluation
  );
end;
$$;

revoke all on function public.delete_stock_aging_category_policy(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.delete_stock_aging_category_policy(uuid, text, integer) to authenticated;
