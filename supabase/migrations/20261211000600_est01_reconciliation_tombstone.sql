-- EST-01 (reavaliação): Coordenação transacional de reconciliação e abandono seguro
-- por tombstone na mesma chave de idempotência.
-- Migration aditiva sobre 20261211000500_est01_review_hardening.sql.

-- ---------------------------------------------------------------------------
-- 1. Permite registrar estado terminal imutável 'abandoned' em
--    internal.command_executions para bloquear chegadas atrasadas após
--    liberação explícita no servidor.
-- ---------------------------------------------------------------------------
alter table internal.command_executions
  drop constraint if exists command_executions_status_check;

alter table internal.command_executions
  add constraint command_executions_status_check
    check (status in ('completed', 'abandoned'));

-- Atualiza begin_idempotent_command para rejeitar (P0410) qualquer tentativa
-- atrasada ou inédita que chegue após abandono confirmado pela mesma chave.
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

  -- Serializa confirmações, consultas e abandonos na mesma chave até o COMMIT/ROLLBACK.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.status,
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
    if v_existing.status = 'abandoned' then
      raise exception 'idempotency_abandoned: key "%" for command "%" in company % was abandoned on server and cannot execute',
        v_idempotency_key, v_command_type, p_company_id
        using errcode = 'P0410';
    end if;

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

-- ---------------------------------------------------------------------------
-- 2. Atualiza public.get_idempotent_command_result para distinguir:
--    - 'completed': recibo confirmado e gravado
--    - 'in_progress': transação com a mesma chave ainda em andamento (lock ocupado)
--    - 'abandoned': chave já encerrada com tombstone no servidor
--    - 'not_found': nenhum recibo até o momento (resultado ainda incerto;
--                   NÃO equivale a rejeição definitiva nem libera edição sozinho)
-- ---------------------------------------------------------------------------
drop function if exists public.get_idempotent_command_result(uuid, text, text);

create function public.get_idempotent_command_result(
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
  if v_command_type not in ('create_acquisition_with_items', 'complete_acquisition_cost_allocation') then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  -- Verifica se há transação em curso segurando o lock da mesma chave sem bloquear indefinidamente.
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
    if v_row.status = 'completed' then
      return query
        select true, 'completed'::text, v_row.id, v_row.response_payload;
      return;
    end if;

    return query
      select false, 'abandoned'::text, v_row.id, null::jsonb;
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

-- ---------------------------------------------------------------------------
-- 3. RPC pública restrita: public.abandon_idempotent_command
--    Coordena pela mesma chave (pg_advisory_xact_lock):
--    - Se a tentativa original estiver em curso, aguarda seu fim;
--    - Se ela concluiu ('completed'), NÃO abandona e devolve o recibo confirmado;
--    - Se não houve commit, registra tombstone imutável ('abandoned') para impedir
--      que qualquer tentativa original atrasada grave posteriormente (P0410).
-- ---------------------------------------------------------------------------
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
  v_tombstone_id uuid;
  v_tombstone_payload jsonb;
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
  if v_command_type not in ('create_acquisition_with_items', 'complete_acquisition_cost_allocation') then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  -- Aguarda qualquer tentativa em curso com a mesma chave antes de decidir.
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
      raise exception 'cannot abandon command registered by another actor'
        using errcode = '42501';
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

  v_tombstone_id := pg_catalog.gen_random_uuid();
  v_tombstone_payload := pg_catalog.jsonb_build_object(
    'abandoned', true,
    'command_type', v_command_type,
    'idempotency_key', v_idempotency_key
  );
  v_tombstone_hash := internal.compute_command_request_hash(v_tombstone_payload);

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
    v_tombstone_id,
    p_company_id,
    v_command_type,
    v_idempotency_key,
    v_actor_user_id,
    'user',
    v_tombstone_hash,
    v_tombstone_payload,
    'abandoned',
    pg_catalog.jsonb_build_object('abandoned', true)
  );

  return query
    select 'abandoned'::text, v_tombstone_id, null::jsonb;
end;
$$;

revoke all on function public.abandon_idempotent_command(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.abandon_idempotent_command(uuid, text, text)
  to authenticated;
