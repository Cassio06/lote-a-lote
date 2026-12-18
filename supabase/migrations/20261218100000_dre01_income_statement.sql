-- DRE-01. Resultado do mês por competência. Só leitura: não altera dados.
-- Custo e saldos iniciais perdoados vêm da mesma evidência do BI-01 (nenhuma segunda regra de
-- custo); as demais parcelas abrem, com os mesmos filtros, o que o BI-01 entrega somado.
-- Compra de estoque, retiradas, aportes, caixinhas e reserva de imposto ficam fora por origem:
-- só entram despesas gerais, vendas, ajustes, recuperações, descartes e baixas por perdão.
create function public.query_income_statement(p_company_id uuid, p_from_month date, p_to_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_months jsonb := '[]'::jsonb;
  v_timezone text;
  v_month date;
  v_year integer;
  v_number integer;
  v_evidence jsonb;
  v_gross numeric;
  v_discount numeric;
  v_fees numeric;
  v_freight numeric;
  v_unknown_units integer;
  v_returned numeric;
  v_unknown_adjustments integer;
  v_recovered_fees numeric;
  v_recovered_freight numeric;
  v_loss numeric;
  v_unknown_disposals integer;
  v_expenses jsonb;
  v_other jsonb;
  v_other_total numeric;
  v_taxes numeric;
  v_accountant numeric;
  v_maintenance numeric;
  v_cogs numeric;
  v_write_off numeric;
  v_net numeric;
begin
  perform internal.assert_opening_owner(p_company_id);
  if p_from_month is null or p_to_month is null
    or p_from_month not between date '1970-01-01' and date '2100-12-01'
    or p_to_month not between p_from_month and date '2100-12-01'
    or p_to_month >= p_from_month + interval '36 months'
    or extract(day from p_from_month) <> 1 or extract(day from p_to_month) <> 1 then
    raise exception 'invalid_income_statement_period' using errcode = '22023';
  end if;
  select c.timezone into strict v_timezone from public.companies c where c.id = p_company_id;

  for v_month in
    select m::date from generate_series(p_from_month::timestamp, p_to_month::timestamp, interval '1 month') m
  loop
    v_year := extract(year from v_month);
    v_number := extract(month from v_month);
    v_evidence := internal.compute_bi01_period_evidence(p_company_id, 'operational', v_year, v_number);

    select coalesce(sum(gross_amount_cents), 0), coalesce(sum(discount_amount_cents), 0),
      coalesce(sum(fee_amount_cents), 0), coalesce(sum(seller_freight_amount_cents), 0),
      count(*) filter (where cost_state <> 'known' or total_cost_cents is null or profit_cents is null)
    into v_gross, v_discount, v_fees, v_freight, v_unknown_units
    from public.sale_lines
    where company_id = p_company_id and competence_year = v_year and competence_month = v_number;

    select coalesce(sum(revenue_adjustment_cents), 0),
      count(*) filter (where profit_impact_cents is null or cost_completeness in ('partial', 'unknown'))
    into v_returned, v_unknown_adjustments
    from public.sale_adjustments
    where company_id = p_company_id and competence_year = v_year and competence_month = v_number;

    select coalesce(sum(amount_cents) filter (where charge_kind = 'sale_fee'), 0),
      coalesce(sum(amount_cents) filter (where charge_kind = 'seller_freight'), 0)
    into v_recovered_fees, v_recovered_freight
    from public.sale_charge_recoveries
    where company_id = p_company_id and competence_year = v_year and competence_month = v_number;

    select coalesce(sum(management_loss_cents) filter (where cost_state = 'known'), 0),
      count(*) filter (where cost_state <> 'known' or management_loss_cents is null)
    into v_loss, v_unknown_disposals
    from public.inventory_item_disposals
    where company_id = p_company_id and competence_year = v_year and competence_month = v_number;

    select coalesce(jsonb_object_agg(category, amount), '{}'::jsonb) into v_expenses
    from (
      select coalesce(expense_category::text, 'uncategorized') as category, sum(original_amount_cents) as amount
      from public.financial_obligations
      where company_id = p_company_id and obligation_origin = 'general_expense' and status <> 'cancelled'
        and competence_date >= v_month and competence_date < v_month + interval '1 month'
      group by 1
    ) e;

    -- O que não tem linha própria vai para "Outras despesas", inclusive categorias futuras.
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb), coalesce(sum(value::numeric), 0)
    into v_other, v_other_total
    from jsonb_each_text(v_expenses)
    where key not in ('das_mei', 'other_taxes', 'shipping_packaging', 'sales_fees', 'accounting_bank', 'warranty');

    v_fees := v_fees - v_recovered_fees + coalesce((v_expenses->>'sales_fees')::numeric, 0);
    v_freight := v_freight - v_recovered_freight + coalesce((v_expenses->>'shipping_packaging')::numeric, 0);
    v_taxes := coalesce((v_expenses->>'das_mei')::numeric, 0) + coalesce((v_expenses->>'other_taxes')::numeric, 0);
    v_accountant := coalesce((v_expenses->>'accounting_bank')::numeric, 0);
    v_maintenance := coalesce((v_expenses->>'warranty')::numeric, 0);
    -- O custo reconhecido do BI-01 inclui a perda de descarte; aqui ela tem linha própria.
    v_cogs := (v_evidence #>> '{snapshot_summary,recognized_known_cost_cents}')::numeric - v_loss;
    v_write_off := coalesce((v_evidence #>> '{snapshot_summary,openingEffects,loss}')::numeric, 0)
      - coalesce((v_evidence #>> '{snapshot_summary,openingEffects,gain}')::numeric, 0);
    v_net := v_gross - v_discount - v_returned;

    v_months := v_months || jsonb_build_object(
      'month', to_char(v_month, 'YYYY-MM-DD'),
      'grossCents', v_gross::text,
      'deductionsCents', (v_discount + v_returned)::text,
      'netRevenueCents', v_net::text,
      'cogsCents', v_cogs::text,
      'grossProfitCents', (v_net - v_cogs)::text,
      'feesCents', v_fees::text,
      'freightCents', v_freight::text,
      'taxesCents', v_taxes::text,
      'accountantCents', v_accountant::text,
      'maintenanceCents', v_maintenance::text,
      'otherCents', v_other_total::text,
      'otherByCategory', v_other,
      'inventoryLossCents', v_loss::text,
      'writeOffCents', v_write_off::text,
      'resultCents', (v_net - v_cogs - v_fees - v_freight - v_taxes - v_accountant - v_maintenance
        - v_other_total - v_loss - v_write_off)::text,
      'gaps', jsonb_build_object(
        'unknownCostUnits', v_unknown_units,
        'unknownCostAdjustments', v_unknown_adjustments,
        'unknownCostDisposals', v_unknown_disposals,
        'legacyRecords',
          (select count(*) from public.legacy_sales_records
            where company_id = p_company_id and competence_year = v_year and competence_month = v_number)
          + (select count(*) from public.legacy_period_expenses
            where company_id = p_company_id and competence_year = v_year and competence_month = v_number),
        'retainedDepositsCents',
          (select coalesce(sum(retained_amount_cents), 0)::text from public.reservations
            where company_id = p_company_id and retained_amount_cents > 0
              and date_trunc('month', closed_at at time zone v_timezone) = v_month::timestamp)
      )
    );
  end loop;

  return jsonb_build_object('companyId', p_company_id, 'months', v_months);
end $$;

revoke all on function public.query_income_statement(uuid, date, date) from public, anon, authenticated, service_role;
grant execute on function public.query_income_statement(uuid, date, date) to authenticated;
notify pgrst, 'reload schema';
