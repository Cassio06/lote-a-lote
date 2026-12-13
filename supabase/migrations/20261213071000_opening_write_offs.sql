-- D-25. A natureza do saldo determina o sinal. A correção herda tipo, data
-- e valor do evento original. O histórico continua imutável e sem exclusões.
alter table public.opening_settlements
  add column write_off boolean not null default false,
  drop constraint opening_settlements_check,
  add constraint opening_settlements_reason_check check (
    case when write_off or reversal_of is not null then
      reason is not null and length(btrim(reason)) between 1 and 500 and reason ~ '[^[:space:]]'
    else reason is null end
  );

-- Falhar na migration se a definição publicada não tiver exatamente uma ocorrência.
create function pg_temp.d25_replace(ddl text, needle text, replacement text)
returns text language plpgsql as $$
begin
  if array_length(string_to_array(ddl, needle), 1) is distinct from 2 then
    raise exception 'D-25: trecho inesperado (%)', needle;
  end if;
  return replace(ddl, needle, replacement);
end;
$$;

do $$
declare
  ddl text := pg_get_functiondef('public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text)'::regprocedure);
begin
  ddl := pg_temp.d25_replace(ddl, 'p_reason text DEFAULT NULL::text)',
    'p_reason text DEFAULT NULL::text, p_write_off boolean DEFAULT false, p_expected_version integer DEFAULT NULL)');
  -- O hash de comandos antigos não muda. Uma chave antiga não pode virar perda.
  ddl := pg_temp.d25_replace(ddl, '  v_attempt record;', '  v_version integer;
  v_attempt record;');
  ddl := pg_temp.d25_replace(ddl, '  select * into v_attempt', $patch$
  if p_write_off is null or (p_write_off and p_reversal_of is not null) then
    raise exception 'invalid_settlement_kind' using errcode = '22023';
  end if;
  if p_write_off then v_request := v_request || jsonb_build_object('writeOff',true); end if;
  if p_expected_version is not null then
    v_request := v_request || jsonb_build_object('expectedVersion',p_expected_version);
  end if;
  select * into v_attempt$patch$);
  ddl := pg_temp.d25_replace(ddl, '  if p_reversal_of is not null then', $patch$
  -- Sob o mesmo lock das baixas em dinheiro, a versão é o tamanho do histórico
  -- do título. Um estorno também avança a versão, mesmo restaurando o valor.
  if p_expected_version is not null then
    select count(*) into v_version from public.opening_settlements s
    where s.company_id = p_company_id and s.balance_id = p_balance_id
      and s.item_id is not distinct from p_item_id;
    if v_version <> p_expected_version then
      raise exception 'version_conflict' using errcode = 'P0411', detail = 'current_version=' || v_version;
    end if;
  end if;

  if p_reversal_of is not null then$patch$);
  ddl := pg_temp.d25_replace(ddl, '    p_amount_cents := v_original.amount_cents;',
    '    p_write_off := v_original.write_off;
    p_amount_cents := v_original.amount_cents;');
  ddl := pg_temp.d25_replace(ddl, '    if p_reason is not null or p_amount_cents is null', $patch$
    if p_write_off and (p_reason is null or length(btrim(p_reason)) not between 1 and 500
       or p_reason !~ '[^[:space:]]') then
      raise exception 'invalid_write_off_reason' using errcode = '22023';
    end if;
    if (not p_write_off and p_reason is not null) or p_amount_cents is null$patch$);
  ddl := pg_temp.d25_replace(ddl, 'reversal_of, reason, actor_user_id, command_execution_id)',
    'reversal_of, reason, write_off, actor_user_id, command_execution_id)');
  ddl := pg_temp.d25_replace(ddl, 'btrim(p_reason), v_actor, v_attempt.execution_id);',
    'btrim(p_reason), p_write_off, v_actor, v_attempt.execution_id);

  if p_write_off then return v_response; end if;');
  drop function public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text);
  execute ddl;
end;
$$;
revoke all on function public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text,boolean,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.record_opening_settlement(uuid,text,uuid,uuid,bigint,date,uuid,text,boolean,integer)
  to authenticated;

do $$
declare
  ddl text := pg_get_functiondef('public.query_opening_settlements(uuid,date)'::regprocedure);
begin
  execute pg_temp.d25_replace(ddl, $a$'reversalOf',s.reversal_of$a$, $b$'writeOff',s.write_off,'reversalOf',s.reversal_of$b$);

  ddl := pg_get_functiondef('public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)'::regprocedure);
  -- Manter o recorte, o teto e uma linha por conta. Só o CSV de contas a pagar
  -- recebe o histórico de perdões do título (inclusive os estornados).
  ddl := pg_temp.d25_replace(ddl, 'as paid
    from public.opening_settlements s', $patch$as paid,
      jsonb_agg(jsonb_build_object('date',s.effective_date,'amount',s.amount_cents,
        'reversed',s.reversal_of is not null,'reason',s.reason) order by s.recorded_at,s.id)
        filter (where s.write_off) as forgiveness
    from public.opening_settlements s$patch$);
  ddl := pg_temp.d25_replace(ddl, 'coalesce(e.paid,0) paid,', 'coalesce(e.paid,0) paid, e.forgiveness,');
  ddl := pg_temp.d25_replace(ddl, 'null::text as due_month', 'null::text as due_month, null::jsonb as forgiveness');
  ddl := pg_temp.d25_replace(ddl, 'v_today, a.due_month', 'v_today, a.due_month, a.forgiveness');
  execute pg_temp.d25_replace(ddl, $a$'counterparty_name', p.counterparty_name
            )$a$, $b$'counterparty_name', p.counterparty_name
            ) || case when p.forgiveness is null then '{}'::jsonb
                      else jsonb_build_object('forgiveness', p.forgiveness) end$b$);
end;
$$;

-- O mesmo subtotal nas três leituras, sem expor outra RPC nem mudar os
-- privilégios da BI-01 (invoker). Apenas literais desta migration entram no SQL.
create function pg_temp.d25_effects(period_start text, period_end text)
returns text language sql as $$
  select format($query$(
    select date_trunc('month',s.effective_date::timestamp)::date as month,
      jsonb_build_object(
        'loss',coalesce(sum(s.amount_cents) filter (where b.nature='receivable'),0)::text,
        'gain',coalesce(sum(s.amount_cents) filter (where b.nature='payable'),0)::text) as effects
    from public.opening_settlements s
    join public.opening_balances b on b.company_id=s.company_id and b.id=s.balance_id
    where s.company_id=p_company_id and s.write_off and s.reversal_of is null
      and s.effective_date between %s and %s
      and not exists (select from public.opening_settlements r where r.company_id=s.company_id and r.reversal_of=s.id)
    group by 1
  )$query$,period_start,period_end)
$$;

do $$
declare
  ddl text := pg_get_functiondef('public.query_bi04_reconciled_months(uuid,date,date)'::regprocedure);
begin
  ddl := pg_temp.d25_replace(ddl, $a$'history',h.part$a$, $b$'openingEffects',e.effects,'history',h.part$b$);
  execute pg_temp.d25_replace(ddl, 'left join grouped g on g.month = m.month',
    'left join grouped g on g.month = m.month
    left join ' || pg_temp.d25_effects('p_from_month', $end$(p_to_month + interval '1 month - 1 day')::date$end$)
      || ' e on e.month=m.month');

  ddl := pg_get_functiondef('public.query_bi01_operational_dataset(uuid,text,text,boolean,uuid,text,text,text)'::regprocedure);
  execute pg_temp.d25_replace(ddl, $a$'general_expenses_reference', coalesce($a$, $b$'opening_effects', (
      select jsonb_object_agg(to_char(e.month,'YYYY-MM'),e.effects)
      from $b$ || pg_temp.d25_effects('v_start_date','v_end_date') || $b$ e
    ),
    'general_expenses_reference', coalesce($b$);
end;
$$;

-- A revisão captura os efeitos exibidos e protege a confirmação contra mudanças.
-- Depois de fechado, o recorde continua validado pelas evidências BI-01 originais.
-- O histórico preserva o valor confirmado e o Painel lê as baixas ao vivo.
alter table public.monthly_period_closings
  drop constraint monthly_period_closings_result_after_expenses_coherence_check,
  add constraint monthly_period_closings_result_after_expenses_coherence_check check (
    (incomplete_cost_fact_count > 0 and realized_profit_cents is null and result_after_general_expenses_cents is null)
    or (incomplete_cost_fact_count = 0 and realized_profit_cents is not null and
      case when source = 'operational' and general_expenses_coverage_attested then
        result_after_general_expenses_cents is not distinct from
          realized_profit_cents - general_expenses_total_cents
          + coalesce((snapshot_summary #>> '{openingEffects,gain}')::bigint,0)
          - coalesce((snapshot_summary #>> '{openingEffects,loss}')::bigint,0)
      else result_after_general_expenses_cents is null end)
  );

do $$
declare
  ddl text := pg_get_functiondef('internal.compute_bi01_period_evidence(uuid,text,integer,integer)'::regprocedure);
begin
  ddl := pg_temp.d25_replace(ddl, 'v_snapshot_summary jsonb;', 'v_snapshot_summary jsonb;
  v_opening jsonb;');
  ddl := pg_temp.d25_replace(ddl, '  v_activity_fingerprint := pg_catalog.encode(', $patch$
  if p_source = 'operational' then
    select effects into v_opening from $patch$ || pg_temp.d25_effects('v_start_date','v_end_date') || $patch$ e;
    if found then
      v_snapshot_summary := v_snapshot_summary || jsonb_build_object('openingEffects',v_opening);
    end if;
  end if;
  v_activity_fingerprint := pg_catalog.encode($patch$);
  execute pg_temp.d25_replace(ddl, $a$'snapshot_summary', v_snapshot_summary$a$, $b$
    'review_fingerprint',case when v_opening is null then v_evidence_fingerprint
      else encode(sha256(convert_to(v_evidence_fingerprint || v_opening::text,'UTF8')),'hex') end,
    'opening_net',coalesce((v_opening->>'gain')::bigint - (v_opening->>'loss')::bigint,0)::text,
    'snapshot_summary', v_snapshot_summary$b$);

  ddl := pg_get_functiondef('public.review_bi01_period_closing(uuid,text,integer,integer)'::regprocedure);
  ddl := pg_temp.d25_replace(ddl, $a$v_projected_after_expenses := v_realized_profit_cents - v_general_expenses_total_cents;$a$,
    $b$v_projected_after_expenses := v_realized_profit_cents - v_general_expenses_total_cents
      + (v_evidence->>'opening_net')::bigint;$b$);
  execute pg_temp.d25_replace(ddl, $a$'projected_result_after_general_expenses_cents', v_projected_after_expenses::text$a$,
    $b$'evidence_fingerprint', v_evidence->>'review_fingerprint',
      'projected_result_after_general_expenses_cents', v_projected_after_expenses::text$b$);

  ddl := pg_get_functiondef('public.confirm_bi01_period_closing(uuid,text,text,integer,integer,text,boolean,boolean,text)'::regprocedure);
  ddl := pg_temp.d25_replace(ddl, 'if v_live_fingerprint <> v_expected_fp then',
    $b$if v_live_evidence->>'review_fingerprint' <> v_expected_fp then$b$);
  execute pg_temp.d25_replace(ddl, $a$v_result_after_general_expenses_cents := v_realized_profit_cents - v_general_expenses_total_cents;$a$,
    $b$v_result_after_general_expenses_cents := v_realized_profit_cents - v_general_expenses_total_cents
        + (v_live_evidence->>'opening_net')::bigint;$b$);
end;
$$;
drop function pg_temp.d25_effects(text,text);
drop function pg_temp.d25_replace(text,text,text);
notify pgrst, 'reload schema';
