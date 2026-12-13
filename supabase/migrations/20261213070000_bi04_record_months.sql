-- D-24. A competência dividida exige conferência válida das duas fontes.
-- Se o corte encerra o mês, só há o lado histórico.
do $$
declare
  ddl text := pg_get_functiondef('public.query_bi04_reconciled_months(uuid,date,date)'::regprocedure);
  old_part text;
  new_part text;
begin
  for old_part, new_part in values
    ($a$then coalesce((internal.resolve_bi01_period_closing_state(p_company_id, 'operational',
          extract(year from m)::integer, extract(month from m)::integer)->>'zero_activity_verified')::boolean, false)
        else true end as other_side_zero$a$,
     $b$then internal.resolve_bi01_period_closing_state(p_company_id, 'operational',
          extract(year from m)::integer, extract(month from m)::integer)
        else jsonb_build_object('closing_status','closed','zero_activity_verified',true) end as other_side$b$),
    ($a$'closed',coalesce(m.closing->>'closing_status' = 'closed',false)$a$,
     $b$'closed',coalesce(m.other_side->>'closing_status' = 'closed' and m.closing->>'closing_status' = 'closed',false)$b$),
    ($a$m.other_side_zero and$a$, $b$coalesce((m.other_side->>'zero_activity_verified')::boolean,false) and$b$)
  loop
    if array_length(string_to_array(ddl, old_part), 1) is distinct from 2 then
      raise exception 'D-24: trecho inesperado em query_bi04_reconciled_months (%)', old_part;
    end if;
    ddl := replace(ddl, old_part, new_part);
  end loop;
  execute ddl;
end;
$$;
