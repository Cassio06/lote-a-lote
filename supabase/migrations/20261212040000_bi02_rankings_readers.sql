-- BI-02: leitores somente leitura de rankings de vendas, rentabilidade e giro (RF-11 §3.11.2/§3.11.4,
-- CA-38/39/40/42/44/45) sobre as fontes operacional e legada já usadas pela BI-01.
--
-- Migration estritamente aditiva sobre 20261212030000_mig03_bi01_idempotency_reconciliation_union.sql:
-- - Somente leitura. Não altera tabelas, índices existentes, comandos de escrita nem fórmulas da BI-01.
-- - `public.query_bi02_fact_page` (SECURITY INVOKER): fatos por página com limite e cursor explícitos
--   (vendas por unidade/ciclo com a linha original de vendas anteriores que tenham ajuste efetivo no
--   período, ajustes NEG-04 com linhas, movimentos que nunca viram venda, coorte de estoque apto derivada
--   de eventos e ciclos, vendas legadas). RLS de cada tabela continua valendo; a função ainda exige
--   sessão autenticada e vínculo ativo com a empresa.
-- - `public.query_bi02_period_coverage` (SECURITY DEFINER, somente leitura, vínculo ativo obrigatório):
--   reutiliza a autoridade de fechamento da BI-01 (`internal.resolve_bi01_period_closing_state`, com
--   fingerprint revalidado contra a atividade atual) para cada competência tocada pelo recorte, por fonte,
--   e informa registros legados apenas mensais, sem inferir cobertura diária.
-- - A paginação nunca é implícita: cada página devolve `has_more` e `next_after`; o chamador não pode tratar
--   uma página como o conjunto completo. Limite por página entre 1 e 1000 e janela máxima de 1830 dias.
-- - Valores monetários em centavos exatos como texto decimal (`::text`), como na BI-01.

-- =============================================================================
-- 1. Índices aditivos de apoio
-- =============================================================================

create index if not exists idx_sale_lines_company_delivery_date
  on public.sale_lines (company_id, delivery_date, id);

create index if not exists idx_sale_adjustments_company_effective_date
  on public.sale_adjustments (company_id, effective_date, id);

create index if not exists idx_inventory_item_events_company_type_date
  on public.inventory_item_events (company_id, event_type, business_date);

create index if not exists idx_cash_entries_company_origin_sale
  on public.cash_entries (company_id, origin_sale_id)
  where origin_sale_id is not null;

-- =============================================================================
-- 2. Leitor paginado de fatos: public.query_bi02_fact_page
-- =============================================================================

create or replace function public.query_bi02_fact_page(
  p_company_id uuid,
  p_section text,
  p_start_date date,
  p_end_date date,
  p_after text default null,
  p_limit integer default 500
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
  v_limit integer;
  v_after_uuid uuid;
  v_start_idx integer;
  v_end_idx integer;
  v_rows jsonb;
  v_count integer;
  v_has_more boolean;
  v_next_after text;
  v_evidence jsonb := '{}'::jsonb;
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

  if p_section is null
    or p_section not in ('sale_facts', 'adjustments', 'movements', 'cohort', 'legacy_sales')
  then
    raise exception 'invalid section for bi02 fact page'
      using errcode = '22023';
  end if;

  if p_start_date is null or p_end_date is null then
    raise exception 'start_date and end_date are required'
      using errcode = '22023';
  end if;

  if extract(year from p_start_date) not between 1970 and 2100
    or extract(year from p_end_date) not between 1970 and 2100
  then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  if p_start_date > p_end_date then
    raise exception 'start_date cannot exceed end_date'
      using errcode = '22023';
  end if;

  if (p_end_date - p_start_date) + 1 > 1830 then
    raise exception 'date span cannot exceed 1830 days'
      using errcode = '22023';
  end if;

  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'limit must be between 1 and 1000'
      using errcode = '22023';
  end if;
  v_limit := p_limit;

  if p_after is not null and p_section <> 'cohort' then
    begin
      v_after_uuid := p_after::uuid;
    exception when others then
      raise exception 'after cursor is invalid'
        using errcode = '22023';
    end;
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

  v_start_idx := extract(year from p_start_date)::integer * 12 + (extract(month from p_start_date)::integer - 1);
  v_end_idx := extract(year from p_end_date)::integer * 12 + (extract(month from p_end_date)::integer - 1);

  -- ---------------------------------------------------------------------------
  -- Vendas por unidade/ciclo: vendas do recorte (data efetiva de entrega) e vendas anteriores
  -- (ou fora do recorte) que tenham linha em ajuste NEG-04 efetivo dentro do recorte. A linha original
  -- por unidade/ciclo vem de `sale_lines`; a entrada do ciclo vem do cadastro (ciclo 1) ou de
  -- `inventory_item_cycles` (ciclo 2 em diante). Sem entrada própria do ciclo, a base é `item_first_entry`.
  -- O caixa só é atribuído quando a venda tem uma única linha; recebimentos e reembolsos usam a data
  -- efetiva do caixa dentro do recorte, independente da data da venda.
  -- ---------------------------------------------------------------------------
  if p_section = 'sale_facts' then
    select pg_catalog.jsonb_agg(q.j order by q.id)
      into v_rows
    from (
      select
        sl.id,
        pg_catalog.jsonb_build_object(
          '_key', sl.id::text,
          'sale_id', sl.sale_id,
          'sale_line_id', sl.id,
          'item_id', sl.item_id,
          'sku', sl.sku,
          'title', sl.title,
          'category', sl.category,
          'condition', sl.condition,
          'item_cycle_number', sl.item_cycle_number,
          'delivery_date', pg_catalog.to_char(sl.delivery_date, 'YYYY-MM-DD'),
          'competence_year', sl.competence_year,
          'competence_month', sl.competence_month,
          'sales_channel', s.sales_channel,
          'origin_acquisition_id', sl.origin_acquisition_id,
          'origin_acquisition_title', sl.origin_acquisition_title,
          'origin_acquisition_competence_date',
            case
              when sl.origin_acquisition_competence_date is null then null
              else pg_catalog.to_char(sl.origin_acquisition_competence_date, 'YYYY-MM-DD')
            end,
          'origin_exchange_id', sl.origin_exchange_id,
          'gross_amount_cents', sl.gross_amount_cents::text,
          'discount_amount_cents', sl.discount_amount_cents::text,
          'charged_amount_cents', sl.charged_amount_cents::text,
          'fee_amount_cents', sl.fee_amount_cents::text,
          'seller_freight_amount_cents', sl.seller_freight_amount_cents::text,
          'net_revenue_amount_cents', sl.net_revenue_amount_cents::text,
          'cost_state', sl.cost_state,
          'cost_origin', sl.cost_origin,
          'allocated_cost_cents', sl.allocated_cost_cents::text,
          'direct_cost_cents', sl.direct_cost_cents::text,
          'total_cost_cents', sl.total_cost_cents::text,
          'profit_cents', sl.profit_cents::text,
          'item_brand', i.brand,
          'item_model', i.model,
          'entry_date',
            case
              when sl.item_cycle_number = 1 then
                pg_catalog.to_char(coalesce(sl.item_entry_date, i.entry_date), 'YYYY-MM-DD')
              when cy.entry_date is not null then pg_catalog.to_char(cy.entry_date, 'YYYY-MM-DD')
              else pg_catalog.to_char(coalesce(sl.item_entry_date, i.entry_date), 'YYYY-MM-DD')
            end,
          'entry_basis',
            case
              when sl.item_cycle_number = 1 then 'cycle_entry'
              when cy.entry_date is not null then 'cycle_entry'
              else 'item_first_entry'
            end,
          'cash_received_cents',
            case
              when (
                select pg_catalog.count(*)
                from public.sale_lines x
                where x.company_id = sl.company_id
                  and x.sale_id = sl.sale_id
              ) = 1
              then (
                select coalesce(
                  pg_catalog.sum(
                    case when ce.entry_direction = 'inflow' then ce.amount_cents else -ce.amount_cents end
                  ),
                  0
                )::text
                from public.cash_entries ce
                where ce.company_id = sl.company_id
                  and ce.origin_sale_id = sl.sale_id
                  and (ce.sale_receipt_id is not null or ce.sale_refund_id is not null)
                  and ce.effective_date between p_start_date and p_end_date
              )
              else null
            end
        ) as j
      from public.sale_lines sl
      join public.sales s
        on s.company_id = sl.company_id
       and s.id = sl.sale_id
      join public.inventory_items i
        on i.company_id = sl.company_id
       and i.id = sl.item_id
      left join public.inventory_item_cycles cy
        on cy.company_id = sl.company_id
       and cy.item_id = sl.item_id
       and cy.cycle_number = sl.item_cycle_number
      where sl.company_id = p_company_id
        and (v_after_uuid is null or sl.id > v_after_uuid)
        and (
          sl.delivery_date between p_start_date and p_end_date
          or exists (
            select 1
            from public.sale_adjustment_lines sal
            join public.sale_adjustments sa
              on sa.company_id = sal.company_id
             and sa.id = sal.adjustment_id
            where sal.company_id = p_company_id
              and sal.sale_line_id = sl.id
              and sa.effective_date between p_start_date and p_end_date
          )
        )
      order by sl.id
      limit v_limit + 1
    ) q;

  -- ---------------------------------------------------------------------------
  -- Ajustes NEG-04 com data efetiva dentro do recorte, com as linhas atingidas.
  -- ---------------------------------------------------------------------------
  elsif p_section = 'adjustments' then
    select pg_catalog.jsonb_agg(q.j order by q.id)
      into v_rows
    from (
      select
        a.id,
        pg_catalog.jsonb_build_object(
          '_key', a.id::text,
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
        ) as j
      from public.sale_adjustments a
      where a.company_id = p_company_id
        and a.effective_date between p_start_date and p_end_date
        and (v_after_uuid is null or a.id > v_after_uuid)
      order by a.id
      limit v_limit + 1
    ) q;

  -- ---------------------------------------------------------------------------
  -- Movimentos que nunca viram venda: reserva, cancelamento de reserva, saída em troca e descarte.
  -- Não há tabela de propostas: a classe `proposal` não é emitida.
  -- ---------------------------------------------------------------------------
  elsif p_section = 'movements' then
    select pg_catalog.jsonb_agg(q.j order by q.id)
      into v_rows
    from (
      select
        e.id,
        pg_catalog.jsonb_build_object(
          '_key', e.id::text,
          'event_id', e.id,
          'kind',
            case e.event_type
              when 'reserved' then 'reservation'
              when 'reservation_cancelled' then 'cancellation'
              when 'traded_out' then 'exchange_out'
              else 'discard'
            end,
          'item_id', e.item_id,
          'item_cycle_number', e.cycle_number,
          'date', pg_catalog.to_char(e.business_date, 'YYYY-MM-DD'),
          'sku', i.sku,
          'title', i.title,
          'category', i.category,
          'brand', i.brand,
          'model', i.model,
          'condition', i.condition
        ) as j
      from public.inventory_item_events e
      join public.inventory_items i
        on i.company_id = e.company_id
       and i.id = e.item_id
      where e.company_id = p_company_id
        and e.event_type in ('reserved', 'reservation_cancelled', 'traded_out', 'discarded')
        and e.business_date between p_start_date and p_end_date
        and (v_after_uuid is null or e.id > v_after_uuid)
      order by e.id
      limit v_limit + 1
    ) q;

  -- ---------------------------------------------------------------------------
  -- Coorte de estoque apto (CA-44), derivada de eventos e ciclos, sem imputar o estado inicial.
  -- Apto = disponível ou reservado. Por unidade/ciclo:
  --   - `apt_at_start`: o último evento com estado antes do início do recorte deixou a unidade apta;
  --   - `became_apt`: primeira passagem para apto dentro do recorte, vindo de estado não apto;
  --   - `unresolved`: o histórico não prova o estado (sem eventos, encadeamento quebrado ou estado final
  --     divergente do cadastro). Nunca é tratado como apto nem como inapto.
  -- ---------------------------------------------------------------------------
  elsif p_section = 'cohort' then
    select pg_catalog.jsonb_agg(q.j order by q.k)
      into v_rows
    from (
      with item_cycles as (
        select
          i.id as item_id,
          gs.c as cycle_number,
          i.operational_status,
          i.current_cycle_number,
          i.sku,
          i.title,
          i.category,
          i.brand,
          i.model,
          i.condition
        from public.inventory_items i
        cross join lateral pg_catalog.generate_series(1, i.current_cycle_number) as gs(c)
        left join public.inventory_item_cycles cy
          on cy.company_id = i.company_id
         and cy.item_id = i.id
         and cy.cycle_number = gs.c
        where i.company_id = p_company_id
          and (
            (gs.c = 1
              and coalesce(i.entry_date, (i.recorded_at at time zone v_timezone)::date) <= p_end_date)
            or (gs.c > 1 and (cy.entry_date is null or cy.entry_date <= p_end_date))
          )
      ),
      ev as (
        select
          e.item_id,
          e.cycle_number,
          e.id,
          e.previous_status,
          e.new_status,
          e.business_date,
          pg_catalog.row_number() over w as rn,
          pg_catalog.lag(e.new_status) over w as prior_status
        from public.inventory_item_events e
        where e.company_id = p_company_id
          and e.new_status is not null
        window w as (
          partition by e.item_id, e.cycle_number
          order by e.business_date, e.recorded_at, e.id
        )
      ),
      chain as (
        select
          ev.item_id,
          ev.cycle_number,
          pg_catalog.bool_and(
            case
              when ev.rn = 1 then
                (ev.cycle_number = 1 and ev.previous_status is null)
                or (ev.cycle_number > 1 and ev.previous_status = 'sold')
              else ev.previous_status is not distinct from ev.prior_status
            end
          ) as chain_ok,
          (pg_catalog.array_agg(ev.new_status order by ev.rn desc))[1] as last_status
        from ev
        group by ev.item_id, ev.cycle_number
      ),
      start_state as (
        select
          ev.item_id,
          ev.cycle_number,
          (pg_catalog.array_agg(ev.new_status order by ev.rn desc))[1] as status,
          (pg_catalog.array_agg(ev.id order by ev.rn desc))[1] as event_id,
          (pg_catalog.array_agg(ev.business_date order by ev.rn desc))[1] as event_date
        from ev
        where ev.business_date < p_start_date
        group by ev.item_id, ev.cycle_number
      ),
      entries as (
        select distinct on (ev.item_id, ev.cycle_number)
          ev.item_id,
          ev.cycle_number,
          ev.id as event_id,
          ev.business_date,
          ev.new_status
        from ev
        where ev.business_date between p_start_date and p_end_date
          and ev.new_status in ('available', 'reserved')
          and (ev.prior_status is null or ev.prior_status not in ('available', 'reserved'))
        order by ev.item_id, ev.cycle_number, ev.rn
      ),
      resolved as (
        select
          ic.*,
          (ch.item_id is not null) as has_events,
          coalesce(ch.chain_ok, false) as chain_ok,
          case
            when ch.item_id is null then false
            when not ch.chain_ok then false
            when ic.cycle_number = ic.current_cycle_number then ch.last_status = ic.operational_status
            else ch.last_status = 'sold'
          end as consistent
        from item_cycles ic
        left join chain ch
          on ch.item_id = ic.item_id
         and ch.cycle_number = ic.cycle_number
      ),
      derived as (
        select
          r.item_id,
          r.cycle_number,
          'unresolved'::text as kind,
          null::text as event_id,
          null::date as event_date,
          null::text as state_at_event,
          case
            when not r.has_events then 'no_inventory_events'
            when not r.chain_ok then 'event_chain_break'
            else 'final_status_mismatch'
          end as note,
          r.sku, r.title, r.category, r.brand, r.model, r.condition
        from resolved r
        where not r.consistent
        union all
        select
          r.item_id,
          r.cycle_number,
          'apt_at_start'::text,
          ss.event_id::text,
          ss.event_date,
          ss.status,
          null::text,
          r.sku, r.title, r.category, r.brand, r.model, r.condition
        from resolved r
        join start_state ss
          on ss.item_id = r.item_id
         and ss.cycle_number = r.cycle_number
        where r.consistent
          and ss.status in ('available', 'reserved')
        union all
        select
          r.item_id,
          r.cycle_number,
          'became_apt'::text,
          en.event_id::text,
          en.business_date,
          en.new_status,
          null::text,
          r.sku, r.title, r.category, r.brand, r.model, r.condition
        from resolved r
        join entries en
          on en.item_id = r.item_id
         and en.cycle_number = r.cycle_number
        left join start_state ss
          on ss.item_id = r.item_id
         and ss.cycle_number = r.cycle_number
        where r.consistent
          and (ss.status is null or ss.status not in ('available', 'reserved'))
      )
      select
        (d.item_id::text || '#' || pg_catalog.lpad(d.cycle_number::text, 6, '0') || '#' || d.kind) collate "C" as k,
        pg_catalog.jsonb_build_object(
          '_key', d.item_id::text || '#' || pg_catalog.lpad(d.cycle_number::text, 6, '0') || '#' || d.kind,
          'kind', d.kind,
          'item_id', d.item_id,
          'item_cycle_number', d.cycle_number,
          'event_id', d.event_id,
          'date', case when d.event_date is null then null else pg_catalog.to_char(d.event_date, 'YYYY-MM-DD') end,
          'state_at_event', d.state_at_event,
          'note', d.note,
          'sku', d.sku,
          'title', d.title,
          'category', d.category,
          'brand', d.brand,
          'model', d.model,
          'condition', d.condition
        ) as j
      from derived d
      where p_after is null
        or (d.item_id::text || '#' || pg_catalog.lpad(d.cycle_number::text, 6, '0') || '#' || d.kind) collate "C"
           > p_after collate "C"
      order by k
      limit v_limit + 1
    ) q;

    select pg_catalog.jsonb_build_object(
      'earliest_event_date',
        (
          select pg_catalog.to_char(pg_catalog.min(e.business_date), 'YYYY-MM-DD')
          from public.inventory_item_events e
          where e.company_id = p_company_id
        ),
      'opening_recorded_in_window',
        exists (
          select 1
          from public.inventory_item_events e
          where e.company_id = p_company_id
            and e.event_type = 'opening_recorded'
            and e.business_date between p_start_date and p_end_date
        )
    )
      into v_evidence;

  -- ---------------------------------------------------------------------------
  -- Vendas legadas (MIG-02): registros das competências tocadas pelo recorte. O filtro por dia é aplicado
  -- pelo domínio; registros apenas mensais nunca são distribuídos em dias.
  -- ---------------------------------------------------------------------------
  else
    select pg_catalog.jsonb_agg(q.j order by q.id)
      into v_rows
    from (
      select
        ls.id,
        pg_catalog.jsonb_build_object(
          '_key', ls.id::text,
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
        ) as j
      from public.legacy_sales_records ls
      where ls.company_id = p_company_id
        and (ls.competence_year * 12 + (ls.competence_month - 1)) between v_start_idx and v_end_idx
        and (v_after_uuid is null or ls.id > v_after_uuid)
      order by ls.id
      limit v_limit + 1
    ) q;
  end if;

  v_rows := coalesce(v_rows, '[]'::jsonb);
  v_count := pg_catalog.jsonb_array_length(v_rows);
  v_has_more := v_count > v_limit;
  if v_has_more then
    v_rows := v_rows - v_limit;
    v_next_after := (v_rows -> (v_limit - 1)) ->> '_key';
  end if;

  return pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'section', p_section,
    'business_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'timezone', v_timezone,
    'start_date', pg_catalog.to_char(p_start_date, 'YYYY-MM-DD'),
    'end_date', pg_catalog.to_char(p_end_date, 'YYYY-MM-DD'),
    'limit', v_limit,
    'row_count', pg_catalog.jsonb_array_length(v_rows),
    'has_more', v_has_more,
    'next_after', v_next_after,
    'evidence', v_evidence,
    'rows', v_rows
  );
end;
$$;

revoke all on function public.query_bi02_fact_page(uuid, text, date, date, text, integer)
  from public, anon, authenticated;

grant execute on function public.query_bi02_fact_page(uuid, text, date, date, text, integer)
  to authenticated;

-- =============================================================================
-- 3. Cobertura por fonte e intervalo: public.query_bi02_period_coverage
-- =============================================================================

create or replace function public.query_bi02_period_coverage(
  p_company_id uuid,
  p_source text,
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_raw_timezone text;
  v_tz_res record;
  v_months jsonb;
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

  if p_source is null or p_source not in ('operational', 'legacy') then
    raise exception 'source must be operational or legacy'
      using errcode = '22023';
  end if;

  if p_start_date is null or p_end_date is null then
    raise exception 'start_date and end_date are required'
      using errcode = '22023';
  end if;

  if extract(year from p_start_date) not between 1970 and 2100
    or extract(year from p_end_date) not between 1970 and 2100
  then
    raise exception 'competence year must be between 1970 and 2100'
      using errcode = '22023';
  end if;

  if p_start_date > p_end_date then
    raise exception 'start_date cannot exceed end_date'
      using errcode = '22023';
  end if;

  if (p_end_date - p_start_date) + 1 > 1830 then
    raise exception 'date span cannot exceed 1830 days'
      using errcode = '22023';
  end if;

  select c.timezone
    into v_raw_timezone
  from public.companies c
  where c.id = p_company_id;

  select r.resolved_timezone, r.business_date
    into v_tz_res
  from internal.resolve_company_business_date(v_raw_timezone, pg_catalog.now()) r;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'competence_year', m.y,
        'competence_month', m.mo,
        'competence_key', m.y::text || '-' || pg_catalog.lpad(m.mo::text, 2, '0'),
        'interval_start', pg_catalog.to_char(greatest(m.month_start, p_start_date), 'YYYY-MM-DD'),
        'interval_end', pg_catalog.to_char(least(m.month_end, p_end_date), 'YYYY-MM-DD'),
        'fully_inside_window', (m.month_start >= p_start_date and m.month_end <= p_end_date),
        'closing', internal.resolve_bi01_period_closing_state(p_company_id, p_source, m.y, m.mo, null),
        'legacy_month_only_record_count',
          case
            when p_source = 'legacy' then (
              select pg_catalog.count(*)::integer
              from public.legacy_sales_records ls
              where ls.company_id = p_company_id
                and ls.competence_year = m.y
                and ls.competence_month = m.mo
                and ls.date_precision = 'month_only'
            )
            else 0
          end
      )
      order by m.month_start
    ),
    '[]'::jsonb
  )
    into v_months
  from (
    select
      extract(year from g.d)::integer as y,
      extract(month from g.d)::integer as mo,
      g.d::date as month_start,
      (g.d + interval '1 month' - interval '1 day')::date as month_end
    from pg_catalog.generate_series(
      pg_catalog.date_trunc('month', p_start_date::timestamp),
      pg_catalog.date_trunc('month', p_end_date::timestamp),
      interval '1 month'
    ) as g(d)
  ) m;

  return pg_catalog.jsonb_build_object(
    'company_id', p_company_id,
    'source', p_source,
    'timezone', v_tz_res.resolved_timezone,
    'business_date', pg_catalog.to_char(v_tz_res.business_date, 'YYYY-MM-DD'),
    'start_date', pg_catalog.to_char(p_start_date, 'YYYY-MM-DD'),
    'end_date', pg_catalog.to_char(p_end_date, 'YYYY-MM-DD'),
    'months', v_months
  );
end;
$$;

revoke all on function public.query_bi02_period_coverage(uuid, text, date, date)
  from public, anon, authenticated;

grant execute on function public.query_bi02_period_coverage(uuid, text, date, date)
  to authenticated;
