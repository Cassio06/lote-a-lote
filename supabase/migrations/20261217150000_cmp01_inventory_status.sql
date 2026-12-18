begin;

alter table public.inventory_items
  drop constraint inventory_items_operational_status_check,
  add constraint inventory_items_operational_status_check check (operational_status in (
    'pending_inspection', 'available', 'reserved', 'in_maintenance', 'in_testing',
    'sold', 'returned_for_inspection', 'traded', 'discarded', 'own_use'
  ));

alter table public.inventory_item_events
  drop constraint inventory_item_events_previous_status_check,
  drop constraint inventory_item_events_new_status_check,
  add constraint inventory_item_events_previous_status_check check (previous_status in (
    'pending_inspection', 'available', 'reserved', 'in_maintenance', 'in_testing',
    'sold', 'returned_for_inspection', 'traded', 'discarded', 'own_use'
  )),
  add constraint inventory_item_events_new_status_check check (new_status in (
    'pending_inspection', 'available', 'reserved', 'in_maintenance', 'in_testing',
    'sold', 'returned_for_inspection', 'traded', 'discarded', 'own_use'
  ));

alter table public.stock_alerts
  drop constraint stock_alerts_resolution_reason_check,
  add constraint stock_alerts_resolution_reason_check check (resolution_reason in (
    'sold', 'traded_out', 'discarded', 'own_use', 'manual', 'superseded_by_higher_band',
    'superseded_by_new_cycle', 'superseded_by_policy_change', 'reclassified_healthy'
  ));

-- As buscas da abertura dependem destes predicados para manter o acesso por
-- índice quando o conjunto de situações físicas inclui unidades em teste.
drop index public.idx_inventory_items_opening_serial, public.idx_inventory_items_opening_title_condition;
create index idx_inventory_items_opening_serial
  on public.inventory_items (company_id, (internal.normalize_opening_serial(serial_number) collate "C"), id)
  where operational_status in (
    'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection', 'in_testing'
  ) and serial_number is not null;
create index idx_inventory_items_opening_title_condition
  on public.inventory_items (company_id, (internal.normalize_migration_text_token(title) collate "C"), condition, id)
  where operational_status in (
    'pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection', 'in_testing'
  );

create function public.change_inventory_status(
  p_company_id uuid, p_idempotency_key text, p_item_id uuid, p_expected_version integer,
  p_target_status text, p_business_date date, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_actor uuid := auth.uid();
  v_reason text := nullif(btrim(p_reason), '');
  v_attempt record;
  v_item public.inventory_items%rowtype;
  v_request jsonb;
  v_cost record;
  v_response jsonb;
  v_event uuid;
  v_withdrawal uuid;
  v_last_transition date;
  v_version integer;
  v_testing_sources constant text[] := array['available', 'pending_inspection', 'in_maintenance'];
begin
  if v_actor is null or not exists (
    select 1 from public.company_memberships
    where company_id = p_company_id and user_id = v_actor and status = 'active'
  ) then
    raise exception 'active company membership required' using errcode = '42501';
  end if;
  if p_item_id is null or coalesce(p_expected_version, 0) < 1 or p_target_status is null
     or p_business_date is null or p_business_date < date '1970-01-01'
     or p_business_date > (now() at time zone internal.stock_aging_company_timezone(p_company_id))::date
     or char_length(v_reason) > 240 then
    raise exception 'invalid inventory status request' using errcode = '22023';
  end if;

  v_request := jsonb_build_object('item_id', p_item_id, 'expected_version', p_expected_version,
    'target_status', p_target_status, 'business_date', p_business_date, 'reason', v_reason);
  select * into v_attempt from internal.begin_idempotent_command(
    p_company_id, 'change_inventory_status', p_idempotency_key, v_request, v_actor, 'user');
  if v_attempt.status = 'replayed' then return v_attempt.response_payload; end if;

  select * into v_item from public.inventory_items
  where company_id = p_company_id and id = p_item_id for update;
  if not found then
    raise exception 'inventory item not found' using errcode = '23503';
  end if;
  if v_item.version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0411', detail = 'current_version=' || v_item.version;
  end if;
  if not (
    (p_target_status = 'in_testing' and v_item.operational_status = any(v_testing_sources))
    or (v_item.operational_status = 'in_testing' and p_target_status = any(v_testing_sources))
    or (p_target_status = 'own_use' and (v_item.operational_status = any(v_testing_sources)
      or v_item.operational_status = 'in_testing'))
    or (v_item.operational_status = 'own_use' and p_target_status = 'available')
  ) then
    raise exception 'inventory status transition not permitted' using errcode = '22023';
  end if;
  if 'own_use' in (v_item.operational_status, p_target_status) and v_reason is null then
    raise exception 'inventory status reason required' using errcode = '22023';
  end if;
  if v_item.current_cycle_number > 1 and p_target_status in ('available', 'own_use')
     and not exists (
       select 1 from public.inventory_item_events e
       where e.company_id = p_company_id and e.item_id = p_item_id
         and e.cycle_number = v_item.current_cycle_number and e.new_status = 'available'
     ) then
    raise exception 'returned unit requires an explicit approved evaluation before becoming available'
      using errcode = '22023';
  end if;

  select * into v_cost from internal.get_inventory_cycle_cost(p_company_id, p_item_id);
  select e.business_date into v_last_transition
  from public.inventory_item_events e
  where e.company_id = p_company_id and e.item_id = p_item_id
    and e.cycle_number = v_item.current_cycle_number
    and e.previous_status is distinct from e.new_status
  order by e.business_date desc, e.recorded_at desc, e.id desc limit 1;
  if p_business_date < greatest(v_cost.cycle_entry_date, v_last_transition) then
    raise exception 'business_date cannot precede the latest status change or cycle entry'
      using errcode = '22023';
  end if;
  if v_item.operational_status = 'own_use' then
    select e.id into strict v_withdrawal from public.inventory_item_events e
    where e.company_id = p_company_id and e.item_id = p_item_id
      and e.cycle_number = v_item.current_cycle_number and e.new_status = 'own_use'
      and e.event_type = 'status_changed'
    order by (e.details ->> 'new_version')::integer desc limit 1;
  end if;

  update public.inventory_items set operational_status = p_target_status, version = version + 1
  where company_id = p_company_id and id = p_item_id returning version into v_version;

  insert into public.inventory_item_events (
    company_id, item_id, acquisition_id, cycle_number, event_type, previous_status, new_status,
    business_date, actor_user_id, actor_source, command_execution_id, summary, details
  ) values (
    p_company_id, p_item_id, v_item.origin_acquisition_id, v_item.current_cycle_number,
    'status_changed', v_item.operational_status, p_target_status, p_business_date, v_actor, 'user',
    v_attempt.execution_id,
    case when p_target_status = 'own_use' then 'Retirada para uso próprio'
      when v_item.operational_status = 'own_use' then 'Estorno da retirada para uso próprio'
      when p_target_status = 'in_testing' then 'Unidade em teste'
      else 'Teste da unidade encerrado' end,
    jsonb_strip_nulls(jsonb_build_object('reason', v_reason, 'reversal_of', v_withdrawal,
      'cost_cents', case when p_target_status = 'own_use' then v_cost.total_cost_cents::text end,
      'previous_version', p_expected_version, 'new_version', v_version))
  ) returning id into v_event;

  v_response := jsonb_build_object('itemId', p_item_id, 'eventId', v_event,
    'status', p_target_status, 'version', v_version);
  perform internal.complete_idempotent_command(v_attempt.execution_id, p_company_id,
    'change_inventory_status', p_idempotency_key, v_request, v_attempt.request_hash, v_response, v_actor, 'user');
  return v_response;
end;
$$;

revoke all on function public.change_inventory_status from public, anon, authenticated, service_role;
grant execute on function public.change_inventory_status to authenticated;

-- O custo da retirada é o do ciclo na data da operação. O vínculo explícito
-- do estorno preserva a sequência de várias retiradas da mesma unidade.
create index idx_inventory_item_events_company_own_use
  on public.inventory_item_events (company_id, business_date)
  where event_type = 'status_changed' and new_status = 'own_use';

create index idx_inventory_item_events_company_own_use_reversal
  on public.inventory_item_events (company_id, (details ->> 'reversal_of'))
  where event_type = 'status_changed' and previous_status = 'own_use';

create function internal.query_inventory_owner_withdrawals(p_company_id uuid, p_start_date date, p_end_date date)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'itemId', i.id, 'sku', i.sku, 'title', i.title, 'effectiveDate', e.business_date,
    'costCents', e.details ->> 'cost_cents', 'reason', e.details ->> 'reason',
    'reversedDate', r.business_date, 'reversalReason', r.details ->> 'reason'
  ) order by e.business_date desc, e.recorded_at desc, e.id), '[]'::jsonb)
  from public.inventory_item_events e
  join public.inventory_items i on i.company_id = e.company_id and i.id = e.item_id
  left join public.inventory_item_events r on r.company_id = e.company_id
    and r.event_type = 'status_changed' and r.previous_status = 'own_use'
    and r.details ->> 'reversal_of' = e.id::text
  where e.company_id = p_company_id and e.event_type = 'status_changed'
    and e.new_status = 'own_use' and e.business_date between p_start_date and p_end_date
$$;

revoke all on function internal.query_inventory_owner_withdrawals from public, anon, authenticated, service_role;

-- Substituições com cardinalidade conferida preservam os contratos e as
-- permissões dos leitores, inclusive as assinaturas usadas pelo app anterior.
do $cmp01$
declare
  patch record;
  fn regprocedure;
  ddl text;
  hits integer;
  anchor constant text := '''manage_mei_obligations'', ''correct_sale_invoice'', ''manage_fiscal_settings'',';
  physical constant text := '''pending_inspection'', ''available'', ''reserved'', ''in_maintenance'', ''returned_for_inspection''';
  exited constant text := '(''sold'', ''traded'', ''discarded'')';
  inventory_reader constant regprocedure :=
    'public.query_company_inventory_by_category(uuid,text,text,uuid,boolean,text,text,text,integer,integer,text,bigint,bigint,text,uuid,integer,integer)';
  inventory_export constant regprocedure :=
    'public.export_company_inventory(uuid,text,text,uuid,boolean,text,text,text,integer,integer,text,bigint,bigint,text)';
  stock_units constant regprocedure := 'internal.stock_aging_units(uuid,date)';
  stock_evaluation constant regprocedure := 'internal.run_stock_aging_evaluation(uuid,uuid,text)';
begin
  for patch in
    select * from (values
      ('public.get_idempotent_command_result(uuid,text,text)'::regprocedure,
        anchor, '''change_inventory_status'', ' || anchor, 2),
      ('public.abandon_idempotent_command(uuid,text,text)'::regprocedure,
        anchor, '''change_inventory_status'', ' || anchor, 2),
      (inventory_reader, physical, physical || ', ''in_testing''', 1),
      (inventory_export, physical, physical || ', ''in_testing''', 1),
      (inventory_reader, exited, '(''sold'', ''traded'', ''discarded'', ''own_use'')', 2),
      (inventory_export, exited, '(''sold'', ''traded'', ''discarded'', ''own_use'')', 2),
      (inventory_reader, E'      ''discarded''\n', E'      ''discarded'', ''own_use'', ''in_testing''\n', 1),
      (inventory_export, E'      ''discarded''\n', E'      ''discarded'', ''own_use'', ''in_testing''\n', 1),
      (stock_units, physical, physical || ', ''in_testing''', 1),
      (stock_units, 'a.operational_status = ''in_maintenance''',
        'a.operational_status in (''in_maintenance'', ''in_testing'')', 1),
      ('internal.stock_alert_json(uuid,date,uuid)'::regprocedure, 'i.operational_status = ''in_maintenance''',
        'i.operational_status in (''in_maintenance'', ''in_testing'')', 1),
      ('public.list_stock_aging_alerts(uuid,text,text,text,integer,integer)'::regprocedure,
        'i.operational_status = ''in_maintenance''', 'i.operational_status in (''in_maintenance'', ''in_testing'')', 1),
      ('internal.resolve_stock_alerts_on_inventory_exit()'::regprocedure,
        'when ''discarded'' then ''discarded''', E'when ''discarded'' then ''discarded''\n    when ''own_use'' then ''own_use''', 1),
      (stock_evaluation, 'v_step in 1..3', 'v_step in 1..4', 1),
      (stock_evaluation, 'array[''sold'', ''traded'', ''discarded'']', 'array[''sold'', ''traded'', ''discarded'', ''own_use'']', 1),
      (stock_evaluation, 'array[''sold'', ''traded_out'', ''discarded'']', 'array[''sold'', ''traded_out'', ''discarded'', ''own_use'']', 1),
      ('public.query_stock_aging_report(uuid,text)'::regprocedure,
        '''in_maintenance'', pg_catalog.count(*) filter (where g.operational_status = ''in_maintenance''),',
        E'''in_maintenance'', pg_catalog.count(*) filter (where g.operational_status = ''in_maintenance''),\n'
        || '          ''in_testing'', pg_catalog.count(*) filter (where g.operational_status = ''in_testing''),', 1),
      ('public.query_bi04_position_components(uuid,date)'::regprocedure, physical, physical || ', ''in_testing''', 1),
      ('public.query_bi04_position_components(uuid,date)'::regprocedure, '::integer as in_maintenance,',
        E'::integer as in_maintenance,\n      (pg_catalog.count(*) filter (where u.operational_status = ''in_testing''))::integer as in_testing,', 1),
      ('public.query_bi04_position_components(uuid,date)'::regprocedure, '''in_maintenance'', st.in_maintenance,',
        E'''in_maintenance'', st.in_maintenance,\n          ''in_testing'', st.in_testing,', 1),
      ('internal.lookup_opening_stock_candidates(uuid,text,text,text)'::regprocedure, physical, physical || ', ''in_testing''', 2),
      ('internal.evaluate_opening_confirmation(uuid,jsonb,jsonb)'::regprocedure, physical, physical || ', ''in_testing''', 2),
      ('public.change_inventory_item_listed_price(uuid,text,uuid,integer,bigint)'::regprocedure, exited,
        '(''sold'', ''traded'', ''discarded'', ''own_use'')', 1),
      ('public.get_eligible_exchange_items_by_ids(uuid,uuid[])'::regprocedure, exited,
        '(''sold'', ''traded'', ''discarded'', ''own_use'')', 2),
      ('public.review_exchange(uuid,date,text,jsonb,jsonb,jsonb,boolean)'::regprocedure, exited,
        '(''sold'', ''traded'', ''discarded'', ''own_use'')', 1),
      ('public.get_item_lineage(uuid,uuid)'::regprocedure, exited,
        '(''sold'', ''traded'', ''discarded'', ''own_use'')', 2),
      ('public.get_exchange_detail(uuid,uuid)'::regprocedure, '(''traded'', ''discarded'')',
        '(''traded'', ''discarded'', ''own_use'')', 1),
      ('public.list_exchanges(uuid,text,text,date,date,text,integer,integer)'::regprocedure, exited,
        '(''sold'', ''traded'', ''discarded'', ''own_use'')', 1),
      ('public.record_inventory_item_technical_event(uuid,text,uuid,integer,text,date,text,text,text,uuid,bigint,text,jsonb)'::regprocedure,
        '(''sold'', ''traded'', ''discarded'', ''reserved'')', '(''sold'', ''traded'', ''discarded'', ''reserved'', ''own_use'', ''in_testing'')', 1),
      ('public.query_bi03_acquisition_dataset(uuid,integer)'::regprocedure, 'when ''discarded'' then (',
        'when ''own_use'' then (
              select e.business_date from public.inventory_item_events e
              where e.company_id = i.company_id and e.item_id = i.id
                and e.cycle_number = i.current_cycle_number and e.event_type = ''status_changed''
                and e.new_status = ''own_use''
              order by (e.details ->> ''new_version'')::integer desc limit 1
            )
            when ''discarded'' then (', 1),
      ('public.query_owner_transfers(uuid,date,date)'::regprocedure,
        '''months'',coalesce(', '''productWithdrawals'',internal.query_inventory_owner_withdrawals(p_company_id,p_start_date,p_end_date),'
        || E'\n      ''months'',coalesce(', 1)
    ) as patches(signature, needle, replacement, expected)
  loop
    fn := patch.signature;
    ddl := replace(pg_get_functiondef(fn), E'\r\n', E'\n');
    hits := (length(ddl) - length(replace(ddl, patch.needle, ''))) / length(patch.needle);
    if hits <> patch.expected then
      raise exception 'Review CMP-01 patch for % (%): expected %, found %', fn, patch.needle, patch.expected, hits;
    end if;
    execute replace(ddl, patch.needle, patch.replacement);
  end loop;
end;
$cmp01$;

commit;
