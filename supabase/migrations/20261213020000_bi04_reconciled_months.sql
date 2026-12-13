-- D-11/D-18. A abertura prova o corte. Os fatos e o fechamento são lidos ao vivo
-- na mesma fotografia, sem depender do digest de conferência da importação.
create or replace function public.query_bi04_reconciled_months(
  p_company_id uuid, p_from_month date, p_to_month date
) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  result jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_from_month is null or p_to_month is null
     or p_from_month < date '1970-01-01' or p_to_month > date '2100-12-01'
     or extract(day from p_from_month) <> 1 or extract(day from p_to_month) <> 1
     or p_to_month < p_from_month or p_to_month >= p_from_month + interval '120 months' then
    raise exception 'invalid_month_window' using errcode = '22023';
  end if;

  with opening as materialized (
    select o.id, o.reference_date, o.review_version, o.cutoff_semantics, o.server_timezone,
      date_trunc('month', o.reference_date::timestamp)::date as cutoff
    from public.company_openings o where o.company_id = p_company_id
  ), months as materialized (
    select m::date as month, o.cutoff,
      internal.resolve_bi01_period_closing_state(p_company_id,
        case when m::date > o.cutoff then 'operational' else 'legacy' end,
        extract(year from m)::integer, extract(month from m)::integer) as closing,
      -- No mês dividido, zero de atividade precisa de atestação dos dois lados.
      case when m::date = o.cutoff and o.reference_date < (m + interval '1 month - 1 day')::date
        then coalesce((internal.resolve_bi01_period_closing_state(p_company_id, 'operational',
          extract(year from m)::integer, extract(month from m)::integer)->>'zero_activity_verified')::boolean, false)
        else true end as other_side_zero
    from opening o cross join generate_series(p_from_month::timestamp, p_to_month::timestamp, interval '1 month') m
  ), pairs as materialized (
    -- Nunca deduzir um vínculo por semelhança. Conferir os centavos originais
    -- das linhas de venda (antes dos ajustes) e as duas competências, inclusive fora da janela.
    select d.legacy_record_id, d.operational_sale_id, l.month as lm, s.month as sm,
      l.revenue as lr, l.cost as lc, lines.revenue as sr, lines.cost as sc,
      coalesce(d.state = 'linked' and not d.values_diverge and l.month = s.month
        and l.revenue = lines.revenue and l.cost = lines.cost
        and lines.revenue = s.revenue and lines.cost = s.cost and lines.same_delivery
        and (l.day <= o.reference_date or s.delivery_date > o.reference_date), false) as equivalent,
      l.day <= o.reference_date as keep_history
    from opening o
    join public.opening_overlap_decisions d on d.opening_id = o.id and d.company_id = p_company_id
      and d.decision = 'link_same_fact'
    join lateral (
      select make_date(r.competence_year,r.competence_month,1) as month,
        coalesce(r.business_date,make_date(r.competence_year,r.competence_month,1)) as day,
        case when r.total_revenue_cents > 0 or r.unit_sale_price_zero_confirmed then r.total_revenue_cents end as revenue,
        case when r.total_cost_cents > 0 or r.unit_cost_zero_confirmed then r.total_cost_cents end as cost
      from public.legacy_sales_records r where r.company_id = p_company_id and r.id = d.legacy_record_id
    ) l on true
    join lateral (
      select make_date(t.competence_year,t.competence_month,1) as month, t.delivery_date,
        t.net_revenue_amount_cents as revenue, t.total_cost_cents as cost
      from public.sales t where t.company_id = p_company_id and t.id = d.operational_sale_id
    ) s on true
    cross join lateral (
      select sum(sl.net_revenue_amount_cents) as revenue,
        bool_and(sl.delivery_date = s.delivery_date and make_date(sl.competence_year,sl.competence_month,1) = s.month) as same_delivery,
        case when bool_and(sl.cost_state = 'known' and sl.total_cost_cents is not null and sl.profit_cents is not null)
          then sum(sl.total_cost_cents) end as cost
      from public.sale_lines sl where sl.company_id = p_company_id and sl.sale_id = d.operational_sale_id
    ) lines
  ), source_facts as (
    -- Na competência sem dia, o teste é apenas do mês. Não se cria data de venda.
    select make_date(l.competence_year,l.competence_month,1) as month, 'history' as side,
      'sale' as kind, l.id, null::uuid as sale_id,
      coalesce(l.business_date > o.reference_date, make_date(l.competence_year,l.competence_month,1) > o.cutoff) as conflict,
      l.total_revenue_cents::numeric as revenue,
      case when l.total_cost_cents > 0 or l.unit_cost_zero_confirmed then l.total_cost_cents end::numeric as cost,
      case when l.total_cost_cents > 0 or l.unit_cost_zero_confirmed then l.total_revenue_cents-l.total_cost_cents end::numeric as profit,
      null::numeric as expense
    from public.legacy_sales_records l cross join opening o
    left join pairs p on p.legacy_record_id = l.id
    where l.company_id = p_company_id and (p.legacy_record_id is null or (p.equivalent and p.keep_history))
    union all
    select make_date(e.competence_year,e.competence_month,1), 'history', 'expense', e.id, null,
      coalesce(e.business_date > o.reference_date, make_date(e.competence_year,e.competence_month,1) > o.cutoff),
      null, null, null, e.resolved_amount_cents
    from public.legacy_period_expenses e cross join opening o where e.company_id = p_company_id
    union all
    select make_date(sl.competence_year,sl.competence_month,1), 'operation', 'sale', sl.sale_id, sl.sale_id,
      sl.delivery_date <= o.reference_date, sl.net_revenue_amount_cents,
      case when sl.cost_state = 'known' and sl.profit_cents is not null then sl.total_cost_cents end,
      case when sl.cost_state = 'known' and sl.total_cost_cents is not null then sl.profit_cents end, null
    from public.sale_lines sl cross join opening o left join pairs p on p.operational_sale_id = sl.sale_id
    where sl.company_id = p_company_id and (p.operational_sale_id is null or (p.equivalent and not p.keep_history))
    union all
    select make_date(a.competence_year,a.competence_month,1), 'operation', 'adjustment', a.id, a.sale_id,
      a.effective_date <= o.reference_date, -a.revenue_adjustment_cents,
      case when a.cost_completeness = 'not_applicable' then 0 else -a.reintegrated_cost_cents end,
      case when a.cost_completeness not in ('partial','unknown') then a.profit_impact_cents end, null
    from public.sale_adjustments a cross join opening o where a.company_id = p_company_id
    union all
    select make_date(r.competence_year,r.competence_month,1), 'operation', 'recovery', r.id, r.sale_id,
      r.effective_date <= o.reference_date, 0, 0, r.amount_cents, null
    from public.sale_charge_recoveries r cross join opening o where r.company_id = p_company_id
    union all
    select make_date(d.competence_year,d.competence_month,1), 'operation', 'disposal', d.id, c.origin_sale_id,
      d.disposal_date <= o.reference_date, 0,
      case when d.cost_state = 'known' then d.management_loss_cents end,
      case when d.cost_state = 'known' then -d.management_loss_cents end, null
    from public.inventory_item_disposals d cross join opening o
    left join public.inventory_item_cycles c on c.company_id = d.company_id and c.item_id = d.item_id and c.cycle_number = d.cycle_number
    where d.company_id = p_company_id
    union all
    select date_trunc('month',f.competence_date::timestamp)::date, 'operation', 'expense', f.id, null,
      f.competence_date <= o.reference_date, null, null, null, f.original_amount_cents
    from public.financial_obligations f cross join opening o
    where f.company_id = p_company_id and f.obligation_origin = 'general_expense' and f.status <> 'cancelled'
  ), facts as materialized (
    select * from source_facts where month between p_from_month and p_to_month
  ), parts as (
    select month, side, jsonb_build_object(
      'count', count(revenue), 'missing', count(revenue) - count(profit),
      'revenue', sum(revenue)::text, 'cost', sum(cost)::text, 'profit', sum(profit)::text,
      'expenseCount', count(expense), 'expenses', sum(expense)::text
    ) as part from facts where not conflict group by month, side
  ), details as (
    select month, kind, id, jsonb_build_object('kind', kind, 'id', id, 'side', side,
      'amount', sum(case when kind in ('recovery','disposal') then profit else coalesce(revenue,expense) end)::text) as detail
    from facts where conflict group by month, kind, id, side
    union all
    select m.month, 'pair', p.operational_sale_id, jsonb_build_object('kind','pair','id',p.operational_sale_id,
      'historyId',p.legacy_record_id,'historyMonth',to_char(p.lm,'YYYY-MM'),'operationMonth',to_char(p.sm,'YYYY-MM'),
      'historyRevenue',p.lr::text,'historyCost',p.lc::text,'operationRevenue',p.sr::text,'operationCost',p.sc::text)
    from months m join pairs p on m.month in (p.lm,p.sm) and not p.equivalent
    union all
    select f.month, 'event', f.id, jsonb_build_object('kind','event','id',f.id,'event',f.kind,
      'saleId',p.operational_sale_id,'historyId',p.legacy_record_id,'profit',f.profit::text)
    from facts f join pairs p on p.operational_sale_id = f.sale_id
    where not f.conflict and f.kind in ('adjustment','recovery','disposal')
  ), grouped as (
    select month, jsonb_agg(detail order by kind,id) as items from details group by month
  )
  select jsonb_build_object(
    'contractVersion','bi04-reconciled-months.v1', 'singleSnapshot',true, 'companyId',p_company_id,
    'opening',(select jsonb_build_object('openingId',id,'referenceDate',reference_date,'reviewVersion',review_version,
      'cutoffSemantics',cutoff_semantics,'serverTimezone',server_timezone) from opening),
    'months',coalesce((select jsonb_agg(jsonb_build_object(
      'month',to_char(m.month,'YYYY-MM'), 'history',h.part,'operation',a.part,
      'linked',(select count(*) from pairs p where p.equivalent and p.lm = m.month),
      'closed',coalesce(m.closing->>'closing_status' = 'closed',false),
      'zero',m.other_side_zero and coalesce((m.closing->>'zero_activity_verified')::boolean,false),
      'attested',coalesce((m.closing->>'general_expenses_coverage_attested')::boolean,false),
      'details',coalesce(g.items,'[]'::jsonb)
    ) order by m.month) from months m
    left join parts h on h.month = m.month and h.side = 'history'
    left join parts a on a.month = m.month and a.side = 'operation'
    left join grouped g on g.month = m.month),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.query_bi04_reconciled_months(uuid,date,date) from public, anon, authenticated, service_role;
grant execute on function public.query_bi04_reconciled_months(uuid,date,date) to authenticated;
