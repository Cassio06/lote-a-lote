-- FIX-02: aplique os patches às definições instaladas, preservando os demais contratos.
do $fix02$
declare
  patch record;
  ddl text;
begin
  for patch in
    select * from (values
      ('internal.month_closing_items(uuid,integer,integer)'::regprocedure,
        'where c.company_id = o.company_id and c.id = d.cash_entry_id and s.obligation_id = o.id',
        $new$where c.company_id = o.company_id and c.id = d.cash_entry_id and s.obligation_id = o.id
                  and s.reversal_of is null
                  and not exists (
                    select 1 from public.financial_settlements r
                    where r.company_id = s.company_id and r.reversal_of = s.id
                  )$new$, 1),
      ('public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
        '''reverse_financial_settlement'',',
        '''register_document'', ''archive_document'', ''reverse_financial_settlement'',', 2),
      ('public.abandon_idempotent_command(uuid,text,text)'::regprocedure,
        '''reverse_financial_settlement'',',
        '''register_document'', ''archive_document'', ''reverse_financial_settlement'',', 2),
      ('internal.fiscal_monthly_revenue(uuid,date,date,date)'::regprocedure,
        $old$  revenue := (internal.compute_bi01_period_evidence(p_company_id,'operational',yr,mon)
    #>>'{snapshot_summary,net_revenue_cents}')::numeric;

  -- O BI-01 contabiliza os ajustes no mês do evento. Para a leitura fiscal,
  -- atribua a mesma redução ao mês da venda, inclusive nas devoluções tardias.
  revenue := revenue + (select coalesce(sum(sa.revenue_adjustment_cents),0)
    from public.sale_adjustments sa where sa.company_id = p_company_id
      and sa.competence_year = yr and sa.competence_month = mon)
    - (select coalesce(sum(sa.revenue_adjustment_cents),0)
      from public.sales s join public.sale_adjustments sa
        on sa.company_id = s.company_id and sa.sale_id = s.id
      where s.company_id = p_company_id and s.competence_year = yr and s.competence_month = mon
        and s.delivery_date between p_from and p_through);

  -- O BI-01 é mensal. Retire as vendas fora das datas de um mês parcial.
  if p_from > p_month or p_through < (p_month + interval '1 month - 1 day')::date then
    revenue := revenue - (select coalesce(sum(sl.net_revenue_amount_cents),0)
      from public.sale_lines sl where sl.company_id = p_company_id
        and sl.competence_year = yr and sl.competence_month = mon
        and sl.delivery_date not between p_from and p_through);
  end if;$old$,
        $new$  -- A redução pertence ao mês da venda, inclusive nas devoluções tardias.
  with sales_in_period as (
    select s.id, s.charged_amount_cents
    from public.sales s
    where s.company_id = p_company_id and s.competence_year = yr and s.competence_month = mon
      and s.delivery_date between p_from and p_through
  )
  select coalesce((select sum(s.charged_amount_cents) from sales_in_period s), 0)
    - coalesce((select sum(sa.revenue_adjustment_cents)
      from public.sale_adjustments sa join sales_in_period s on s.id = sa.sale_id
      where sa.company_id = p_company_id), 0)
  into revenue;$new$, 1),
      ('internal.obligation_monthly_report(uuid,date,date,date)'::regprocedure,
        'sum(sl.net_revenue_amount_cents)', 'sum(sl.charged_amount_cents)', 1),
      ('public.query_cash_boxes(uuid,date)'::regprocedure,
        $old$(internal.compute_bi01_period_evidence(p_company_id,'operational',extract(year from m)::int,
          extract(month from m)::int)#>>'{snapshot_summary,net_revenue_cents}')::numeric$old$,
        $new$internal.fiscal_monthly_revenue(p_company_id, m, m, (m + interval '1 month')::date - 1)$new$, 1),
      ('public.manage_warranty_cost(uuid,text,uuid,uuid,jsonb)'::regprocedure,
        'p_initial_payment_date := case when method is not null then today end',
        'p_initial_payment_date := case when method is not null then cost_date end', 1),
      ('public.query_company_sales(uuid,text,text,text,text,date,date,text,integer,integer)'::regprocedure,
        E'      s.sales_channel_note,\n      s.currency_code,',
        E'      s.sales_channel_note,\n      s.invoice_issued,\n      s.currency_code,', 1),
      ('public.query_company_sales(uuid,text,text,text,text,date,date,text,integer,integer)'::regprocedure,
        '''sales_channel_note'', p.sales_channel_note,',
        E'''sales_channel_note'', p.sales_channel_note,\n            ''invoice_issued'', p.invoice_issued,', 1),
      ('public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)'::regprocedure,
        '''due_date'', coalesce(p.due_date::text, p.due_month),',
        E'''due_date'', coalesce(p.due_date::text, p.due_month),\n              ''competence_date'', p.competence_date,', 1)
    ) as patches(fn, needle, replacement, expected)
  loop
    ddl := replace(pg_get_functiondef(patch.fn), E'\r\n', E'\n');
    if length(ddl) - length(replace(ddl, patch.needle, '')) <> patch.expected * length(patch.needle) then
      raise exception 'FIX-02: trecho inesperado em %: %', patch.fn, patch.needle;
    end if;
    execute replace(ddl, patch.needle, patch.replacement);
  end loop;
end $fix02$;

-- O Postgres exige recriar a função ao acrescentar colunas ao RETURNS TABLE.
-- A assinatura de entrada, o security invoker e as permissões são preservados.
do $fix02$
declare
  fn regprocedure := 'public.list_company_acquisitions_summary(uuid,integer,integer)'::regprocedure;
  ddl text := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
  patch record;
begin
  for patch in
    select * from (values
      ('distributable_base_cents bigint)',
        'distributable_base_cents bigint, supplier_id uuid, provenance_note text, supplier_name text)'),
      (E'      end as distributable_base_cents\n    from public.acquisitions a',
        $new$      end as distributable_base_cents,
      a.supplier_id,
      a.provenance_note,
      supplier.name
    from public.acquisitions a
    left join public.suppliers supplier on supplier.company_id = a.company_id and supplier.id = a.supplier_id$new$)
    ) as patches(needle, replacement)
  loop
    if length(ddl) - length(replace(ddl, patch.needle, '')) <> length(patch.needle) then
      raise exception 'FIX-02: trecho inesperado em %: %', fn, patch.needle;
    end if;
    ddl := replace(ddl, patch.needle, patch.replacement);
  end loop;

  drop function public.list_company_acquisitions_summary(uuid, integer, integer);
  execute ddl;
end $fix02$;

revoke all on function public.list_company_acquisitions_summary(uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.list_company_acquisitions_summary(uuid, integer, integer)
  to authenticated;
