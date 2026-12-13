-- EST-03 (revisão): Endurecimento aditivo das validações obrigatórias de avaria
-- e do limite numérico seguro (9007199254740991 centavos) para a soma de custo
-- atribuído + custos diretos pré-venda tanto no registro técnico quanto na
-- conclusão de alocação pendente (ordem direta, inversa e concorrente).
--
-- Migration estritamente aditiva sobre 20261211000100..20261211000900.
-- Preserva RLS, triggers append-only, contratos das RPCs e leitura dos registros válidos.

-- ---------------------------------------------------------------------------
-- 1. Triggers internos de defesa em profundidade para o teto seguro do custo
--    total unitário (allocated_cost_cents + sum(item_cost_entries.amount_cents))
-- ---------------------------------------------------------------------------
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
  if new.allocated_cost_cents is null then
    return new;
  end if;

  select coalesce(pg_catalog.sum(ce.amount_cents), 0)
  into v_direct_sum
  from public.item_cost_entries ce
  where ce.company_id = new.company_id
    and ce.item_id = new.id;

  if (new.allocated_cost_cents::numeric + v_direct_sum) > c_max_safe_cents then
    raise exception 'accumulated unit cost exceeds safe integer range'
      using errcode = '22023';
  end if;

  return new;
end;
$$;

revoke all on function internal.validate_inventory_item_total_cost_limit()
  from public, anon, authenticated;

drop trigger if exists trg_inventory_items_validate_total_cost_limit on public.inventory_items;

-- Nomeado com prefixo 'validate' (após 'prevent'/'protect') para preservar a ordem
-- dos triggers de imutabilidade e proteção de custo confirmado (42501).
create trigger trg_inventory_items_validate_total_cost_limit
  before insert or update of allocated_cost_cents on public.inventory_items
  for each row
  execute function internal.validate_inventory_item_total_cost_limit();

create or replace function internal.validate_cost_entry_total_cost_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant numeric := 9007199254740991;
  v_allocated bigint;
  v_direct_sum numeric;
begin
  select i.allocated_cost_cents
  into v_allocated
  from public.inventory_items i
  where i.company_id = new.company_id
    and i.id = new.item_id
  for update;

  select coalesce(pg_catalog.sum(ce.amount_cents), 0)
  into v_direct_sum
  from public.item_cost_entries ce
  where ce.company_id = new.company_id
    and ce.item_id = new.item_id;

  if (v_direct_sum + new.amount_cents::numeric) > c_max_safe_cents
    or (
      v_allocated is not null
      and (v_allocated::numeric + v_direct_sum + new.amount_cents::numeric) > c_max_safe_cents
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

drop trigger if exists trg_item_cost_entries_validate_total_cost_limit on public.item_cost_entries;

create trigger trg_item_cost_entries_validate_total_cost_limit
  before insert on public.item_cost_entries
  for each row
  execute function internal.validate_cost_entry_total_cost_limit();

-- ---------------------------------------------------------------------------
-- 2. public.record_inventory_item_technical_event — endurece validação de
--    campos obrigatórios de avaria (eliminando falhas NULL NOT IN (...)) e
--    mantém verificação exata em numeric do limite acumulado de custo unitário.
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
    i.version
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
      and ce.item_id = p_item_id;

    if (v_existing_direct_sum + p_direct_cost_cents::numeric) > c_max_safe_cents::numeric
      or (
        v_item.allocated_cost_cents is not null
        and (
          v_item.allocated_cost_cents::numeric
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
    'cost_entry_id', v_cost_entry_id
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
    and ce.item_id = p_item_id;

  if v_item.allocated_cost_cents is not null then
    v_total_cost_cents := v_item.allocated_cost_cents + coalesce(v_direct_cost_sum, 0);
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
-- 3. public.complete_acquisition_cost_allocation — valida a soma de custo
--    atribuído + custos diretos pré-venda já registrados sob lock FOR UPDATE
--    de todas as unidades da aquisição, antes de qualquer escrita.
--    Preserva assinatura, contrato de retorno e todas as regras da EST-01.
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

  -- Bloqueia aquisição e todas as unidades vinculadas em ordem determinística.
  select
    a.id,
    a.title,
    a.status,
    a.competence_date,
    a.contracted_amount_cents,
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

  -- Lock determinístico em todas as unidades da aquisição.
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
    if v_manual_sum <> v_acq.contracted_amount_cents::numeric then
      raise exception 'manual allocation sum (%) does not match contracted_amount_cents (%)',
        v_manual_sum, v_acq.contracted_amount_cents
        using errcode = '22023';
    end if;
    v_final_costs := v_manual_costs;
  else
    v_final_costs := internal.allocate_cost_proportional(v_acq.contracted_amount_cents, v_weights);
  end if;

  -- Valida o teto numérico seguro da soma (custo atribuído + custos diretos já registrados)
  -- para todas as unidades antes de qualquer mutação.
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
    'cost_allocation_method', p_allocation_mode,
    'cost_allocated_at', v_now,
    'allocation_status', 'allocated',
    'item_count', v_entry_count,
    'allocated_total_cents', v_acq.contracted_amount_cents,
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
