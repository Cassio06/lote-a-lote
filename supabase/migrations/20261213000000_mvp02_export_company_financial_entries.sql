-- MVP-02 / RF-08 §3.8: exportação das transações do Financeiro em CSV (somente leitura).
-- Devolve, numa única fotografia (um único select ... into), todas as linhas de UMA base por chamada,
-- sem paginação, com as mesmas guardas, filtros e ordenação de
-- public.query_company_financial_overview (definição vigente em
-- 20261211002000_neg04_sale_adjustments_and_refunds.sql):
--   p_kind = 'cash'        -> lançamentos de caixa efetivos (bloco cash_entries, por data efetiva);
--   p_kind = 'obligations' -> obrigações previstas (bloco obligations, com saldo em aberto).
-- As duas bases nunca se misturam numa resposta. Se o recorte passar do teto, devolve status
-- 'too_large' com o total e sem itens, nunca um conjunto parcial. Os CTEs de filtro são cópia literal
-- da visão geral; só a paginação (limit/offset) foi removida.

create or replace function public.export_company_financial_entries(
  p_company_id uuid,
  p_kind text,
  p_date_from date default null,
  p_date_to date default null,
  p_origin text default null,
  p_obligation_status text default null,
  p_acquisition_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $$
declare
  c_max_rows constant integer := 5000;
  v_kind text;
  v_actor_user_id uuid;
  v_timezone text;
  v_today date;
  v_origin text;
  v_ob_status text;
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
    raise exception 'active company membership required for financial query'
      using errcode = '42501';
  end if;

  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'date_from cannot exceed date_to'
      using errcode = '22023';
  end if;

  v_origin := nullif(pg_catalog.btrim(coalesce(p_origin, '')), '');
  if v_origin is not null and v_origin not in (
    'acquisition_supplier',
    'acquisition_freight',
    'direct_item_cost',
    'general_expense',
    'reservation_receipt',
    'reservation_refund',
    'sale_receipt',
    'sale_fee_settlement',
    'sale_freight_settlement',
    'sale_refund',
    'sale_charge_recovery',
    'exchange_boot_receipt'
  ) then
    raise exception 'invalid origin filter: %', v_origin
      using errcode = '22023';
  end if;

  v_ob_status := nullif(pg_catalog.btrim(coalesce(p_obligation_status, '')), '');
  if v_ob_status is not null and v_ob_status not in ('open_or_partial', 'open', 'partially_paid', 'paid', 'cancelled') then
    raise exception 'invalid obligation_status filter: %', v_ob_status
      using errcode = '22023';
  end if;

  v_kind := nullif(pg_catalog.btrim(coalesce(p_kind, '')), '');
  if v_kind is null or v_kind not in ('cash', 'obligations') then
    raise exception 'invalid kind: %', p_kind
      using errcode = '22023';
  end if;


  select c.timezone into v_timezone from public.companies c where c.id = p_company_id;
  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');
  begin
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  exception when others then
    v_timezone := 'America/Sao_Paulo';
    v_today := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  with ob_base as (
    select
      o.id,
      o.company_id,
      o.direction,
      o.obligation_origin,
      o.origin_acquisition_id,
      o.origin_item_id,
      o.origin_cost_entry_id,
      o.counterparty_name,
      o.description,
      o.competence_date,
      o.due_date,
      o.currency_code,
      o.original_amount_cents,
      o.paid_amount_cents,
      (o.original_amount_cents - o.paid_amount_cents)::bigint as remaining_amount_cents,
      o.status,
      o.notes,
      o.recorded_at,
      o.updated_at,
      o.version,
      a.title as acquisition_title,
      a.competence_date as acquisition_competence_date,
      i.sku as item_sku,
      i.title as item_title,
      coalesce(sc.settlement_count, 0)::integer as settlement_count,
      (o.status in ('open', 'partially_paid') and o.due_date is not null and o.due_date < v_today) as is_overdue
    from public.financial_obligations o
    left join public.acquisitions a
      on a.company_id = o.company_id and a.id = o.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = o.company_id and i.id = o.origin_item_id
    left join lateral (
      select pg_catalog.count(*)::integer as settlement_count
      from public.financial_settlements s
      where s.company_id = o.company_id and s.obligation_id = o.id
    ) sc on true
    where o.company_id = p_company_id
  ),
  ob_filtered as (
    select b.*
    from ob_base b
    where (v_origin is null or b.obligation_origin = v_origin)
      and (p_acquisition_id is null or b.origin_acquisition_id = p_acquisition_id)
      and (
        v_ob_status is null
        or (v_ob_status = 'open_or_partial' and b.status in ('open', 'partially_paid'))
        or (v_ob_status <> 'open_or_partial' and b.status = v_ob_status)
      )
  ),
  ob_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by
          case when f.status in ('open', 'partially_paid') then 0 else 1 end asc,
          f.due_date asc nulls last,
          f.competence_date desc,
          f.recorded_at desc,
          f.id desc
      ) as rn
    from ob_filtered f
  ),
  ce_base as (
    select
      ce.id,
      ce.company_id,
      ce.entry_direction,
      ce.entry_origin,
      ce.settlement_id,
      ce.obligation_id,
      ce.origin_acquisition_id,
      ce.origin_item_id,
      ce.origin_cost_entry_id,
      ce.origin_reservation_id,
      ce.reservation_payment_id,
      ce.reservation_refund_id,
      ce.origin_sale_id,
      ce.sale_receipt_id,
      ce.sale_charge_settlement_id,
      ce.sale_refund_id,
      ce.sale_charge_recovery_id,
      ce.origin_exchange_id,
      ce.exchange_boot_settlement_id,
      ce.effective_date,
      ce.currency_code,
      ce.amount_cents,
      ce.description,
      ce.payment_method,
      ce.reconciliation_status,
      ce.actor_user_id,
      ce.actor_source,
      ce.recorded_at,
      coalesce(o.counterparty_name, r.customer_name, s.customer_name, ex.counterparty_name) as counterparty_name,
      o.competence_date as obligation_competence_date,
      o.due_date as obligation_due_date,
      a.title as acquisition_title,
      i.sku as item_sku,
      i.title as item_title,
      r.customer_name as reservation_customer_name,
      s.customer_name as sale_customer_name,
      ex.counterparty_name as exchange_counterparty_name
    from public.cash_entries ce
    left join public.financial_obligations o
      on o.company_id = ce.company_id and o.id = ce.obligation_id
    left join public.acquisitions a
      on a.company_id = ce.company_id and a.id = ce.origin_acquisition_id
    left join public.inventory_items i
      on i.company_id = ce.company_id and i.id = ce.origin_item_id
    left join public.reservations r
      on r.company_id = ce.company_id and r.id = ce.origin_reservation_id
    left join public.sales s
      on s.company_id = ce.company_id and s.id = ce.origin_sale_id
    left join public.exchanges ex
      on ex.company_id = ce.company_id and ex.id = ce.origin_exchange_id
    where ce.company_id = p_company_id
  ),
  ce_filtered as (
    select c.*
    from ce_base c
    where (p_date_from is null or c.effective_date >= p_date_from)
      and (p_date_to is null or c.effective_date <= p_date_to)
      and (v_origin is null or c.entry_origin = v_origin)
      and (p_acquisition_id is null or c.origin_acquisition_id = p_acquisition_id)
  ),
  ce_paged as (
    select
      f.*,
      pg_catalog.row_number() over (
        order by f.effective_date desc, f.recorded_at desc, f.id desc
      ) as rn
    from ce_filtered f
  ),
  counted as (
    select
      case
        when v_kind = 'cash' then (select pg_catalog.count(*) from ce_filtered)
        else (select pg_catalog.count(*) from ob_filtered)
      end as total
  )
  select pg_catalog.jsonb_build_object(
    'status', case when c.total > c_max_rows then 'too_large' else 'ok' end,
    'company_id', p_company_id,
    'kind', v_kind,
    'business_date', v_today,
    'timezone', v_timezone,
    'filters', pg_catalog.jsonb_build_object(
      'date_from', p_date_from,
      'date_to', p_date_to,
      'origin', v_origin,
      'obligation_status', v_ob_status,
      'acquisition_id', p_acquisition_id
    ),
    'total', c.total,
    'max_rows', c_max_rows,
    'items', case
      when c.total > c_max_rows then '[]'::jsonb
      when v_kind = 'cash' then coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', p.id,
              'effective_date', p.effective_date,
              'entry_direction', p.entry_direction,
              'entry_origin', p.entry_origin,
              'amount_cents', p.amount_cents,
              'description', p.description,
              'payment_method', p.payment_method
            )
            order by p.rn
          )
          from ce_paged p
        ),
        '[]'::jsonb
      )
      else coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', p.id,
              'obligation_origin', p.obligation_origin,
              'status', p.status,
              'is_overdue', p.is_overdue,
              'description', p.description,
              'original_amount_cents', p.original_amount_cents,
              'remaining_amount_cents', p.remaining_amount_cents,
              'due_date', p.due_date,
              'counterparty_name', p.counterparty_name
            )
            order by p.rn
          )
          from ob_paged p
        ),
        '[]'::jsonb
      )
    end
  )
  into v_result
  from counted c;

  return v_result;
end;
$$;

revoke all on function public.export_company_financial_entries(
  uuid, text, date, date, text, text, uuid
) from public, anon, authenticated;

grant execute on function public.export_company_financial_entries(
  uuid, text, date, date, text, text, uuid
) to authenticated;
