-- Conta o pareamento por grupos e limita a busca dos pares exibidos antes de materializá-los.
create or replace function public.query_bi04_precutoff_expenses(
  p_company_id uuid,
  p_from_month date,
  p_to_month date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  c_record_limit constant integer := 25;
  c_candidate_limit constant integer := 25;
  v_result jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);

  if p_from_month is null or p_to_month is null
     or p_from_month <> pg_catalog.date_trunc('month', p_from_month::timestamp)::date
     or p_to_month <> pg_catalog.date_trunc('month', p_to_month::timestamp)::date
     or p_from_month < date '1970-01-01' or p_to_month > date '2100-12-01'
     or p_from_month > p_to_month then
    raise exception 'invalid_month_window: informe o primeiro dia do mês inicial e do final, em ordem'
      using errcode = '22023';
  end if;
  if p_to_month >= (p_from_month + interval '120 months')::date then
    raise exception 'invalid_month_window: o recorte não pode passar de 120 meses' using errcode = '22023';
  end if;

  with opening_ctx as (
    select o.id, o.contract_version, o.reference_date, o.cutoff_semantics, o.server_timezone,
      o.review_version, o.confirmed_at,
      pg_catalog.date_trunc('month', o.reference_date::timestamp)::date as cutoff_month
    from public.company_openings o
    where o.company_id = p_company_id
  ),
  cutoff as (
    select o.*,
      o.reference_date = (o.cutoff_month + interval '1 month')::date - 1 as ends_on_cutoff
    from opening_ctx o
  ),
  window_ctx as (
    select c.cutoff_month, c.ends_on_cutoff,
      p_from_month as from_month,
      least(p_to_month, case when c.ends_on_cutoff then c.cutoff_month
        else (c.cutoff_month - interval '1 month')::date end) as to_month
    from cutoff c
  ),
  months as (
    select g.month_start::date as month_start
    from window_ctx w
    cross join lateral pg_catalog.generate_series(
      w.from_month::timestamp, w.to_month::timestamp, interval '1 month'
    ) as g(month_start)
  ),
  legacy as (
    select e.id,
      pg_catalog.make_date(e.competence_year, e.competence_month, 1) as month_start,
      e.date_precision, e.business_date, e.label, e.normalized_label,
      e.resolved_amount_cents as amount_cents, e.zero_confirmed,
      e.imported_at as recorded_at
    from public.legacy_period_expenses e
    join months m on m.month_start = pg_catalog.make_date(e.competence_year, e.competence_month, 1)
    where e.company_id = p_company_id
  ),
  operational as (
    select o.id,
      m.month_start,
      o.competence_date, o.description as label,
      internal.normalize_migration_text_token(o.description) as normalized_label,
      o.counterparty_name, o.original_amount_cents as amount_cents, o.status, o.recorded_at
    from public.financial_obligations o
    join months m
      on o.competence_date >= m.month_start
     and o.competence_date < (m.month_start + interval '1 month')::date
    where o.company_id = p_company_id
      and o.obligation_origin = 'general_expense'
      and o.status <> 'cancelled'
  ),
  operational_by_amount as (
    select month_start, amount_cents, pg_catalog.count(*) as total
    from operational
    group by month_start, amount_cents
  ),
  operational_by_label as (
    select month_start, normalized_label, pg_catalog.count(*) as total
    from operational
    group by month_start, normalized_label
  ),
  operational_by_both as (
    select month_start, amount_cents, normalized_label, pg_catalog.count(*) as total
    from operational
    group by month_start, amount_cents, normalized_label
  ),
  legacy_matches as materialized (
    select l.*,
      -- Um mesmo par pode coincidir tanto no valor quanto no rótulo.
      coalesce(a.total, 0) + coalesce(n.total, 0) - coalesce(b.total, 0) as candidate_count
    from legacy l
    left join operational_by_amount a using (month_start, amount_cents)
    left join operational_by_label n using (month_start, normalized_label)
    left join operational_by_both b using (month_start, amount_cents, normalized_label)
  ),
  legacy_ranked as (
    select l.*,
      pg_catalog.row_number() over (
        partition by l.month_start
        order by (l.candidate_count > 0) desc,
          l.business_date asc nulls last, l.id asc
      ) as rn
    from legacy_matches l
  ),
  operational_ranked as (
    select o.*,
      pg_catalog.row_number() over (
        partition by o.month_start
        order by (a.month_start is not null or n.month_start is not null) desc,
          o.competence_date asc, o.id asc
      ) as rn
    from operational o
    left join (select distinct month_start, amount_cents from legacy) a using (month_start, amount_cents)
    left join (select distinct month_start, normalized_label from legacy) n using (month_start, normalized_label)
  ),
  candidate_totals as (
    select month_start, pg_catalog.sum(candidate_count)::bigint as total
    from legacy_matches
    group by month_start
  ),
  candidate_legacy as (
    select ranked.month_start, ranked.id, ranked.amount_cents, ranked.normalized_label
    from (
      select l.*,
        pg_catalog.row_number() over (partition by l.month_start order by l.id) as rn
      from legacy_matches l
      where l.candidate_count > 0
    ) ranked
    where ranked.rn <= c_candidate_limit
  ),
  pairs_ranked as (
    -- Na ordem (id legado, id operacional), nenhum par depois dos primeiros 25 de qualquer
    -- uma das duas etapas pode aparecer entre os 25 primeiros do mês.
    select l.month_start, l.id as legacy_id, p.id as operational_id, p.same_amount, p.same_label,
      pg_catalog.row_number() over (partition by l.month_start order by l.id, p.id) as rn
    from candidate_legacy l
    cross join lateral (
      select o.id, l.amount_cents = o.amount_cents as same_amount,
        l.normalized_label = o.normalized_label as same_label
      from operational o
      where o.month_start = l.month_start
        and (l.amount_cents = o.amount_cents or l.normalized_label = o.normalized_label)
      order by o.id
      limit c_candidate_limit
    ) p
  ),
  legacy_month as (
    select l.month_start,
      pg_catalog.count(*)::integer as total,
      pg_catalog.sum(l.amount_cents::numeric) as subtotal,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id,
        'datePrecision', l.date_precision,
        'businessDate', pg_catalog.to_char(l.business_date, 'YYYY-MM-DD'),
        'label', l.label,
        'amountCents', l.amount_cents::text,
        'zeroConfirmed', l.zero_confirmed,
        'recordedAfterOpening', l.recorded_at > (select c.confirmed_at from cutoff c)
      ) order by l.rn) filter (where l.rn <= c_record_limit) as records
    from legacy_ranked l
    group by l.month_start
  ),
  operational_month as (
    select o.month_start,
      pg_catalog.count(*)::integer as total,
      pg_catalog.sum(o.amount_cents::numeric) as subtotal,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', o.id,
        'datePrecision', 'exact_date',
        'competenceDate', pg_catalog.to_char(o.competence_date, 'YYYY-MM-DD'),
        'label', o.label,
        'counterpartyName', o.counterparty_name,
        'amountCents', o.amount_cents::text,
        'status', o.status,
        'recordedAfterOpening', o.recorded_at > (select c.confirmed_at from cutoff c)
      ) order by o.rn) filter (where o.rn <= c_record_limit) as records
    from operational_ranked o
    group by o.month_start
  ),
  candidate_month as (
    select p.month_start,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'legacyExpenseId', p.legacy_id,
        'obligationId', p.operational_id,
        'reasons', pg_catalog.to_jsonb(pg_catalog.array_remove(array[
          case when p.same_amount then 'same_amount' end,
          case when p.same_label then 'same_normalized_label' end
        ], null)),
        'decision', 'undecided',
        'legacyRecordListed', lr.rn <= c_record_limit,
        'operationalRecordListed', orr.rn <= c_record_limit
      ) order by p.rn) as items
    from pairs_ranked p
    join legacy_ranked lr on lr.id = p.legacy_id
    join operational_ranked orr on orr.id = p.operational_id
    where p.rn <= c_candidate_limit
    group by p.month_start
  ),
  month_blocks as (
    select m.month_start,
      pg_catalog.jsonb_build_object(
        'competenceKey', pg_catalog.to_char(m.month_start, 'YYYY-MM'),
        'legacy', pg_catalog.jsonb_build_object(
          'count', coalesce(l.total, 0),
          'subtotalCents', l.subtotal::text,
          'records', coalesce(l.records, '[]'::jsonb),
          'omittedRecordCount', greatest(coalesce(l.total, 0) - c_record_limit, 0)
        ),
        'operational', pg_catalog.jsonb_build_object(
          'count', coalesce(o.total, 0),
          'subtotalCents', o.subtotal::text,
          'records', coalesce(o.records, '[]'::jsonb),
          'omittedRecordCount', greatest(coalesce(o.total, 0) - c_record_limit, 0)
        ),
        'candidates', pg_catalog.jsonb_build_object(
          'totalCount', coalesce(ct.total, 0),
          'items', coalesce(c.items, '[]'::jsonb),
          'omittedCount', greatest(coalesce(ct.total, 0) - c_candidate_limit, 0)
        )
      ) as block,
      coalesce(l.total, 0) > c_record_limit
        or coalesce(o.total, 0) > c_record_limit
        or coalesce(ct.total, 0) > c_candidate_limit as truncated
    from months m
    left join legacy_month l on l.month_start = m.month_start
    left join operational_month o on o.month_start = m.month_start
    left join candidate_totals ct on ct.month_start = m.month_start
    left join candidate_month c on c.month_start = m.month_start
  )
  select pg_catalog.jsonb_build_object(
    'contractVersion', 'bi04-precutoff-expenses.v1',
    'singleSnapshot', true,
    'companyId', p_company_id,
    'status', case
      when not exists (select 1 from cutoff) then 'no_opening'
      when not exists (select 1 from months) then 'no_eligible_months'
      else 'ready'
    end,
    'requested', pg_catalog.jsonb_build_object(
      'fromMonth', pg_catalog.to_char(p_from_month, 'YYYY-MM'),
      'toMonth', pg_catalog.to_char(p_to_month, 'YYYY-MM')
    ),
    'eligible', (
      select pg_catalog.jsonb_build_object(
        'fromMonth', pg_catalog.to_char(pg_catalog.min(m.month_start), 'YYYY-MM'),
        'toMonth', pg_catalog.to_char(pg_catalog.max(m.month_start), 'YYYY-MM')
      )
      from months m
      having pg_catalog.count(*) > 0
    ),
    'opening', (
      select pg_catalog.jsonb_build_object(
        'openingId', c.id,
        'referenceDate', pg_catalog.to_char(c.reference_date, 'YYYY-MM-DD'),
        'reviewVersion', c.review_version,
        'contractVersion', c.contract_version,
        'cutoffSemantics', c.cutoff_semantics,
        'serverTimezone', c.server_timezone,
        'confirmedAt', c.confirmed_at
      )
      from cutoff c
    ),
    'straddlingMonth', (
      select pg_catalog.jsonb_build_object(
        'competenceKey', pg_catalog.to_char(c.cutoff_month, 'YYYY-MM'),
        'withinRequestedWindow', c.cutoff_month between p_from_month and p_to_month,
        'excluded', true
      )
      from cutoff c
      where not c.ends_on_cutoff
    ),
    'evidence', pg_catalog.jsonb_build_object(
      'kind', 'live_read_not_sealed',
      'sealedByOpening', false,
      'promotesCoverage', false
    ),
    'deduction', pg_catalog.jsonb_build_object(
      'allowed', false,
      'pendingDecisions', pg_catalog.jsonb_build_array('D-11', 'D-18')
    ),
    'limits', pg_catalog.jsonb_build_object(
      'recordsPerSourcePerMonth', c_record_limit,
      'candidatePairsPerMonth', c_candidate_limit
    ),
    'truncated', coalesce((select pg_catalog.bool_or(b.truncated) from month_blocks b), false),
    'months', coalesce(
      (select pg_catalog.jsonb_agg(b.block order by b.month_start) from month_blocks b),
      '[]'::jsonb
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.query_bi04_precutoff_expenses(uuid, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.query_bi04_precutoff_expenses(uuid, date, date) to authenticated;
