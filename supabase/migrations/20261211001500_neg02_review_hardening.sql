-- NEG-02 · Endurecimento pós-revisão independente (P1.1 e P1.2)
--
-- Migration estritamente aditiva sobre 20261211000100..20261211001400.
-- Preserva integralmente assinaturas, grants, RLS, EST-01..EST-03, FIN-01, NEG-01 e histórico.
--
-- P1.1 — Datas de fatos efetivos:
--   * Bloqueia datas futuras no fuso da empresa (fallback America/Sao_Paulo, idêntico a FIN-01/NEG-01)
--     para delivery_date, initial_receipt.effective_date, initial_charge_settlements[].effective_date
--     (confirm_sale), effective_date em record_sale_receipt e effective_date em record_sale_charge_settlement.
--   * Bloqueia saída/entrega anterior à data de entrada real conhecida da unidade (inventory_items.entry_date),
--     tanto em venda direta/kit quanto em conversão de reserva, sem presumir data quando entry_date for nula.
--   * Preserva vencimentos futuros válidos, datas de caixa separadas da entrega, retroativos consistentes
--     e replay idempotente de comandos já concluídos.
--
-- P1.2 — Previsões acima do saldo e falsa inadimplência:
--   * Permite recebimento sem vínculo até o saldo não comprometido com previsões em aberto e exige
--     seleção explícita da parcela acima dele, tanto em confirm_sale quanto em record_sale_receipt sob lock.
--   * Em query_company_sales e get_sale_detail, deriva saldo efetivo e inadimplência de parcelas limitado
--     ao saldo real da venda (incluindo registros anteriores à 001500 com agenda incompatível), sem inventar
--     vínculos históricos em sale_receipts/sale_installments, excluindo vendas quitadas do filtro de vencidas
--     e impedindo exibição de cobrança acima do saldo.

-- ---------------------------------------------------------------------------
-- 1. RPC 1 endurecida: public.confirm_sale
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
-- 2. RPC 2 endurecida: public.record_sale_receipt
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
  v_timezone text;
  v_today date;
  v_now timestamptz := pg_catalog.now();
  v_withheld_fee bigint;
  v_withheld_freight bigint;
  v_net_cash_inflow bigint;
  v_method text;
  v_notes text;
  v_request_payload jsonb;
  v_begin record;
  v_sale record;
  v_fee_charge record;
  v_freight_charge record;
  v_fee_charge_id uuid := null;
  v_freight_charge_id uuid := null;
  v_receivable_remaining_before bigint;
  v_total_inst_raw_remaining numeric := 0;
  v_unscheduled_remaining numeric := 0;
  v_selected_inst_eff_remaining bigint;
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

  -- P1.1: resolve data de negócio no fuso da empresa (fallback America/Sao_Paulo) e bloqueia data futura
  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_effective_date > v_today then
    raise exception 'effective_date (%) cannot exceed company business_date (%)', p_effective_date, v_today
      using errcode = '22023';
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

  -- P1.2: trava todas as previsões da venda em ordem determinística antes de validar vínculo/saldo livre
  perform inst.id
  from public.sale_installments inst
  where inst.company_id = p_company_id
    and inst.sale_id = p_sale_id
  order by inst.sequence_number asc
  for update;

  select coalesce(pg_catalog.sum(greatest(inst.expected_amount_cents - inst.received_amount_cents, 0)::numeric), 0::numeric)
  into v_total_inst_raw_remaining
  from public.sale_installments inst
  where inst.company_id = p_company_id
    and inst.sale_id = p_sale_id;

  if p_installment_id is null then
    v_unscheduled_remaining := greatest(v_receivable_remaining_before::numeric - v_total_inst_raw_remaining, 0::numeric);
    if p_gross_amount_cents::numeric > v_unscheduled_remaining then
      raise exception 'unlinked_receipt_exceeds_unscheduled_balance: receipt without installment_id (%) exceeds unscheduled receivable balance (%)',
        p_gross_amount_cents, v_unscheduled_remaining::bigint
        using errcode = '22023';
    end if;
  else
    with inst_raw as (
      select
        inst.id,
        inst.due_date,
        inst.sequence_number,
        greatest(inst.expected_amount_cents - inst.received_amount_cents, 0)::bigint as raw_rem
      from public.sale_installments inst
      where inst.company_id = p_company_id
        and inst.sale_id = p_sale_id
    ),
    inst_calc as (
      select
        r.id,
        r.raw_rem,
        pg_catalog.sum(r.raw_rem::numeric) over () as total_raw_rem,
        pg_catalog.sum(r.raw_rem::numeric) over (
          order by r.due_date asc, r.sequence_number asc, r.id asc
          rows between unbounded preceding and current row
        ) - r.raw_rem::numeric as prev_cum_raw_rem
      from inst_raw r
    )
    select (
      c.raw_rem::numeric - least(
        c.raw_rem::numeric,
        greatest(
          greatest(c.total_raw_rem - v_receivable_remaining_before::numeric, 0::numeric) - c.prev_cum_raw_rem,
          0::numeric
        )
      )
    )::bigint
    into v_selected_inst_eff_remaining
    from inst_calc c
    where c.id = p_installment_id;

    if not found then
      raise exception 'sale installment % not found for sale %', p_installment_id, p_sale_id
        using errcode = '23503';
    end if;

    if p_gross_amount_cents > v_selected_inst_eff_remaining then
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
-- 3. RPC 3 endurecida: public.record_sale_charge_settlement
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
  v_timezone text;
  v_today date;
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

  -- P1.1: resolve data de negócio no fuso da empresa (fallback America/Sao_Paulo) e bloqueia data futura
  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (v_now at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (v_now at time zone v_timezone)::date;
  end;

  if p_effective_date > v_today then
    raise exception 'effective_date (%) cannot exceed company business_date (%)', p_effective_date, v_today
      using errcode = '22023';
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
-- 4. RPC 4 endurecida (leitura SECURITY INVOKER): public.query_company_sales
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
      with inst_raw as (
        select
          inst.id,
          inst.due_date,
          inst.sequence_number,
          greatest(inst.expected_amount_cents - inst.received_amount_cents, 0)::bigint as raw_rem
        from public.sale_installments inst
        where inst.company_id = s.company_id
          and inst.sale_id = s.id
      ),
      inst_calc as (
        select
          r.id,
          r.due_date,
          r.raw_rem,
          pg_catalog.sum(r.raw_rem::numeric) over () as total_raw_rem,
          pg_catalog.sum(r.raw_rem::numeric) over (
            order by r.due_date asc, r.sequence_number asc, r.id asc
            rows between unbounded preceding and current row
          ) - r.raw_rem::numeric as prev_cum_raw_rem
        from inst_raw r
      ),
      inst_eff as (
        select
          c.due_date,
          (
            c.raw_rem::numeric - least(
              c.raw_rem::numeric,
              greatest(
                greatest(
                  c.total_raw_rem - (s.charged_amount_cents - (s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents))::numeric,
                  0::numeric
                ) - c.prev_cum_raw_rem,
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
        ) as next_due_date
      from inst_eff ie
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
        or (v_rec_filter = 'overdue' and b.receivable_remaining_cents > 0 and b.overdue_installment_count > 0)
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
        'overdue_receivable_count', pg_catalog.count(*) filter (where b.receivable_remaining_cents > 0 and b.overdue_installment_count > 0)::integer,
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
-- 5. RPC 5 endurecida (leitura SECURITY INVOKER): public.get_sale_detail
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
