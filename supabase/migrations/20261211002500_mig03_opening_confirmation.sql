-- MIG-03 · Comando de efetivação da abertura (aditivo sobre 002400).
--
-- Entrega, nesta ordem: (1) travas por empresa que protegem a releitura e a gravação da
-- abertura sem espera, (2) o contexto do servidor compartilhado entre a prévia e o comando,
-- (3) a validação em servidor, com paridade com `evaluateOpeningReview`, (4) o comando
-- `confirm_migration_opening`, (5) a consulta de resultado e o estado confirmado.
--
-- Padrões da versão inicial: `mig-03-initial-defaults.v1` (docs/tarefas/MIG-03-EFETIVACAO.md).
-- Nenhuma data de corte real e nenhum valor real são codificados aqui.

-- ---------------------------------------------------------------------------
-- 0. Ajustes de esquema sobre 002400
-- ---------------------------------------------------------------------------

-- Auditoria completa da unidade como foi revisada, para qualquer destino.
alter table public.opening_stock_units add column reviewed jsonb
  check (reviewed is null or pg_catalog.jsonb_typeof(reviewed) = 'object');

-- Vínculo não aplica nem valida valores da planilha. Só a unidade criada carrega valores
-- declarados completos. Para as demais, os campos declarados entram só quando válidos.
alter table public.opening_stock_units drop constraint opening_stock_units_effect_declared_check;
alter table public.opening_stock_units add constraint opening_stock_units_effect_declared_check check (
  outcome <> 'created'
  or (declared_title is not null and declared_category is not null and declared_condition is not null
    and declared_status is not null and cost_kind is not null and entry_date_precision is not null)
);

-- ---------------------------------------------------------------------------
-- 1. Travas por empresa (R1): sem espera, recuperáveis
-- ---------------------------------------------------------------------------
--
-- O comando pega a trava EXCLUSIVA `pg_try_advisory_xact_lock` e as escritas que mudam o
-- contexto lido pela abertura pegam a trava COMPARTILHADA `pg_try_advisory_xact_lock_shared`,
-- sempre sem esperar. Quem não consegue a trava falha na hora com um erro recuperável
-- (comando: P0432; escritor: 55P03). Como ninguém espera por esta trava, ela não cria ciclo
-- com o contador de SKU nem com travas de linha de outros escritores.
--
-- Escritas mapeadas (cada uma altera o fingerprint de estoque ou de histórico, ou o dia de negócio):
--   estoque    : inventory_items INSERT; UPDATE de sku, title, condition, serial_number, operational_status,
--                version, allocated_cost_cents, entry_date
--   histórico  : legacy_sales_records INSERT, legacy_period_expenses INSERT, sales INSERT e UPDATE de
--                delivery_date, competence_year/month, charged_amount_cents, total_cost_cents, version,
--                sale_lines INSERT, sale_adjustments INSERT
--   dia/fuso   : companies UPDATE de timezone
-- Tabelas append-only não precisam de gatilho de UPDATE ou DELETE.

create function internal.opening_inputs_lock_key(p_company_id uuid)
returns bigint
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.hashtextextended('mig03_opening_inputs:' || p_company_id::text, 0);
$$;

revoke all on function internal.opening_inputs_lock_key(uuid) from public, anon, authenticated;

-- Gatilho de linha, BEFORE. Reentrante: a própria sessão da abertura, que já tem a trava
-- exclusiva, também passa por aqui ao inserir as unidades criadas e consegue a compartilhada.
create function internal.guard_opening_inputs_write()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_company_id uuid;
begin
  if tg_table_name = 'companies' then
    v_company_id := new.id;
  else
    v_company_id := new.company_id;
  end if;

  if not pg_catalog.pg_try_advisory_xact_lock_shared(internal.opening_inputs_lock_key(v_company_id)) then
    raise exception 'opening_inputs_locked: a abertura desta empresa está sendo confirmada; repita a operação'
      using errcode = '55P03';
  end if;
  return new;
end;
$$;

revoke all on function internal.guard_opening_inputs_write() from public, anon, authenticated;

create trigger trg_inventory_items_opening_guard_insert
  before insert on public.inventory_items
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_inventory_items_opening_guard_update
  before update on public.inventory_items
  for each row
  when (
    old.sku is distinct from new.sku
    or old.title is distinct from new.title
    or old.condition is distinct from new.condition
    or old.serial_number is distinct from new.serial_number
    or old.operational_status is distinct from new.operational_status
    or old.version is distinct from new.version
    or old.allocated_cost_cents is distinct from new.allocated_cost_cents
    or old.entry_date is distinct from new.entry_date
  )
  execute function internal.guard_opening_inputs_write();

create trigger trg_sales_opening_guard_insert
  before insert on public.sales
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_sales_opening_guard_update
  before update on public.sales
  for each row
  when (
    old.delivery_date is distinct from new.delivery_date
    or old.competence_year is distinct from new.competence_year
    or old.competence_month is distinct from new.competence_month
    or old.charged_amount_cents is distinct from new.charged_amount_cents
    or old.total_cost_cents is distinct from new.total_cost_cents
    or old.version is distinct from new.version
  )
  execute function internal.guard_opening_inputs_write();

create trigger trg_sale_lines_opening_guard_insert
  before insert on public.sale_lines
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_sale_adjustments_opening_guard_insert
  before insert on public.sale_adjustments
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_legacy_sales_records_opening_guard_insert
  before insert on public.legacy_sales_records
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_legacy_period_expenses_opening_guard_insert
  before insert on public.legacy_period_expenses
  for each row execute function internal.guard_opening_inputs_write();

create trigger trg_companies_opening_guard_update
  before update on public.companies
  for each row
  when (old.timezone is distinct from new.timezone)
  execute function internal.guard_opening_inputs_write();

-- ---------------------------------------------------------------------------
-- 2. Contexto do servidor, compartilhado pela prévia e pelo comando
-- ---------------------------------------------------------------------------

-- Mesmo resultado de `review_migration_opening` (002300), acrescido de `existingOpening` e
-- `openingUnitOriginKey`, que ficam nulos enquanto a empresa não tem abertura. Os hashes de
-- quem ainda não tem abertura não mudam.
create function internal.build_opening_server_context(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_timezone text;
  v_business_date date;
  v_reference_text text;
  v_reference_date date;
  v_history jsonb;
  v_stock jsonb;
begin
  select coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo')
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  v_timezone := coalesce(nullif(pg_catalog.btrim(v_timezone), ''), 'America/Sao_Paulo');
  begin
    v_business_date := (pg_catalog.now() at time zone v_timezone)::date;
  exception when invalid_parameter_value then
    v_timezone := 'America/Sao_Paulo';
    v_business_date := (pg_catalog.now() at time zone v_timezone)::date;
  end;

  v_reference_text := p_review #>> '{cutoff,referenceDate}';
  if v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
    and v_reference_text between '1970-01-01' and '2100-12-31'
  then
    v_reference_date := v_reference_text::date;
  end if;

  v_history := internal.build_opening_history_context(p_company_id, v_reference_date);
  v_stock := internal.build_opening_stock_context(p_company_id, p_review -> 'stockUnits');

  v_stock := pg_catalog.jsonb_set(v_stock, '{existingStockUnits}', (
    select coalesce(pg_catalog.jsonb_agg(
      case when s.unit_origin_key is null then t.e
        else t.e || pg_catalog.jsonb_build_object('openingUnitOriginKey', s.unit_origin_key) end
      order by t.ord
    ), '[]'::jsonb)
    from pg_catalog.jsonb_array_elements(v_stock -> 'existingStockUnits') with ordinality as t(e, ord)
    left join public.opening_stock_units s
      on s.company_id = p_company_id and s.item_id = (t.e ->> 'itemId')::uuid
  ));

  return v_stock
    || (v_history - 'legacyCoverage')
    || pg_catalog.jsonb_build_object(
      'serverBusinessDate', v_business_date,
      'serverTimezone', v_timezone,
      'existingOpening', (
        select pg_catalog.jsonb_build_object(
          'openingId', o.id, 'companyId', o.company_id, 'referenceDate', o.reference_date)
        from public.company_openings o
        where o.company_id = p_company_id
      ),
      'lookupCoverage', pg_catalog.jsonb_build_object(
        'stock', 'complete',
        'legacy', v_history -> 'legacyCoverage',
        'operational', 'complete'
      )
    );
end;
$$;

revoke all on function internal.build_opening_server_context(uuid, jsonb) from public, anon, authenticated;

create or replace function public.review_migration_opening(p_company_id uuid, p_review jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_context jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);
  perform internal.assert_opening_review_request(p_company_id, p_review);

  v_context := internal.build_opening_server_context(p_company_id, p_review);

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

-- ---------------------------------------------------------------------------
-- 3. Validação em servidor (paridade com `evaluateOpeningReview`)
-- ---------------------------------------------------------------------------

-- Mesmo conjunto de espaços de `normalize_opening_serial` (aproxima `String.prototype.trim`).
create function internal.opening_trim(p_value text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.btrim(p_value,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

revoke all on function internal.opening_trim(text) from public, anon, authenticated;

-- Número JSON ou nulo. Qualquer outro tipo vira nulo.
create function internal.opening_num(p_value jsonb)
returns numeric
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if pg_catalog.jsonb_typeof(p_value) = 'number' then
    return (p_value #>> '{}')::numeric;
  end if;
  return null;
end;
$$;

revoke all on function internal.opening_num(jsonb) from public, anon, authenticated;

-- Inteiro JSON dentro de [min, max].
create function internal.opening_is_int(p_value jsonb, p_min numeric, p_max numeric)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_number numeric;
begin
  if pg_catalog.jsonb_typeof(p_value) is distinct from 'number' then
    return false;
  end if;
  v_number := (p_value #>> '{}')::numeric;
  return v_number = pg_catalog.trunc(v_number) and v_number between p_min and p_max;
end;
$$;

revoke all on function internal.opening_is_int(jsonb, numeric, numeric) from public, anon, authenticated;

create function internal.opening_json_null(p_value jsonb)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select coalesce(pg_catalog.jsonb_typeof(p_value), 'null') = 'null';
$$;

revoke all on function internal.opening_json_null(jsonb) from public, anon, authenticated;

-- Mesmo critério de `parseLegacyBusinessDate`: `month_only` e `unknown` nunca carregam dia.
create function internal.opening_legacy_date_valid(p_date jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_precision text := p_date ->> 'precision';
  v_text text;
  v_year jsonb := p_date -> 'competenceYear';
  v_month jsonb := p_date -> 'competenceMonth';
  v_date date;
begin
  if v_precision = 'unknown' then
    return internal.opening_json_null(p_date -> 'businessDate')
      and internal.opening_json_null(v_year) and internal.opening_json_null(v_month);
  elsif v_precision = 'month_only' then
    return internal.opening_json_null(p_date -> 'businessDate')
      and internal.opening_is_int(v_year, 1970, 2100) and internal.opening_is_int(v_month, 1, 12);
  elsif v_precision = 'exact_date' then
    if pg_catalog.jsonb_typeof(p_date -> 'businessDate') <> 'string' then
      return false;
    end if;
    v_text := p_date ->> 'businessDate';
    if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or not pg_catalog.pg_input_is_valid(v_text, 'date') then
      return false;
    end if;
    v_date := v_text::date;
    return (internal.opening_json_null(v_year)
        or internal.opening_num(v_year) = extract(year from v_date))
      and (internal.opening_json_null(v_month)
        or internal.opening_num(v_month) = extract(month from v_date));
  end if;
  return false;
end;
$$;

revoke all on function internal.opening_legacy_date_valid(jsonb) from public, anon, authenticated;

-- Chave canônica da unidade (paridade com `buildOpeningUnitOriginKey`).
create function internal.opening_unit_origin_key(p_company_id uuid, p_origin jsonb)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case p_origin ->> 'kind'
    when 'manual_entry' then
      p_company_id::text || '::manual::' || (p_origin ->> 'entryId')
        || '::u' || pg_catalog.trunc(internal.opening_num(p_origin -> 'unitOrdinal'))::bigint::text
    else
      p_company_id::text || '::' || pg_catalog.lower(p_origin ->> 'contentSha256')
        || '::s' || pg_catalog.trunc(internal.opening_num(p_origin -> 'sheetIndex'))::bigint::text
        || '::r' || pg_catalog.trunc(internal.opening_num(p_origin -> 'rowNumber'))::bigint::text
        || '::u' || pg_catalog.trunc(internal.opening_num(p_origin -> 'unitOrdinal'))::bigint::text
  end;
$$;

revoke all on function internal.opening_unit_origin_key(uuid, jsonb) from public, anon, authenticated;

create function internal.opening_err(
  p_kind text, p_subject text, p_field text, p_code text, p_pending text default null
)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'subjectKind', p_kind, 'subjectId', p_subject, 'field', p_field, 'code', p_code,
    'pendingDecisionId', p_pending
  )) || case when p_subject is null then '{"subjectId":null}'::jsonb else '{}'::jsonb end;
$$;

revoke all on function internal.opening_err(text, text, text, text, text) from public, anon, authenticated;

-- Devolve `{canConfirm, errors, plan}`. Só erros de severidade `error`: avisos e pendências
-- ficam no domínio. `p_context` é sempre o contexto recalculado no servidor. Nada do cliente
-- (nem `canConfirm`) é lido como autorização.
create function internal.evaluate_opening_confirmation(p_company_id uuid, p_review jsonb, p_context jsonb)
returns jsonb
language plpgsql
set search_path = pg_catalog
as $$
declare
  c_max_unit_cost constant numeric := 100000000000;
  c_max_balance constant numeric := 100000000000000;
  v_company text := p_company_id::text;
  v_source_kind text := p_review #>> '{cutoff,sourceKind}';
  v_source_valid boolean;
  v_reference_text text := p_review #>> '{cutoff,referenceDate}';
  v_reference date;
  v_reference_valid boolean;
  v_server_date text := p_context ->> 'serverBusinessDate';
  v_stock_coverage text := coalesce(p_context #>> '{lookupCoverage,stock}', 'not_reviewed');
  v_errors jsonb := '[]'::jsonb;
  v_part jsonb;
  v_units jsonb;
  v_nature text;
  v_count integer;
  v_balance jsonb;
  v_amount jsonb;
  v_amount_state text;
  v_amount_total numeric;
  v_breakdown_total numeric;
  v_cents numeric;
  v_straddle_year integer;
  v_straddle_month integer;
  v_straddle_known boolean := false;
  v_decision record;
  v_linked_legacy text[] := array[]::text[];
  v_linked_sale text[] := array[]::text[];
  v_pair_plan jsonb := '[]'::jsonb;
  v_month_plan jsonb := '[]'::jsonb;
  v_seen_months text[] := array[]::text[];
  v_label text;
  v_state text;
  v_pair jsonb;
  v_accepted boolean;
begin
  v_source_valid := v_source_kind in ('spreadsheet_conference', 'csv_template', 'manual_conference');
  v_reference_valid := coalesce(
    v_reference_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and pg_catalog.pg_input_is_valid(v_reference_text, 'date')
      and v_reference_text between '1970-01-01' and '2100-12-31',
    false);
  if v_reference_valid then
    v_reference := v_reference_text::date;
  end if;

  -- 3.1 Lote e corte ---------------------------------------------------------
  v_part := '[]'::jsonb;
  if not v_reference_valid then
    v_part := v_part || internal.opening_err('batch', null, 'cutoff.referenceDate', 'invalid_reference_date');
  elsif v_server_date is null or not pg_catalog.pg_input_is_valid(v_server_date, 'date') then
    v_part := v_part || internal.opening_err('batch', null, 'cutoff.referenceDate', 'invalid_reference_date');
  elsif v_reference > v_server_date::date then
    v_part := v_part || internal.opening_err('batch', null, 'cutoff.referenceDate', 'reference_date_in_future');
  end if;
  if not v_source_valid
    or internal.opening_trim(p_review #>> '{cutoff,sourceDescription}') = ''
    or pg_catalog.char_length(p_review #>> '{cutoff,sourceDescription}') > 2000
  then
    v_part := v_part || internal.opening_err('batch', null, 'cutoff.source', 'invalid_source');
  end if;
  if v_source_kind = 'manual_conference' then
    if pg_catalog.jsonb_array_length(p_review -> 'auditFiles') > 0 then
      v_part := v_part || internal.opening_err('batch', null, 'auditFiles', 'invalid_audit_files');
    end if;
  elsif pg_catalog.jsonb_array_length(p_review -> 'auditFiles') = 0 or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_review -> 'auditFiles') f
    where (f ->> 'contentSha256') !~* '^[0-9a-f]{64}$'
  ) then
    v_part := v_part || internal.opening_err('batch', null, 'auditFiles', 'invalid_audit_files');
  end if;
  if pg_catalog.jsonb_typeof(p_context -> 'existingOpening') = 'object' then
    v_part := v_part || internal.opening_err('batch', null, 'cutoff', 'opening_already_confirmed', 'MIG03-REOPENING');
  end if;
  if pg_catalog.jsonb_array_length(p_review -> 'stockUnits') > 5000 then
    v_part := v_part || internal.opening_err('batch', null, 'stockUnits', 'too_many_units');
  end if;
  v_errors := v_errors || v_part;

  -- 3.2 Unidades -------------------------------------------------------------
  drop table if exists pg_temp._mig03_eval_units;
  create temp table _mig03_eval_units (
    ord bigint primary key,
    unit_key text,
    origin_key text,
    branch text not null,
    action text not null,
    ordinal bigint
  ) on commit drop;

  with files as materialized (
    select pg_catalog.lower(f ->> 'contentSha256') as sha,
      internal.opening_num(f -> 'sheetIndex') as sheet_index,
      f ->> 'sheetName' as sheet_name, f ->> 'fileName' as file_name, f ->> 'mappingVersion' as mapping_version
    from pg_catalog.jsonb_array_elements(p_review -> 'auditFiles') f
  ),
  existing as materialized (
    select e ->> 'itemId' as item_id, e ->> 'companyId' as company_id,
      e ->> 'operationalStatus' as status, e ->> 'openingUnitOriginKey' as origin_key
    from pg_catalog.jsonb_array_elements(p_context -> 'existingStockUnits') e
  ),
  lookups as materialized (
    select l ->> 'unitKey' as unit_key, l -> 'suggestions' as suggestions,
      case when v_stock_coverage = 'complete' and l ->> 'coverage' = 'complete' then 'complete'
        when v_stock_coverage = 'not_reviewed' or l ->> 'coverage' = 'not_reviewed' then 'not_reviewed'
        else 'partial_bounded' end as coverage
    from pg_catalog.jsonb_array_elements(p_context -> 'unitLookups') l
  ),
  base as materialized (
    select t.ord, t.j, t.j ->> 'unitKey' as unit_key,
      internal.opening_trim(t.j ->> 'unitKey') as key_trim,
      t.j -> 'origin' as o, t.j ->> 'rowId' as row_id,
      (t.j ->> 'selected')::boolean as selected, t.j ->> 'disposition' as disposition,
      internal.opening_is_int(t.j #> '{origin,unitOrdinal}', 1, 9007199254740991) as ordinal_ok
    from pg_catalog.jsonb_array_elements(p_review -> 'stockUnits') with ordinality as t(j, ord)
  ),
  staged as materialized (
    select b.*,
      case
        when b.o ->> 'kind' not in ('spreadsheet_row', 'manual_entry') then 'bad_origin'
        when b.o ->> 'companyId' <> v_company then 'company_mismatch'
        when v_source_valid and b.o ->> 'kind' <> case when v_source_kind = 'manual_conference'
          then 'manual_entry' else 'spreadsheet_row' end then 'source_mismatch'
        when b.o ->> 'kind' = 'manual_entry' then
          case when internal.opening_trim(b.o ->> 'entryId') = '' or not b.ordinal_ok
            then 'bad_manual' else 'ok_manual' end
        else
          case when (b.o ->> 'contentSha256') !~* '^[0-9a-f]{64}$'
              or not internal.opening_is_int(b.o -> 'sheetIndex', 0, 9007199254740991)
              or not internal.opening_is_int(b.o -> 'rowNumber', 1, 9007199254740991)
              or not b.ordinal_ok
            then 'bad_sheet' else 'ok_sheet' end
      end as stage
    from base b
  ),
  keyed as materialized (
    select s.*,
      case when s.stage in ('ok_manual', 'ok_sheet') then internal.opening_unit_origin_key(p_company_id, s.o) end as origin_key,
      case when s.ordinal_ok then s.row_id || '#' || pg_catalog.trunc(internal.opening_num(s.o -> 'unitOrdinal'))::bigint::text end as key_expected
    from staged s
  ),
  branched as materialized (
    select k.*,
      case
        when not coalesce(k.selected, false) then 'excluded'
        when k.disposition = 'ignore' then 'ignore'
        when k.disposition = 'keep_in_review' then 'keep'
        when k.origin_key is not null and k.origin_key in (
          select e.origin_key from existing e where e.company_id = v_company and e.origin_key is not null) then 'existing'
        when k.disposition = 'create_physical_unit' then 'create'
        when k.disposition = 'link_existing_unit' then 'link'
        else 'unknown'
      end as branch,
      pg_catalog.row_number() over (partition by k.unit_key order by k.ord) as key_occurrence,
      case when k.origin_key is not null
        then pg_catalog.row_number() over (partition by k.origin_key order by k.ord) end as origin_occurrence
    from keyed k
  ),
  enriched as materialized (
    select b.*,
      internal.normalize_opening_serial(b.j ->> 'serialNumber') as serial,
      internal.opening_trim(coalesce(b.j ->> 'linkTargetItemId', '')) as target_id,
      lk.suggestions, coalesce(lk.coverage, 'not_reviewed') as lookup_coverage
    from branched b
    left join lookups lk on lk.unit_key = b.unit_key
  ),
  windowed as materialized (
    select e.*,
      case when e.branch = 'create' and e.serial is not null
        then pg_catalog.row_number() over (
          partition by (case when e.branch = 'create' then e.serial end) order by e.ord) end as serial_occurrence,
      case when e.branch = 'link' and e.target_id <> ''
        then pg_catalog.row_number() over (
          partition by (case when e.branch = 'link' then e.target_id end) order by e.ord) end as target_occurrence
    from enriched e
  ),
  findings as (
    -- Estrutura e identidade (todas as unidades)
    select w.ord, w.unit_key, 'unitKey' as field, 'invalid_unit_key' as code, null::text as pending
    from windowed w where w.key_trim = '' or pg_catalog.char_length(w.key_trim) > 256
    union all
    select w.ord, w.unit_key, 'origin', 'invalid_unit_origin', null from windowed w where w.stage in ('bad_origin', 'bad_manual', 'bad_sheet')
    union all
    select w.ord, w.unit_key, 'origin', 'company_scope_mismatch', null from windowed w where w.stage = 'company_mismatch'
    union all
    select w.ord, w.unit_key, 'origin', 'unit_source_mismatch', null from windowed w where w.stage = 'source_mismatch'
    union all
    select w.ord, w.unit_key, 'provenance', 'unit_source_mismatch', null from windowed w
    where w.stage = 'ok_manual' and pg_catalog.jsonb_typeof(w.j -> 'provenance') = 'object'
    union all
    select w.ord, w.unit_key, 'unitKey', 'invalid_unit_key', null from windowed w
    where w.stage = 'ok_manual' and (w.row_id is distinct from w.o ->> 'entryId' or w.key_trim is distinct from w.key_expected)
    union all
    select w.ord, w.unit_key, 'unitKey', 'invalid_unit_key', null from windowed w
    where w.stage = 'ok_sheet' and w.key_trim is distinct from w.key_expected
    union all
    select w.ord, w.unit_key, 'provenance', 'invalid_unit_origin', null from windowed w
    where w.stage = 'ok_sheet' and (
      pg_catalog.jsonb_typeof(w.j -> 'provenance') <> 'object'
      or pg_catalog.lower(w.j #>> '{provenance,contentSha256}') is distinct from pg_catalog.lower(w.o ->> 'contentSha256')
      or internal.opening_num(w.j #> '{provenance,rowNumber}') is distinct from internal.opening_num(w.o -> 'rowNumber')
      or internal.opening_num(w.j #> '{provenance,sheetIndex}') is distinct from internal.opening_num(w.o -> 'sheetIndex'))
    union all
    select w.ord, w.unit_key, 'provenance', 'unit_provenance_not_in_audit_files', null from windowed w
    where w.stage = 'ok_sheet'
      and pg_catalog.jsonb_typeof(w.j -> 'provenance') = 'object'
      and pg_catalog.lower(w.j #>> '{provenance,contentSha256}') = pg_catalog.lower(w.o ->> 'contentSha256')
      and internal.opening_num(w.j #> '{provenance,rowNumber}') = internal.opening_num(w.o -> 'rowNumber')
      and internal.opening_num(w.j #> '{provenance,sheetIndex}') = internal.opening_num(w.o -> 'sheetIndex')
      and not exists (
        select 1 from files f
        where f.sha = pg_catalog.lower(w.j #>> '{provenance,contentSha256}')
          and f.sheet_index = internal.opening_num(w.j #> '{provenance,sheetIndex}')
          and f.sheet_name = w.j #>> '{provenance,sheetName}'
          and f.file_name = w.j #>> '{provenance,fileName}'
          and f.mapping_version = w.j #>> '{provenance,mappingVersion}')
    union all
    select w.ord, w.unit_key, 'unitKey', 'duplicate_unit_key', null from windowed w where w.key_occurrence > 1
    union all
    select w.ord, w.unit_key, 'origin', 'duplicate_unit_origin_in_batch', null from windowed w where w.origin_occurrence > 1
    union all
    select w.ord, w.unit_key, 'disposition', 'invalid_unit_key', null from windowed w where w.branch = 'unknown'
    -- Quantidade (criar e vincular)
    union all
    select w.ord, w.unit_key, 'declaredRowQuantity', 'quantity_unknown', null from windowed w
    where w.branch in ('create', 'link') and internal.opening_json_null(w.j -> 'declaredRowQuantity')
    union all
    select w.ord, w.unit_key, 'declaredRowQuantity', 'quantity_invalid', null from windowed w
    where w.branch in ('create', 'link') and not internal.opening_json_null(w.j -> 'declaredRowQuantity')
      and not internal.opening_is_int(w.j -> 'declaredRowQuantity', 1, 1000)
    union all
    select w.ord, w.unit_key, 'origin', 'unit_ordinal_out_of_range', null from windowed w
    where w.branch in ('create', 'link') and internal.opening_is_int(w.j -> 'declaredRowQuantity', 1, 1000)
      and internal.opening_num(w.o -> 'unitOrdinal') > internal.opening_num(w.j -> 'declaredRowQuantity')
    -- Valores da unidade a criar
    union all
    select w.ord, w.unit_key, 'title', 'title_missing', null from windowed w
    where w.branch = 'create' and (internal.opening_trim(w.j ->> 'title') = '' or pg_catalog.char_length(w.j ->> 'title') > 160)
    union all
    select w.ord, w.unit_key, 'category', 'category_missing', null from windowed w
    where w.branch = 'create' and (internal.opening_trim(w.j ->> 'category') = '' or pg_catalog.char_length(w.j ->> 'category') > 80)
    union all
    select w.ord, w.unit_key, 'condition', 'condition_invalid', null from windowed w
    where w.branch = 'create'
      and w.j ->> 'condition' not in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
    union all
    select w.ord, w.unit_key, 'status', 'status_not_allowed', null from windowed w
    where w.branch = 'create' and w.j ->> 'status' not in ('available', 'reserved', 'pending_inspection')
    union all
    select w.ord, w.unit_key, 'status', 'reserved_unit_pending_decision', 'MIG03-RESERVED-UNITS' from windowed w
    where w.branch in ('create', 'link') and w.j ->> 'status' = 'reserved'
    union all
    select w.ord, w.unit_key, 'unitCost', 'cost_zero_requires_confirmation', null from windowed w
    where w.branch = 'create' and (
      (w.j #>> '{unitCost,kind}' = 'declared' and internal.opening_num(w.j #> '{unitCost,cents}') = 0)
      or (w.j #>> '{unitCost,kind}' = 'confirmed_zero' and coalesce((w.j #>> '{unitCost,confirmedByUser}')::boolean, false) is not true))
    union all
    select w.ord, w.unit_key, 'unitCost', 'cost_invalid', null from windowed w
    where w.branch = 'create' and w.j #>> '{unitCost,kind}' = 'declared'
      and internal.opening_num(w.j #> '{unitCost,cents}') is distinct from 0
      and not internal.opening_is_int(w.j #> '{unitCost,cents}', 1, c_max_unit_cost)
    union all
    select w.ord, w.unit_key, 'entryDate', 'entry_date_invalid', null from windowed w
    where w.branch = 'create' and not internal.opening_legacy_date_valid(w.j -> 'entryDate')
    union all
    select w.ord, w.unit_key, 'entryDate', 'entry_date_after_reference_date', null from windowed w
    where w.branch = 'create' and v_reference_valid and internal.opening_legacy_date_valid(w.j -> 'entryDate')
      and case w.j #>> '{entryDate,precision}'
        when 'exact_date' then (w.j #>> '{entryDate,businessDate}')::date > v_reference
        when 'month_only' then internal.opening_num(w.j #> '{entryDate,competenceYear}') * 12
          + internal.opening_num(w.j #> '{entryDate,competenceMonth}')
          > extract(year from v_reference) * 12 + extract(month from v_reference)
        else false end
    union all
    select w.ord, w.unit_key, 'listedPriceCents', 'listed_price_invalid', null from windowed w
    where w.branch = 'create' and not internal.opening_json_null(w.j -> 'listedPriceCents')
      and not internal.opening_is_int(w.j -> 'listedPriceCents', 0, c_max_unit_cost)
    union all
    select w.ord, w.unit_key, 'serialNumber', 'serial_duplicate_in_batch', null from windowed w where w.serial_occurrence > 1
    union all
    select w.ord, w.unit_key, 'linkTargetItemId', 'link_target_not_allowed', null from windowed w
    where w.branch = 'create' and not internal.opening_json_null(w.j -> 'linkTargetItemId')
    union all
    select w.ord, w.unit_key, 'serialNumber', 'serial_already_registered', null from windowed w
    where w.branch = 'create' and exists (
      select 1 from pg_catalog.jsonb_array_elements(coalesce(w.suggestions, '[]'::jsonb)) s where s ->> 'basis' = 'serial_number')
    union all
    select w.ord, w.unit_key, 'acknowledgedSuggestionItemIds', 'suggestion_coverage_incomplete', null from windowed w
    where w.branch = 'create' and w.lookup_coverage <> 'complete'
    union all
    select w.ord, w.unit_key, 'acknowledgedSuggestionItemIds', 'suggestion_not_acknowledged', null from windowed w
    where w.branch = 'create' and w.lookup_coverage = 'complete'
      and not exists (
        select 1 from pg_catalog.jsonb_array_elements(coalesce(w.suggestions, '[]'::jsonb)) s where s ->> 'basis' = 'serial_number')
      and exists (
        select 1 from pg_catalog.jsonb_array_elements(coalesce(w.suggestions, '[]'::jsonb)) s
        where not (s ->> 'existingItemId') in (
          select a from pg_catalog.jsonb_array_elements_text(w.j -> 'acknowledgedSuggestionItemIds') a))
    -- Vínculo
    union all
    select w.ord, w.unit_key, 'linkTargetItemId', case
      when w.target_id = '' then 'link_target_missing'
      when x.item_id is null or x.company_id <> v_company then 'link_target_not_in_company'
      when x.status not in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection') then 'link_target_not_physical'
      when x.origin_key is not null and x.origin_key is distinct from w.origin_key then 'link_target_not_allowed'
      when w.target_occurrence > 1 then 'link_target_duplicated_in_batch'
    end, null
    from windowed w
    left join existing x on x.item_id = w.target_id
    where w.branch = 'link' and (
      w.target_id = '' or x.item_id is null or x.company_id <> v_company
      or x.status not in ('pending_inspection', 'available', 'reserved', 'in_maintenance', 'returned_for_inspection')
      or (x.origin_key is not null and x.origin_key is distinct from w.origin_key)
      or w.target_occurrence > 1)
  ),
  plan as (
    select w.ord, w.unit_key, w.origin_key, w.branch,
      case w.branch when 'create' then 'create' when 'link' then 'link' when 'keep' then 'keep'
        when 'ignore' then 'ignore' else 'none' end as action,
      case when w.ordinal_ok then pg_catalog.trunc(internal.opening_num(w.o -> 'unitOrdinal'))::bigint end as ordinal
    from windowed w
  ),
  stored as (
    insert into pg_temp._mig03_eval_units (ord, unit_key, origin_key, branch, action, ordinal)
    select ord, unit_key, origin_key, branch, action, ordinal from plan
    returning 1
  )
  select coalesce(pg_catalog.jsonb_agg(internal.opening_err('unit', f.unit_key, f.field, f.code, f.pending)), '[]'::jsonb)
  into v_part
  from findings f, (select count(*) from stored) forced;
  v_errors := v_errors || v_part;

  -- 3.3 Saldos --------------------------------------------------------------
  foreach v_nature in array array['cash', 'receivable', 'payable'] loop
    select pg_catalog.count(*) into v_count
    from pg_catalog.jsonb_array_elements(p_review -> 'balances') b where b ->> 'nature' = v_nature;
    if v_count = 0 then
      v_errors := v_errors || internal.opening_err('balance', v_nature, 'nature', 'balance_nature_missing', 'MIG03-PARTIAL-OPENING');
      continue;
    end if;
    if v_count > 1 then
      v_errors := v_errors || internal.opening_err('balance', v_nature, 'nature', 'balance_nature_duplicated');
    end if;
    select b into v_balance
    from pg_catalog.jsonb_array_elements(p_review -> 'balances') with ordinality as t(b, ord)
    where b ->> 'nature' = v_nature order by ord limit 1;

    v_amount := v_balance -> 'amount';
    v_amount_state := 'unknown';
    v_amount_total := null;
    if v_amount ->> 'kind' = 'declared' then
      v_cents := internal.opening_num(v_amount -> 'cents');
      if v_cents = 0 then
        v_errors := v_errors || internal.opening_err('balance', v_nature, 'amount', 'balance_zero_requires_confirmation');
      elsif not internal.opening_is_int(v_amount -> 'cents', 0, c_max_balance) then
        v_errors := v_errors || internal.opening_err('balance', v_nature, 'amount', 'balance_amount_invalid',
          case when v_nature = 'cash' and v_cents < 0 then 'MIG03-NEGATIVE-CASH' end);
      else
        v_amount_state := 'declared';
        v_amount_total := v_cents;
      end if;
    elsif v_amount ->> 'kind' = 'confirmed_zero' then
      if coalesce((v_amount ->> 'confirmedByUser')::boolean, false) then
        v_amount_state := 'confirmed_zero';
        v_amount_total := 0;
      else
        v_errors := v_errors || internal.opening_err('balance', v_nature, 'amount', 'balance_zero_requires_confirmation');
      end if;
    elsif v_amount ->> 'kind' = 'unknown' then
      v_errors := v_errors || internal.opening_err('balance', v_nature, 'amount', 'balance_amount_unknown');
    else
      v_errors := v_errors || internal.opening_err('balance', v_nature, 'amount', 'balance_amount_invalid');
    end if;

    if coalesce((v_balance ->> 'conferredByUser')::boolean, false) is not true then
      v_errors := v_errors || internal.opening_err('balance', v_nature, 'conferredByUser', 'balance_not_conferred');
    end if;

    if not internal.opening_json_null(v_balance -> 'breakdown') then
      if v_nature = 'cash' then
        v_errors := v_errors || internal.opening_err('balance', v_nature, 'breakdown', 'breakdown_not_allowed', 'MIG03-CASH-BOXES');
      else
        if pg_catalog.jsonb_array_length(v_balance -> 'breakdown') > 2000 then
          v_errors := v_errors || internal.opening_err('balance', v_nature, 'breakdown', 'breakdown_item_invalid', 'MIG03-OBLIGATION-DETAIL');
        end if;
        with items as materialized (
          select t.i, t.ord, t.i ->> 'itemKey' as item_key,
            (internal.opening_trim(t.i ->> 'itemKey') <> ''
              and internal.opening_trim(t.i ->> 'label') <> ''
              and internal.opening_is_int(t.i -> 'amountCents', 1, 9007199254740991)
              and internal.opening_legacy_date_valid(t.i -> 'dueDate')) as base_valid
          from pg_catalog.jsonb_array_elements(v_balance -> 'breakdown') with ordinality as t(i, ord)
        ),
        marked as (
          select it.*, coalesce(pg_catalog.count(*) filter (where it.base_valid) over (
            partition by it.item_key order by it.ord rows between unbounded preceding and 1 preceding), 0) as earlier_valid
          from items it
        ),
        invalid as (
          select pg_catalog.count(*) as total from marked where not base_valid or earlier_valid > 0
        ),
        valid_sum as (
          select coalesce(pg_catalog.sum(internal.opening_num(i -> 'amountCents')), 0) as total
          from marked where base_valid and earlier_valid = 0
        )
        select
          (select coalesce(pg_catalog.jsonb_agg(internal.opening_err('balance', v_nature, 'breakdown', 'breakdown_item_invalid')), '[]'::jsonb)
           from marked where not base_valid or earlier_valid > 0),
          (select total from valid_sum)
        into v_part, v_breakdown_total;
        v_errors := v_errors || v_part;
        if v_amount_total is not null and v_amount_total <> v_breakdown_total then
          v_errors := v_errors || internal.opening_err('balance', v_nature, 'breakdown', 'breakdown_total_mismatch');
        end if;
      end if;
    end if;
  end loop;

  -- 3.4 Mês atravessado (derivado do histórico lido no servidor) ----------------
  if v_reference_valid
    and coalesce(internal.opening_num(p_context #> '{historyContext,digest,straddling,recordCount}'), 0) > 0
    and not internal.opening_json_null(p_context #> '{historyContext,digest,straddling,competenceYear}')
    and not internal.opening_json_null(p_context #> '{historyContext,digest,straddling,competenceMonth}')
  then
    v_straddle_known := true;
    v_straddle_year := (p_context #>> '{historyContext,digest,straddling,competenceYear}')::integer;
    v_straddle_month := (p_context #>> '{historyContext,digest,straddling,competenceMonth}')::integer;
  end if;

  for v_decision in
    select t.d, t.ord from pg_catalog.jsonb_array_elements(p_review -> 'straddlingMonthDecisions') with ordinality as t(d, ord)
    order by t.ord
  loop
    v_label := pg_catalog.format('%s-%s', v_decision.d ->> 'competenceYear',
      pg_catalog.lpad(v_decision.d ->> 'competenceMonth', 2, '0'));
    if not (v_straddle_known
      and internal.opening_num(v_decision.d -> 'competenceYear') = v_straddle_year
      and internal.opening_num(v_decision.d -> 'competenceMonth') = v_straddle_month)
    then
      v_errors := v_errors || internal.opening_err('straddling_month', v_label, 'competenceMonth', 'straddling_decision_unknown_month');
      continue;
    end if;
    if v_label = any (v_seen_months) then
      v_errors := v_errors || internal.opening_err('straddling_month', v_label, 'competenceMonth', 'straddling_decision_duplicated');
      continue;
    end if;
    v_seen_months := v_seen_months || v_label;
    if v_decision.d #>> '{decision,kind}' = 'explicit_reconciliation'
      and (coalesce((v_decision.d #>> '{decision,userConfirmed}')::boolean, false) is not true
        or internal.opening_trim(v_decision.d #>> '{decision,reconciliationNote}') = '')
    then
      v_errors := v_errors || internal.opening_err('straddling_month', v_label, 'decision', 'straddling_reconciliation_not_confirmed');
    end if;
  end loop;

  if v_straddle_known then
    select d into v_balance
    from pg_catalog.jsonb_array_elements(p_review -> 'straddlingMonthDecisions') d
    where internal.opening_num(d -> 'competenceYear') = v_straddle_year
      and internal.opening_num(d -> 'competenceMonth') = v_straddle_month
    limit 1;
    v_month_plan := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'competenceYear', v_straddle_year,
      'competenceMonth', v_straddle_month,
      'status', case when v_balance #>> '{decision,kind}' = 'explicit_reconciliation'
        then 'explicitly_reconciled' else 'pending_reconciliation' end,
      'userConfirmed', coalesce(v_balance #>> '{decision,kind}' = 'explicit_reconciliation', false),
      'reconciliationNote', case when v_balance #>> '{decision,kind}' = 'explicit_reconciliation'
        then internal.opening_trim(v_balance #>> '{decision,reconciliationNote}') end,
      'legacyRecordCount', (p_context #>> '{historyContext,digest,straddling,recordCount}')::integer
    ));
  end if;

  -- 3.5 Sobreposição: pares e coberturas vêm do contexto do servidor ------------
  for v_decision in
    with pairs as materialized (
      select p ->> 'pairKey' as pair_key, p ->> 'legacyRecordId' as legacy_id, p ->> 'operationalSaleId' as sale_id, p as pair
      from pg_catalog.jsonb_array_elements(p_context #> '{overlapDetection,pairs}') p
    ),
    reviews as materialized (
      select r ->> 'legacyRecordId' as legacy_id, r ->> 'coverage' as coverage
      from pg_catalog.jsonb_array_elements(p_context #> '{overlapDetection,legacyReviews}') r
    ),
    decisions as materialized (
      select t.d, t.ord, t.d ->> 'pairKey' as pair_key, t.d ->> 'decision' as decision,
        array(select a from pg_catalog.jsonb_array_elements_text(t.d -> 'acknowledgedPairKeys') a) as ack
      from pg_catalog.jsonb_array_elements(p_review -> 'overlapDecisions') with ordinality as t(d, ord)
    ),
    joined as (
      select d.*, p.legacy_id, p.sale_id, p.pair,
        pg_catalog.row_number() over (partition by d.pair_key order by d.ord) as occurrence
      from decisions d left join pairs p on p.pair_key = d.pair_key
    )
    select j.*, r.coverage as review_coverage,
      (pg_catalog.cardinality(j.ack) > 50 or exists (
        select 1 from pairs x where x.legacy_id = j.legacy_id and x.pair_key <> all (j.ack))) as not_acknowledged
    from joined j left join reviews r on r.legacy_id = j.legacy_id
    order by j.ord
  loop
    if v_decision.legacy_id is null then
      v_errors := v_errors || internal.opening_err('overlap', v_decision.pair_key, 'pairKey', 'overlap_decision_unknown_pair');
      continue;
    end if;
    if v_decision.occurrence > 1 then
      v_errors := v_errors || internal.opening_err('overlap', v_decision.pair_key, 'pairKey', 'overlap_decision_duplicated');
      continue;
    end if;
    v_pair := v_decision.pair;
    if v_decision.decision = 'keep_unreconciled' then
      v_state := 'unreconciled';
    else
      if v_decision.decision = 'distinct_occurrences' and coalesce(v_decision.review_coverage, 'not_reviewed') <> 'complete' then
        v_errors := v_errors || internal.opening_err('overlap', v_decision.pair_key, 'decision', 'overlap_coverage_incomplete');
        continue;
      end if;
      if v_decision.not_acknowledged then
        v_errors := v_errors || internal.opening_err('overlap', v_decision.pair_key, 'acknowledgedPairKeys', 'overlap_not_acknowledged');
        continue;
      end if;
      if v_decision.decision = 'distinct_occurrences' then
        v_state := 'distinct';
      else
        v_accepted := not (v_decision.legacy_id = any (v_linked_legacy) or v_decision.sale_id = any (v_linked_sale));
        if not v_accepted then
          v_errors := v_errors || internal.opening_err('overlap', v_decision.pair_key, 'decision', 'overlap_link_not_one_to_one', 'MIG03-OVERLAP-CARDINALITY');
          continue;
        end if;
        v_linked_legacy := v_linked_legacy || v_decision.legacy_id;
        v_linked_sale := v_linked_sale || v_decision.sale_id;
        v_state := case when coalesce((v_pair ->> 'valuesDiverge')::boolean, false)
          then 'pending_value_decision' else 'linked' end;
      end if;
    end if;
    v_pair_plan := v_pair_plan || pg_catalog.jsonb_build_object(
      'pairKey', v_decision.pair_key,
      'legacyRecordId', v_decision.legacy_id,
      'operationalSaleId', v_decision.sale_id,
      'decision', v_decision.decision,
      'state', v_state,
      'basis', v_pair -> 'basis',
      'valuesDiverge', coalesce((v_pair ->> 'valuesDiverge')::boolean, false),
      'fieldComparisons', v_pair -> 'fieldComparisons',
      'acknowledgedPairKeys', to_jsonb(v_decision.ack),
      'note', v_decision.d ->> 'note'
    );
  end loop;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'ordinal', ord, 'unitKey', unit_key, 'originKey', origin_key, 'action', action, 'unitOrdinal', ordinal
  ) order by ord), '[]'::jsonb)
  into v_units
  from pg_temp._mig03_eval_units;

  return pg_catalog.jsonb_build_object(
    'canConfirm', pg_catalog.jsonb_array_length(v_errors) = 0,
    'errors', v_errors,
    'plan', pg_catalog.jsonb_build_object('units', v_units, 'pairs', v_pair_plan, 'months', v_month_plan)
  );
end;
$$;

revoke all on function internal.evaluate_opening_confirmation(uuid, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Comando: public.confirm_migration_opening
-- ---------------------------------------------------------------------------
--
-- Ordem fixa (cada passo recusa antes de qualquer escrita):
--   1. sessão e papel `owner` ativo; efeito confirmado pela pessoa (22023);
--   2. forma e limites do pedido; hashes recalculados do conteúdo recebido;
--   3. `begin_idempotent_command`: mesma chave+ator+conteúdo repete o recibo gravado SEM reler
--      o estoque ou o histórico (replay); outro conteúdo ou ator é P0409; chave abandonada é P0410;
--   4. trava exclusiva por empresa, sem espera (P0432 recuperável);
--   5. empresa já aberta (P0431);
--   6. contexto recalculado no servidor; versão divergente (P0413 conteúdo, P0412 contexto);
--   7. validação completa em servidor (P0428 pendência de produto, P0422 demais);
--   8. gravação atômica e recibo persistido na mesma transação.
-- Nada do cliente (`canConfirm`, contadores, ids, datas de servidor) é lido como autorização.

create function public.confirm_migration_opening(
  p_company_id uuid,
  p_idempotency_key text,
  p_expected_review_version text,
  p_user_confirmed_effect boolean,
  p_review jsonb
)
returns table (replayed boolean, execution_id uuid, response_payload jsonb)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c_nature_order constant text[] := array['cash', 'receivable', 'payable'];
  v_actor uuid := auth.uid();
  v_key text;
  v_content jsonb;
  v_content_hash text;
  v_request jsonb;
  v_begin record;
  v_context jsonb;
  v_context_hash text;
  v_current_version text;
  v_eval jsonb;
  v_errors jsonb;
  v_plan jsonb;
  v_opening_id uuid := pg_catalog.gen_random_uuid();
  v_reference date;
  v_server_date date;
  v_timezone text;
  v_confirmed_at timestamptz := pg_catalog.now();
  v_row record;
  v_balance_id uuid;
  v_nature text;
  v_balance jsonb;
  v_counters jsonb;
  v_summary jsonb;
  v_receipt jsonb;
  v_units_receipt jsonb;
  v_balances_receipt jsonb;
  v_pairs_receipt jsonb;
  v_months_receipt jsonb;
  v_legacy_reviews jsonb;
begin
  perform internal.assert_opening_owner(p_company_id);

  if p_user_confirmed_effect is distinct from true then
    raise exception 'effect_not_confirmed: a pessoa precisa confirmar o efeito da abertura' using errcode = '22023';
  end if;
  v_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters' using errcode = '22023';
  end if;
  if p_expected_review_version is null or p_expected_review_version !~ '^[0-9a-f]{64}\.[0-9a-f]{64}$' then
    raise exception 'review_version_mismatch: versão de revisão ausente ou malformada' using errcode = 'P0413';
  end if;

  perform internal.assert_opening_review_request(p_company_id, p_review);
  if not internal.opening_is_int(p_review -> 'unselectedCandidateUnitsCount', 0, 1000000) then
    raise exception 'invalid_payload: unselectedCandidateUnitsCount inválido' using errcode = '22023';
  end if;

  v_content := internal.canonicalize_opening_content(p_review);
  v_content_hash := internal.compute_migration_sha256_hex(internal.canonical_opening_json(v_content));
  v_request := pg_catalog.jsonb_build_object(
    'commandType', 'confirm_opening',
    'expectedReviewVersion', p_expected_review_version,
    'userConfirmedEffect', true,
    'content', v_content
  );

  select b.* into v_begin
  from internal.begin_idempotent_command(p_company_id, 'confirm_opening', v_key, v_request, v_actor, 'user') as b;

  -- Replay: devolve o recibo gravado. Não lê estoque nem histórico atuais.
  if v_begin.status = 'replayed' then
    return query select true, v_begin.execution_id, v_begin.response_payload;
    return;
  end if;

  -- R1: exclusão por empresa, sem espera. Escritores relevantes seguram a trava compartilhada
  -- até o fim da transação deles. Se algum está em andamento, a pessoa repete em seguida.
  if not pg_catalog.pg_try_advisory_xact_lock(internal.opening_inputs_lock_key(p_company_id)) then
    raise exception 'opening_busy: há uma gravação de estoque ou histórico em andamento nesta empresa; repita em instantes'
      using errcode = 'P0432';
  end if;

  if exists (select 1 from public.company_openings o where o.company_id = p_company_id) then
    raise exception 'opening_already_confirmed: esta empresa já tem abertura confirmada (MIG03-REOPENING)'
      using errcode = 'P0431';
  end if;

  -- O contexto usa o pedido como recebido (mesma ordem da prévia). O conteúdo canônico vale para
  -- o hash e para a validação.
  v_context := internal.build_opening_server_context(p_company_id, p_review);
  v_context_hash := internal.compute_opening_review_context_hash(v_context);
  v_current_version := v_content_hash || '.' || v_context_hash;

  if pg_catalog.split_part(p_expected_review_version, '.', 1) <> v_content_hash then
    raise exception 'review_version_mismatch: o conteúdo enviado difere do conteúdo revisado'
      using errcode = 'P0413';
  end if;
  if p_expected_review_version <> v_current_version then
    raise exception 'concurrent_conflict: estoque ou histórico mudou depois da revisão'
      using errcode = 'P0412', detail = pg_catalog.jsonb_build_object('currentReviewVersion', v_current_version)::text;
  end if;

  v_eval := internal.evaluate_opening_confirmation(p_company_id, v_content, v_context);
  if not (v_eval ->> 'canConfirm')::boolean then
    v_errors := v_eval -> 'errors';
    raise exception 'opening_not_confirmable: % recusas', pg_catalog.jsonb_array_length(v_errors)
      using errcode = case when exists (
          select 1 from pg_catalog.jsonb_array_elements(v_errors) e where e ? 'pendingDecisionId')
        then 'P0428' else 'P0422' end,
        hint = pg_catalog.left((
          select pg_catalog.jsonb_agg(e) from (
            select e from pg_catalog.jsonb_array_elements(v_errors) as t(e) limit 50) as limited
        )::text, 8000);
  end if;
  v_plan := v_eval -> 'plan';

  v_reference := (v_content #>> '{cutoff,referenceDate}')::date;
  v_server_date := (v_context ->> 'serverBusinessDate')::date;
  v_timezone := v_context ->> 'serverTimezone';

  -- Tabelas de trabalho desta transação. `pg_temp.` explícito impede sombra por tabela da sessão.
  drop table if exists pg_temp._mig03_units;
  create temp table _mig03_units on commit drop as
  select e.ord, e.unit_key, e.origin_key, e.action, t.j,
    case when e.action = 'create' then pg_catalog.gen_random_uuid() end as new_item_id,
    case when e.action = 'link' then (internal.opening_trim(t.j ->> 'linkTargetItemId'))::uuid end as link_item_id
  from pg_temp._mig03_eval_units e
  join pg_catalog.jsonb_array_elements(v_content -> 'stockUnits') with ordinality as t(j, ord) on t.ord = e.ord
  where e.action in ('create', 'link', 'keep', 'ignore');

  -- Resumo calculado aqui. O cliente não envia contadores.
  select pg_catalog.jsonb_build_object(
    'selectedUnits', pg_catalog.count(*),
    'createdUnits', pg_catalog.count(*) filter (where action = 'create'),
    'linkedUnits', pg_catalog.count(*) filter (where action = 'link'),
    'keptInReviewUnits', pg_catalog.count(*) filter (where action = 'keep'),
    'ignoredUnits', pg_catalog.count(*) filter (where action = 'ignore'),
    'reservedKeptOrIgnoredUnits', pg_catalog.count(*) filter (
      where action in ('keep', 'ignore') and j ->> 'status' = 'reserved')
  ) into v_counters
  from pg_temp._mig03_units;

  v_counters := v_counters || pg_catalog.jsonb_build_object(
    'balances', pg_catalog.jsonb_array_length(v_content -> 'balances'),
    'balanceItems', (
      select coalesce(pg_catalog.sum(case when pg_catalog.jsonb_typeof(b -> 'breakdown') = 'array'
        then pg_catalog.jsonb_array_length(b -> 'breakdown') else 0 end), 0)
      from pg_catalog.jsonb_array_elements(v_content -> 'balances') b),
    'overlapDecisions', pg_catalog.jsonb_array_length(v_plan -> 'pairs'),
    'overlapLinked', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'linked'),
    'overlapPendingValue', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'pending_value_decision'),
    'overlapDistinct', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'distinct'),
    'overlapUnreconciled', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') p where p ->> 'state' = 'unreconciled'),
    'straddlingMonths', pg_catalog.jsonb_array_length(v_plan -> 'months'),
    'unselectedCandidateUnits', (v_content -> 'unselectedCandidateUnitsCount')
  );

  -- Estado de cada par do contexto: o decidido ou, sem decisão, `unreconciled`.
  select coalesce(pg_catalog.jsonb_agg(
    r || pg_catalog.jsonb_build_object('states', (
      select coalesce(pg_catalog.jsonb_agg(coalesce(pl.p ->> 'state', 'unreconciled') order by cp.ord), '[]'::jsonb)
      from pg_catalog.jsonb_array_elements(v_context #> '{overlapDetection,pairs}') with ordinality as cp(p, ord)
      left join pg_catalog.jsonb_array_elements(v_plan -> 'pairs') as pl(p) on pl.p ->> 'pairKey' = cp.p ->> 'pairKey'
      where cp.p ->> 'legacyRecordId' = r ->> 'legacyRecordId'
    )) order by lr.ord), '[]'::jsonb)
  into v_legacy_reviews
  from pg_catalog.jsonb_array_elements(v_context #> '{overlapDetection,legacyReviews}') with ordinality as lr(r, ord);

  v_summary := pg_catalog.jsonb_build_object(
    'counters', v_counters,
    'historyDigest', v_context #> '{historyContext,digest}',
    'lookupCoverage', v_context -> 'lookupCoverage',
    'legacyReviews', v_legacy_reviews,
    'nonEffects', pg_catalog.jsonb_build_object(
      'cashEntries', 0, 'financialObligations', 0, 'financialSettlements', 0, 'sales', 0,
      'legacyRecords', 0, 'reservations', 0, 'deposits', 0, 'acquisitions', 0, 'existingItemsChanged', 0)
  );

  -- 8.1 Abertura -------------------------------------------------------------
  begin
    insert into public.company_openings (
      id, company_id, command_execution_id, idempotency_key, contract_version, defaults_version,
      content_hash, review_context_hash, review_version, reference_date,
      server_timezone, server_business_date, source_kind, source_description, audit_files,
      unselected_candidate_units_count, confirmed_by, confirmed_at, summary
    ) values (
      v_opening_id, p_company_id, v_begin.execution_id, v_key, 'mig-03-contract.v3', 'mig-03-initial-defaults.v1',
      v_content_hash, v_context_hash, v_current_version, v_reference,
      v_timezone, v_server_date, v_content #>> '{cutoff,sourceKind}',
      internal.opening_trim(v_content #>> '{cutoff,sourceDescription}'), v_content -> 'auditFiles',
      (v_content ->> 'unselectedCandidateUnitsCount')::integer, v_actor, v_confirmed_at, v_summary
    );
  exception when unique_violation then
    raise exception 'opening_already_confirmed: esta empresa já tem abertura confirmada (MIG03-REOPENING)'
      using errcode = 'P0431';
  end;

  -- 8.2 Unidades criadas: SKU pelo mesmo contador das demais entradas ------------
  drop table if exists pg_temp._mig03_skus;
  create temp table _mig03_skus (ord bigint primary key, sku text not null) on commit drop;
  for v_row in
    select u.ord, u.j ->> 'category' as category from pg_temp._mig03_units u where u.action = 'create' order by u.ord
  loop
    insert into pg_temp._mig03_skus (ord, sku)
    values (v_row.ord, internal.next_inventory_sku(p_company_id, internal.opening_trim(v_row.category)));
  end loop;

  insert into public.inventory_items (
    id, company_id, sku, category, title, serial_number, condition, operational_status, entry_date,
    allocated_cost_cents, listed_price_cents, notes, recorded_by_source, created_by
  )
  select u.new_item_id, p_company_id, k.sku,
    internal.opening_trim(u.j ->> 'category'), internal.opening_trim(u.j ->> 'title'),
    nullif(internal.opening_trim(u.j ->> 'serialNumber'), ''),
    u.j ->> 'condition', u.j ->> 'status',
    case when u.j #>> '{entryDate,precision}' = 'exact_date' then (u.j #>> '{entryDate,businessDate}')::date end,
    case u.j #>> '{unitCost,kind}'
      when 'declared' then (u.j #>> '{unitCost,cents}')::bigint
      when 'confirmed_zero' then 0 end,
    case when pg_catalog.jsonb_typeof(u.j -> 'listedPriceCents') = 'number' then (u.j ->> 'listedPriceCents')::bigint end,
    u.j ->> 'notes', 'migration', v_actor
  from pg_temp._mig03_units u
  join pg_temp._mig03_skus k on k.ord = u.ord
  where u.action = 'create'
  order by u.ord;

  -- Lotes grandes numa tabela de estatísticas velhas deixam os planos em cache das chaves
  -- estrangeiras em varredura sequencial (custo quadrático). ANALYZE só atualiza estatísticas.
  if (v_counters ->> 'createdUnits')::integer >= 200 then
    analyze public.inventory_items;
  end if;

  insert into public.inventory_item_events (
    company_id, item_id, event_type, previous_status, new_status, business_date,
    actor_user_id, actor_source, command_execution_id, summary, details
  )
  select p_company_id, u.new_item_id, 'opening_recorded', null, u.j ->> 'status', v_reference,
    v_actor, 'user', v_begin.execution_id, 'Entrada por abertura',
    pg_catalog.jsonb_build_object(
      'openingId', v_opening_id,
      'unitKey', u.unit_key,
      'unitOriginKey', u.origin_key,
      'referenceDate', v_reference,
      'sku', k.sku,
      'costKind', u.j #>> '{unitCost,kind}',
      'entryDatePrecision', u.j #>> '{entryDate,precision}'
    )
  from pg_temp._mig03_units u
  join pg_temp._mig03_skus k on k.ord = u.ord
  where u.action = 'create'
  order by u.ord;

  -- 8.3 Destino de cada unidade selecionada ------------------------------------
  insert into public.opening_stock_units (
    company_id, opening_id, unit_key, unit_origin_key, origin_kind, content_sha256, sheet_index, row_number,
    entry_id, unit_ordinal, declared_row_quantity, provenance, original, outcome, item_id, reviewed,
    declared_title, declared_category, declared_condition, declared_status,
    cost_kind, declared_cost_cents,
    entry_date_precision, entry_business_date, entry_competence_year, entry_competence_month,
    listed_price_cents, serial_number, notes, acknowledged_suggestion_item_ids
  )
  select p_company_id, v_opening_id, u.unit_key, u.origin_key,
    u.j #>> '{origin,kind}',
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then pg_catalog.lower(u.j #>> '{origin,contentSha256}') end,
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then (u.j #>> '{origin,sheetIndex}')::integer end,
    case when u.j #>> '{origin,kind}' = 'spreadsheet_row' then (u.j #>> '{origin,rowNumber}')::integer end,
    case when u.j #>> '{origin,kind}' = 'manual_entry' then u.j #>> '{origin,entryId}' end,
    (u.j #>> '{origin,unitOrdinal}')::integer,
    case when internal.opening_is_int(u.j -> 'declaredRowQuantity', 1, 2147483647)
      then (u.j ->> 'declaredRowQuantity')::integer end,
    -- Quem importou e quando é do servidor, nunca do cliente.
    case when pg_catalog.jsonb_typeof(u.j -> 'provenance') = 'object'
      then (u.j -> 'provenance') || pg_catalog.jsonb_build_object(
        'importedByUserId', v_actor, 'importedAt', v_confirmed_at) end,
    u.j -> 'original',
    case u.action when 'create' then 'created' when 'link' then 'linked'
      when 'keep' then 'kept_in_review' else 'ignored' end,
    coalesce(u.new_item_id, u.link_item_id),
    u.j - 'provenance',
    case when pg_catalog.char_length(internal.opening_trim(u.j ->> 'title')) between 1 and 2000
      then internal.opening_trim(u.j ->> 'title') end,
    case when pg_catalog.char_length(internal.opening_trim(u.j ->> 'category')) between 1 and 2000
      then internal.opening_trim(u.j ->> 'category') end,
    case when u.j ->> 'condition' in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
      then u.j ->> 'condition' end,
    case when u.j ->> 'status' in ('available', 'reserved', 'pending_inspection') then u.j ->> 'status' end,
    case
      when u.j #>> '{unitCost,kind}' = 'declared' and internal.opening_is_int(u.j #> '{unitCost,cents}', 1, 9007199254740991) then 'declared'
      when u.j #>> '{unitCost,kind}' = 'confirmed_zero' and (u.j #>> '{unitCost,confirmedByUser}')::boolean is true then 'confirmed_zero'
      when u.j #>> '{unitCost,kind}' = 'unknown' then 'unknown'
    end,
    case when u.j #>> '{unitCost,kind}' = 'declared' and internal.opening_is_int(u.j #> '{unitCost,cents}', 1, 9007199254740991)
      then (u.j #>> '{unitCost,cents}')::bigint end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') then u.j #>> '{entryDate,precision}' end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'exact_date'
      then (u.j #>> '{entryDate,businessDate}')::date end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'month_only'
      then (u.j #>> '{entryDate,competenceYear}')::integer end,
    case when internal.opening_legacy_date_valid(u.j -> 'entryDate') and u.j #>> '{entryDate,precision}' = 'month_only'
      then (u.j #>> '{entryDate,competenceMonth}')::integer end,
    case when internal.opening_is_int(u.j -> 'listedPriceCents', 0, 9007199254740991) then (u.j ->> 'listedPriceCents')::bigint end,
    nullif(internal.opening_trim(u.j ->> 'serialNumber'), ''),
    u.j ->> 'notes',
    u.j -> 'acknowledgedSuggestionItemIds'
  from pg_temp._mig03_units u
  order by u.ord;

  -- 8.4 Saldos por natureza (nunca `cash_entries`, recebimento nem pagamento) --------
  foreach v_nature in array c_nature_order loop
    select b into v_balance
    from pg_catalog.jsonb_array_elements(v_content -> 'balances') b where b ->> 'nature' = v_nature;

    insert into public.opening_balances (
      company_id, opening_id, nature, amount_state, amount_cents, conferred_by_user, conference_note, breakdown_item_count
    ) values (
      p_company_id, v_opening_id, v_nature,
      case v_balance #>> '{amount,kind}' when 'declared' then 'declared' else 'confirmed_zero' end,
      case v_balance #>> '{amount,kind}' when 'declared' then (v_balance #>> '{amount,cents}')::bigint else 0 end,
      true,
      nullif(internal.opening_trim(v_balance ->> 'conferenceNote'), ''),
      case when pg_catalog.jsonb_typeof(v_balance -> 'breakdown') = 'array'
        then pg_catalog.jsonb_array_length(v_balance -> 'breakdown') else 0 end
    ) returning id into v_balance_id;

    if pg_catalog.jsonb_typeof(v_balance -> 'breakdown') = 'array' then
      insert into public.opening_balance_items (
        company_id, opening_id, balance_id, nature, item_key, label, counterparty_label, amount_cents,
        due_date_precision, due_business_date, due_competence_year, due_competence_month
      )
      select p_company_id, v_opening_id, v_balance_id, v_nature,
        internal.opening_trim(i ->> 'itemKey'), internal.opening_trim(i ->> 'label'),
        nullif(internal.opening_trim(i ->> 'counterpartyLabel'), ''),
        (i ->> 'amountCents')::bigint,
        i #>> '{dueDate,precision}',
        case when i #>> '{dueDate,precision}' = 'exact_date' then (i #>> '{dueDate,businessDate}')::date end,
        case when i #>> '{dueDate,precision}' = 'month_only' then (i #>> '{dueDate,competenceYear}')::integer end,
        case when i #>> '{dueDate,precision}' = 'month_only' then (i #>> '{dueDate,competenceMonth}')::integer end
      from pg_catalog.jsonb_array_elements(v_balance -> 'breakdown') with ordinality as t(i, ord)
      order by t.ord;
    end if;
  end loop;

  -- 8.5 Sobreposição e mês atravessado: só decisões, nenhuma venda é alterada ---------
  insert into public.opening_overlap_decisions (
    company_id, opening_id, pair_key, legacy_record_id, operational_sale_id, decision, state, basis,
    values_diverge, field_comparisons, acknowledged_pair_keys, note
  )
  select p_company_id, v_opening_id, p ->> 'pairKey', (p ->> 'legacyRecordId')::uuid, (p ->> 'operationalSaleId')::uuid,
    p ->> 'decision', p ->> 'state', p -> 'basis', (p ->> 'valuesDiverge')::boolean,
    p -> 'fieldComparisons', p -> 'acknowledgedPairKeys', nullif(internal.opening_trim(p ->> 'note'), '')
  from pg_catalog.jsonb_array_elements(v_plan -> 'pairs') with ordinality as t(p, ord)
  order by t.ord;

  insert into public.opening_straddling_months (
    company_id, opening_id, competence_year, competence_month, status, user_confirmed, reconciliation_note, legacy_record_count
  )
  select p_company_id, v_opening_id, (m ->> 'competenceYear')::integer, (m ->> 'competenceMonth')::integer,
    m ->> 'status', (m ->> 'userConfirmed')::boolean, m ->> 'reconciliationNote', (m ->> 'legacyRecordCount')::integer
  from pg_catalog.jsonb_array_elements(v_plan -> 'months') as t(m);

  -- 8.6 Recibo persistido: ids e contadores calculados nesta transação -------------
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'unitKey', u.unit_key, 'unitOriginKey', u.origin_key,
    'outcome', case u.action when 'create' then 'created' when 'link' then 'linked'
      when 'keep' then 'kept_in_review' else 'ignored' end,
    'itemId', coalesce(u.new_item_id, u.link_item_id), 'sku', k.sku
  ) order by u.unit_key collate "C"), '[]'::jsonb)
  into v_units_receipt
  from pg_temp._mig03_units u
  left join pg_temp._mig03_skus k on k.ord = u.ord;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'balanceId', b.id, 'nature', b.nature, 'amountState', b.amount_state,
    'amountCents', b.amount_cents, 'breakdownItemCount', b.breakdown_item_count
  ) order by b.nature), '[]'::jsonb)
  into v_balances_receipt
  from public.opening_balances b where b.company_id = p_company_id and b.opening_id = v_opening_id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'decisionId', d.id, 'pairKey', d.pair_key, 'decision', d.decision, 'state', d.state
  ) order by d.pair_key), '[]'::jsonb)
  into v_pairs_receipt
  from public.opening_overlap_decisions d where d.company_id = p_company_id and d.opening_id = v_opening_id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'monthId', m.id, 'competenceYear', m.competence_year, 'competenceMonth', m.competence_month, 'status', m.status
  ) order by m.competence_year, m.competence_month), '[]'::jsonb)
  into v_months_receipt
  from public.opening_straddling_months m where m.company_id = p_company_id and m.opening_id = v_opening_id;

  v_receipt := pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'defaultsVersion', 'mig-03-initial-defaults.v1',
    'openingId', v_opening_id,
    'executionId', v_begin.execution_id,
    'companyId', p_company_id,
    'referenceDate', v_reference,
    'cutoffSemantics', 'end_of_day_inclusive',
    'serverTimezone', v_timezone,
    'serverBusinessDate', v_server_date,
    'confirmedAt', v_confirmed_at,
    'reviewVersion', v_current_version,
    'counters', v_counters,
    'nonEffects', v_summary -> 'nonEffects',
    'units', v_units_receipt,
    'balances', v_balances_receipt,
    'overlapDecisions', v_pairs_receipt,
    'straddlingMonths', v_months_receipt
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id, p_company_id, 'confirm_opening', v_key, v_request,
    v_begin.request_hash, v_receipt, v_actor, 'user');

  return query select false, v_begin.execution_id, v_receipt;
end;
$$;

revoke all on function public.confirm_migration_opening(uuid, text, text, boolean, jsonb) from public, anon, authenticated;
-- A gravação só é concedida ao final da migration, depois de todas as guardas acima.
grant execute on function public.confirm_migration_opening(uuid, text, text, boolean, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Consulta de resultado e abandono: passam a reconhecer `confirm_opening`
-- ---------------------------------------------------------------------------
create or replace function public.get_idempotent_command_result(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  found boolean,
  command_status text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_got_lock boolean;
  v_row record;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to query command result'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'record_inventory_disposal',
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'record_sale_adjustment',
    'record_sale_refund',
    'record_sale_charge_recovery',
    'confirm_exchange',
    'confirm_migration_batch',
    'confirm_opening'
  ) then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
  end if;

  if v_command_type = 'confirm_opening' then
    perform internal.assert_opening_owner(p_company_id);
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  v_got_lock := pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  if not v_got_lock then
    return query
      select false, 'in_progress'::text, null::uuid, null::jsonb;
    return;
  end if;

  select
    ce.id,
    ce.status,
    ce.response_payload
  into v_row
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key
    and ce.actor_source = 'user'
    and ce.actor_user_id = v_actor_user_id;

  if found then
    if v_row.status = 'abandoned' then
      return query
        select true, 'abandoned'::text, v_row.id, null::jsonb;
      return;
    end if;

    return query
      select true, 'completed'::text, v_row.id, v_row.response_payload;
    return;
  end if;

  return query
    select false, 'not_found'::text, null::uuid, null::jsonb;
end;
$$;

revoke all on function public.get_idempotent_command_result(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.get_idempotent_command_result(uuid, text, text)
  to authenticated;

create or replace function public.abandon_idempotent_command(
  p_company_id uuid,
  p_command_type text,
  p_idempotency_key text
)
returns table (
  outcome text,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_command_type text;
  v_idempotency_key text;
  v_existing record;
  v_new_id uuid;
  v_tombstone_hash text;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required'
      using errcode = '42501';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to abandon command'
      using errcode = '42501';
  end if;

  v_command_type := pg_catalog.btrim(coalesce(p_command_type, ''));
  if v_command_type not in (
    'create_acquisition_with_items',
    'complete_acquisition_cost_allocation',
    'change_inventory_item_listed_price',
    'record_inventory_item_technical_event',
    'record_inventory_disposal',
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'record_sale_adjustment',
    'record_sale_refund',
    'record_sale_charge_recovery',
    'confirm_exchange',
    'confirm_migration_batch',
    'confirm_opening'
  ) then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
  end if;

  if v_command_type = 'confirm_opening' then
    perform internal.assert_opening_owner(p_company_id);
  end if;

  v_idempotency_key := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  if pg_catalog.char_length(v_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency_key must have between 1 and 128 non-blank characters'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_company_id::text || ':' || v_command_type || ':' || v_idempotency_key,
      0
    )
  );

  select
    ce.id,
    ce.status,
    ce.actor_source,
    ce.actor_user_id,
    ce.response_payload
  into v_existing
  from internal.command_executions ce
  where ce.company_id = p_company_id
    and ce.command_type = v_command_type
    and ce.idempotency_key = v_idempotency_key;

  if found then
    if v_existing.actor_source <> 'user' or v_existing.actor_user_id is distinct from v_actor_user_id then
      raise exception 'idempotency_conflict: key % belongs to a different actor', v_idempotency_key
        using errcode = 'P0409';
    end if;

    if v_existing.status = 'completed' then
      return query
        select 'completed'::text, v_existing.id, v_existing.response_payload;
      return;
    end if;

    return query
      select 'abandoned'::text, v_existing.id, null::jsonb;
    return;
  end if;

  v_tombstone_hash := internal.compute_command_request_hash(
    pg_catalog.jsonb_build_object(
      'abandoned', true,
      'command_type', v_command_type,
      'idempotency_key', v_idempotency_key
    )
  );

  insert into internal.command_executions (
    company_id,
    command_type,
    idempotency_key,
    request_hash,
    request_payload,
    response_payload,
    actor_user_id,
    actor_source,
    status
  )
  values (
    p_company_id,
    v_command_type,
    v_idempotency_key,
    v_tombstone_hash,
    pg_catalog.jsonb_build_object('abandoned', true),
    pg_catalog.jsonb_build_object('status', 'abandoned'),
    v_actor_user_id,
    'user',
    'abandoned'
  )
  returning id into v_new_id;

  return query
    select 'abandoned'::text, v_new_id, null::jsonb;
end;
$$;

revoke all on function public.abandon_idempotent_command(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.abandon_idempotent_command(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Estado confirmado: só evidência persistida
-- ---------------------------------------------------------------------------

-- Nunca reconstrói o recibo a partir do estoque atual. Com abertura, devolve o que foi gravado
-- (cabeçalho, resumo, saldos, decisões, mês atravessado e o recibo do comando). A lista de
-- unidades com destino fica no recibo. Os itens físicos seguem consultáveis em `inventory_items`.
create or replace function public.get_migration_opening_state(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_opening public.company_openings%rowtype;
begin
  perform internal.assert_opening_owner(p_company_id);

  select o.* into v_opening from public.company_openings o where o.company_id = p_company_id;
  if not found then
    return pg_catalog.jsonb_build_object(
      'contractVersion', 'mig-03-contract.v3',
      'companyId', p_company_id,
      'opening', null
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-03-contract.v3',
    'companyId', p_company_id,
    'opening', pg_catalog.jsonb_build_object(
      'openingId', v_opening.id,
      'executionId', v_opening.command_execution_id,
      'defaultsVersion', v_opening.defaults_version,
      'referenceDate', v_opening.reference_date,
      'cutoffSemantics', v_opening.cutoff_semantics,
      'serverTimezone', v_opening.server_timezone,
      'serverBusinessDate', v_opening.server_business_date,
      'sourceKind', v_opening.source_kind,
      'sourceDescription', v_opening.source_description,
      'auditFiles', v_opening.audit_files,
      'confirmedBy', v_opening.confirmed_by,
      'confirmedAt', v_opening.confirmed_at,
      'reviewVersion', v_opening.review_version,
      'unselectedCandidateUnitsCount', v_opening.unselected_candidate_units_count,
      'summary', v_opening.summary,
      'balances', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'balanceId', b.id, 'nature', b.nature, 'amountState', b.amount_state,
          'amountCents', b.amount_cents, 'conferenceNote', b.conference_note,
          'breakdownItemCount', b.breakdown_item_count,
          'breakdown', (
            select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'itemKey', i.item_key, 'label', i.label, 'counterpartyLabel', i.counterparty_label,
              'amountCents', i.amount_cents, 'dueDatePrecision', i.due_date_precision,
              'dueBusinessDate', i.due_business_date, 'dueCompetenceYear', i.due_competence_year,
              'dueCompetenceMonth', i.due_competence_month) order by i.item_key collate "C"), '[]'::jsonb)
            from public.opening_balance_items i where i.company_id = b.company_id and i.balance_id = b.id)
        ) order by b.nature), '[]'::jsonb)
        from public.opening_balances b where b.company_id = v_opening.company_id and b.opening_id = v_opening.id),
      'overlapDecisions', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'decisionId', d.id, 'pairKey', d.pair_key, 'legacyRecordId', d.legacy_record_id,
          'operationalSaleId', d.operational_sale_id, 'decision', d.decision, 'state', d.state,
          'basis', d.basis, 'valuesDiverge', d.values_diverge, 'fieldComparisons', d.field_comparisons,
          'note', d.note) order by d.pair_key), '[]'::jsonb)
        from public.opening_overlap_decisions d where d.company_id = v_opening.company_id and d.opening_id = v_opening.id),
      'straddlingMonths', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'monthId', m.id, 'competenceYear', m.competence_year, 'competenceMonth', m.competence_month,
          'status', m.status, 'userConfirmed', m.user_confirmed, 'reconciliationNote', m.reconciliation_note,
          'legacyRecordCount', m.legacy_record_count) order by m.competence_year, m.competence_month), '[]'::jsonb)
        from public.opening_straddling_months m where m.company_id = v_opening.company_id and m.opening_id = v_opening.id),
      'receipt', (
        select ce.response_payload from internal.command_executions ce
        where ce.company_id = v_opening.company_id and ce.id = v_opening.command_execution_id)
    )
  );
end;
$$;

revoke all on function public.get_migration_opening_state(uuid) from public, anon, authenticated;
grant execute on function public.get_migration_opening_state(uuid) to authenticated;
