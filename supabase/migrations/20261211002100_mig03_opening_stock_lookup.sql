-- Busca interna e somente leitura para o contexto de revisão da abertura.
-- O serviço de revisão autoriza o owner antes de consultar este contexto.

create function internal.normalize_opening_serial(p_value text)
returns text
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select nullif(
    pg_catalog.lower(pg_catalog.btrim(p_value,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    )),
    ''
  );
$$;

revoke all on function internal.normalize_opening_serial(text) from public, anon, authenticated;

create index idx_inventory_items_opening_serial
  on public.inventory_items (company_id, (internal.normalize_opening_serial(serial_number) collate "C"), id)
  where operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
    and serial_number is not null;

create index idx_inventory_items_opening_title_condition
  on public.inventory_items (company_id, (internal.normalize_migration_text_token(title) collate "C"), condition, id)
  where operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection');

-- Retorna até 21 ids distintos e ordenados para publicar no máximo 20 sugestões.
-- Se a linha sentinela vier na resposta, 21 é limite inferior, não contagem exata.
create function internal.lookup_opening_stock_candidates(
  p_company_id uuid,
  p_title text,
  p_condition text,
  p_serial_number text
)
returns table (item_id uuid, basis text)
language sql
stable
set search_path = pg_catalog
as $$
  with search as materialized (
    select internal.normalize_opening_serial(p_serial_number) as serial,
      internal.normalize_migration_text_token(p_title) as title
  ),
  serial_candidates as materialized (
    select item.id
    from search
    join public.inventory_items item on item.company_id = p_company_id
    where search.serial is not null
      and item.serial_number is not null
      and (internal.normalize_opening_serial(item.serial_number) collate "C") = search.serial
      and item.operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
    order by item.id
    limit 21
  ),
  title_candidates as (
    select item.id
    from search
    join public.inventory_items item on item.company_id = p_company_id
    where search.title <> ''
      and (internal.normalize_migration_text_token(item.title) collate "C") = search.title
      and item.condition = p_condition
      and item.operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
      and not exists (select 1 from serial_candidates serial_match where serial_match.id = item.id)
    order by item.id
    limit (select 21 - pg_catalog.count(*) from serial_candidates)
  ),
  candidates as (
    select id, 0 as priority, 'serial_number' as basis from serial_candidates
    union all
    select id, 1 as priority, 'title_and_condition' as basis from title_candidates
  )
  select id, basis from candidates order by priority, id;
$$;

revoke all on function internal.lookup_opening_stock_candidates(uuid, text, text, text)
  from public, anon, authenticated;
