-- FND-03 (2/2): Base interna de idempotência, controle de concorrência e contrato de comandos.
-- Todos os objetos desta migration vivem no schema `internal`, fora da API pública PostgREST,
-- sem antecipar RPCs públicos de estoque, vendas ou pagamentos.

create table internal.command_executions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  command_type text not null check (
    pg_catalog.char_length(pg_catalog.btrim(command_type)) between 1 and 80
    and command_type = pg_catalog.btrim(command_type)
  ),
  idempotency_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(idempotency_key)) between 1 and 128
    and idempotency_key = pg_catalog.btrim(idempotency_key)
  ),
  actor_user_id uuid,
  actor_source text not null default 'user' check (actor_source in ('user', 'system', 'migration')),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  request_payload jsonb not null check (pg_catalog.jsonb_typeof(request_payload) = 'object'),
  status text not null default 'completed' check (status in ('completed')),
  response_payload jsonb not null check (pg_catalog.jsonb_typeof(response_payload) = 'object'),
  recorded_at timestamptz not null default pg_catalog.now(),
  constraint command_executions_company_id_id_unique unique (company_id, id),
  constraint command_executions_scope_key_unique unique (company_id, command_type, idempotency_key),
  constraint command_executions_actor_fk
    foreign key (company_id, actor_user_id)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint command_executions_actor_consistency_check check (
    (actor_source = 'user' and actor_user_id is not null)
    or (actor_source <> 'user')
  )
);

create index idx_command_executions_company_recorded_at
  on internal.command_executions (company_id, recorded_at desc);

create trigger trg_command_executions_append_only
  before update or delete on internal.command_executions
  for each row
  execute function internal.prevent_append_only_mutation();

-- Defesa em profundidade: mesmo fora da API pública, mantém RLS forçada e sem grants para clientes.
alter table internal.command_executions enable row level security;
alter table internal.command_executions force row level security;
revoke all on table internal.command_executions from public, anon, authenticated;

-- Vincula eventos originados por comando à execução correspondente na mesma empresa.
-- Deferrable inicialmente diferido para permitir inserção do evento e do registro imutável
-- de execução na mesma transação atômica.
alter table public.inventory_item_events
  add constraint inventory_item_events_command_execution_fk
  foreign key (company_id, command_execution_id)
  references internal.command_executions (company_id, id)
  on delete restrict
  deferrable initially deferred;

-- Calcula SHA-256 hexadecimal do JSONB normalizado (chaves ordenadas deterministicamente pelo PostgreSQL).
create or replace function internal.compute_command_request_hash(p_request_payload jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if p_request_payload is null or pg_catalog.jsonb_typeof(p_request_payload) <> 'object' then
    raise exception 'request_payload must be a non-null JSON object'
      using errcode = '22023';
  end if;

  return pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_request_payload::text, 'UTF8')),
    'hex'
  );
end;
$$;

revoke all on function internal.compute_command_request_hash(jsonb) from public, anon, authenticated;

-- Inicia um comando idempotente: valida entrada/vínculo ativo, serializa tentativas concorrentes
-- pela chave (company_id, command_type, idempotency_key), reaproveita resultado idêntico ou
-- rejeita reutilização com payload/ator divergente (SQLSTATE P0409).
create or replace function internal.begin_idempotent_command(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text,
  p_request_payload jsonb,
  p_actor_user_id uuid default null,
  p_actor_source text default 'user'
)
returns table (
  status text,
  execution_id uuid,
  request_hash text,
  response_payload jsonb
)
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_command_type text;
  v_idempotency_key text;
  v_request_hash text;
  v_existing record;
begin
  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if pg_catalog.char_length(v_command_type) not between 1 and 80 then
    raise exception 'command_type must have between 1 and 80 non-blank characters'
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  if p_actor_source not in ('user', 'system', 'migration') then
    raise exception 'invalid actor_source: %', p_actor_source
      using errcode = '22023';
  end if;

  if p_actor_source = 'user' then
    if p_actor_user_id is null then
      raise exception 'actor_user_id is required when actor_source is user'
        using errcode = '22023';
    end if;

    if not exists (
      select 1
      from public.company_memberships m
      where m.company_id = p_company_id
        and m.user_id = p_actor_user_id
        and m.status = 'active'
    ) then
      raise exception 'active company membership required for command execution'
        using errcode = '42501';
    end if;
  end if;

  v_request_hash := internal.compute_command_request_hash(p_request_payload);

  -- Serializa confirmações concorrentes na mesma empresa, comando e chave até o COMMIT/ROLLBACK.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.request_hash,
    ce.actor_source,
    ce.actor_user_id,
    ce.response_payload
  into v_existing
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key;

  if found then
    if v_existing.request_hash <> v_request_hash
      or v_existing.actor_source <> p_actor_source
      or v_existing.actor_user_id is distinct from p_actor_user_id
    then
      raise exception 'idempotency_conflict: key "%" already registered for command "%" in company % with divergent payload or actor',
        v_idempotency_key, v_command_type, p_company_id
        using errcode = 'P0409';
    end if;

    return query
      select
        'replayed'::text,
        v_existing.id,
        v_existing.request_hash,
        v_existing.response_payload;
    return;
  end if;

  return query
    select
      'execute'::text,
      pg_catalog.gen_random_uuid(),
      v_request_hash,
      null::jsonb;
end;
$$;

revoke all on function internal.begin_idempotent_command(uuid, text, text, jsonb, uuid, text)
  from public, anon, authenticated;

-- Persiste o registro imutável da execução concluída na mesma transação dos efeitos.
create or replace function internal.complete_idempotent_command(
  p_execution_id uuid,
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text,
  p_request_payload jsonb,
  p_request_hash text,
  p_response_payload jsonb,
  p_actor_user_id uuid default null,
  p_actor_source text default 'user'
)
returns uuid
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_expected_hash text;
  v_command_type text;
  v_idempotency_key text;
begin
  if p_execution_id is null then
    raise exception 'execution_id is required'
      using errcode = '22023';
  end if;

  if p_response_payload is null or pg_catalog.jsonb_typeof(p_response_payload) <> 'object' then
    raise exception 'response_payload must be a non-null JSON object'
      using errcode = '22023';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_expected_hash := internal.compute_command_request_hash(p_request_payload);

  if p_request_hash is distinct from v_expected_hash then
    raise exception 'request_hash does not match canonical request_payload hash'
      using errcode = '22023';
  end if;

  insert into internal.command_executions (
    id,
    company_id,
    command_type,
    idempotency_key,
    actor_user_id,
    actor_source,
    request_hash,
    request_payload,
    status,
    response_payload
  )
  values (
    p_execution_id,
    p_company_id,
    v_command_type,
    v_idempotency_key,
    p_actor_user_id,
    p_actor_source,
    p_request_hash,
    p_request_payload,
    'completed',
    p_response_payload
  );

  return p_execution_id;
end;
$$;

revoke all on function internal.complete_idempotent_command(uuid, uuid, text, text, jsonb, text, jsonb, uuid, text)
  from public, anon, authenticated;

-- Primitiva interna de referência para registrar evento de unidade física de forma atômica,
-- idempotente e segura sob concorrência. Permanece estritamente no schema `internal`.
create or replace function internal.record_inventory_item_event(
  p_company_id uuid,
  p_idempotency_key text,
  p_item_id uuid,
  p_event_type text,
  p_business_date date,
  p_summary text,
  p_acquisition_id uuid default null,
  p_previous_status text default null,
  p_new_status text default null,
  p_details jsonb default '{}'::jsonb,
  p_actor_user_id uuid default null,
  p_actor_source text default 'user'
)
returns table (
  replayed boolean,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_request_payload jsonb;
  v_begin record;
  v_locked_item_id uuid;
  v_event_id uuid;
  v_recorded_at timestamptz;
  v_response jsonb;
begin
  if p_item_id is null or p_business_date is null then
    raise exception 'item_id and business_date are required'
      using errcode = '22023';
  end if;

  v_request_payload := pg_catalog.jsonb_build_object(
    'item_id', p_item_id,
    'acquisition_id', p_acquisition_id,
    'event_type', p_event_type,
    'previous_status', p_previous_status,
    'new_status', p_new_status,
    'business_date', p_business_date,
    'summary', pg_catalog.btrim(coalesce(p_summary, '')),
    'details', coalesce(p_details, '{}'::jsonb)
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'record_inventory_item_event',
    p_idempotency_key,
    v_request_payload,
    p_actor_user_id,
    p_actor_source
  ) b;

  if v_begin.status = 'replayed' then
    return query
      select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  -- Bloqueia a unidade física alvo em ordem determinística antes de gravar o evento.
  select i.id
  into v_locked_item_id
  from public.inventory_items i
  where i.company_id = p_company_id
    and i.id = p_item_id
  for update;

  if not found then
    raise exception 'inventory_item % not found in company %', p_item_id, p_company_id
      using errcode = '23503';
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
    p_acquisition_id,
    p_event_type,
    p_previous_status,
    p_new_status,
    p_business_date,
    p_actor_user_id,
    p_actor_source,
    v_begin.execution_id,
    pg_catalog.btrim(coalesce(p_summary, '')),
    coalesce(p_details, '{}'::jsonb)
  )
  returning id, recorded_at
  into v_event_id, v_recorded_at;

  v_response := pg_catalog.jsonb_build_object(
    'event_id', v_event_id,
    'company_id', p_company_id,
    'item_id', p_item_id,
    'acquisition_id', p_acquisition_id,
    'event_type', p_event_type,
    'business_date', p_business_date,
    'recorded_at', v_recorded_at
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'record_inventory_item_event',
    p_idempotency_key,
    v_request_payload,
    v_begin.request_hash,
    v_response,
    p_actor_user_id,
    p_actor_source
  );

  return query
    select false, v_begin.execution_id, v_response;
end;
$$;

revoke all on function internal.record_inventory_item_event(
  uuid, text, uuid, text, date, text, uuid, text, text, jsonb, uuid, text
) from public, anon, authenticated;
