-- MVP-02: uma fotografia por arquivo. Caixa e contas a pagar mantêm a visão geral.
-- Recebíveis seguem query_bi04_position_components e a próxima parcela de query_company_sales.
-- Apenas o período se aplica à venda (data de entrega). Origem de caixa, situação
-- de obrigação e aquisição não identificam uma venda, que pode reunir várias peças.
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
  if v_kind is null or v_kind not in ('cash', 'obligations', 'receivables') then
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

  -- Projete só as colunas exportadas. Os joins de detalhamento da visão geral
  -- não filtram linhas e tornam o teto de 5.000 impraticável com RLS.
  with ob_filtered as (
    select
      b.id, b.obligation_origin, b.status, b.description, b.original_amount_cents,
      b.original_amount_cents - b.paid_amount_cents as remaining_amount_cents,
      b.due_date, b.counterparty_name, b.competence_date, b.recorded_at,
      (b.status in ('open', 'partially_paid') and b.due_date is not null and b.due_date < v_today) as is_overdue
    from public.financial_obligations b
    where b.company_id = p_company_id
      and (v_origin is null or b.obligation_origin = v_origin)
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
  ce_filtered as (
    select
      c.id, c.effective_date, c.entry_direction, c.entry_origin, c.amount_cents,
      c.description, c.payment_method, c.recorded_at
    from public.cash_entries c
    where c.company_id = p_company_id
      and (p_date_from is null or c.effective_date >= p_date_from)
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
  sale_rows as (
    select
      s.id, s.company_id, s.delivery_date, s.recorded_at, s.customer_name,
      s.charged_amount_cents,
      s.charged_amount_cents - s.cancelled_receivable_cents as effective_cents,
      s.carried_reservation_deposit_cents + s.direct_receipts_gross_cents as received_cents
    from public.sales s
    where s.company_id = p_company_id
      and (p_date_from is null or s.delivery_date >= p_date_from)
      and (p_date_to is null or s.delivery_date <= p_date_to)
  ),
  receivables as (
    select s.*, s.effective_cents - s.received_cents as remaining_cents
    from sale_rows s
  ),
  counted as (
    select
      case
        when v_kind = 'cash' then (select pg_catalog.count(*) from ce_filtered)
        when v_kind = 'receivables' then (select pg_catalog.count(*) from receivables)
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
      when v_kind = 'receivables' then coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'delivery_date', r.delivery_date,
              'customer_name', r.customer_name,
              'description', (
                select pg_catalog.string_agg(l.title, ', ' order by l.line_order)
                from public.sale_lines l
                where l.company_id = r.company_id and l.sale_id = r.id
              ),
              'charged_amount_cents', r.charged_amount_cents,
              'received_cents', r.received_cents,
              'remaining_cents', r.remaining_cents,
              'due_date', (
                -- Como na ficha, a redução abate primeiro as parcelas mais antigas.
                -- Uma parcela ainda tem saldo se as posteriores não cobrem todo o restante.
                select pg_catalog.min(i.due_date)
                from (
                  select inst.due_date,
                    pg_catalog.sum(greatest(inst.expected_amount_cents - inst.received_amount_cents, 0))
                      over (order by inst.due_date, inst.sequence_number, inst.id
                            rows between 1 following and unbounded following) as later_cents
                  from public.sale_installments inst
                  where inst.company_id = r.company_id and inst.sale_id = r.id
                    and inst.expected_amount_cents > inst.received_amount_cents
                ) i
                where coalesce(i.later_cents, 0) < r.remaining_cents
              ),
              'status', case
                when r.effective_cents = 0 then 'cancelled'
                when r.remaining_cents = 0 then 'received'
                when r.received_cents = 0 then 'open'
                else 'partially_received'
              end
            )
            order by r.delivery_date desc, r.recorded_at desc, r.id desc
          )
          from receivables r
        ),
        '[]'::jsonb
      )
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
