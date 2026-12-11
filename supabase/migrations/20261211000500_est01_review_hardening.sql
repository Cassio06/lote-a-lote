-- EST-01 (revisão): Endurecimento de SKU > 9.999, consulta paginada/agregada completa
-- sem truncamento em 1.000 linhas e reconciliação de resultado incerto por chave idempotente.
-- Migration aditiva sobre 20261211000400_est01_acquisitions_and_cost_allocation.sql.

-- ---------------------------------------------------------------------------
-- 1. Corrige geração de SKU para preservar todos os dígitos após 9.999
--    (mínimo de 4 dígitos, sem truncamento por lpad).
-- ---------------------------------------------------------------------------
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
  v_seq_text text;
  v_padded_seq text;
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

    v_seq_text := v_seq::text;
    v_padded_seq := case
      when pg_catalog.char_length(v_seq_text) < 4
        then pg_catalog.lpad(v_seq_text, 4, '0')
      else v_seq_text
    end;

    v_candidate := v_prefix || '-' || v_padded_seq;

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
-- 2. RPC pública restrita somente leitura: public.get_idempotent_command_result
--    Permite reconciliar resultado incerto após perda de resposta ou recarga,
--    restrita à empresa autorizada e ao próprio ator autenticado (auth.uid()).
-- ---------------------------------------------------------------------------
create or replace function public.get_idempotent_command_result(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  found boolean,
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

  select
    ce.id,
    ce.response_payload
  into v_row
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor_user_id;

  if found then
    return query
      select true, v_row.id, v_row.response_payload;
    return;
  end if;

  return query
    select false, null::uuid, null::jsonb;
end;
$$;

revoke all on function public.get_idempotent_command_result(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.get_idempotent_command_result(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 3. RPC pública restrita somente leitura: public.list_company_acquisitions_summary
--    Retorna páginas de aquisições com agregação completa das unidades no banco
--    (sem truncamento em 1.000 unidades nem URL com lista de IDs), respeitando
--    RLS da sessão autenticada (SECURITY INVOKER).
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
  total_acquisitions bigint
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
      count(*) over()::bigint as total_acquisitions
    from public.acquisitions a
    left join lateral (
      select
        count(*)::bigint as item_count,
        count(*) filter (where i.allocated_cost_cents is not null)::bigint as allocated_item_count,
        sum(i.allocated_cost_cents)::bigint as allocated_sum_cents
      from public.inventory_items i
      where i.company_id = a.company_id
        and i.origin_acquisition_id = a.id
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
