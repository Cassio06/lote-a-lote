-- VEN-HIST (D-27). O BI-02 exige uma janela de dias e pagina fatos sem
-- filtrar produto nem totalizar o recorte. Aqui a unidade de tempo é o mês.
create function public.query_legacy_sales(
  p_company_id uuid,
  p_month text default null,
  p_search text default null,
  p_after uuid default null,
  p_limit integer default 25
) returns jsonb
language plpgsql stable security invoker
set search_path = pg_catalog
as $$
declare
  result jsonb;
begin
  if not exists (
    select 1 from public.company_memberships m
    where m.company_id = p_company_id and m.user_id = auth.uid() and m.status = 'active'
  ) then
    raise exception 'active company membership required' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100
    or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    or char_length(p_search) > 2000 then
    raise exception 'invalid legacy sales filter' using errcode = '22023';
  end if;

  with filtered as (
    select id, batch_id, file_name, product_name, quantity, competence_year, competence_month,
           total_cost_cents, total_revenue_cents
    from public.legacy_sales_records
    where company_id = p_company_id
      and (p_month is null or (competence_year = left(p_month, 4)::integer
                              and competence_month = right(p_month, 2)::integer))
      and (p_search is null or strpos(lower(product_name), lower(btrim(p_search))) > 0)
  ), page as (
    select * from filtered
    where p_after is null or (competence_year, competence_month, id) <
      (select competence_year, competence_month, id from filtered where id = p_after)
    order by competence_year desc, competence_month desc, id desc
    limit p_limit + 1
  ), visible as (
    select * from page order by competence_year desc, competence_month desc, id desc limit p_limit
  )
  select jsonb_build_object(
    'companyId', p_company_id,
    'totals', (select jsonb_build_object(
      'sales', count(*),
      'missingCost', count(*) - count(total_cost_cents),
      'revenueCents', sum(total_revenue_cents)::text,
      'costCents', sum(total_cost_cents)::text,
      'profitCents', sum(total_revenue_cents - total_cost_cents)::text
    ) from filtered),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'batchId', batch_id, 'fileName', file_name, 'product', product_name,
      'quantity', quantity, 'year', competence_year, 'month', competence_month,
      'costCents', total_cost_cents::text, 'revenueCents', total_revenue_cents::text
    ) order by competence_year desc, competence_month desc, id desc) from visible), '[]'::jsonb),
    'nextAfter', case when (select count(*) from page) > p_limit then
      (select id from visible order by competence_year, competence_month, id limit 1)
    end
  ) into result;
  return result;
end;
$$;

revoke all on function public.query_legacy_sales(uuid, text, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.query_legacy_sales(uuid, text, text, uuid, integer)
  to authenticated;
