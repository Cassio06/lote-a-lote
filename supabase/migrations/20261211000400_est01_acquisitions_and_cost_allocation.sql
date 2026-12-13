-- EST-01: Aquisições, unidades físicas individuais e alocação inicial de custo (D-04).
-- Migration estritamente aditiva sobre FND-02 (20261211000100) e FND-03 (20261211000200, 20261211000300).
-- Não antecipa D-05 (custos diretos na base), FIN-01 (obrigações/pagamentos/caixa), EST-02, EST-03 ou NEG.

-- ---------------------------------------------------------------------------
-- 1. Metadados aditivos de alocação inicial em public.acquisitions e proteção
--    do histórico de custos confirmados
-- ---------------------------------------------------------------------------
alter table public.acquisitions
  add column if not exists cost_allocation_method text
    check (cost_allocation_method is null or cost_allocation_method in ('manual', 'proportional')),
  add column if not exists cost_allocated_at timestamptz;

alter table public.acquisitions
  add constraint acquisitions_cost_allocation_consistency_check check (
    (cost_allocation_method is null and cost_allocated_at is null)
    or (
      cost_allocation_method is not null
      and cost_allocated_at is not null
      and contracted_amount_cents is not null
    )
  );

-- Protege o histórico de custos confirmados na aquisição contra mutação silenciosa.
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
    then
      raise exception 'confirmed cost allocation on acquisition % is immutable', old.id
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function internal.protect_confirmed_acquisition_cost() from public, anon, authenticated;

create trigger trg_acquisitions_protect_confirmed_cost
  before update on public.acquisitions
  for each row
  execute function internal.protect_confirmed_acquisition_cost();

-- Protege o custo alocado confirmado da unidade física contra sobrescrita silenciosa.
create or replace function internal.protect_confirmed_item_allocated_cost()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.allocated_cost_cents is not null
    and new.allocated_cost_cents is distinct from old.allocated_cost_cents
  then
    raise exception 'confirmed allocated_cost_cents on inventory_item % is immutable', old.id
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function internal.protect_confirmed_item_allocated_cost() from public, anon, authenticated;

create trigger trg_inventory_items_protect_confirmed_cost
  before update on public.inventory_items
  for each row
  execute function internal.protect_confirmed_item_allocated_cost();

-- ---------------------------------------------------------------------------
-- 2. Contador interno de SKU por empresa (garante SKUs únicos mesmo para
--    componentes idênticos e sob concorrência)
-- ---------------------------------------------------------------------------
create table internal.company_sku_counters (
  company_id uuid primary key references public.companies(id) on delete restrict,
  last_number bigint not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default pg_catalog.now()
);

alter table internal.company_sku_counters enable row level security;
alter table internal.company_sku_counters force row level security;
revoke all on table internal.company_sku_counters from public, anon, authenticated;

create or replace function internal.next_inventory_sku(
  p_company_id uuid,
  p_category text
)
returns text
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_clean_prefix text;
  v_prefix text;
  v_seq bigint;
  v_candidate text;
begin
  v_clean_prefix := pg_catalog.upper(
    pg_catalog.regexp_replace(coalesce(p_category, ''), '[^A-Za-z0-9]+', '', 'g')
  );
  v_prefix := case
    when pg_catalog.char_length(v_clean_prefix) >= 3 then pg_catalog.left(v_clean_prefix, 4)
    when pg_catalog.char_length(v_clean_prefix) > 0 then v_clean_prefix
    else 'UNI'
  end;

  loop
    insert into internal.company_sku_counters (company_id, last_number, updated_at)
    values (p_company_id, 1, pg_catalog.now())
    on conflict (company_id) do update
      set last_number = internal.company_sku_counters.last_number + 1,
          updated_at = pg_catalog.now()
    returning last_number into v_seq;

    v_candidate := v_prefix || '-' || pg_catalog.lpad(v_seq::text, 4, '0');

    exit when not exists (
      select 1
      from public.inventory_items i
      where i.company_id = p_company_id
        and pg_catalog.lower(i.sku) = pg_catalog.lower(v_candidate)
    );
  end loop;

  return v_candidate;
end;
$$;

revoke all on function internal.next_inventory_sku(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Validadores internos de inteiros seguros em centavos e rateio proporcional
--    pelo método do maior resto com desempate determinístico na ordem das unidades
-- ---------------------------------------------------------------------------
create or replace function internal.parse_jsonb_safe_bigint(
  p_value jsonb,
  p_field_name text,
  p_min bigint,
  p_max bigint
)
returns bigint
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_text text;
  v_num numeric;
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'number' then
    raise exception '% must be an exact integer number', p_field_name
      using errcode = '22023';
  end if;

  v_text := p_value::text;
  if v_text !~ '^-?[0-9]+$' then
    raise exception '% must be an exact integer without fractional part or scientific notation', p_field_name
      using errcode = '22023';
  end if;

  v_num := v_text::numeric;
  if v_num < p_min::numeric or v_num > p_max::numeric then
    raise exception '% is out of allowed integer range [%..%]', p_field_name, p_min, p_max
      using errcode = '22023';
  end if;

  return v_num::bigint;
end;
$$;

revoke all on function internal.parse_jsonb_safe_bigint(jsonb, text, bigint, bigint)
  from public, anon, authenticated;

create or replace function internal.allocate_cost_proportional(
  p_total_cents bigint,
  p_weights bigint[]
)
returns bigint[]
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  c_max_safe_cents constant bigint := 9007199254740991;
  v_count integer;
  v_weight_sum numeric := 0;
  v_base_sum bigint := 0;
  v_residual bigint;
  v_result bigint[];
  v_remainders numeric[];
  v_numerator numeric;
  v_base bigint;
  v_idx integer;
  v_rec record;
  v_assigned integer := 0;
  v_check_sum bigint := 0;
begin
  if p_total_cents is null or p_total_cents < 0 or p_total_cents > c_max_safe_cents then
    raise exception 'total_cents must be between 0 and %', c_max_safe_cents
      using errcode = '22023';
  end if;

  if p_weights is null or pg_catalog.array_ndims(p_weights) <> 1 then
    raise exception 'weights must be a non-empty 1D array of positive integers'
      using errcode = '22023';
  end if;

  v_count := pg_catalog.array_length(p_weights, 1);
  if v_count is null or v_count < 1 then
    raise exception 'weights must contain at least one positive value'
      using errcode = '22023';
  end if;

  for v_idx in 1..v_count loop
    if p_weights[v_idx] is null or p_weights[v_idx] < 1 or p_weights[v_idx] > c_max_safe_cents then
      raise exception 'allocation weight at position % must be a positive integer between 1 and %',
        v_idx, c_max_safe_cents
        using errcode = '22023';
    end if;
    v_weight_sum := v_weight_sum + p_weights[v_idx]::numeric;
  end loop;

  v_result := pg_catalog.array_fill(0::bigint, array[v_count]);
  v_remainders := pg_catalog.array_fill(0::numeric, array[v_count]);

  for v_idx in 1..v_count loop
    v_numerator := p_total_cents::numeric * p_weights[v_idx]::numeric;
    v_base := pg_catalog.trunc(v_numerator / v_weight_sum)::bigint;
    v_result[v_idx] := v_base;
    v_remainders[v_idx] := pg_catalog.mod(v_numerator, v_weight_sum);
    v_base_sum := v_base_sum + v_base;
  end loop;

  v_residual := p_total_cents - v_base_sum;

  if v_residual > 0 then
    for v_rec in
      select gs as pos, v_remainders[gs] as rem
      from pg_catalog.generate_series(1, v_count) as gs
      order by v_remainders[gs] desc, gs asc
    loop
      exit when v_assigned >= v_residual;
      v_result[v_rec.pos] := v_result[v_rec.pos] + 1;
      v_assigned := v_assigned + 1;
    end loop;
  end if;

  for v_idx in 1..v_count loop
    v_check_sum := v_check_sum + v_result[v_idx];
  end loop;

  if v_check_sum <> p_total_cents then
    raise exception 'proportional allocation sum mismatch (% <> %)', v_check_sum, p_total_cents
      using errcode = '22000';
  end if;

  return v_result;
end;
$$;

revoke all on function internal.allocate_cost_proportional(bigint, bigint[])
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. RPC pública restrita: public.create_acquisition_with_items
--    Cria aquisição, unidades físicas individuais, eventos de entrada e registro
--    idempotente na mesma transação atômica.
-- ---------------------------------------------------------------------------
create or replace function public.create_acquisition_with_items(
  p_company_id uuid,
  p_idempotency_key text,
  p_acquisition_type text,
  p_title text,
  p_competence_date date,
  p_contracted_amount_cents bigint,
  p_allocation_mode text,
  p_items jsonb,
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
  c_max_items constant integer := 200;
  v_actor_user_id uuid;
  v_title text;
  v_notes text;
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
  if pg_catalog.char_length(v_title) not between 1 and 160 then
    raise exception 'title must have between 1 and 160 non-blank characters'
      using errcode = '22023';
  end if;

  if p_competence_date is null then
    raise exception 'competence_date is required'
      using errcode = '22023';
  end if;

  v_notes := nullif(pg_catalog.btrim(coalesce(p_notes, '')), '');
  if v_notes is not null and pg_catalog.char_length(v_notes) > 2000 then
    raise exception 'notes cannot exceed 2000 characters'
      using errcode = '22023';
  end if;

  if p_allocation_mode is null or p_allocation_mode not in ('manual', 'proportional', 'pending', 'unknown_cost') then
    raise exception 'invalid allocation_mode: %', coalesce(p_allocation_mode, '<null>')
      using errcode = '22023';
  end if;

  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be a non-empty JSON array'
      using errcode = '22023';
  end if;

  v_item_count := pg_catalog.jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > c_max_items then
    raise exception 'items must contain between 1 and % units', c_max_items
      using errcode = '22023';
  end if;

  if p_acquisition_type = 'single_item' and v_item_count <> 1 then
    raise exception 'single_item acquisition must contain exactly 1 unit'
      using errcode = '22023';
  end if;

  if p_allocation_mode = 'unknown_cost' then
    if p_contracted_amount_cents is not null then
      raise exception 'unknown_cost mode requires contracted_amount_cents to be null'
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

  -- Normaliza e valida todas as unidades antes de abrir a execução idempotente.
  for v_idx in 1..v_item_count loop
    v_item := p_items -> (v_idx - 1);
    if v_item is null or pg_catalog.jsonb_typeof(v_item) <> 'object' then
      raise exception 'item at position % must be a JSON object', v_idx
        using errcode = '22023';
    end if;

    v_item_title := pg_catalog.btrim(coalesce(v_item ->> 'title', ''));
    if pg_catalog.char_length(v_item_title) not between 1 and 160 then
      raise exception 'item % title must have between 1 and 160 non-blank characters', v_idx
        using errcode = '22023';
    end if;

    v_item_category := pg_catalog.btrim(coalesce(v_item ->> 'category', ''));
    if pg_catalog.char_length(v_item_category) not between 1 and 80 then
      raise exception 'item % category must have between 1 and 80 non-blank characters', v_idx
        using errcode = '22023';
    end if;

    v_item_sku := nullif(pg_catalog.btrim(coalesce(v_item ->> 'sku', '')), '');
    if v_item_sku is not null and pg_catalog.char_length(v_item_sku) > 64 then
      raise exception 'item % sku cannot exceed 64 characters', v_idx
        using errcode = '22023';
    end if;

    v_item_brand := nullif(pg_catalog.btrim(coalesce(v_item ->> 'brand', '')), '');
    if v_item_brand is not null and pg_catalog.char_length(v_item_brand) > 80 then
      raise exception 'item % brand cannot exceed 80 characters', v_idx
        using errcode = '22023';
    end if;

    v_item_model := nullif(pg_catalog.btrim(coalesce(v_item ->> 'model', '')), '');
    if v_item_model is not null and pg_catalog.char_length(v_item_model) > 120 then
      raise exception 'item % model cannot exceed 120 characters', v_idx
        using errcode = '22023';
    end if;

    v_item_serial := nullif(pg_catalog.btrim(coalesce(v_item ->> 'serial_number', '')), '');
    if v_item_serial is not null and pg_catalog.char_length(v_item_serial) > 120 then
      raise exception 'item % serial_number cannot exceed 120 characters', v_idx
        using errcode = '22023';
    end if;

    v_item_condition := coalesce(nullif(pg_catalog.btrim(coalesce(v_item ->> 'condition', '')), ''), 'used');
    if v_item_condition not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown') then
      raise exception 'item % has invalid condition: %', v_idx, v_item_condition
        using errcode = '22023';
    end if;

    v_item_notes := nullif(pg_catalog.btrim(coalesce(v_item ->> 'notes', '')), '');
    if v_item_notes is not null and pg_catalog.char_length(v_item_notes) > 1000 then
      raise exception 'item % notes cannot exceed 1000 characters', v_idx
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
      -- pending ou unknown_cost: nenhum custo alocado nem peso deve ser preenchido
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

  v_request_payload := pg_catalog.jsonb_build_object(
    'acquisition_type', p_acquisition_type,
    'title', v_title,
    'competence_date', p_competence_date,
    'contracted_amount_cents', p_contracted_amount_cents,
    'allocation_mode', p_allocation_mode,
    'notes', v_notes,
    'items', v_normalized_items
  );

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
    if v_manual_sum <> p_contracted_amount_cents::numeric then
      raise exception 'manual allocation sum (%) does not match contracted_amount_cents (%)',
        v_manual_sum, p_contracted_amount_cents
        using errcode = '22023';
    end if;
    v_final_costs := v_manual_costs;
    v_cost_method := 'manual';
    v_cost_allocated_at := pg_catalog.now();
    v_allocation_status := 'allocated';
  elsif p_allocation_mode = 'proportional' then
    v_final_costs := internal.allocate_cost_proportional(p_contracted_amount_cents, v_weights);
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

  v_response := pg_catalog.jsonb_build_object(
    'acquisition_id', v_acquisition_id,
    'company_id', p_company_id,
    'acquisition_type', p_acquisition_type,
    'title', v_title,
    'competence_date', p_competence_date,
    'contracted_amount_cents', p_contracted_amount_cents,
    'cost_allocation_method', v_cost_method,
    'cost_allocated_at', v_cost_allocated_at,
    'allocation_status', v_allocation_status,
    'item_count', v_item_count,
    'allocated_total_cents', case
      when v_allocation_status = 'allocated' then p_contracted_amount_cents
      else null
    end,
    'items', v_response_items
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
  uuid, text, text, text, date, bigint, text, jsonb, text
) from public, anon, authenticated;

grant execute on function public.create_acquisition_with_items(
  uuid, text, text, text, date, bigint, text, jsonb, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC pública restrita: public.complete_acquisition_cost_allocation
--    Conclui a primeira alocação pendente de uma aquisição de forma atômica,
--    idempotente e auditável, preservando custos já confirmados.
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
