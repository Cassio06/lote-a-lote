-- MIG-03 · Prévia de abertura somente leitura (aditiva sobre 002100).
--
-- Nenhuma tabela é criada e nenhum comando de gravação é exposto. As funções são STABLE: o
-- PostgreSQL recusa escrita nelas e todas as consultas da revisão usam a mesma fotografia.
-- O servidor autoriza o owner, deriva o contexto e calcula `contentHash` e
-- `reviewContextHash` com paridade com `src/migration/openingDomain.ts`.

-- ---------------------------------------------------------------------------
-- 1. Serialização canônica
-- ---------------------------------------------------------------------------

-- Mesmo resultado de `internal.canonical_json_text`, sem uma chamada recursiva por escalar.
-- Um lote de 5.000 unidades tem mais de cem mil escalares.
create function internal.canonical_opening_json(p_val jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_result text;
begin
  case pg_catalog.jsonb_typeof(p_val)
    when 'object' then
      select '{' || coalesce(pg_catalog.string_agg(
        pg_catalog.to_json(k)::text || ':' || case
          when pg_catalog.jsonb_typeof(v) in ('object', 'array') then internal.canonical_opening_json(v)
          else v::text
        end,
        ',' order by k collate "C"
      ), '') || '}'
      into v_result
      from pg_catalog.jsonb_each(p_val) as obj(k, v);
    when 'array' then
      select '[' || coalesce(pg_catalog.string_agg(
        case
          when pg_catalog.jsonb_typeof(v) in ('object', 'array') then internal.canonical_opening_json(v)
          else v::text
        end,
        ',' order by ord
      ), '') || ']'
      into v_result
      from pg_catalog.jsonb_array_elements(p_val) with ordinality as arr(v, ord);
    else
      v_result := coalesce(p_val::text, 'null');
  end case;
  return v_result;
end;
$$;

revoke all on function internal.canonical_opening_json(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Forma do pedido
-- ---------------------------------------------------------------------------

-- Compara um objeto com a forma esperada e devolve o caminho de cada campo inesperado,
-- ausente ou de tipo errado. Sufixo `?` aceita null. Prefixo `~` torna a chave opcional.
create function internal.opening_shape_errors(p_obj jsonb, p_shape jsonb, p_path text)
returns setof text
language sql
immutable
set search_path = pg_catalog
as $$
  select p_path where pg_catalog.jsonb_typeof(p_obj) is distinct from 'object'
  union all
  select p_path || '.' || coalesce(o.key, s.key)
  from pg_catalog.jsonb_each(
    case when pg_catalog.jsonb_typeof(p_obj) = 'object' then p_obj else '{}'::jsonb end
  ) as o(key, value)
  full join pg_catalog.jsonb_each_text(p_shape) as s(key, kind) on s.key = o.key
  where pg_catalog.jsonb_typeof(p_obj) = 'object'
    and case
      when s.key is null then true
      when o.key is null then s.kind not like '~%'
      when pg_catalog.jsonb_typeof(o.value) = 'null' then s.kind not like '%?'
      else pg_catalog.jsonb_typeof(o.value) <> pg_catalog.btrim(s.kind, '~?')
    end;
$$;

revoke all on function internal.opening_shape_errors(jsonb, jsonb, text) from public, anon, authenticated;

-- Objeto com variantes por `kind`. Variante desconhecida é recusada.
create function internal.opening_tagged_shape_errors(p_obj jsonb, p_shapes jsonb, p_path text)
returns setof text
language sql
immutable
set search_path = pg_catalog
as $$
  select e
  from internal.opening_shape_errors(
    p_obj,
    coalesce(p_shapes -> (p_obj ->> 'kind'), '{"kind":"unsupported"}'::jsonb),
    p_path
  ) as e;
$$;

revoke all on function internal.opening_tagged_shape_errors(jsonb, jsonb, text) from public, anon, authenticated;

-- Recusa pedido fora do contrato ou acima dos limites antes de qualquer leitura de dados.
-- Regras de negócio (custo, data, saldo, decisão) não são recusadas aqui: viram erros por
-- campo na avaliação, para a interface mostrar todos de uma vez.
create function internal.assert_opening_review_request(p_company_id uuid, p_review jsonb)
returns void
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  c_date constant jsonb := '{"precision":"string","businessDate":"string?","competenceYear":"number?","competenceMonth":"number?"}';
  c_amounts constant jsonb := '{
    "declared":{"kind":"string","cents":"number"},
    "confirmed_zero":{"kind":"string","confirmedByUser":"boolean"},
    "unknown":{"kind":"string"}
  }';
  v_errors text[];
begin
  select pg_catalog.array_agg(e) into v_errors
  from internal.opening_shape_errors(p_review, '{
    "companyId":"string","cutoff":"object","auditFiles":"array","stockUnits":"array",
    "unselectedCandidateUnitsCount":"number","balances":"array","overlapDecisions":"array",
    "straddlingMonthDecisions":"array"
  }', '$') as e;
  if v_errors is not null then
    raise exception 'invalid_payload: campos inesperados, ausentes ou de tipo inválido: %',
      pg_catalog.array_to_string(v_errors[1:20], ', ') using errcode = '22023';
  end if;

  if (p_review ->> 'companyId') <> p_company_id::text then
    raise exception 'company_scope_mismatch: o conteúdo revisado pertence a outra empresa' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_array_length(p_review -> 'stockUnits') > 5000
    or pg_catalog.jsonb_array_length(p_review -> 'auditFiles') > 24
    or pg_catalog.jsonb_array_length(p_review -> 'balances') > 20
    or pg_catalog.jsonb_array_length(p_review -> 'overlapDecisions') > 2000
    or pg_catalog.jsonb_array_length(p_review -> 'straddlingMonthDecisions') > 120
  then
    raise exception 'batch_limit_exceeded: o lote excede o limite de itens da abertura' using errcode = '22023';
  end if;

  with units as (
    select u, '$.stockUnits[' || (ord - 1) || ']' as path
    from pg_catalog.jsonb_array_elements(p_review -> 'stockUnits') with ordinality as t(u, ord)
  ),
  balances as (
    select b, '$.balances[' || (ord - 1) || ']' as path
    from pg_catalog.jsonb_array_elements(p_review -> 'balances') with ordinality as t(b, ord)
  ),
  breakdown as (
    select i, balances.path || '.breakdown[' || (ord - 1) || ']' as path
    from balances
    cross join lateral pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array' then b -> 'breakdown' else '[]'::jsonb end
    ) with ordinality as t(i, ord)
  ),
  decisions as (
    select d, '$.overlapDecisions[' || (ord - 1) || ']' as path
    from pg_catalog.jsonb_array_elements(p_review -> 'overlapDecisions') with ordinality as t(d, ord)
  ),
  months as (
    select m, '$.straddlingMonthDecisions[' || (ord - 1) || ']' as path
    from pg_catalog.jsonb_array_elements(p_review -> 'straddlingMonthDecisions') with ordinality as t(m, ord)
  ),
  found as (
    select e from internal.opening_shape_errors(
      p_review -> 'cutoff',
      '{"referenceDate":"string","sourceKind":"string","sourceDescription":"string"}', '$.cutoff') as e
    union all
    select e
    from pg_catalog.jsonb_array_elements(p_review -> 'auditFiles') with ordinality as t(f, ord)
    cross join lateral internal.opening_shape_errors(f, '{
      "fileName":"string","contentSha256":"string","sheetName":"string","sheetIndex":"number",
      "mappingVersion":"string","preparedAt":"string"
    }', '$.auditFiles[' || (ord - 1) || ']') as e
    union all
    select e from units cross join lateral internal.opening_shape_errors(u, '{
      "unitKey":"string","rowId":"string","origin":"object","declaredRowQuantity":"number?",
      "provenance":"object?","selected":"boolean","disposition":"string","original":"object",
      "title":"string","category":"string","condition":"string","status":"string",
      "unitCost":"object","entryDate":"object","listedPriceCents":"number?","serialNumber":"string?",
      "acknowledgedSuggestionItemIds":"array","linkTargetItemId":"string?","notes":"string?"
    }', path) as e
    union all
    select e from units cross join lateral internal.opening_tagged_shape_errors(u -> 'origin', '{
      "spreadsheet_row":{"kind":"string","companyId":"string","contentSha256":"string",
        "sheetIndex":"number","rowNumber":"number","unitOrdinal":"number"},
      "manual_entry":{"kind":"string","companyId":"string","entryId":"string","unitOrdinal":"number"}
    }', path || '.origin') as e
    union all
    select e from units cross join lateral internal.opening_shape_errors(u -> 'provenance', '{
      "fileName":"string","contentSha256":"string","sheetName":"string","sheetIndex":"number",
      "rowNumber":"number","mappingVersion":"string","preparedAt":"string",
      "importedByUserId":"~string?","importedAt":"~string?"
    }', path || '.provenance') as e
    where pg_catalog.jsonb_typeof(u -> 'provenance') = 'object'
    union all
    select e from units cross join lateral internal.opening_shape_errors(u -> 'original', '{
      "rawProductName":"string?","rawQuantity":"string?","rawUnitCost":"string?","rawEntryDate":"string?"
    }', path || '.original') as e
    union all
    select e from units
    cross join lateral internal.opening_tagged_shape_errors(u -> 'unitCost', c_amounts, path || '.unitCost') as e
    union all
    select e from units
    cross join lateral internal.opening_shape_errors(u -> 'entryDate', c_date, path || '.entryDate') as e
    union all
    select path || '.acknowledgedSuggestionItemIds' from units
    where case when pg_catalog.jsonb_typeof(u -> 'acknowledgedSuggestionItemIds') = 'array' then
      pg_catalog.jsonb_array_length(u -> 'acknowledgedSuggestionItemIds') > 50
      or (u -> 'acknowledgedSuggestionItemIds') @? 'strict $[*] ? (@.type() != "string")'
    end
    union all
    select e from balances cross join lateral internal.opening_shape_errors(b, '{
      "nature":"string","amount":"object","conferredByUser":"boolean","conferenceNote":"string?","breakdown":"array?"
    }', path) as e
    union all
    select e from balances
    cross join lateral internal.opening_tagged_shape_errors(b -> 'amount', c_amounts, path || '.amount') as e
    union all
    select path || '.breakdown' from balances
    where case when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array' then
      pg_catalog.jsonb_array_length(b -> 'breakdown') > 2000
    end
    union all
    select e from breakdown cross join lateral internal.opening_shape_errors(i, '{
      "itemKey":"string","label":"string","counterpartyLabel":"string?","amountCents":"number","dueDate":"object"
    }', path) as e
    union all
    select e from breakdown
    cross join lateral internal.opening_shape_errors(i -> 'dueDate', c_date, path || '.dueDate') as e
    union all
    select e from decisions cross join lateral internal.opening_shape_errors(d, '{
      "pairKey":"string","decision":"string","acknowledgedPairKeys":"array","note":"string?"
    }', path) as e
    union all
    select path || '.acknowledgedPairKeys' from decisions
    where case when pg_catalog.jsonb_typeof(d -> 'acknowledgedPairKeys') = 'array' then
      pg_catalog.jsonb_array_length(d -> 'acknowledgedPairKeys') > 50
      or (d -> 'acknowledgedPairKeys') @? 'strict $[*] ? (@.type() != "string")'
    end
    union all
    select e from months cross join lateral internal.opening_shape_errors(m, '{
      "competenceYear":"number","competenceMonth":"number","decision":"object"
    }', path) as e
    union all
    select e from months cross join lateral internal.opening_tagged_shape_errors(m -> 'decision', '{
      "keep_pending":{"kind":"string"},
      "explicit_reconciliation":{"kind":"string","userConfirmed":"boolean","reconciliationNote":"string"}
    }', path || '.decision') as e
  )
  select pg_catalog.array_agg(e) into v_errors from (select e from found limit 20) as limited;

  if v_errors is not null then
    raise exception 'invalid_payload: campos inesperados, ausentes ou de tipo inválido: %',
      pg_catalog.array_to_string(v_errors, ', ') using errcode = '22023';
  end if;
end;
$$;

revoke all on function internal.assert_opening_review_request(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Conteúdo canônico (paridade com `serializeCanonicalOpeningBatch`)
-- ---------------------------------------------------------------------------

create function internal.sorted_opening_text_array(p_array jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select coalesce(pg_catalog.jsonb_agg(v order by v collate "C"), '[]'::jsonb)
  from pg_catalog.jsonb_array_elements_text(p_array) as t(v);
$$;

revoke all on function internal.sorted_opening_text_array(jsonb) from public, anon, authenticated;

-- Pressupõe pedido já aprovado por `assert_opening_review_request`.
create function internal.canonicalize_opening_content(p_review jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select p_review || pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'auditFiles', (
      select coalesce(pg_catalog.jsonb_agg(f order by internal.canonical_opening_json(f) collate "C"), '[]'::jsonb)
      from (
        select file || pg_catalog.jsonb_build_object(
          'contentSha256', pg_catalog.lower(pg_catalog.btrim(file ->> 'contentSha256'))
        ) as f
        from pg_catalog.jsonb_array_elements(p_review -> 'auditFiles') as t(file)
      ) as files
    ),
    'stockUnits', (
      select coalesce(pg_catalog.jsonb_agg(
        u || pg_catalog.jsonb_build_object(
          'origin', case when u #>> '{origin,kind}' = 'spreadsheet_row'
            then (u -> 'origin') || pg_catalog.jsonb_build_object(
              'contentSha256', pg_catalog.lower(u #>> '{origin,contentSha256}'))
            else u -> 'origin' end,
          'provenance', case when pg_catalog.jsonb_typeof(u -> 'provenance') = 'object'
            then ((u -> 'provenance') - array['importedByUserId', 'importedAt']) || pg_catalog.jsonb_build_object(
              'contentSha256', pg_catalog.lower(u #>> '{provenance,contentSha256}'))
            else 'null'::jsonb end,
          'acknowledgedSuggestionItemIds', case
            when u -> 'acknowledgedSuggestionItemIds' = '[]'::jsonb then '[]'::jsonb
            else internal.sorted_opening_text_array(u -> 'acknowledgedSuggestionItemIds') end
        )
        order by (u ->> 'unitKey') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'stockUnits') with ordinality as t(u, ord)
    ),
    'balances', (
      select coalesce(pg_catalog.jsonb_agg(
        b || pg_catalog.jsonb_build_object('breakdown', case
          when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array' then (
            select coalesce(pg_catalog.jsonb_agg(i order by (i ->> 'itemKey') collate "C", item_ord), '[]'::jsonb)
            from pg_catalog.jsonb_array_elements(b -> 'breakdown') with ordinality as x(i, item_ord)
          )
          else 'null'::jsonb end)
        order by (b ->> 'nature') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'balances') with ordinality as t(b, ord)
    ),
    'overlapDecisions', (
      select coalesce(pg_catalog.jsonb_agg(
        d || pg_catalog.jsonb_build_object(
          'acknowledgedPairKeys', internal.sorted_opening_text_array(d -> 'acknowledgedPairKeys'))
        order by (d ->> 'pairKey') collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'overlapDecisions') with ordinality as t(d, ord)
    ),
    'straddlingMonthDecisions', (
      select coalesce(pg_catalog.jsonb_agg(
        m order by ((m ->> 'competenceYear') || '-' || case
          when pg_catalog.length(m ->> 'competenceMonth') < 2 then '0' || (m ->> 'competenceMonth')
          else m ->> 'competenceMonth' end) collate "C", ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_review -> 'straddlingMonthDecisions') with ordinality as t(m, ord)
    )
  );
$$;

revoke all on function internal.canonicalize_opening_content(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Contexto de estoque
-- ---------------------------------------------------------------------------

-- Mesmo resultado da 002100, com plano guardado entre chamadas. Em SQL puro cada chave era
-- replanejada (cerca de 1,5 ms), o que levava um lote de 5.000 chaves ao limite de 8 s da API.
-- As chaves normalizadas entram como parâmetro para o índice já devolver as linhas em ordem de id.
create or replace function internal.lookup_opening_stock_candidates(
  p_company_id uuid,
  p_title text,
  p_condition text,
  p_serial_number text
)
returns table (item_id uuid, basis text)
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_serial text := internal.normalize_opening_serial(p_serial_number);
  v_title text := internal.normalize_migration_text_token(p_title);
  v_serial_ids uuid[] := array[]::uuid[];
begin
  if v_serial is not null then
    v_serial_ids := array(
      select item.id
      from public.inventory_items item
      where item.company_id = p_company_id
        and item.serial_number is not null
        and (internal.normalize_opening_serial(item.serial_number) collate "C") = v_serial
        and item.operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
      order by item.id
      limit 21
    );
    return query select found_id, 'serial_number'::text from pg_catalog.unnest(v_serial_ids) as found_id;
  end if;

  if v_title <> '' and pg_catalog.cardinality(v_serial_ids) < 21 then
    return query
      select item.id, 'title_and_condition'::text
      from public.inventory_items item
      where item.company_id = p_company_id
        and (internal.normalize_migration_text_token(item.title) collate "C") = v_title
        and item.condition = p_condition
        and item.operational_status in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
        and item.id <> all (v_serial_ids)
      order by item.id
      limit 21 - pg_catalog.cardinality(v_serial_ids);
  end if;
end;
$$;

-- Uma busca indexada por chave distinta (título, condição, série), e não por unidade: cem
-- unidades da mesma linha custam uma busca. Só unidades a criar ou vincular são consultadas.
-- Com a 21ª linha sentinela, a contagem sai como limite inferior e a cobertura como parcial.
--
-- As CTEs não têm estatística, e o planejador escolhia laço aninhado entre elas (tempo
-- quadrático no lote). O laço fica desligado só nesta função e na de histórico. A chamada
-- lateral da busca continua por chave.
create function internal.build_opening_stock_context(p_company_id uuid, p_units jsonb)
returns jsonb
language sql
stable
set search_path = pg_catalog
set enable_nestloop = off
as $$
  with units as materialized (
    select distinct on (u ->> 'unitKey')
      u ->> 'unitKey' as unit_key,
      u ->> 'title' as title,
      u ->> 'condition' as condition,
      u ->> 'serialNumber' as serial
    from pg_catalog.jsonb_array_elements(p_units) with ordinality as t(u, ord)
    where (u ->> 'selected')::boolean
      and u ->> 'disposition' in ('create_physical_unit', 'link_existing_unit')
    order by u ->> 'unitKey', ord desc
  ),
  numbered as materialized (
    select *, pg_catalog.dense_rank() over (order by title, condition, serial) as key_id
    from units
  ),
  keys as materialized (
    select distinct key_id, title, condition, serial from numbered
  ),
  hits as materialized (
    select keys.key_id, hit.item_id, hit.basis, hit.ord
    from keys
    cross join lateral internal.lookup_opening_stock_candidates(
      p_company_id, keys.title, keys.condition, keys.serial
    ) with ordinality as hit(item_id, basis, ord)
  ),
  lookups as materialized (
    select keys.key_id,
      pg_catalog.count(hits.item_id) as found,
      coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object('existingItemId', hits.item_id, 'basis', hits.basis) order by hits.ord
        ) filter (where hits.ord <= 20),
        '[]'::jsonb
      ) as suggestions
    from keys left join hits on hits.key_id = keys.key_id
    group by keys.key_id
  ),
  referenced as (
    select item_id from hits where ord <= 20
    union
    select case
      when u ->> 'linkTargetItemId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (u ->> 'linkTargetItemId')::uuid end
    from pg_catalog.jsonb_array_elements(p_units) as t(u)
  )
  select pg_catalog.jsonb_build_object(
    'unitLookups', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'unitKey', numbered.unit_key,
        'totalCount', lookups.found,
        'countKind', case when lookups.found > 20 then 'lower_bound' else 'exact' end,
        'coverage', case when lookups.found > 20 then 'partial_bounded' else 'complete' end,
        'suggestions', lookups.suggestions
      ) order by numbered.unit_key collate "C"), '[]'::jsonb)
      from numbered join lookups on lookups.key_id = numbered.key_id
    ),
    -- O filtro por empresa faz alvo de outra empresa parecer inexistente. Situação e versão
    -- seguem junto para a avaliação recusar alvo fora do estoque e o hash fixar a versão.
    -- Ainda não existe tabela de origem de abertura, então a chave de origem é sempre nula.
    'existingStockUnits', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'itemId', item.id,
        'companyId', item.company_id,
        'sku', item.sku,
        'title', item.title,
        'condition', item.condition,
        'operationalStatus', item.operational_status,
        'serialNumber', item.serial_number,
        'version', item.version,
        'allocatedCostCents', item.allocated_cost_cents,
        'entryDate', item.entry_date,
        'openingUnitOriginKey', null
      ) order by item.id), '[]'::jsonb)
      from referenced
      join public.inventory_items item on item.company_id = p_company_id and item.id = referenced.item_id
    )
  );
$$;

revoke all on function internal.build_opening_stock_context(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Contexto histórico
-- ---------------------------------------------------------------------------

-- Lê o histórico uma vez por revisão, por conjunto. Devolve agregados exatos, impressões
-- digitais e só as linhas legadas com candidatos: até 500 linhas e 20 pares por linha. A
-- contagem de pares por linha é sempre exata. Linha legada com candidatos fora do recorte
-- conta como não revisada e rebaixa a cobertura da fonte legada para `partial_bounded`.
--
-- Receita operacional é o valor cobrado na entrega, comparável a preço x quantidade do
-- legado. Ajustes pós-venda (NEG-04) não são descontados: a quantidade de vendas com ajuste
-- sai em `operationalSalesWithAdjustmentsCount` e os ajustes entram na impressão digital.
--
-- Laço aninhado desligado pelo mesmo motivo do contexto de estoque: as junções são por igualdade.
create function internal.build_opening_history_context(p_company_id uuid, p_reference_date date)
returns jsonb
language sql
stable
set search_path = pg_catalog
set enable_nestloop = off
as $$
  with reference as materialized (
    select p_reference_date as ref,
      extract(year from p_reference_date)::integer * 12 + extract(month from p_reference_date)::integer as ref_month,
      p_reference_date < (pg_catalog.date_trunc('month', p_reference_date::timestamp) + interval '1 month - 1 day')::date
        as mid_month
  ),
  legacy_all as materialized (
    select r.*,
      case
        when reference.ref is null then 'before_cutoff'
        when r.date_precision = 'exact_date' then
          case when r.business_date > reference.ref then 'after_cutoff' else 'before_cutoff' end
        when r.competence_year * 12 + r.competence_month > reference.ref_month then 'after_cutoff'
        when r.competence_year * 12 + r.competence_month = reference.ref_month and reference.mid_month
          then 'straddling_month'
        else 'before_cutoff'
      end as cutoff_position
    from (
      select id, true as is_sale, date_precision, business_date, competence_year, competence_month,
        normalized_product_name as label, total_revenue_cents as revenue, total_cost_cents as cost,
        internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
          'legacy_sale', id, canonical_origin_key, content_sha256, file_name, sheet_name, row_number,
          mapping_version, product_name, date_precision, business_date, competence_year, competence_month,
          quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents
        )::text) as row_hash
      from public.legacy_sales_records
      where company_id = p_company_id
      union all
      select id, false, date_precision, business_date, competence_year, competence_month,
        null, null, null,
        internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
          'legacy_expense', id, canonical_origin_key, content_sha256, file_name, sheet_name, row_number,
          mapping_version, label, date_precision, business_date, competence_year, competence_month,
          resolved_amount_cents, percent_basis_points
        )::text)
      from public.legacy_period_expenses
      where company_id = p_company_id
    ) as r
    cross join reference
  ),
  legacy as materialized (
    select id, competence_year, competence_month, label, revenue, cost, cutoff_position
    from legacy_all where is_sale
  ),
  adjustments as materialized (
    select a.sale_id, pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
      a.id, a.adjustment_kind, a.effective_date, a.revenue_adjustment_cents, a.reintegrated_cost_cents
    ) order by a.id) as entries
    from public.sale_adjustments a
    where a.company_id = p_company_id
    group by a.sale_id
  ),
  sales as materialized (
    select s.id, s.competence_year, s.competence_month, s.charged_amount_cents as revenue,
      s.total_cost_cents as cost, s.delivery_date, s.version, adjustments.entries as adjustments
    from public.sales s
    left join adjustments on adjustments.sale_id = s.id
    where s.company_id = p_company_id
  ),
  lines as materialized (
    select l.sale_id, l.line_order, l.title from public.sale_lines l where l.company_id = p_company_id
  ),
  -- Rótulo semelhante: compara só rótulos e títulos distintos do mesmo mês.
  legacy_labels as materialized (
    select distinct competence_year, competence_month, label
    from legacy where pg_catalog.char_length(label) >= 4
  ),
  sale_titles as materialized (
    select distinct sales.id, sales.competence_year, sales.competence_month,
      internal.normalize_migration_text_token(lines.title) as title
    from sales
    join lines on lines.sale_id = sales.id
    where exists (
      select 1 from legacy_labels
      where legacy_labels.competence_year = sales.competence_year
        and legacy_labels.competence_month = sales.competence_month
    )
  ),
  similar_labels as materialized (
    select l.competence_year, l.competence_month, l.label, t.title
    from legacy_labels l
    join (select distinct competence_year, competence_month, title from sale_titles) t
      on t.competence_year = l.competence_year and t.competence_month = l.competence_month
    where pg_catalog.char_length(t.title) >= 4
      and (
        pg_catalog.strpos(t.title collate "C", l.label collate "C") > 0
        or pg_catalog.strpos(l.label collate "C", t.title collate "C") > 0
      )
  ),
  matches as materialized (
    select legacy_id, sale_id, pg_catalog.bool_or(same_revenue) as same_revenue,
      pg_catalog.bool_or(not same_revenue) as similar_label
    from (
      select legacy.id as legacy_id, sales.id as sale_id, true as same_revenue
      from legacy
      join sales on sales.competence_year = legacy.competence_year
        and sales.competence_month = legacy.competence_month
        and sales.revenue = legacy.revenue
      union
      select legacy.id, sale_titles.id, false
      from legacy
      join similar_labels s on s.competence_year = legacy.competence_year
        and s.competence_month = legacy.competence_month and s.label = legacy.label
      join sale_titles on sale_titles.competence_year = s.competence_year
        and sale_titles.competence_month = s.competence_month and sale_titles.title = s.title
    ) as found
    group by legacy_id, sale_id
  ),
  ranked as materialized (
    select matches.*, pg_catalog.row_number() over (partition by legacy_id order by sale_id) as pair_order
    from matches
  ),
  candidate_counts as materialized (
    select legacy_id, pg_catalog.count(*)::integer as total from matches group by legacy_id
  ),
  reviews as materialized (
    select * from (
      select legacy.*, candidate_counts.total,
        pg_catalog.row_number() over (order by case legacy.cutoff_position
          when 'before_cutoff' then 0 when 'straddling_month' then 1 else 2 end, legacy.id) as review_order
      from legacy join candidate_counts on candidate_counts.legacy_id = legacy.id
    ) as ordered
    where review_order <= 500
  ),
  unlisted as materialized (
    select legacy.*, candidate_counts.total is not null as has_candidates
    from legacy
    left join candidate_counts on candidate_counts.legacy_id = legacy.id
    where not exists (select 1 from reviews where reviews.id = legacy.id)
  ),
  positions as materialized (
    select cutoff_position, pg_catalog.count(*)::integer as record_count
    from legacy_all where cutoff_position <> 'before_cutoff' group by cutoff_position
  )
  select pg_catalog.jsonb_build_object(
    'legacyCoverage', case when exists (select 1 from unlisted where has_candidates)
      then 'partial_bounded' else 'complete' end,
    'overlapDetection', pg_catalog.jsonb_build_object(
      'legacyReviews', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'legacyRecordId', id,
          'coverage', case when total > 20 then 'partial_bounded' else 'complete' end,
          'totalCandidateCount', total,
          'countKind', 'exact',
          'shownCandidateCount', least(total, 20),
          'status', case when total > 20 then 'candidates_truncated' else 'has_candidates' end,
          'position', cutoff_position,
          'legacyTotalRevenueCents', revenue,
          'legacyTotalCostCents', cost
        ) order by id), '[]'::jsonb)
        from reviews
      ),
      'pairs', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'pairKey', 'overlap:' || reviews.id || '::' || sales.id,
          'legacyRecordId', reviews.id,
          'operationalSaleId', sales.id,
          'basis', case when ranked.same_revenue then '["same_month_same_revenue"]'::jsonb else '[]'::jsonb end
            || case when ranked.similar_label then '["same_month_similar_label"]'::jsonb else '[]'::jsonb end,
          'valuesDiverge', reviews.revenue <> sales.revenue
            or coalesce(reviews.cost <> sales.cost, false),
          'fieldComparisons', pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'field', 'totalRevenueCents', 'label', 'Receita total (centavos)',
              'incomingDisplay', sales.revenue::text, 'existingDisplay', reviews.revenue::text,
              'comparison', case when reviews.revenue = sales.revenue then 'equal' else 'different' end
            ),
            pg_catalog.jsonb_build_object(
              'field', 'totalCostCents', 'label', 'Custo total (centavos)',
              'incomingDisplay', coalesce(sales.cost::text, 'Não informado'), 'existingDisplay', reviews.cost::text,
              'comparison', case when reviews.cost = sales.cost then 'equal' else 'different' end
            )
          )
        ) order by reviews.id, sales.id), '[]'::jsonb)
        from reviews
        join ranked on ranked.legacy_id = reviews.id and ranked.pair_order <= 20
        join sales on sales.id = ranked.sale_id
      )
    ),
    'historyContext', pg_catalog.jsonb_build_object(
      'legacyFingerprint', (
        select internal.compute_migration_sha256_hex(pg_catalog.string_agg(row_hash, '' order by id, row_hash))
        from legacy_all
      ),
      'operationalFingerprint', (
        select internal.compute_migration_sha256_hex(pg_catalog.string_agg(
          internal.compute_migration_sha256_hex(pg_catalog.jsonb_build_array(
            sales.id, sales.delivery_date, sales.revenue, sales.cost, sales.version, titles.entries, sales.adjustments
          )::text), '' order by sales.id))
        from sales
        left join (
          select sale_id, pg_catalog.jsonb_agg(title order by line_order) as entries from lines group by sale_id
        ) as titles on titles.sale_id = sales.id
      ),
      'digest', pg_catalog.jsonb_build_object(
        'operational', (
          select pg_catalog.jsonb_build_object(
            'count', pg_catalog.count(*), 'revenueKnownCount', pg_catalog.count(revenue),
            'revenueAggregateCents', coalesce(pg_catalog.sum(revenue::numeric), 0)::text,
            'costKnownCount', pg_catalog.count(cost),
            'costAggregateCents', coalesce(pg_catalog.sum(cost::numeric), 0)::text
          ) from sales
        ),
        'operationalSalesWithAdjustmentsCount', (
          select pg_catalog.count(*) from sales where adjustments is not null
        ),
        'legacyVerifiedNoCandidate', (
          select pg_catalog.jsonb_build_object(
            'count', pg_catalog.count(*), 'revenueKnownCount', pg_catalog.count(revenue),
            'revenueAggregateCents', coalesce(pg_catalog.sum(revenue::numeric), 0)::text,
            'costKnownCount', pg_catalog.count(cost),
            'costAggregateCents', coalesce(pg_catalog.sum(cost::numeric), 0)::text
          ) from unlisted where cutoff_position = 'before_cutoff' and not has_candidates
        ),
        'legacyNotReviewedCount', (
          select pg_catalog.count(*) from unlisted where cutoff_position = 'before_cutoff' and has_candidates
        ),
        'straddling', (
          select pg_catalog.jsonb_build_object(
            'competenceYear', case when n.total > 0 then extract(year from reference.ref)::integer end,
            'competenceMonth', case when n.total > 0 then extract(month from reference.ref)::integer end,
            'recordCount', n.total,
            'recordIds', (
              select coalesce(pg_catalog.jsonb_agg(id order by id), '[]'::jsonb)
              from (select id from legacy_all where cutoff_position = 'straddling_month' order by id limit 200) as ids
            ),
            'recordIdsTruncated', n.total > 200,
            'salesWithoutCandidatesCount', (
              select pg_catalog.count(*) from unlisted where cutoff_position = 'straddling_month'
            )
          )
          from reference
          cross join (
            select coalesce(pg_catalog.max(record_count), 0) as total
            from positions where cutoff_position = 'straddling_month'
          ) as n
        ),
        'afterCutoff', (
          select pg_catalog.jsonb_build_object(
            'recordCount', n.total,
            'recordIds', (
              select coalesce(pg_catalog.jsonb_agg(id order by id), '[]'::jsonb)
              from (select id from legacy_all where cutoff_position = 'after_cutoff' order by id limit 50) as ids
            ),
            'recordIdsTruncated', n.total > 50,
            'salesWithoutCandidatesCount', (
              select pg_catalog.count(*) from unlisted where cutoff_position = 'after_cutoff'
            )
          )
          from (
            select coalesce(pg_catalog.max(record_count), 0) as total
            from positions where cutoff_position = 'after_cutoff'
          ) as n
        )
      )
    )
  );
$$;

revoke all on function internal.build_opening_history_context(uuid, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Hash do contexto (paridade com `computeOpeningReviewContextHash`)
-- ---------------------------------------------------------------------------

create function internal.compute_opening_review_context_hash(p_context jsonb)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select internal.compute_migration_sha256_hex(internal.canonical_opening_json(pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'detectionCriteriaVersion', 'mig-03-detection.v1',
    'serverBusinessDate', p_context -> 'serverBusinessDate',
    'serverTimezone', p_context -> 'serverTimezone',
    'existingOpening', p_context -> 'existingOpening',
    'coverage', p_context -> 'lookupCoverage',
    'limits', pg_catalog.jsonb_build_object(
      'maxSuggestionsPerUnit', 20,
      'maxOverlapPairsPerLegacyRecord', 20,
      'maxOverlapLegacyReviews', 500,
      'maxAcknowledgedCandidatesPerPair', 50,
      'maxStraddlingRecordIds', 200,
      'maxAfterCutoffRecordIds', 50
    ),
    'unitLookups', (
      select coalesce(pg_catalog.jsonb_agg(
        l || pg_catalog.jsonb_build_object('suggestions', (
          select coalesce(
            pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(s -> 'existingItemId', s -> 'basis') order by s_ord),
            '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(l -> 'suggestions') with ordinality as x(s, s_ord)
        )) order by ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_context -> 'unitLookups') with ordinality as t(l, ord)
    ),
    'referencedUnits', p_context -> 'existingStockUnits',
    'legacyRecords', '[]'::jsonb,
    'operationalSales', '[]'::jsonb,
    'overlapPairs', (
      select coalesce(pg_catalog.jsonb_agg(
        p - array['legacyRecordId', 'operationalSaleId'] order by ord
      ), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(p_context #> '{overlapDetection,pairs}') with ordinality as t(p, ord)
    ),
    'legacyReviews', p_context #> '{overlapDetection,legacyReviews}',
    'historyFingerprints', pg_catalog.jsonb_build_array(
      p_context #> '{historyContext,legacyFingerprint}', p_context #> '{historyContext,operationalFingerprint}'
    ),
    'historyDigest', p_context #> '{historyContext,digest}'
  )));
$$;

revoke all on function internal.compute_opening_review_context_hash(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Fronteira pública
-- ---------------------------------------------------------------------------

-- Sessão e vínculo `owner` ativo. Toda RPC de abertura chama isto antes de ler a empresa.
create function internal.assert_opening_owner(p_company_id uuid)
returns void
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid := auth.uid();
begin
  if v_actor_user_id is null then
    raise exception 'authenticated session required' using errcode = '42501';
  end if;
  if p_company_id is null then
    raise exception 'company_id is required' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.role = 'owner'
      and m.status = 'active'
  ) then
    raise exception 'active owner membership required for opening review' using errcode = '42501';
  end if;
end;
$$;

revoke all on function internal.assert_opening_owner(uuid) from public, anon, authenticated;

-- Contexto do servidor e versão da revisão. A avaliação por campo roda no domínio puro sobre
-- este contexto. Esta função não autoriza gravação: o comando futuro precisa recalcular
-- tudo e validar as regras no servidor, dentro da própria transação.
create function public.review_migration_opening(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_reference_text text;
  v_reference_date date;
  v_history jsonb;
  v_context jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  perform internal.assert_opening_review_request(p_company_id, p_review);

  select coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo')
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  -- Data inválida não é exceção: segue nula e a avaliação devolve `invalid_reference_date`.
  v_reference_text := p_review #>> '{cutoff,referenceDate}';
  if v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
    and v_reference_text between '1970-01-01' and '2100-12-31'
  then
    v_reference_date := v_reference_text::date;
  end if;

  v_history := internal.build_opening_history_context(p_company_id, v_reference_date);
  v_context := internal.build_opening_stock_context(p_company_id, p_review -> 'stockUnits')
    || (v_history - 'legacyCoverage')
    || pg_catalog.jsonb_build_object(
      'serverBusinessDate', (pg_catalog.now() at time zone v_timezone)::date,
      'serverTimezone', v_timezone,
      'existingOpening', null,
      'lookupCoverage', pg_catalog.jsonb_build_object(
        'stock', 'complete',
        'legacy', v_history -> 'legacyCoverage',
        'operational', 'complete'
      )
    );

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'contentHash', internal.compute_migration_sha256_hex(
      internal.canonical_opening_json(internal.canonicalize_opening_content(p_review))
    ),
    'reviewContextHash', internal.compute_opening_review_context_hash(v_context),
    'context', v_context
  );
end;
$$;

revoke all on function public.review_migration_opening(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.review_migration_opening(uuid, jsonb) to authenticated;

-- Enquanto não existe comando de gravação, nenhuma empresa tem abertura confirmada.
create function public.get_migration_opening_state(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform internal.assert_opening_owner(p_company_id);
  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'companyId', p_company_id,
    'opening', null
  );
end;
$$;

revoke all on function public.get_migration_opening_state(uuid) from public, anon, authenticated;
grant execute on function public.get_migration_opening_state(uuid) to authenticated;
