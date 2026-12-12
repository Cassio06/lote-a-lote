-- BI-01: Leitores somente leitura no Supabase/PostgreSQL para métricas mensais
-- nas fontes operacional (NEG-02/NEG-03/NEG-04/FIN-01) e legada (MIG-02).
--
-- Migration estritamente aditiva sobre 20261211002000_neg04_sale_adjustments_and_refunds.sql:
-- - Somente leitura: não cria comandos de escrita, não cria comando de fechamento de mês,
--   não altera tabelas existentes, não introduz dedução de despesas gerais nem limiar de ranking (D-19).
-- - Mantém fontes operacional e legada separadas; a visão conciliada continua indisponível até MIG-03.
-- - Usa SECURITY INVOKER + validação explícita de sessão autenticada, vínculo ativo na empresa
--   e intervalo mensal (máximo de 120 meses), sem paginação/LIMIT sobre totais exatos.
-- - Serializa todos os valores monetários em centavos exatos como texto decimal (`::text`).
-- - Para atribuição verificável de kits, retorna o conjunto completo de linhas (`public.sale_lines`)
--   de todos os `sale_id` referidos na janela (vendas, ajustes, recuperações e caixa), inclusive
--   quando a venda original ocorreu em competência anterior à janela consultada.

-- =============================================================================
-- 1. Índices aditivos de leitura por empresa e competência/data efetiva
-- =============================================================================

create index if not exists idx_sale_lines_company_competence
  on public.sale_lines (company_id, competence_year, competence_month, sale_id);

create index if not exists idx_sale_adjustments_company_competence
  on public.sale_adjustments (company_id, competence_year, competence_month, id);

create index if not exists idx_sale_charge_recoveries_company_competence
  on public.sale_charge_recoveries (company_id, competence_year, competence_month, id);

create index if not exists idx_cash_entries_company_effective_date
  on public.cash_entries (company_id, effective_date, id);

create index if not exists idx_financial_obligations_company_general_expense_competence
  on public.financial_obligations (company_id, competence_date, id)
  where obligation_origin = 'general_expense' and status <> 'cancelled';

create index if not exists idx_legacy_period_expenses_company_period
  on public.legacy_period_expenses (company_id, competence_year, competence_month, id);

-- =============================================================================
-- 2. RPC somente leitura: fonte operacional da BI-01
-- =============================================================================

create or replace function public.query_bi01_operational_dataset(
  p_company_id uuid,
  p_start_month text,
  p_end_month text,
  p_include_cash_series boolean default true,
  p_acquisition_id uuid default null,
  p_category text default null,
  p_condition text default null,
  p_sales_channel text default null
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
  v_start_year integer;
  v_start_month integer;
  v_end_year integer;
  v_end_month integer;
  v_start_idx integer;
  v_end_idx integer;
  v_start_date date;
  v_end_date date;
  v_include_cash boolean;
  v_category_trimmed text;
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
    raise exception 'active company membership required for analytics query'
      using errcode = '42501';
  end if;

  if p_start_month is null or pg_catalog.btrim(p_start_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'start_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  if p_end_month is null or pg_catalog.btrim(p_end_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'end_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  v_start_year := pg_catalog.substr(pg_catalog.btrim(p_start_month), 1, 4)::integer;
  v_start_month := pg_catalog.substr(pg_catalog.btrim(p_start_month), 6, 2)::integer;
  v_end_year := pg_catalog.substr(pg_catalog.btrim(p_end_month), 1, 4)::integer;
  v_end_month := pg_catalog.substr(pg_catalog.btrim(p_end_month), 6, 2)::integer;

  if v_start_year not between 1970 and 2100 or v_end_year not between 1970 and 2100 then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  v_start_idx := v_start_year * 12 + (v_start_month - 1);
  v_end_idx := v_end_year * 12 + (v_end_month - 1);

  if v_start_idx > v_end_idx then
    raise exception 'start_month cannot exceed end_month'
      using errcode = '22023';
  end if;

  if (v_end_idx - v_start_idx + 1) > 120 then
    raise exception 'month span cannot exceed 120 months'
      using errcode = '22023';
  end if;

  v_category_trimmed := nullif(pg_catalog.btrim(coalesce(p_category, '')), '');
  if v_category_trimmed is not null and pg_catalog.char_length(v_category_trimmed) > 120 then
    raise exception 'category filter exceeds 120 characters'
      using errcode = '22023';
  end if;

  if p_condition is not null and p_condition not in (
    'new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown'
  ) then
    raise exception 'invalid condition filter'
      using errcode = '22023';
  end if;

  if p_sales_channel is not null and p_sales_channel not in (
    'direct_local', 'whatsapp', 'olx', 'mercado_livre', 'marketplace_other', 'instagram', 'referral', 'other'
  ) then
    raise exception 'invalid sales_channel filter'
      using errcode = '22023';
  end if;

  -- `p_acquisition_id` é validado como UUID tipado pelo parâmetro da função; a filtragem
  -- final do recorte ocorre preservando o fato completo das vendas referidas para atribuição de kits.

  v_start_date := pg_catalog.make_date(v_start_year, v_start_month, 1);
  v_end_date := (pg_catalog.make_date(v_end_year, v_end_month, 1) + interval '1 month' - interval '1 day')::date;
  v_include_cash := coalesce(p_include_cash_series, true);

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

  with window_sale_ids as (
    select distinct sl.sale_id
    from public.sale_lines sl
    where sl.company_id = p_company_id
      and (sl.competence_year * 12 + (sl.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_adjustments as (
    select
      sa.id,
      sa.sale_id,
      sa.adjustment_kind,
      sa.effective_date,
      sa.competence_year,
      sa.competence_month,
      sa.revenue_adjustment_cents,
      sa.cancelled_receivable_cents,
      sa.cost_completeness,
      sa.reintegrated_cost_cents,
      sa.profit_impact_cents,
      sa.reason
    from public.sale_adjustments sa
    where sa.company_id = p_company_id
      and (sa.competence_year * 12 + (sa.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_recoveries as (
    select
      r.id,
      r.sale_id,
      r.charge_id,
      r.charge_kind,
      r.effective_date,
      r.competence_year,
      r.competence_month,
      r.amount_cents,
      r.reason,
      r.credit_reference
    from public.sale_charge_recoveries r
    where r.company_id = p_company_id
      and (r.competence_year * 12 + (r.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_disposals as (
    select
      d.event_id,
      d.item_id,
      i.sku,
      i.title,
      i.category,
      i.condition,
      d.cycle_number,
      i.origin_acquisition_id,
      d.disposal_date,
      d.competence_year,
      d.competence_month,
      d.cost_state,
      d.management_loss_cents,
      coalesce(
        d.reason_note,
        case d.reason_code
          when 'irreparable_defect' then 'Defeito sem reparo'
          when 'physical_damage' then 'Dano físico'
          when 'obsolete' then 'Obsolescência'
          when 'lost_or_theft' then 'Perda ou furto'
          else 'Outro motivo'
        end
      ) as reason
    from public.inventory_item_disposals d
    join public.inventory_items i
      on i.company_id = d.company_id
     and i.id = d.item_id
    where d.company_id = p_company_id
      and (d.competence_year * 12 + (d.competence_month - 1)) between v_start_idx and v_end_idx
  ),
  window_cash_entries as (
    select
      ce.id,
      ce.effective_date,
      ce.entry_direction,
      ce.entry_origin,
      ce.amount_cents,
      ce.reconciliation_status,
      ce.origin_acquisition_id,
      ce.origin_reservation_id,
      ce.origin_sale_id,
      ce.origin_exchange_id,
      ce.origin_item_id,
      ce.obligation_id,
      ce.sale_receipt_id,
      ce.sale_refund_id,
      ce.sale_charge_settlement_id,
      ce.sale_charge_recovery_id,
      ce.reservation_payment_id,
      ce.reservation_refund_id,
      ce.exchange_boot_settlement_id
    from public.cash_entries ce
    where v_include_cash = true
      and ce.company_id = p_company_id
      and ce.effective_date between v_start_date and v_end_date
  ),
  window_general_expenses as (
    select
      o.id,
      o.competence_date,
      extract(year from o.competence_date)::integer as competence_year,
      extract(month from o.competence_date)::integer as competence_month,
      o.original_amount_cents,
      o.description
    from public.financial_obligations o
    where o.company_id = p_company_id
      and o.obligation_origin = 'general_expense'
      and o.status <> 'cancelled'
      and o.competence_date between v_start_date and v_end_date
  ),
  -- Conjunto completo de vendas referenciadas na janela (incluindo vendas fora da janela de
  -- competência referidas por ajustes, recuperações ou recebimentos de caixa posteriores).
  referred_sale_ids as (
    select sale_id from window_sale_ids
    union
    select sale_id from window_adjustments
    union
    select sale_id from window_recoveries
    union
    select origin_sale_id as sale_id from window_cash_entries where origin_sale_id is not null
  ),
  referred_sale_lines as (
    select
      sl.id as sale_line_id,
      sl.sale_id,
      sl.line_order,
      sl.item_id,
      sl.sku,
      sl.title,
      sl.category,
      sl.condition,
      sl.item_cycle_number,
      sl.delivery_date,
      sl.competence_year,
      sl.competence_month,
      s.sales_channel,
      sl.origin_acquisition_id,
      sl.origin_acquisition_title,
      sl.origin_acquisition_competence_date,
      sl.origin_exchange_id,
      sl.gross_amount_cents,
      sl.discount_amount_cents,
      sl.charged_amount_cents,
      sl.fee_amount_cents,
      sl.seller_freight_amount_cents,
      sl.net_revenue_amount_cents,
      sl.cost_state,
      sl.cost_origin,
      sl.allocated_cost_cents,
      sl.direct_cost_cents,
      sl.total_cost_cents,
      sl.profit_cents
    from public.sale_lines sl
    join public.sales s
      on s.company_id = sl.company_id
     and s.id = sl.sale_id
    where sl.company_id = p_company_id
      and sl.sale_id in (select sale_id from referred_sale_ids)
  )
  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'currency_code', 'BRL',
    'sale_units', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'sale_id', u.sale_id,
            'sale_line_id', u.sale_line_id,
            'item_id', u.item_id,
            'sku', u.sku,
            'title', u.title,
            'category', u.category,
            'condition', u.condition,
            'item_cycle_number', u.item_cycle_number,
            'delivery_date', pg_catalog.to_char(u.delivery_date, 'YYYY-MM-DD'),
            'competence_year', u.competence_year,
            'competence_month', u.competence_month,
            'sales_channel', u.sales_channel,
            'origin_acquisition_id', u.origin_acquisition_id,
            'origin_acquisition_title', u.origin_acquisition_title,
            'origin_acquisition_competence_date',
              case
                when u.origin_acquisition_competence_date is null then null
                else pg_catalog.to_char(u.origin_acquisition_competence_date, 'YYYY-MM-DD')
              end,
            'origin_exchange_id', u.origin_exchange_id,
            'gross_amount_cents', u.gross_amount_cents::text,
            'discount_amount_cents', u.discount_amount_cents::text,
            'charged_amount_cents', u.charged_amount_cents::text,
            'fee_amount_cents', u.fee_amount_cents::text,
            'seller_freight_amount_cents', u.seller_freight_amount_cents::text,
            'net_revenue_amount_cents', u.net_revenue_amount_cents::text,
            'cost_state', u.cost_state,
            'cost_origin', u.cost_origin,
            'allocated_cost_cents', u.allocated_cost_cents::text,
            'direct_cost_cents', u.direct_cost_cents::text,
            'total_cost_cents', u.total_cost_cents::text,
            'profit_cents', u.profit_cents::text
          )
          order by u.delivery_date asc, u.sale_id asc, u.line_order asc, u.sale_line_id asc
        )
        from referred_sale_lines u
      ),
      '[]'::jsonb
    ),
    'adjustments', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'adjustment_id', a.id,
            'sale_id', a.sale_id,
            'adjustment_kind', a.adjustment_kind,
            'effective_date', pg_catalog.to_char(a.effective_date, 'YYYY-MM-DD'),
            'competence_year', a.competence_year,
            'competence_month', a.competence_month,
            'revenue_adjustment_cents', a.revenue_adjustment_cents::text,
            'cancelled_receivable_cents', a.cancelled_receivable_cents::text,
            'cost_completeness', a.cost_completeness,
            'reintegrated_cost_cents', a.reintegrated_cost_cents::text,
            'profit_impact_cents', a.profit_impact_cents::text,
            'reason', a.reason,
            'lines', coalesce(
              (
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'sale_line_id', sal.sale_line_id,
                    'item_id', sal.item_id,
                    'origin_acquisition_id', sl.origin_acquisition_id,
                    'physical_return', sal.physical_return,
                    'revenue_adjustment_cents', sal.revenue_adjustment_cents::text,
                    'reintegrated_cost_cents', sal.reintegrated_cost_cents::text,
                    'profit_impact_cents', sal.profit_impact_cents::text
                  )
                  order by sal.sale_line_id asc
                )
                from public.sale_adjustment_lines sal
                join public.sale_lines sl
                  on sl.company_id = sal.company_id
                 and sl.id = sal.sale_line_id
                where sal.company_id = p_company_id
                  and sal.adjustment_id = a.id
              ),
              '[]'::jsonb
            )
          )
          order by a.effective_date asc, a.id asc
        )
        from window_adjustments a
      ),
      '[]'::jsonb
    ),
    'charge_recoveries', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'recovery_id', r.id,
            'sale_id', r.sale_id,
            'charge_id', r.charge_id,
            'charge_kind', r.charge_kind,
            'effective_date', pg_catalog.to_char(r.effective_date, 'YYYY-MM-DD'),
            'competence_year', r.competence_year,
            'competence_month', r.competence_month,
            'amount_cents', r.amount_cents::text,
            'reason', r.reason,
            'credit_reference', r.credit_reference
          )
          order by r.effective_date asc, r.id asc
        )
        from window_recoveries r
      ),
      '[]'::jsonb
    ),
    'disposals', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'event_id', d.event_id,
            'item_id', d.item_id,
            'sku', d.sku,
            'title', d.title,
            'category', d.category,
            'condition', d.condition,
            'cycle_number', d.cycle_number,
            'origin_acquisition_id', d.origin_acquisition_id,
            'disposal_date', pg_catalog.to_char(d.disposal_date, 'YYYY-MM-DD'),
            'competence_year', d.competence_year,
            'competence_month', d.competence_month,
            'cost_state', d.cost_state,
            'managerial_loss_cents', d.management_loss_cents::text,
            'cash_impact_cents', '0',
            'reason', d.reason
          )
          order by d.disposal_date asc, d.event_id asc
        )
        from window_disposals d
      ),
      '[]'::jsonb
    ),
    'cash_entries', case
      when v_include_cash = false then null
      else coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'cash_entry_id', ce.id,
              'effective_date', pg_catalog.to_char(ce.effective_date, 'YYYY-MM-DD'),
              'direction', ce.entry_direction,
              'origin', ce.entry_origin,
              'amount_cents', ce.amount_cents::text,
              'reconciliation_status', ce.reconciliation_status,
              'origin_acquisition_id', ce.origin_acquisition_id,
              'origin_reservation_id', ce.origin_reservation_id,
              'origin_sale_id', ce.origin_sale_id,
              'origin_exchange_id', ce.origin_exchange_id,
              'origin_item_id', ce.origin_item_id,
              'obligation_id', ce.obligation_id,
              'sale_receipt_id', ce.sale_receipt_id,
              'sale_refund_id', ce.sale_refund_id,
              'sale_charge_settlement_id', ce.sale_charge_settlement_id,
              'sale_charge_recovery_id', ce.sale_charge_recovery_id,
              'reservation_payment_id', ce.reservation_payment_id,
              'reservation_refund_id', ce.reservation_refund_id,
              'exchange_boot_settlement_id', ce.exchange_boot_settlement_id
            )
            order by ce.effective_date asc, ce.id asc
          )
          from window_cash_entries ce
        ),
        '[]'::jsonb
      )
    end,
    'general_expenses_reference', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'obligation_id', g.id,
            'competence_date', pg_catalog.to_char(g.competence_date, 'YYYY-MM-DD'),
            'competence_year', g.competence_year,
            'competence_month', g.competence_month,
            'amount_cents', g.original_amount_cents::text,
            'description', g.description
          )
          order by g.competence_date asc, g.id asc
        )
        from window_general_expenses g
      ),
      '[]'::jsonb
    ),
    -- Sem tabela/comando de fechamento mensal (D-19 em aberto): explicita ausência de evidência.
    'period_closings', '[]'::jsonb
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi01_operational_dataset(
  uuid, text, text, boolean, uuid, text, text, text
) from public, anon, authenticated;

grant execute on function public.query_bi01_operational_dataset(
  uuid, text, text, boolean, uuid, text, text, text
) to authenticated;

-- =============================================================================
-- 3. RPC somente leitura: fonte legada (MIG-02) da BI-01
-- =============================================================================

create or replace function public.query_bi01_legacy_dataset(
  p_company_id uuid,
  p_start_month text,
  p_end_month text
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
  v_start_year integer;
  v_start_month integer;
  v_end_year integer;
  v_end_month integer;
  v_start_idx integer;
  v_end_idx integer;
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
    raise exception 'active company membership required for legacy analytics query'
      using errcode = '42501';
  end if;

  if p_start_month is null or pg_catalog.btrim(p_start_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'start_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  if p_end_month is null or pg_catalog.btrim(p_end_month) !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'end_month must follow YYYY-MM format'
      using errcode = '22023';
  end if;

  v_start_year := pg_catalog.substr(pg_catalog.btrim(p_start_month), 1, 4)::integer;
  v_start_month := pg_catalog.substr(pg_catalog.btrim(p_start_month), 6, 2)::integer;
  v_end_year := pg_catalog.substr(pg_catalog.btrim(p_end_month), 1, 4)::integer;
  v_end_month := pg_catalog.substr(pg_catalog.btrim(p_end_month), 6, 2)::integer;

  if v_start_year not between 1970 and 2100 or v_end_year not between 1970 and 2100 then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  v_start_idx := v_start_year * 12 + (v_start_month - 1);
  v_end_idx := v_end_year * 12 + (v_end_month - 1);

  if v_start_idx > v_end_idx then
    raise exception 'start_month cannot exceed end_month'
      using errcode = '22023';
  end if;

  if (v_end_idx - v_start_idx + 1) > 120 then
    raise exception 'month span cannot exceed 120 months'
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

  select pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'currency_code', 'BRL',
    'sales', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'legacy_record_id', ls.id,
            'batch_id', ls.batch_id,
            'canonical_origin_key', ls.canonical_origin_key,
            'file_name', ls.file_name,
            'sheet_name', ls.sheet_name,
            'sheet_index', ls.sheet_index,
            'row_number', ls.row_number,
            'content_sha256', ls.content_sha256,
            'product_name', ls.product_name,
            'normalized_product_name', ls.normalized_product_name,
            'date_precision', ls.date_precision,
            'business_date',
              case
                when ls.business_date is null then null
                else pg_catalog.to_char(ls.business_date, 'YYYY-MM-DD')
              end,
            'competence_year', ls.competence_year,
            'competence_month', ls.competence_month,
            'quantity', ls.quantity,
            'unit_cost_cents', ls.unit_cost_cents::text,
            'unit_sale_price_cents', ls.unit_sale_price_cents::text,
            'total_cost_cents', ls.total_cost_cents::text,
            'total_revenue_cents', ls.total_revenue_cents::text,
            'unit_cost_zero_confirmed', ls.unit_cost_zero_confirmed,
            'unit_sale_price_zero_confirmed', ls.unit_sale_price_zero_confirmed
          )
          order by ls.competence_year asc, ls.competence_month asc, ls.business_date asc nulls last, ls.id asc
        )
        from public.legacy_sales_records ls
        where ls.company_id = p_company_id
          and (ls.competence_year * 12 + (ls.competence_month - 1)) between v_start_idx and v_end_idx
      ),
      '[]'::jsonb
    ),
    'expenses', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'legacy_expense_id', le.id,
            'batch_id', le.batch_id,
            'canonical_origin_key', le.canonical_origin_key,
            'label', le.label,
            'date_precision', le.date_precision,
            'business_date',
              case
                when le.business_date is null then null
                else pg_catalog.to_char(le.business_date, 'YYYY-MM-DD')
              end,
            'competence_year', le.competence_year,
            'competence_month', le.competence_month,
            'resolved_amount_cents', le.resolved_amount_cents::text,
            'zero_confirmed', le.zero_confirmed,
            'cash_impact_status', le.cash_impact_status
          )
          order by le.competence_year asc, le.competence_month asc, le.business_date asc nulls last, le.id asc
        )
        from public.legacy_period_expenses le
        where le.company_id = p_company_id
          and (le.competence_year * 12 + (le.competence_month - 1)) between v_start_idx and v_end_idx
      ),
      '[]'::jsonb
    ),
    -- Sem tabela/comando de fechamento mensal (D-19 em aberto): explicita ausência de evidência.
    'period_closings', '[]'::jsonb
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi01_legacy_dataset(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.query_bi01_legacy_dataset(uuid, text, text)
  to authenticated;
