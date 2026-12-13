-- MIG-02: Revisão server-side, confirmação atômica de histórico mensal e despesas
-- gerenciais legadas, trilha auditável de lotes/linhas, reconciliação e tombstone.
--
-- Migration estritamente aditiva sobre 20261211001600_neg03_exchanges_and_lineage.sql:
-- - Não altera tabelas nem fluxos operacionais (acquisitions, inventory_items,
--   inventory_item_events, sales, cash_entries, financial_obligations, reservations, exchanges).
-- - Mantém os guardas D-11/D-18 pendentes (consolidação com operacional, escopo
--   operacional de despesas, vínculo de operação em andamento/registro existente e reversão).
-- - Aplica RLS + FORCE RLS, FKs compostas com ON DELETE RESTRICT, append-only e
--   índices dedicados de busca de candidatos sem varredura da empresa inteira.

-- =============================================================================
-- 1. Tabelas aditivas de lotes de importação e histórico legado confirmado
-- =============================================================================

create table public.import_batches (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  command_execution_id uuid not null,
  idempotency_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(idempotency_key)) between 1 and 128
    and idempotency_key = pg_catalog.btrim(idempotency_key)
  ),
  contract_version text not null default 'mig-02-contract.v1' check (
    contract_version = 'mig-02-contract.v1'
  ),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  review_context_hash text not null check (review_context_hash ~ '^[0-9a-f]{64}$'),
  review_version text not null check (
    review_version = content_hash || '.' || review_context_hash
  ),
  atomicity_mode text not null default 'atomic_logical_batch' check (
    atomicity_mode = 'atomic_logical_batch'
  ),
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default pg_catalog.now(),
  audit_files jsonb not null check (pg_catalog.jsonb_typeof(audit_files) = 'array'),
  summary jsonb not null check (pg_catalog.jsonb_typeof(summary) = 'object'),
  reversal_policy_status text not null default 'pending_d11_d18_approval' check (
    reversal_policy_status = 'pending_d11_d18_approval'
  ),
  constraint import_batches_company_id_id_unique unique (company_id, id),
  constraint import_batches_company_execution_unique unique (company_id, command_execution_id),
  constraint import_batches_company_idempotency_unique unique (company_id, idempotency_key),
  constraint import_batches_command_execution_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint import_batches_confirmed_by_fk
    foreign key (company_id, confirmed_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict
);

create index idx_import_batches_company_confirmed_at
  on public.import_batches (company_id, confirmed_at desc, id desc);

create trigger trg_import_batches_append_only
  before update or delete on public.import_batches
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.import_batches enable row level security;
alter table public.import_batches force row level security;
revoke all on table public.import_batches from public, anon, authenticated;
grant select on table public.import_batches to authenticated;

create policy import_batches_select_active_member
  on public.import_batches
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = import_batches.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create table public.legacy_sales_records (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  batch_id uuid not null,
  command_execution_id uuid not null,
  canonical_origin_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(canonical_origin_key)) between 1 and 256
  ),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  sheet_index integer not null check (sheet_index >= 0),
  row_number integer not null check (row_number >= 1),
  file_name text not null check (pg_catalog.char_length(pg_catalog.btrim(file_name)) between 1 and 512),
  sheet_name text not null check (pg_catalog.char_length(pg_catalog.btrim(sheet_name)) between 1 and 256),
  mapping_version text not null check (pg_catalog.char_length(pg_catalog.btrim(mapping_version)) between 1 and 64),
  prepared_at timestamptz not null,
  imported_by uuid not null,
  imported_at timestamptz not null default pg_catalog.now(),
  product_name text not null check (pg_catalog.char_length(pg_catalog.btrim(product_name)) between 1 and 2000),
  normalized_product_name text not null check (pg_catalog.char_length(normalized_product_name) between 1 and 2000),
  original_product_name text,
  numeric_product_name_confirmed boolean not null default false,
  date_precision text not null check (date_precision in ('exact_date', 'month_only')),
  business_date date,
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  currency_code char(3) not null default 'BRL' check (currency_code = 'BRL'),
  quantity integer not null check (quantity between 1 and 1000000),
  unit_cost_cents bigint not null check (unit_cost_cents between 0 and 100000000000),
  unit_sale_price_cents bigint not null check (unit_sale_price_cents between 0 and 100000000000),
  total_cost_cents bigint not null check (total_cost_cents >= 0 and total_cost_cents = unit_cost_cents * quantity),
  total_revenue_cents bigint not null check (total_revenue_cents >= 0 and total_revenue_cents = unit_sale_price_cents * quantity),
  unit_cost_zero_confirmed boolean not null default false,
  unit_sale_price_zero_confirmed boolean not null default false,
  subtotal_divergence_confirmed boolean not null default false,
  original_snapshot jsonb not null check (pg_catalog.jsonb_typeof(original_snapshot) = 'object'),
  conflict_decision jsonb,
  notes text check (notes is null or pg_catalog.char_length(notes) <= 2000),
  constraint legacy_sales_records_company_id_id_unique unique (company_id, id),
  constraint legacy_sales_records_company_origin_unique unique (company_id, content_sha256, sheet_index, row_number),
  constraint legacy_sales_records_company_origin_key_unique unique (company_id, canonical_origin_key),
  constraint legacy_sales_records_batch_fk
    foreign key (company_id, batch_id)
    references public.import_batches (company_id, id)
    on delete restrict,
  constraint legacy_sales_records_command_execution_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint legacy_sales_records_imported_by_fk
    foreign key (company_id, imported_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint legacy_sales_records_date_coherence_check check (
    (
      date_precision = 'exact_date'
      and business_date is not null
      and extract(year from business_date)::integer = competence_year
      and extract(month from business_date)::integer = competence_month
    )
    or (
      date_precision = 'month_only'
      and business_date is null
    )
  ),
  constraint legacy_sales_records_zero_cost_confirm_check check (
    unit_cost_cents > 0 or unit_cost_zero_confirmed = true
  ),
  constraint legacy_sales_records_zero_price_confirm_check check (
    unit_sale_price_cents > 0 or unit_sale_price_zero_confirmed = true
  )
);

create index idx_legacy_sales_similarity_lookup
  on public.legacy_sales_records (company_id, normalized_product_name, competence_year, competence_month);

create index idx_legacy_sales_norm_product
  on public.legacy_sales_records (company_id, normalized_product_name);

create index idx_legacy_sales_company_period
  on public.legacy_sales_records (company_id, competence_year, competence_month);

create trigger trg_legacy_sales_records_append_only
  before update or delete on public.legacy_sales_records
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.legacy_sales_records enable row level security;
alter table public.legacy_sales_records force row level security;
revoke all on table public.legacy_sales_records from public, anon, authenticated;
grant select on table public.legacy_sales_records to authenticated;

create policy legacy_sales_records_select_active_member
  on public.legacy_sales_records
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = legacy_sales_records.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create table public.legacy_period_expenses (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  batch_id uuid not null,
  command_execution_id uuid not null,
  canonical_origin_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(canonical_origin_key)) between 1 and 256
  ),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  sheet_index integer not null check (sheet_index >= 0),
  row_number integer not null check (row_number >= 1),
  file_name text not null check (pg_catalog.char_length(pg_catalog.btrim(file_name)) between 1 and 512),
  sheet_name text not null check (pg_catalog.char_length(pg_catalog.btrim(sheet_name)) between 1 and 256),
  mapping_version text not null check (pg_catalog.char_length(pg_catalog.btrim(mapping_version)) between 1 and 64),
  prepared_at timestamptz not null,
  imported_by uuid not null,
  imported_at timestamptz not null default pg_catalog.now(),
  label text not null check (pg_catalog.char_length(pg_catalog.btrim(label)) between 1 and 2000),
  normalized_label text not null check (pg_catalog.char_length(normalized_label) between 1 and 2000),
  input_mode text not null check (
    input_mode in ('fixed_amount', 'percentage_of_base', 'percentage_with_confirmed_override')
  ),
  percent_basis_points integer check (
    percent_basis_points is null or (percent_basis_points between 0 and 10000000)
  ),
  base_kind text check (
    base_kind is null or base_kind in (
      'selected_sales_revenue',
      'sheet_calculated_revenue',
      'sheet_control_revenue',
      'manual_confirmed_base'
    )
  ),
  base_cents bigint check (base_cents is null or base_cents >= 0),
  calculated_amount_cents bigint check (calculated_amount_cents is null or calculated_amount_cents >= 0),
  resolved_amount_cents bigint not null check (resolved_amount_cents >= 0),
  rounding_adjusted boolean not null default false,
  zero_confirmed boolean not null default false,
  divergence_confirmed boolean not null default false,
  accepted_by_user boolean not null check (accepted_by_user = true),
  scope_kind text not null default 'legacy_period_history' check (
    scope_kind = 'legacy_period_history'
  ),
  cash_impact_status text not null default 'not_paid_not_cash' check (
    cash_impact_status = 'not_paid_not_cash'
  ),
  date_precision text not null check (date_precision in ('exact_date', 'month_only')),
  business_date date,
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  currency_code char(3) not null default 'BRL' check (currency_code = 'BRL'),
  original_snapshot jsonb not null check (pg_catalog.jsonb_typeof(original_snapshot) = 'object'),
  conflict_decision jsonb,
  notes text check (notes is null or pg_catalog.char_length(notes) <= 2000),
  constraint legacy_period_expenses_company_id_id_unique unique (company_id, id),
  constraint legacy_period_expenses_company_origin_unique unique (company_id, content_sha256, sheet_index, row_number),
  constraint legacy_period_expenses_company_origin_key_unique unique (company_id, canonical_origin_key),
  constraint legacy_period_expenses_batch_fk
    foreign key (company_id, batch_id)
    references public.import_batches (company_id, id)
    on delete restrict,
  constraint legacy_period_expenses_command_execution_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint legacy_period_expenses_imported_by_fk
    foreign key (company_id, imported_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict,
  constraint legacy_period_expenses_date_coherence_check check (
    (
      date_precision = 'exact_date'
      and business_date is not null
      and extract(year from business_date)::integer = competence_year
      and extract(month from business_date)::integer = competence_month
    )
    or (
      date_precision = 'month_only'
      and business_date is null
    )
  ),
  constraint legacy_period_expenses_zero_confirm_check check (
    (
      input_mode in ('fixed_amount', 'percentage_with_confirmed_override')
      and (resolved_amount_cents > 0 or zero_confirmed = true)
    )
    or (
      input_mode = 'percentage_of_base'
      and (coalesce(percent_basis_points, 0) > 0 or zero_confirmed = true)
    )
  )
);

create index idx_legacy_expenses_similarity_lookup
  on public.legacy_period_expenses (company_id, normalized_label, competence_year, competence_month);

create index idx_legacy_expenses_company_period
  on public.legacy_period_expenses (company_id, competence_year, competence_month);

create trigger trg_legacy_period_expenses_append_only
  before update or delete on public.legacy_period_expenses
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.legacy_period_expenses enable row level security;
alter table public.legacy_period_expenses force row level security;
revoke all on table public.legacy_period_expenses from public, anon, authenticated;
grant select on table public.legacy_period_expenses to authenticated;

create policy legacy_period_expenses_select_active_member
  on public.legacy_period_expenses
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = legacy_period_expenses.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create table public.import_batch_rows (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  batch_id uuid not null,
  row_order integer not null check (row_order >= 0),
  row_id text not null check (pg_catalog.char_length(pg_catalog.btrim(row_id)) between 1 and 256),
  row_kind text not null check (row_kind in ('sales', 'expense')),
  canonical_origin_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(canonical_origin_key)) between 1 and 256
  ),
  file_name text not null check (pg_catalog.char_length(pg_catalog.btrim(file_name)) between 1 and 512),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  sheet_name text not null check (pg_catalog.char_length(pg_catalog.btrim(sheet_name)) between 1 and 256),
  sheet_index integer not null check (sheet_index >= 0),
  row_number integer not null check (row_number >= 1),
  mapping_version text not null check (pg_catalog.char_length(pg_catalog.btrim(mapping_version)) between 1 and 64),
  prepared_at timestamptz not null,
  disposition text not null,
  outcome_status text not null check (
    outcome_status in (
      'confirmed_legacy_sale',
      'confirmed_legacy_expense',
      'already_processed_same_origin',
      'kept_in_review',
      'ignored',
      'not_selected'
    )
  ),
  date_precision text not null check (date_precision in ('exact_date', 'month_only', 'unknown')),
  business_date date,
  competence_year integer check (competence_year is null or competence_year between 1970 and 2100),
  competence_month integer check (competence_month is null or competence_month between 1 and 12),
  calculated_total_cost_cents bigint,
  calculated_total_revenue_cents bigint,
  resolved_expense_amount_cents bigint,
  original_snapshot jsonb not null check (pg_catalog.jsonb_typeof(original_snapshot) = 'object'),
  revised_snapshot jsonb not null check (pg_catalog.jsonb_typeof(revised_snapshot) = 'object'),
  conflict_decision jsonb,
  created_legacy_sale_id uuid,
  created_legacy_expense_id uuid,
  existing_record_id uuid,
  reason text not null,
  recorded_at timestamptz not null default pg_catalog.now(),
  constraint import_batch_rows_company_batch_row_unique unique (company_id, batch_id, row_id),
  constraint import_batch_rows_batch_fk
    foreign key (company_id, batch_id)
    references public.import_batches (company_id, id)
    on delete restrict,
  constraint import_batch_rows_created_sale_fk
    foreign key (company_id, created_legacy_sale_id)
    references public.legacy_sales_records (company_id, id)
    on delete restrict,
  constraint import_batch_rows_created_expense_fk
    foreign key (company_id, created_legacy_expense_id)
    references public.legacy_period_expenses (company_id, id)
    on delete restrict,
  constraint import_batch_rows_date_coherence_check check (
    (
      date_precision = 'exact_date'
      and business_date is not null
      and competence_year = extract(year from business_date)::integer
      and competence_month = extract(month from business_date)::integer
    )
    or (
      date_precision = 'month_only'
      and business_date is null
      and competence_year is not null
      and competence_month is not null
    )
    or (
      date_precision = 'unknown'
      and business_date is null
      and competence_year is null
      and competence_month is null
    )
  ),
  constraint import_batch_rows_exclusive_created_check check (
    not (created_legacy_sale_id is not null and created_legacy_expense_id is not null)
  )
);

create index idx_import_batch_rows_company_batch
  on public.import_batch_rows (company_id, batch_id, row_kind, row_order);

create trigger trg_import_batch_rows_append_only
  before update or delete on public.import_batch_rows
  for each row
  execute function internal.prevent_append_only_mutation();

alter table public.import_batch_rows enable row level security;
alter table public.import_batch_rows force row level security;
revoke all on table public.import_batch_rows from public, anon, authenticated;
grant select on table public.import_batch_rows to authenticated;

create policy import_batch_rows_select_active_member
  on public.import_batch_rows
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = import_batch_rows.company_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

-- =============================================================================
-- 2. Primitivas internas de normalização, canonização JSON e cálculo exato
-- =============================================================================

-- Normalização de texto com paridade exata a `normalizeTextToken` (NFD + remove
-- marcas combinantes [\u0300-\u036f] + lowercase + colapso de espaços + trim).
create or replace function internal.normalize_migration_text_token(p_value text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(
        pg_catalog.regexp_replace(
          normalize(coalesce(p_value, ''), NFD),
          E'[\u0300-\u036f]+',
          '',
          'g'
        )
      ),
      '\s+',
      ' ',
      'g'
    )
  );
$$;

revoke all on function internal.normalize_migration_text_token(text)
  from public, anon, authenticated;

-- Serialização JSON compacta com chaves ordenadas por byte UTF-8 (`COLLATE "C"`),
-- garantindo paridade bit-a-bit com `canonicalJsonStringify` no TypeScript.
create or replace function internal.canonical_json_text(p_val jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_type text;
  v_result text;
begin
  if p_val is null then
    return 'null';
  end if;

  v_type := pg_catalog.jsonb_typeof(p_val);

  if v_type = 'null' then
    return 'null';
  elsif v_type = 'boolean' or v_type = 'number' then
    return p_val::text;
  elsif v_type = 'string' then
    return pg_catalog.to_json(p_val #>> '{}')::text;
  elsif v_type = 'array' then
    select '[' || coalesce(
      pg_catalog.string_agg(internal.canonical_json_text(elem), ',' order by ord),
      ''
    ) || ']'
    into v_result
    from pg_catalog.jsonb_array_elements(p_val) with ordinality as arr(elem, ord);
    return v_result;
  elsif v_type = 'object' then
    select '{' || coalesce(
      pg_catalog.string_agg(
        pg_catalog.to_json(k)::text || ':' || internal.canonical_json_text(v),
        ','
        order by k collate "C"
      ),
      ''
    ) || '}'
    into v_result
    from pg_catalog.jsonb_each(p_val) as obj(k, v);
    return v_result;
  end if;

  return 'null';
end;
$$;

revoke all on function internal.canonical_json_text(jsonb)
  from public, anon, authenticated;

create or replace function internal.compute_migration_sha256_hex(p_text text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_text, ''), 'UTF8')),
    'hex'
  );
$$;

revoke all on function internal.compute_migration_sha256_hex(text)
  from public, anon, authenticated;

create or replace function internal.compute_migration_percent_cents(
  p_base_cents bigint,
  p_basis_points integer
)
returns table (
  amount_cents bigint,
  rounding_adjusted boolean,
  is_overflow boolean
)
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  c_max_safe constant numeric := 9007199254740991;
  v_product numeric;
  v_abs numeric;
  v_quotient numeric;
  v_remainder numeric;
  v_rounded numeric;
begin
  v_product := p_base_cents::numeric * p_basis_points::numeric;
  v_abs := pg_catalog.abs(v_product);
  v_quotient := pg_catalog.trunc(v_abs / 10000);
  v_remainder := pg_catalog.mod(v_abs, 10000);
  v_rounded := case when v_remainder >= 5000 then v_quotient + 1 else v_quotient end;

  if v_rounded > c_max_safe then
    return query select null::bigint, (v_remainder <> 0), true;
    return;
  end if;

  if v_product < 0 and v_rounded > 0 then
    return query select (-v_rounded)::bigint, (v_remainder <> 0), false;
    return;
  end if;

  return query select v_rounded::bigint, (v_remainder <> 0), false;
end;
$$;

revoke all on function internal.compute_migration_percent_cents(bigint, integer)
  from public, anon, authenticated;

create or replace function internal.format_migration_brl(p_cents bigint)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_abs bigint;
  v_whole bigint;
  v_frac integer;
  v_whole_text text;
  v_grouped text := '';
  v_len integer;
  v_i integer;
begin
  if p_cents is null then
    return 'Ausente';
  end if;
  v_abs := pg_catalog.abs(p_cents);
  v_whole := v_abs / 100;
  v_frac := (v_abs % 100)::integer;
  v_whole_text := v_whole::text;
  v_len := pg_catalog.char_length(v_whole_text);
  for v_i in 1..v_len loop
    if v_i > 1 and ((v_len - v_i + 1) % 3 = 0) then
      v_grouped := v_grouped || '.';
    end if;
    v_grouped := v_grouped || pg_catalog.substr(v_whole_text, v_i, 1);
  end loop;
  return (case when p_cents < 0 then '-R$ ' else 'R$ ' end)
    || v_grouped || ',' || pg_catalog.lpad(v_frac::text, 2, '0');
end;
$$;

revoke all on function internal.format_migration_brl(bigint)
  from public, anon, authenticated;

create or replace function internal.format_migration_percent(p_bps integer)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_abs integer;
begin
  if p_bps is null then
    return 'Não informado';
  end if;
  v_abs := pg_catalog.abs(p_bps);
  return (case when p_bps < 0 then '-' else '' end)
    || (v_abs / 100)::text || ',' || pg_catalog.lpad((v_abs % 100)::text, 2, '0') || '%';
end;
$$;

revoke all on function internal.format_migration_percent(integer)
  from public, anon, authenticated;

create or replace function internal.format_migration_competence(p_comp jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_prec text;
  v_year integer;
  v_month integer;
  v_months text[] := array[
    'Janeiro','Fevereiro','Março','Abril','Maio','Junho',
    'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'
  ];
begin
  if p_comp is null or pg_catalog.jsonb_typeof(p_comp) <> 'object' then
    return 'Não identificada';
  end if;
  v_prec := coalesce(p_comp ->> 'precision', 'unknown');
  if v_prec = 'unknown' then
    return 'Não identificada';
  end if;
  if v_prec = 'exact_date' and (p_comp ->> 'businessDate') is not null then
    return (p_comp ->> 'businessDate');
  end if;
  if (p_comp ->> 'competenceYear') ~ '^[0-9]+$' and (p_comp ->> 'competenceMonth') ~ '^[0-9]+$' then
    v_year := (p_comp ->> 'competenceYear')::integer;
    v_month := (p_comp ->> 'competenceMonth')::integer;
    if v_month between 1 and 12 then
      return v_months[v_month] || '/' || v_year::text;
    end if;
  end if;
  return 'Não identificada';
end;
$$;

revoke all on function internal.format_migration_competence(jsonb)
  from public, anon, authenticated;

-- Valida e converte campo inteiro não negativo em JSONB (rejeita floats, strings e booleanos).
create or replace function internal.parse_migration_opt_non_neg_bigint(
  p_val jsonb,
  p_max bigint
)
returns table (
  is_ok boolean,
  is_out_of_range boolean,
  parsed_value bigint
)
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_txt text;
  v_num numeric;
begin
  if p_val is null or pg_catalog.jsonb_typeof(p_val) = 'null' then
    return query select true, false, null::bigint;
    return;
  end if;
  if pg_catalog.jsonb_typeof(p_val) <> 'number' then
    return query select false, false, null::bigint;
    return;
  end if;
  v_txt := p_val::text;
  if v_txt !~ '^-?[0-9]+$' then
    return query select false, false, null::bigint;
    return;
  end if;
  v_num := v_txt::numeric;
  if v_num < 0 then
    return query select false, false, null::bigint;
    return;
  end if;
  if v_num > p_max::numeric then
    return query select false, true, null::bigint;
    return;
  end if;
  return query select true, false, v_num::bigint;
end;
$$;

revoke all on function internal.parse_migration_opt_non_neg_bigint(jsonb, bigint)
  from public, anon, authenticated;

-- Constrói o objeto JSONB canônico do conteúdo do lote com paridade exata a
-- `buildCanonicalContentObject` no TypeScript (incluindo ordenação `COLLATE "C"`).
create or replace function internal.canonicalize_migration_content_jsonb(
  p_company_id uuid,
  p_audit_files jsonb,
  p_sales_rows jsonb,
  p_expense_rows jsonb,
  p_unselected_count integer default 0
)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_audit_files jsonb;
  v_sales_rows jsonb;
  v_expense_rows jsonb;
begin
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'fileName', f -> 'fileName',
        'contentSha256', pg_catalog.to_jsonb(pg_catalog.lower(pg_catalog.btrim(coalesce(f ->> 'contentSha256', '')))),
        'sheetName', f -> 'sheetName',
        'sheetIndex', f -> 'sheetIndex',
        'mappingVersion', f -> 'mappingVersion',
        'preparedAt', f -> 'preparedAt'
      )
      order by (
        pg_catalog.lower(pg_catalog.btrim(coalesce(f ->> 'contentSha256', ''))) || '::' ||
        coalesce(f ->> 'sheetIndex', '') || '::' ||
        coalesce(f ->> 'fileName', '') || '::' ||
        coalesce(f ->> 'sheetName', '') || '::' ||
        coalesce(f ->> 'mappingVersion', '') || '::' ||
        coalesce(f ->> 'preparedAt', '')
      ) collate "C"
    ),
    '[]'::jsonb
  )
  into v_audit_files
  from pg_catalog.jsonb_array_elements(coalesce(p_audit_files, '[]'::jsonb)) as f;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'rowId', r -> 'rowId',
        'selected', r -> 'selected',
        'disposition', r -> 'disposition',
        'provenance', pg_catalog.jsonb_build_object(
          'fileName', r #> '{provenance,fileName}',
          'contentSha256', pg_catalog.to_jsonb(pg_catalog.lower(pg_catalog.btrim(coalesce(r #>> '{provenance,contentSha256}', '')))),
          'sheetName', r #> '{provenance,sheetName}',
          'sheetIndex', r #> '{provenance,sheetIndex}',
          'rowNumber', r #> '{provenance,rowNumber}',
          'mappingVersion', r #> '{provenance,mappingVersion}',
          'preparedAt', r #> '{provenance,preparedAt}'
        ),
        'original', pg_catalog.jsonb_build_object(
          'rawProductName', coalesce(r #> '{original,rawProductName}', 'null'::jsonb),
          'normalizedProductName', coalesce(r #> '{original,normalizedProductName}', 'null'::jsonb),
          'isNumericProductName', coalesce(r #> '{original,isNumericProductName}', 'false'::jsonb),
          'rawQuantity', coalesce(r #> '{original,rawQuantity}', 'null'::jsonb),
          'quantity', coalesce(r #> '{original,quantity}', 'null'::jsonb),
          'rawUnitCost', coalesce(r #> '{original,rawUnitCost}', 'null'::jsonb),
          'unitCostCents', coalesce(r #> '{original,unitCostCents}', 'null'::jsonb),
          'isExplicitZeroCost', coalesce(r #> '{original,isExplicitZeroCost}', 'false'::jsonb),
          'rawUnitSalePrice', coalesce(r #> '{original,rawUnitSalePrice}', 'null'::jsonb),
          'unitSalePriceCents', coalesce(r #> '{original,unitSalePriceCents}', 'null'::jsonb),
          'isExplicitZeroSalePrice', coalesce(r #> '{original,isExplicitZeroSalePrice}', 'false'::jsonb),
          'informedTotalCostCents', coalesce(r #> '{original,informedTotalCostCents}', 'null'::jsonb),
          'informedTotalCostSource', coalesce(r #> '{original,informedTotalCostSource}', '"absent"'::jsonb),
          'informedTotalRevenueCents', coalesce(r #> '{original,informedTotalRevenueCents}', 'null'::jsonb),
          'informedTotalRevenueSource', coalesce(r #> '{original,informedTotalRevenueSource}', '"absent"'::jsonb),
          'suggestedCompetence', pg_catalog.jsonb_build_object(
            'precision', coalesce(r #> '{original,suggestedCompetence,precision}', '"unknown"'::jsonb),
            'businessDate', coalesce(r #> '{original,suggestedCompetence,businessDate}', 'null'::jsonb),
            'competenceYear', coalesce(r #> '{original,suggestedCompetence,competenceYear}', 'null'::jsonb),
            'competenceMonth', coalesce(r #> '{original,suggestedCompetence,competenceMonth}', 'null'::jsonb)
          ),
          'originalIssues', case
            when pg_catalog.jsonb_typeof(r #> '{original,originalIssues}') = 'array' then coalesce(
              (
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'code', iss -> 'code',
                    'severity', iss -> 'severity',
                    'message', iss -> 'message'
                  )
                  order by (
                    coalesce(iss ->> 'code', '') || '::' ||
                    coalesce(iss ->> 'severity', '') || '::' ||
                    coalesce(iss ->> 'message', '')
                  ) collate "C"
                )
                from pg_catalog.jsonb_array_elements(r #> '{original,originalIssues}') as iss
              ),
              '[]'::jsonb
            )
            else '[]'::jsonb
          end
        ),
        'revised', pg_catalog.jsonb_build_object(
          'productName', coalesce(r #> '{revised,productName}', 'null'::jsonb),
          'numericProductNameConfirmed', coalesce(r #> '{revised,numericProductNameConfirmed}', 'false'::jsonb),
          'quantity', coalesce(r #> '{revised,quantity}', 'null'::jsonb),
          'unitCostCents', coalesce(r #> '{revised,unitCostCents}', 'null'::jsonb),
          'unitSalePriceCents', coalesce(r #> '{revised,unitSalePriceCents}', 'null'::jsonb),
          'zeroConfirmations', pg_catalog.jsonb_build_object(
            'unitCostZeroConfirmed', coalesce(r #> '{revised,zeroConfirmations,unitCostZeroConfirmed}', 'false'::jsonb),
            'unitSalePriceZeroConfirmed', coalesce(r #> '{revised,zeroConfirmations,unitSalePriceZeroConfirmed}', 'false'::jsonb)
          ),
          'subtotalDivergenceConfirmed', coalesce(r #> '{revised,subtotalDivergenceConfirmed}', 'false'::jsonb),
          'competence', pg_catalog.jsonb_build_object(
            'precision', coalesce(r #> '{revised,competence,precision}', '"unknown"'::jsonb),
            'businessDate', coalesce(r #> '{revised,competence,businessDate}', 'null'::jsonb),
            'competenceYear', coalesce(r #> '{revised,competence,competenceYear}', 'null'::jsonb),
            'competenceMonth', coalesce(r #> '{revised,competence,competenceMonth}', 'null'::jsonb)
          ),
          'notes', coalesce(r #> '{revised,notes}', 'null'::jsonb)
        ),
        'conflictResolution', case
          when (r -> 'conflictResolution') is null or pg_catalog.jsonb_typeof(r -> 'conflictResolution') = 'null' then 'null'::jsonb
          else pg_catalog.jsonb_build_object(
            'action', r #> '{conflictResolution,action}',
            'targetExistingRecordId', coalesce(r #> '{conflictResolution,targetExistingRecordId}', 'null'::jsonb),
            'acknowledgedCandidateIds', case
              when (r #> '{conflictResolution,acknowledgedCandidateIds}') is null
                or pg_catalog.jsonb_typeof(r #> '{conflictResolution,acknowledgedCandidateIds}') <> 'array'
              then 'null'::jsonb
              else coalesce(
                (
                  select pg_catalog.jsonb_agg(
                    pg_catalog.to_jsonb(pg_catalog.btrim(cid))
                    order by pg_catalog.btrim(cid) collate "C"
                  )
                  from pg_catalog.jsonb_array_elements_text(r #> '{conflictResolution,acknowledgedCandidateIds}') as cid
                ),
                '[]'::jsonb
              )
            end,
            'note', coalesce(r #> '{conflictResolution,note}', 'null'::jsonb)
          )
        end,
        'ongoingAcquisitionRef', case
          when (r -> 'ongoingAcquisitionRef') is null or pg_catalog.jsonb_typeof(r -> 'ongoingAcquisitionRef') = 'null' then 'null'::jsonb
          else pg_catalog.jsonb_build_object(
            'acquisitionId', r #> '{ongoingAcquisitionRef,acquisitionId}',
            'expectedVersion', coalesce(r #> '{ongoingAcquisitionRef,expectedVersion}', 'null'::jsonb),
            'note', coalesce(r #> '{ongoingAcquisitionRef,note}', 'null'::jsonb)
          )
        end
      )
      order by coalesce(r ->> 'rowId', '') collate "C"
    ),
    '[]'::jsonb
  )
  into v_sales_rows
  from pg_catalog.jsonb_array_elements(coalesce(p_sales_rows, '[]'::jsonb)) as r;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'rowId', r -> 'rowId',
        'selected', r -> 'selected',
        'disposition', r -> 'disposition',
        'provenance', pg_catalog.jsonb_build_object(
          'fileName', r #> '{provenance,fileName}',
          'contentSha256', pg_catalog.to_jsonb(pg_catalog.lower(pg_catalog.btrim(coalesce(r #>> '{provenance,contentSha256}', '')))),
          'sheetName', r #> '{provenance,sheetName}',
          'sheetIndex', r #> '{provenance,sheetIndex}',
          'rowNumber', r #> '{provenance,rowNumber}',
          'mappingVersion', r #> '{provenance,mappingVersion}',
          'preparedAt', r #> '{provenance,preparedAt}'
        ),
        'original', pg_catalog.jsonb_build_object(
          'label', coalesce(r #> '{original,label}', '""'::jsonb),
          'sourceRowKind', coalesce(r #> '{original,sourceRowKind}', '"expense_conference"'::jsonb),
          'percentBasisPoints', coalesce(r #> '{original,percentBasisPoints}', 'null'::jsonb),
          'rawPercentText', coalesce(r #> '{original,rawPercentText}', 'null'::jsonb),
          'baseCents', coalesce(r #> '{original,baseCents}', 'null'::jsonb),
          'calculatedAmountCents', coalesce(r #> '{original,calculatedAmountCents}', 'null'::jsonb),
          'informedAmountCents', coalesce(r #> '{original,informedAmountCents}', 'null'::jsonb),
          'informedAmountSource', coalesce(r #> '{original,informedAmountSource}', '"absent"'::jsonb),
          'divergenceCents', coalesce(r #> '{original,divergenceCents}', 'null'::jsonb),
          'hasFormula', coalesce(r #> '{original,hasFormula}', 'false'::jsonb),
          'originalIssues', case
            when pg_catalog.jsonb_typeof(r #> '{original,originalIssues}') = 'array' then coalesce(
              (
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'code', iss -> 'code',
                    'severity', iss -> 'severity',
                    'message', iss -> 'message'
                  )
                  order by (
                    coalesce(iss ->> 'code', '') || '::' ||
                    coalesce(iss ->> 'severity', '') || '::' ||
                    coalesce(iss ->> 'message', '')
                  ) collate "C"
                )
                from pg_catalog.jsonb_array_elements(r #> '{original,originalIssues}') as iss
              ),
              '[]'::jsonb
            )
            else '[]'::jsonb
          end
        ),
        'revised', pg_catalog.jsonb_build_object(
          'label', coalesce(r #> '{revised,label}', '""'::jsonb),
          'inputMode', coalesce(r #> '{revised,inputMode}', '"fixed_amount"'::jsonb),
          'percentBasisPoints', coalesce(r #> '{revised,percentBasisPoints}', 'null'::jsonb),
          'baseKind', coalesce(r #> '{revised,baseKind}', 'null'::jsonb),
          'baseCents', coalesce(r #> '{revised,baseCents}', 'null'::jsonb),
          'fixedAmountCents', coalesce(r #> '{revised,fixedAmountCents}', 'null'::jsonb),
          'zeroConfirmations', pg_catalog.jsonb_build_object(
            'fixedAmountZeroConfirmed', coalesce(r #> '{revised,zeroConfirmations,fixedAmountZeroConfirmed}', 'false'::jsonb),
            'percentZeroConfirmed', coalesce(r #> '{revised,zeroConfirmations,percentZeroConfirmed}', 'false'::jsonb)
          ),
          'divergenceConfirmed', coalesce(r #> '{revised,divergenceConfirmed}', 'false'::jsonb),
          'acceptedByUser', coalesce(r #> '{revised,acceptedByUser}', 'false'::jsonb),
          'competence', pg_catalog.jsonb_build_object(
            'precision', coalesce(r #> '{revised,competence,precision}', '"unknown"'::jsonb),
            'businessDate', coalesce(r #> '{revised,competence,businessDate}', 'null'::jsonb),
            'competenceYear', coalesce(r #> '{revised,competence,competenceYear}', 'null'::jsonb),
            'competenceMonth', coalesce(r #> '{revised,competence,competenceMonth}', 'null'::jsonb)
          ),
          'scopeRequest', coalesce(r #> '{revised,scopeRequest}', '"legacy_period_history"'::jsonb),
          'notes', coalesce(r #> '{revised,notes}', 'null'::jsonb)
        ),
        'conflictResolution', case
          when (r -> 'conflictResolution') is null or pg_catalog.jsonb_typeof(r -> 'conflictResolution') = 'null' then 'null'::jsonb
          else pg_catalog.jsonb_build_object(
            'action', r #> '{conflictResolution,action}',
            'targetExistingRecordId', coalesce(r #> '{conflictResolution,targetExistingRecordId}', 'null'::jsonb),
            'acknowledgedCandidateIds', case
              when (r #> '{conflictResolution,acknowledgedCandidateIds}') is null
                or pg_catalog.jsonb_typeof(r #> '{conflictResolution,acknowledgedCandidateIds}') <> 'array'
              then 'null'::jsonb
              else coalesce(
                (
                  select pg_catalog.jsonb_agg(
                    pg_catalog.to_jsonb(pg_catalog.btrim(cid))
                    order by pg_catalog.btrim(cid) collate "C"
                  )
                  from pg_catalog.jsonb_array_elements_text(r #> '{conflictResolution,acknowledgedCandidateIds}') as cid
                ),
                '[]'::jsonb
              )
            end,
            'note', coalesce(r #> '{conflictResolution,note}', 'null'::jsonb)
          )
        end
      )
      order by coalesce(r ->> 'rowId', '') collate "C"
    ),
    '[]'::jsonb
  )
  into v_expense_rows
  from pg_catalog.jsonb_array_elements(coalesce(p_expense_rows, '[]'::jsonb)) as r;

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-02-contract.v1',
    'companyId', p_company_id::text,
    'unselectedCandidateRowsCount', coalesce(p_unselected_count, 0),
    'auditFiles', v_audit_files,
    'salesRows', v_sales_rows,
    'expenseRows', v_expense_rows
  );
end;
$$;

revoke all on function internal.canonicalize_migration_content_jsonb(uuid, jsonb, jsonb, jsonb, integer)
  from public, anon, authenticated;

-- =============================================================================
-- 3. Motor autoritativo interno de revisão (pré-voo) — fonte única para
--    `review_migration_batch` e `confirm_migration_batch`
-- =============================================================================

create or replace function internal.evaluate_migration_batch_review(
  p_company_id uuid,
  p_audit_files jsonb,
  p_sales_rows jsonb,
  p_expense_rows jsonb,
  p_unselected_count integer default 0
)
returns jsonb
language plpgsql
set search_path = pg_catalog
as $$
declare
  c_max_sales_rows constant integer := 2000;
  c_max_expense_rows constant integer := 500;
  c_max_audit_files constant integer := 24;
  c_max_row_id_len constant integer := 256;
  c_max_file_name_len constant integer := 512;
  c_max_sheet_name_len constant integer := 256;
  c_max_mapping_ver_len constant integer := 64;
  c_max_text_len constant integer := 2000;
  c_max_ack_candidates constant integer := 100;
  c_max_quantity constant bigint := 1000000;
  c_max_unit_cents constant bigint := 100000000000;
  c_max_safe_cents constant bigint := 9007199254740991;
  c_max_percent_bps constant integer := 10000000;

  v_timezone text;
  v_today date;
  v_today_iso text;
  v_sales_count integer;
  v_expense_count integer;
  v_audit_count integer;
  v_batch_errors jsonb := '[]'::jsonb;
  v_all_field_errors jsonb := '[]'::jsonb;
  v_evaluated_sales jsonb := '[]'::jsonb;
  v_evaluated_expenses jsonb := '[]'::jsonb;
  v_sales_contexts jsonb := '[]'::jsonb;
  v_expense_contexts jsonb := '[]'::jsonb;
  v_first_origin_row_id text;
  v_has_dup_id_or_origin boolean;
  v_expected_ver_txt text;
  v_raw_comp_year jsonb;
  v_raw_comp_month jsonb;
  v_comp_year_valid boolean;
  v_comp_month_valid boolean;

  -- Contadores globais do lote
  v_sales_ready integer := 0;
  v_sales_in_review integer := 0;
  v_sales_ignored integer := 0;
  v_sales_already_existing integer := 0;
  v_sales_blocked integer := 0;
  v_expenses_ready integer := 0;
  v_expenses_in_review integer := 0;
  v_expenses_ignored integer := 0;
  v_expenses_already_existing integer := 0;
  v_expenses_blocked integer := 0;
  v_conflicts_total integer := 0;
  v_conflicts_unresolved integer := 0;
  v_conflicts_resolved_distinct integer := 0;
  v_confirmed_zero_fields integer := 0;
  v_total_sales_cost numeric(38, 0) := 0;
  v_total_sales_revenue numeric(38, 0) := 0;
  v_total_sales_qty bigint := 0;
  v_total_expenses numeric(38, 0) := 0;
  v_unselected_in_payload integer := 0;
  v_total_selected integer := 0;

  -- Variáveis de loop
  v_idx integer;
  v_row jsonb;
  v_row_id text;
  v_selected boolean;
  v_disposition text;
  v_prov jsonb;
  v_orig jsonb;
  v_rev jsonb;
  v_conflict_res jsonb;
  v_ongoing_ref jsonb;
  v_sha text;
  v_sheet_idx integer;
  v_row_num integer;
  v_origin_key text;
  v_errors jsonb;
  v_conflict jsonb;
  v_review_state text;
  v_effective_disposition text;
  v_was_revised boolean;

  -- Venda
  v_product_name text;
  v_norm_product text;
  v_qty_chk record;
  v_cost_chk record;
  v_price_chk record;
  v_calc_cost bigint;
  v_calc_rev bigint;
  v_inf_cost bigint;
  v_inf_rev bigint;
  v_cost_div bigint;
  v_rev_div bigint;
  v_has_zero_cost boolean;
  v_has_zero_price boolean;

  -- Despesa
  v_exp_label text;
  v_norm_label text;
  v_source_row_kind text;
  v_input_mode text;
  v_scope_req text;
  v_bps_chk record;
  v_base_chk record;
  v_fixed_chk record;
  v_pct_calc record;
  v_calc_exp bigint;
  v_resolved_exp bigint;
  v_exp_div bigint;
  v_rounding_adj boolean;
  v_comp_target bigint;

  -- Competência
  v_comp jsonb;
  v_comp_prec text;
  v_comp_date_txt text;
  v_comp_date date;
  v_comp_year integer;
  v_comp_month integer;
  v_comp_key text;
  v_require_period boolean;

  -- Conflitos / candidatos
  v_exact_sale record;
  v_exact_exp record;
  v_sim_records jsonb;
  v_intra_rows jsonb;
  v_cand_ids text[];
  v_ack_ids text[];
  v_ack_ok boolean;
  v_action text;
  v_rev_differs boolean;
  v_source_scope text;
  v_primary_target jsonb;
  v_comparisons jsonb;
  v_conflict_msg text;
  v_has_blocking_field_err boolean := false;

  -- Hashes
  v_canonical_content jsonb;
  v_content_hash text;
  v_context_json jsonb;
  v_context_hash text;
  v_review_version text;
  v_can_confirm boolean;
  v_by_competence jsonb;
  v_effect_summary jsonb;
begin
  if p_company_id is null then
    raise exception 'company_id is required' using errcode = '22023';
  end if;

  if p_audit_files is null or pg_catalog.jsonb_typeof(p_audit_files) <> 'array'
    or p_sales_rows is null or pg_catalog.jsonb_typeof(p_sales_rows) <> 'array'
    or p_expense_rows is null or pg_catalog.jsonb_typeof(p_expense_rows) <> 'array'
  then
    raise exception 'audit_files, sales_rows and expense_rows must be JSON arrays'
      using errcode = '22023';
  end if;

  select coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo')
  into v_timezone
  from public.companies c
  where c.id = p_company_id;

  if not found then
    raise exception 'company not found' using errcode = 'P0404';
  end if;

  v_today := (pg_catalog.now() at time zone v_timezone)::date;
  v_today_iso := pg_catalog.to_char(v_today, 'YYYY-MM-DD');

  v_sales_count := pg_catalog.jsonb_array_length(p_sales_rows);
  v_expense_count := pg_catalog.jsonb_array_length(p_expense_rows);
  v_audit_count := pg_catalog.jsonb_array_length(p_audit_files);

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_audit_files) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_sales_rows) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_expense_rows) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) then
    raise exception 'audit_files, sales_rows and expense_rows elements must be JSON objects'
      using errcode = '22023';
  end if;

  if v_sales_count > c_max_sales_rows then
    v_batch_errors := v_batch_errors || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'rowId', null,
        'rowKind', 'batch',
        'field', 'batch',
        'code', 'batch_limit_exceeded',
        'severity', 'error',
        'message', 'Lote excede o limite de ' || c_max_sales_rows || ' linhas de venda por revisão/confirmação.'
      )
    );
  end if;
  if v_expense_count > c_max_expense_rows then
    v_batch_errors := v_batch_errors || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'rowId', null,
        'rowKind', 'batch',
        'field', 'batch',
        'code', 'batch_limit_exceeded',
        'severity', 'error',
        'message', 'Lote excede o limite de ' || c_max_expense_rows || ' despesas por revisão/confirmação.'
      )
    );
  end if;
  if v_audit_count > c_max_audit_files then
    v_batch_errors := v_batch_errors || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'rowId', null,
        'rowKind', 'batch',
        'field', 'batch',
        'code', 'batch_limit_exceeded',
        'severity', 'error',
        'message', 'Lote excede o limite de ' || c_max_audit_files || ' arquivos de auditoria por confirmação.'
      )
    );
  end if;

  -- Tabelas temporárias indexadas (ON COMMIT DROP) para lookup O(log N) sem O(N²)
  -- nem varredura da empresa inteira.
  create temp table if not exists _mig02_competing_sales (
    row_id text not null,
    content_sha256 text not null,
    origin_key text not null,
    norm_product text not null,
    comp_prec text not null,
    comp_year integer,
    comp_month integer,
    qty bigint,
    unit_cost_cents bigint,
    unit_sale_price_cents bigint,
    product_display text not null,
    competence jsonb not null,
    provenance jsonb not null
  ) on commit drop;
  truncate _mig02_competing_sales;

  create temp table if not exists _mig02_competing_expenses (
    row_id text not null,
    content_sha256 text not null,
    origin_key text not null,
    norm_label text not null,
    comp_prec text not null,
    comp_year integer,
    comp_month integer,
    resolved_cents bigint,
    percent_bps integer,
    label_display text not null,
    competence jsonb not null,
    provenance jsonb not null
  ) on commit drop;
  truncate _mig02_competing_expenses;

  create temp table if not exists _mig02_competence_buckets (
    competence_key text primary key,
    precision text not null,
    competence_year integer,
    competence_month integer,
    day_recorded boolean not null default false,
    sales_confirmed integer not null default 0,
    sales_kept_in_review integer not null default 0,
    sales_ignored integer not null default 0,
    sales_already_existing integer not null default 0,
    sales_excluded integer not null default 0,
    sales_missing_cost integer not null default 0,
    sales_missing_qty integer not null default 0,
    sales_zero_cost integer not null default 0,
    sales_zero_price integer not null default 0,
    sales_total_cost numeric(38, 0) not null default 0,
    sales_total_rev numeric(38, 0) not null default 0,
    sales_total_qty bigint not null default 0,
    exp_confirmed integer not null default 0,
    exp_kept_in_review integer not null default 0,
    exp_ignored integer not null default 0,
    exp_already_existing integer not null default 0,
    exp_total numeric(38, 0) not null default 0
  ) on commit drop;
  truncate _mig02_competence_buckets;

  create temp table if not exists _mig02_seen_row_ids (
    row_id_trimmed text primary key
  ) on commit drop;
  truncate _mig02_seen_row_ids;

  create temp table if not exists _mig02_seen_origins (
    origin_key text primary key,
    first_row_id text not null
  ) on commit drop;
  truncate _mig02_seen_origins;

  create temp table if not exists _mig02_eval_sales (
    row_order integer primary key,
    row_id text not null,
    eval_json jsonb not null,
    ctx_json jsonb not null
  ) on commit drop;
  truncate _mig02_eval_sales;

  create temp table if not exists _mig02_eval_expenses (
    row_order integer primary key,
    row_id text not null,
    eval_json jsonb not null,
    ctx_json jsonb not null
  ) on commit drop;
  truncate _mig02_eval_expenses;

  create temp table if not exists _mig02_field_errors (
    err_seq integer generated always as identity primary key,
    err_json jsonb not null
  ) on commit drop;
  truncate _mig02_field_errors;

  -- Pré-popula candidatos concorrentes intra-lote (vendas) em O(N)
  if v_sales_count <= c_max_sales_rows then
    for v_idx in 0..(v_sales_count - 1) loop
      v_row := p_sales_rows -> v_idx;
      v_selected := coalesce((v_row ->> 'selected')::boolean, false);
      v_disposition := coalesce(v_row ->> 'disposition', '');
      v_action := coalesce(v_row #>> '{conflictResolution,action}', '');
      if v_selected and v_disposition = 'confirm_legacy_sale'
        and v_action not in ('discard_as_same_record', 'keep_in_review_decide_later')
      then
        v_norm_product := internal.normalize_migration_text_token(coalesce(v_row #>> '{revised,productName}', ''));
        v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_row #>> '{provenance,contentSha256}', '')));
        if pg_catalog.char_length(v_norm_product) > 0 and v_sha ~ '^[0-9a-f]{64}$' then
          v_sheet_idx := case when (v_row #>> '{provenance,sheetIndex}') ~ '^[0-9]+$' then (v_row #>> '{provenance,sheetIndex}')::integer else -1 end;
          v_row_num := case when (v_row #>> '{provenance,rowNumber}') ~ '^[0-9]+$' then (v_row #>> '{provenance,rowNumber}')::integer else 0 end;
          v_origin_key := case when v_sheet_idx >= 0 and v_row_num >= 1
            then p_company_id::text || '::' || v_sha || '::s' || v_sheet_idx::text || '::r' || v_row_num::text
            else '' end;
          select * into v_qty_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,quantity}', c_max_quantity);
          select * into v_cost_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,unitCostCents}', c_max_unit_cents);
          select * into v_price_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,unitSalePriceCents}', c_max_unit_cents);

          insert into _mig02_competing_sales (
            row_id, content_sha256, origin_key, norm_product, comp_prec, comp_year, comp_month,
            qty, unit_cost_cents, unit_sale_price_cents, product_display, competence, provenance
          ) values (
            coalesce(v_row ->> 'rowId', ''),
            v_sha,
            v_origin_key,
            v_norm_product,
            coalesce(v_row #>> '{revised,competence,precision}', 'unknown'),
            case when (v_row #>> '{revised,competence,competenceYear}') ~ '^[0-9]+$' then (v_row #>> '{revised,competence,competenceYear}')::integer else null end,
            case when (v_row #>> '{revised,competence,competenceMonth}') ~ '^[0-9]+$' then (v_row #>> '{revised,competence,competenceMonth}')::integer else null end,
            case when v_qty_chk.is_ok then v_qty_chk.parsed_value else null end,
            case when v_cost_chk.is_ok then v_cost_chk.parsed_value else null end,
            case when v_price_chk.is_ok then v_price_chk.parsed_value else null end,
            coalesce(nullif(pg_catalog.btrim(coalesce(v_row #>> '{revised,productName}', '')), ''), 'Ausente'),
            coalesce(v_row #> '{revised,competence}', '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb),
            coalesce(v_row -> 'provenance', '{}'::jsonb)
          );
        end if;
      end if;
    end loop;
  end if;

  -- Pré-popula candidatos concorrentes intra-lote (despesas) em O(N)
  if v_expense_count <= c_max_expense_rows then
    for v_idx in 0..(v_expense_count - 1) loop
      v_row := p_expense_rows -> v_idx;
      v_selected := coalesce((v_row ->> 'selected')::boolean, false);
      v_disposition := coalesce(v_row ->> 'disposition', '');
      v_action := coalesce(v_row #>> '{conflictResolution,action}', '');
      if v_selected and v_disposition = 'confirm_legacy_expense'
        and v_action not in ('discard_as_same_record', 'keep_in_review_decide_later')
      then
        v_norm_label := internal.normalize_migration_text_token(coalesce(v_row #>> '{revised,label}', ''));
        v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_row #>> '{provenance,contentSha256}', '')));
        if pg_catalog.char_length(v_norm_label) > 0 and v_sha ~ '^[0-9a-f]{64}$' then
          v_sheet_idx := case when (v_row #>> '{provenance,sheetIndex}') ~ '^[0-9]+$' then (v_row #>> '{provenance,sheetIndex}')::integer else -1 end;
          v_row_num := case when (v_row #>> '{provenance,rowNumber}') ~ '^[0-9]+$' then (v_row #>> '{provenance,rowNumber}')::integer else 0 end;
          v_origin_key := case when v_sheet_idx >= 0 and v_row_num >= 1
            then p_company_id::text || '::' || v_sha || '::s' || v_sheet_idx::text || '::r' || v_row_num::text
            else '' end;
          v_input_mode := coalesce(v_row #>> '{revised,inputMode}', 'fixed_amount');
          select * into v_bps_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,percentBasisPoints}', c_max_percent_bps);
          select * into v_base_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,baseCents}', c_max_safe_cents);
          select * into v_fixed_chk from internal.parse_migration_opt_non_neg_bigint(v_row #> '{revised,fixedAmountCents}', c_max_unit_cents);

          v_resolved_exp := null;
          if v_input_mode = 'percentage_of_base' then
            if v_bps_chk.is_ok and v_bps_chk.parsed_value is not null and v_base_chk.is_ok and v_base_chk.parsed_value is not null then
              select * into v_pct_calc from internal.compute_migration_percent_cents(v_base_chk.parsed_value, v_bps_chk.parsed_value::integer);
              if not v_pct_calc.is_overflow then
                v_resolved_exp := v_pct_calc.amount_cents;
              end if;
            end if;
          else
            if v_fixed_chk.is_ok then
              v_resolved_exp := v_fixed_chk.parsed_value;
            end if;
          end if;

          insert into _mig02_competing_expenses (
            row_id, content_sha256, origin_key, norm_label, comp_prec, comp_year, comp_month,
            resolved_cents, percent_bps, label_display, competence, provenance
          ) values (
            coalesce(v_row ->> 'rowId', ''),
            v_sha,
            v_origin_key,
            v_norm_label,
            coalesce(v_row #>> '{revised,competence,precision}', 'unknown'),
            case when (v_row #>> '{revised,competence,competenceYear}') ~ '^[0-9]+$' then (v_row #>> '{revised,competence,competenceYear}')::integer else null end,
            case when (v_row #>> '{revised,competence,competenceMonth}') ~ '^[0-9]+$' then (v_row #>> '{revised,competence,competenceMonth}')::integer else null end,
            v_resolved_exp,
            case when v_bps_chk.is_ok and v_bps_chk.parsed_value is not null then v_bps_chk.parsed_value::integer else null end,
            coalesce(nullif(pg_catalog.btrim(coalesce(v_row #>> '{revised,label}', '')), ''), 'Ausente'),
            coalesce(v_row #> '{revised,competence}', '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb),
            coalesce(v_row -> 'provenance', '{}'::jsonb)
          );
        end if;
      end if;
    end loop;
  end if;

  create index if not exists idx_tmp_mig02_comp_sales on _mig02_competing_sales (norm_product, comp_year, comp_month);
  create index if not exists idx_tmp_mig02_comp_exp on _mig02_competing_expenses (norm_label, comp_year, comp_month);

  -- ===========================================================================
  -- Avaliação das linhas de venda
  -- ===========================================================================
  if v_sales_count <= c_max_sales_rows then
    for v_idx in 0..(v_sales_count - 1) loop
      v_row := p_sales_rows -> v_idx;
      v_row_id := coalesce(v_row ->> 'rowId', '');
      v_selected := coalesce((v_row ->> 'selected')::boolean, false);
      v_disposition := coalesce(v_row ->> 'disposition', '');
      v_effective_disposition := v_disposition;
      v_prov := coalesce(v_row -> 'provenance', '{}'::jsonb);
      v_orig := coalesce(v_row -> 'original', '{}'::jsonb);
      v_rev := coalesce(v_row -> 'revised', '{}'::jsonb);
      v_conflict_res := v_row -> 'conflictResolution';
      v_ongoing_ref := v_row -> 'ongoingAcquisitionRef';
      v_errors := '[]'::jsonb;
      v_conflict := null;
      v_calc_cost := null;
      v_calc_rev := null;
      v_cost_div := null;
      v_rev_div := null;
      v_has_dup_id_or_origin := false;

      if pg_catalog.btrim(v_row_id) = '' then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'invalid_row_id', 'severity', 'error',
            'message', 'Identificador estável da linha (rowId) não pode estar vazio.'
          )
        );
      elsif pg_catalog.char_length(pg_catalog.btrim(v_row_id)) > c_max_row_id_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'batch_limit_exceeded', 'severity', 'error',
            'message', 'Identificador da linha excede o limite de ' || c_max_row_id_len || ' caracteres.'
          )
        );
      elsif exists (select 1 from _mig02_seen_row_ids sri where sri.row_id_trimmed = pg_catalog.btrim(v_row_id)) then
        v_has_dup_id_or_origin := true;
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'duplicate_row_id_in_batch', 'severity', 'error',
            'message', 'Identificador de linha duplicado no lote ("' || v_row_id || '"). Cada linha precisa de rowId único.'
          )
        );
      else
        insert into _mig02_seen_row_ids (row_id_trimmed) values (pg_catalog.btrim(v_row_id));
      end if;

      -- Origem e proveniência
      v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_prov ->> 'contentSha256', '')));
      v_sheet_idx := case when (v_prov ->> 'sheetIndex') ~ '^[0-9]+$' then (v_prov ->> 'sheetIndex')::integer else -1 end;
      v_row_num := case when (v_prov ->> 'rowNumber') ~ '^[0-9]+$' then (v_prov ->> 'rowNumber')::integer else 0 end;

      if v_sha !~ '^[0-9a-f]{64}$' or v_sheet_idx < 0 or v_row_num < 1 then
        v_origin_key := '';
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'invalid_origin_identity', 'severity', 'error',
            'message', 'Identidade de origem inválida (contentSha256, sheetIndex ou rowNumber).'
          )
        );
      else
        v_origin_key := p_company_id::text || '::' || v_sha || '::s' || v_sheet_idx::text || '::r' || v_row_num::text;
      end if;

      if pg_catalog.btrim(coalesce(v_prov ->> 'fileName', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'sheetName', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'mappingVersion', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'preparedAt', '')) = ''
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'invalid_provenance', 'severity', 'error',
            'message', 'Proveniência da linha incompleta (fileName, sheetName, mappingVersion e preparedAt obrigatórios).'
          )
        );
      else
        begin
          perform (v_prov ->> 'preparedAt')::timestamptz;
        exception when others then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
              'code', 'invalid_provenance', 'severity', 'error',
              'message', 'Proveniência exige preparedAt em timestamp ISO válido.'
            )
          );
        end;
      end if;

      if pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'fileName', ''))) > c_max_file_name_len
        or pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'sheetName', ''))) > c_max_sheet_name_len
        or pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'mappingVersion', ''))) > c_max_mapping_ver_len
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'batch_limit_exceeded', 'severity', 'error',
            'message', 'Metadados de proveniência da linha excedem os limites de tamanho permitidos.'
          )
        );
      end if;

      -- Duplicação intra-lote de mesma identidade canônica (lookup O(log N))
      if v_selected and v_origin_key <> '' then
        select so.first_row_id
        into v_first_origin_row_id
        from _mig02_seen_origins so
        where so.origin_key = v_origin_key;

        if found then
          v_has_dup_id_or_origin := true;
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
              'code', 'duplicate_origin_in_batch', 'severity', 'error',
              'message', 'Origem canônica duplicada no mesmo lote (conflita com a linha "' || v_first_origin_row_id || '").'
            )
          );
        else
          insert into _mig02_seen_origins (origin_key, first_row_id) values (v_origin_key, v_row_id);
        end if;
      end if;

      -- Validação de limites de texto e candidatos reconhecidos
      v_product_name := pg_catalog.btrim(coalesce(v_rev ->> 'productName', ''));
      if pg_catalog.char_length(v_product_name) > c_max_text_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'productName',
            'code', 'batch_limit_exceeded', 'severity', 'error',
            'message', 'Descrição do produto excede o limite de ' || c_max_text_len || ' caracteres.'
          )
        );
      end if;
      if pg_catalog.char_length(coalesce(v_rev ->> 'notes', '')) > c_max_text_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'row',
            'code', 'batch_limit_exceeded', 'severity', 'error',
            'message', 'Observação da linha excede o limite de ' || c_max_text_len || ' caracteres.'
          )
        );
      end if;
      if v_conflict_res is not null
        and pg_catalog.jsonb_typeof(v_conflict_res -> 'acknowledgedCandidateIds') = 'array'
        and pg_catalog.jsonb_array_length(v_conflict_res -> 'acknowledgedCandidateIds') > c_max_ack_candidates
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution',
            'code', 'batch_limit_exceeded', 'severity', 'error',
            'message', 'Lista de candidatos reconhecidos excede o limite permitido.'
          )
        );
      end if;

      -- Validação numérica (quantidade, custo, preço)
      select * into v_qty_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'quantity', c_max_quantity);
      if not v_qty_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'quantity',
            'code', case when v_qty_chk.is_out_of_range then 'quantity_out_of_range' else 'invalid_quantity' end,
            'severity', 'error',
            'message', case when v_qty_chk.is_out_of_range
              then 'Quantidade deve ser inteira entre 0 e 1.000.000.'
              else 'Quantidade deve ser um número inteiro não negativo.' end
          )
        );
      end if;

      select * into v_cost_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'unitCostCents', c_max_unit_cents);
      if not v_cost_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitCostCents',
            'code', case when v_cost_chk.is_out_of_range then 'value_out_of_range' else 'invalid_unit_cost' end,
            'severity', 'error',
            'message', case when v_cost_chk.is_out_of_range
              then 'Custo unitário excede a faixa monetária segura do contrato.'
              else 'Custo unitário deve ser inteiro não negativo em centavos ou ausente (null).' end
          )
        );
      end if;

      select * into v_price_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'unitSalePriceCents', c_max_unit_cents);
      if not v_price_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitSalePriceCents',
            'code', case when v_price_chk.is_out_of_range then 'value_out_of_range' else 'invalid_unit_sale_price' end,
            'severity', 'error',
            'message', case when v_price_chk.is_out_of_range
              then 'Preço de venda unitário excede a faixa monetária segura do contrato.'
              else 'Preço de venda unitário deve ser inteiro não negativo em centavos ou ausente (null).' end
          )
        );
      end if;

      -- Subtotais em aritmética exata
      if v_qty_chk.is_ok and v_qty_chk.parsed_value is not null and v_cost_chk.is_ok and v_cost_chk.parsed_value is not null then
        if (v_cost_chk.parsed_value::numeric * v_qty_chk.parsed_value::numeric) > c_max_safe_cents::numeric then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'rowId', v_row_id, 'rowKind', 'sales', 'field', 'subtotals',
              'code', 'subtotal_overflow', 'severity', 'error',
              'message', 'Subtotal calculado de custo excede a faixa inteira segura.'
            )
          );
        else
          v_calc_cost := v_cost_chk.parsed_value * v_qty_chk.parsed_value;
        end if;
      end if;

      if v_qty_chk.is_ok and v_qty_chk.parsed_value is not null and v_price_chk.is_ok and v_price_chk.parsed_value is not null then
        if (v_price_chk.parsed_value::numeric * v_qty_chk.parsed_value::numeric) > c_max_safe_cents::numeric then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'rowId', v_row_id, 'rowKind', 'sales', 'field', 'subtotals',
              'code', 'subtotal_overflow', 'severity', 'error',
              'message', 'Subtotal calculado de receita excede a faixa inteira segura.'
            )
          );
        else
          v_calc_rev := v_price_chk.parsed_value * v_qty_chk.parsed_value;
        end if;
      end if;

      v_inf_cost := case when (v_orig ->> 'informedTotalCostCents') ~ '^-?[0-9]+$' then (v_orig ->> 'informedTotalCostCents')::bigint else null end;
      v_inf_rev := case when (v_orig ->> 'informedTotalRevenueCents') ~ '^-?[0-9]+$' then (v_orig ->> 'informedTotalRevenueCents')::bigint else null end;
      if v_calc_cost is not null and v_inf_cost is not null then
        v_cost_div := v_inf_cost - v_calc_cost;
      end if;
      if v_calc_rev is not null and v_inf_rev is not null then
        v_rev_div := v_inf_rev - v_calc_rev;
      end if;

      v_has_zero_cost := v_cost_chk.is_ok and v_cost_chk.parsed_value = 0
        and coalesce((v_rev #>> '{zeroConfirmations,unitCostZeroConfirmed}')::boolean, false);
      v_has_zero_price := v_price_chk.is_ok and v_price_chk.parsed_value = 0
        and coalesce((v_rev #>> '{zeroConfirmations,unitSalePriceZeroConfirmed}')::boolean, false);

      -- Competência (parses & validates)
      v_comp := coalesce(v_rev -> 'competence', '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb);
      v_comp_prec := coalesce(v_comp ->> 'precision', 'unknown');
      v_comp_date := null;
      v_raw_comp_year := v_comp -> 'competenceYear';
      v_raw_comp_month := v_comp -> 'competenceMonth';
      v_comp_year_valid := (
        v_raw_comp_year is null or pg_catalog.jsonb_typeof(v_raw_comp_year) = 'null'
        or (pg_catalog.jsonb_typeof(v_raw_comp_year) = 'number' and (v_raw_comp_year::text) ~ '^[0-9]+$')
      );
      v_comp_month_valid := (
        v_raw_comp_month is null or pg_catalog.jsonb_typeof(v_raw_comp_month) = 'null'
        or (pg_catalog.jsonb_typeof(v_raw_comp_month) = 'number' and (v_raw_comp_month::text) ~ '^[0-9]+$')
      );
      v_comp_year := case when v_comp_year_valid and v_raw_comp_year is not null and pg_catalog.jsonb_typeof(v_raw_comp_year) = 'number'
        then (v_raw_comp_year::text)::integer else null end;
      v_comp_month := case when v_comp_month_valid and v_raw_comp_month is not null and pg_catalog.jsonb_typeof(v_raw_comp_month) = 'number'
        then (v_raw_comp_month::text)::integer else null end;
      v_comp_key := case when v_comp_prec <> 'unknown' and v_comp_year is not null and v_comp_month is not null
        then pg_catalog.lpad(v_comp_year::text, 4, '0') || '-' || pg_catalog.lpad(v_comp_month::text, 2, '0')
        else 'unknown' end;

      -- Detecção INDEXADA de conflitos (origem exata + similaridade no banco + similaridade intra-lote)
      v_norm_product := internal.normalize_migration_text_token(v_product_name);
      if v_origin_key <> '' then
        select *
        into v_exact_sale
        from public.legacy_sales_records s
        where s.company_id = p_company_id
          and s.canonical_origin_key = v_origin_key;

        if found then
          v_rev_differs := (
            v_norm_product <> v_exact_sale.normalized_product_name
            or v_comp_prec <> v_exact_sale.date_precision
            or (v_comp ->> 'businessDate') is distinct from pg_catalog.to_char(v_exact_sale.business_date, 'YYYY-MM-DD')
            or v_comp_year is distinct from v_exact_sale.competence_year
            or v_comp_month is distinct from v_exact_sale.competence_month
            or (case when v_qty_chk.is_ok then v_qty_chk.parsed_value else null end) is distinct from v_exact_sale.quantity::bigint
            or (case when v_cost_chk.is_ok then v_cost_chk.parsed_value else null end) is distinct from v_exact_sale.unit_cost_cents
            or (case when v_price_chk.is_ok then v_price_chk.parsed_value else null end) is distinct from v_exact_sale.unit_sale_price_cents
          );

          v_primary_target := pg_catalog.jsonb_build_object(
            'recordId', v_exact_sale.id::text,
            'recordKind', 'legacy_sale',
            'companyId', v_exact_sale.company_id::text,
            'canonicalOriginKey', v_exact_sale.canonical_origin_key,
            'provenance', pg_catalog.jsonb_build_object(
              'fileName', v_exact_sale.file_name,
              'contentSha256', v_exact_sale.content_sha256,
              'sheetName', v_exact_sale.sheet_name,
              'sheetIndex', v_exact_sale.sheet_index,
              'rowNumber', v_exact_sale.row_number,
              'mappingVersion', v_exact_sale.mapping_version,
              'preparedAt', v_exact_sale.prepared_at,
              'importedByUserId', v_exact_sale.imported_by::text,
              'importedAt', v_exact_sale.imported_at
            ),
            'productOrLabel', v_exact_sale.product_name,
            'competence', pg_catalog.jsonb_build_object(
              'precision', v_exact_sale.date_precision,
              'businessDate', pg_catalog.to_char(v_exact_sale.business_date, 'YYYY-MM-DD'),
              'competenceYear', v_exact_sale.competence_year,
              'competenceMonth', v_exact_sale.competence_month
            ),
            'quantity', v_exact_sale.quantity,
            'unitCostCents', v_exact_sale.unit_cost_cents,
            'unitSalePriceCents', v_exact_sale.unit_sale_price_cents,
            'totalCostCents', v_exact_sale.total_cost_cents,
            'totalRevenueCents', v_exact_sale.total_revenue_cents,
            'expenseAmountCents', null,
            'expensePercentBasisPoints', null
          );

          v_comparisons := pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('field', 'productName', 'label', 'Produto', 'incomingDisplay', coalesce(nullif(v_product_name, ''), 'Ausente'), 'existingDisplay', v_exact_sale.product_name, 'comparison', case when v_norm_product = v_exact_sale.normalized_product_name then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'competence', 'label', 'Competência', 'incomingDisplay', internal.format_migration_competence(v_comp), 'existingDisplay', internal.format_migration_competence(v_primary_target -> 'competence'), 'comparison', case when v_comp_prec = v_exact_sale.date_precision and (v_comp ->> 'businessDate') is not distinct from pg_catalog.to_char(v_exact_sale.business_date, 'YYYY-MM-DD') and v_comp_year is not distinct from v_exact_sale.competence_year and v_comp_month is not distinct from v_exact_sale.competence_month then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'quantity', 'label', 'Quantidade', 'incomingDisplay', coalesce((case when v_qty_chk.is_ok then v_qty_chk.parsed_value else null end)::text, 'Ausente'), 'existingDisplay', v_exact_sale.quantity::text, 'comparison', case when (case when v_qty_chk.is_ok then v_qty_chk.parsed_value else null end) = v_exact_sale.quantity::bigint then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'unitCostCents', 'label', 'Custo unitário', 'incomingDisplay', internal.format_migration_brl(case when v_cost_chk.is_ok then v_cost_chk.parsed_value else null end), 'existingDisplay', internal.format_migration_brl(v_exact_sale.unit_cost_cents), 'comparison', case when (case when v_cost_chk.is_ok then v_cost_chk.parsed_value else null end) = v_exact_sale.unit_cost_cents then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'unitSalePriceCents', 'label', 'Preço de venda unitário', 'incomingDisplay', internal.format_migration_brl(case when v_price_chk.is_ok then v_price_chk.parsed_value else null end), 'existingDisplay', internal.format_migration_brl(v_exact_sale.unit_sale_price_cents), 'comparison', case when (case when v_price_chk.is_ok then v_price_chk.parsed_value else null end) = v_exact_sale.unit_sale_price_cents then 'equal' else 'different' end)
          );

          v_conflict := pg_catalog.jsonb_build_object(
            'kind', 'exact_origin_already_confirmed',
            'sourceScope', 'existing_record',
            'resolutionScope', 'per_row',
            'allowedActions', case when v_rev_differs
              then '["keep_existing_history","link_existing_pending_decision"]'::jsonb
              else '["keep_existing_history"]'::jsonb end,
            'candidateIds', pg_catalog.jsonb_build_array('existing:' || v_exact_sale.id::text),
            'revisionDiffersFromExisting', v_rev_differs,
            'existingRecord', v_primary_target,
            'similarRecords', '[]'::jsonb,
            'intraBatchSimilarRows', '[]'::jsonb,
            'fieldComparisons', v_comparisons,
            'message', case when v_rev_differs
              then 'Esta linha já foi importada em ' || v_exact_sale.imported_at::text || ' de "' || v_exact_sale.file_name || '" (origem idêntica), mas os valores revisados diferem do histórico existente; sobrescrita silenciosa é proibida.'
              else 'Esta linha já foi importada em ' || v_exact_sale.imported_at::text || ' de "' || v_exact_sale.file_name || '" (origem idêntica). Novo nome de arquivo ou versão de mapeamento não cria nova venda.' end
          );
        elsif pg_catalog.char_length(v_norm_product) > 0 then
          -- Busca indexada de similares no banco (NUNCA varredura da empresa inteira!)
          if v_comp_prec <> 'unknown' and v_comp_year is not null and v_comp_month is not null then
            select coalesce(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'recordId', s.id::text,
                  'recordKind', 'legacy_sale',
                  'companyId', s.company_id::text,
                  'canonicalOriginKey', s.canonical_origin_key,
                  'provenance', pg_catalog.jsonb_build_object(
                    'fileName', s.file_name,
                    'contentSha256', s.content_sha256,
                    'sheetName', s.sheet_name,
                    'sheetIndex', s.sheet_index,
                    'rowNumber', s.row_number,
                    'mappingVersion', s.mapping_version,
                    'preparedAt', s.prepared_at,
                    'importedByUserId', s.imported_by::text,
                    'importedAt', s.imported_at
                  ),
                  'productOrLabel', s.product_name,
                  'competence', pg_catalog.jsonb_build_object(
                    'precision', s.date_precision,
                    'businessDate', pg_catalog.to_char(s.business_date, 'YYYY-MM-DD'),
                    'competenceYear', s.competence_year,
                    'competenceMonth', s.competence_month
                  ),
                  'quantity', s.quantity,
                  'unitCostCents', s.unit_cost_cents,
                  'unitSalePriceCents', s.unit_sale_price_cents,
                  'totalCostCents', s.total_cost_cents,
                  'totalRevenueCents', s.total_revenue_cents,
                  'expenseAmountCents', null,
                  'expensePercentBasisPoints', null
                )
                order by s.id::text collate "C"
              ),
              '[]'::jsonb
            )
            into v_sim_records
            from public.legacy_sales_records s
            where s.company_id = p_company_id
              and s.normalized_product_name = v_norm_product
              and s.competence_year = v_comp_year
              and s.competence_month = v_comp_month
              and s.content_sha256 <> v_sha;
          elsif v_qty_chk.is_ok and v_qty_chk.parsed_value is not null
            and v_cost_chk.is_ok and v_cost_chk.parsed_value is not null
            and v_price_chk.is_ok and v_price_chk.parsed_value is not null
          then
            select coalesce(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'recordId', s.id::text,
                  'recordKind', 'legacy_sale',
                  'companyId', s.company_id::text,
                  'canonicalOriginKey', s.canonical_origin_key,
                  'provenance', pg_catalog.jsonb_build_object(
                    'fileName', s.file_name,
                    'contentSha256', s.content_sha256,
                    'sheetName', s.sheet_name,
                    'sheetIndex', s.sheet_index,
                    'rowNumber', s.row_number,
                    'mappingVersion', s.mapping_version,
                    'preparedAt', s.prepared_at,
                    'importedByUserId', s.imported_by::text,
                    'importedAt', s.imported_at
                  ),
                  'productOrLabel', s.product_name,
                  'competence', pg_catalog.jsonb_build_object(
                    'precision', s.date_precision,
                    'businessDate', pg_catalog.to_char(s.business_date, 'YYYY-MM-DD'),
                    'competenceYear', s.competence_year,
                    'competenceMonth', s.competence_month
                  ),
                  'quantity', s.quantity,
                  'unitCostCents', s.unit_cost_cents,
                  'unitSalePriceCents', s.unit_sale_price_cents,
                  'totalCostCents', s.total_cost_cents,
                  'totalRevenueCents', s.total_revenue_cents,
                  'expenseAmountCents', null,
                  'expensePercentBasisPoints', null
                )
                order by s.id::text collate "C"
              ),
              '[]'::jsonb
            )
            into v_sim_records
            from public.legacy_sales_records s
            where s.company_id = p_company_id
              and s.normalized_product_name = v_norm_product
              and s.content_sha256 <> v_sha
              and s.quantity::bigint = v_qty_chk.parsed_value
              and s.unit_cost_cents = v_cost_chk.parsed_value
              and s.unit_sale_price_cents = v_price_chk.parsed_value;
          else
            v_sim_records := '[]'::jsonb;
          end if;

          -- Busca indexada intra-lote de similares em arquivos diferentes (P1.3)
          select coalesce(
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'candidateId', 'batch:' || pg_catalog.btrim(p.row_id),
                'rowId', p.row_id,
                'rowKind', 'sales',
                'canonicalOriginKey', p.origin_key,
                'provenance', p.provenance,
                'productOrLabel', p.product_display,
                'competence', p.competence,
                'quantity', p.qty,
                'unitCostCents', p.unit_cost_cents,
                'unitSalePriceCents', p.unit_sale_price_cents,
                'expenseAmountCents', null,
                'expensePercentBasisPoints', null
              )
              order by p.row_id collate "C"
            ),
            '[]'::jsonb
          )
          into v_intra_rows
          from _mig02_competing_sales p
          where p.norm_product = v_norm_product
            and p.row_id <> v_row_id
            and p.content_sha256 <> v_sha
            and (
              (v_comp_prec <> 'unknown' and p.comp_prec <> 'unknown' and p.comp_year = v_comp_year and p.comp_month = v_comp_month)
              or (
                (v_comp_prec = 'unknown' or p.comp_prec = 'unknown')
                and v_qty_chk.is_ok and v_qty_chk.parsed_value is not null and p.qty = v_qty_chk.parsed_value
                and v_cost_chk.is_ok and v_cost_chk.parsed_value is not null and p.unit_cost_cents = v_cost_chk.parsed_value
                and v_price_chk.is_ok and v_price_chk.parsed_value is not null and p.unit_sale_price_cents = v_price_chk.parsed_value
              )
            );

          if pg_catalog.jsonb_array_length(v_sim_records) > 0 or pg_catalog.jsonb_array_length(v_intra_rows) > 0 then
            v_source_scope := case
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 and pg_catalog.jsonb_array_length(v_intra_rows) > 0 then 'existing_and_intra_batch'
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 then 'existing_record'
              else 'intra_batch_cross_file'
            end;

            select coalesce(pg_catalog.array_agg(cid order by cid collate "C"), array[]::text[])
            into v_cand_ids
            from (
              select 'existing:' || pg_catalog.btrim(sr ->> 'recordId') as cid
              from pg_catalog.jsonb_array_elements(v_sim_records) as sr
              union
              select pg_catalog.btrim(ir ->> 'candidateId') as cid
              from pg_catalog.jsonb_array_elements(v_intra_rows) as ir
            ) all_cids;

            v_primary_target := case
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 then v_sim_records -> 0
              else v_intra_rows -> 0
            end;

            v_rev_differs := (
              v_norm_product <> internal.normalize_migration_text_token(coalesce(v_primary_target ->> 'productOrLabel', ''))
              or v_comp_prec <> coalesce(v_primary_target #>> '{competence,precision}', 'unknown')
              or (v_comp ->> 'businessDate') is distinct from (v_primary_target #>> '{competence,businessDate}')
              or v_comp_year::text is distinct from (v_primary_target #>> '{competence,competenceYear}')
              or v_comp_month::text is distinct from (v_primary_target #>> '{competence,competenceMonth}')
              or (case when v_qty_chk.is_ok then v_qty_chk.parsed_value::text else null end) is distinct from (v_primary_target ->> 'quantity')
              or (case when v_cost_chk.is_ok then v_cost_chk.parsed_value::text else null end) is distinct from (v_primary_target ->> 'unitCostCents')
              or (case when v_price_chk.is_ok then v_price_chk.parsed_value::text else null end) is distinct from (v_primary_target ->> 'unitSalePriceCents')
            );

            v_comparisons := pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('field', 'productName', 'label', 'Produto', 'incomingDisplay', coalesce(nullif(v_product_name, ''), 'Ausente'), 'existingDisplay', coalesce(v_primary_target ->> 'productOrLabel', 'Ausente'), 'comparison', case when v_norm_product = internal.normalize_migration_text_token(coalesce(v_primary_target ->> 'productOrLabel', '')) then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'competence', 'label', 'Competência', 'incomingDisplay', internal.format_migration_competence(v_comp), 'existingDisplay', internal.format_migration_competence(v_primary_target -> 'competence'), 'comparison', case when v_comp_prec = coalesce(v_primary_target #>> '{competence,precision}', 'unknown') and (v_comp ->> 'businessDate') is not distinct from (v_primary_target #>> '{competence,businessDate}') and v_comp_year::text is not distinct from (v_primary_target #>> '{competence,competenceYear}') and v_comp_month::text is not distinct from (v_primary_target #>> '{competence,competenceMonth}') then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'quantity', 'label', 'Quantidade', 'incomingDisplay', coalesce((case when v_qty_chk.is_ok then v_qty_chk.parsed_value::text else null end), 'Ausente'), 'existingDisplay', coalesce(v_primary_target ->> 'quantity', 'Ausente'), 'comparison', case when (case when v_qty_chk.is_ok then v_qty_chk.parsed_value::text else null end) is not distinct from (v_primary_target ->> 'quantity') then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'unitCostCents', 'label', 'Custo unitário', 'incomingDisplay', internal.format_migration_brl(case when v_cost_chk.is_ok then v_cost_chk.parsed_value else null end), 'existingDisplay', internal.format_migration_brl(case when (v_primary_target ->> 'unitCostCents') ~ '^-?[0-9]+$' then (v_primary_target ->> 'unitCostCents')::bigint else null end), 'comparison', case when (case when v_cost_chk.is_ok then v_cost_chk.parsed_value::text else null end) is not distinct from (v_primary_target ->> 'unitCostCents') then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'unitSalePriceCents', 'label', 'Preço de venda unitário', 'incomingDisplay', internal.format_migration_brl(case when v_price_chk.is_ok then v_price_chk.parsed_value else null end), 'existingDisplay', internal.format_migration_brl(case when (v_primary_target ->> 'unitSalePriceCents') ~ '^-?[0-9]+$' then (v_primary_target ->> 'unitSalePriceCents')::bigint else null end), 'comparison', case when (case when v_price_chk.is_ok then v_price_chk.parsed_value::text else null end) is not distinct from (v_primary_target ->> 'unitSalePriceCents') then 'equal' else 'different' end)
            );

            v_conflict_msg := case v_source_scope
              when 'existing_and_intra_batch' then 'Linha semelhante encontrada no histórico existente e também em outro arquivo neste mesmo lote. Decida explicitamente considerando todos os candidatos exibidos.'
              when 'existing_record' then 'Linha semelhante à linha ' || coalesce(v_primary_target #>> '{provenance,rowNumber}', '?') || ' de "' || coalesce(v_primary_target #>> '{provenance,fileName}', '') || '" (arquivo diferente já confirmado). Escolha explicitamente como tratar.'
              else 'Linha semelhante à linha ' || coalesce(v_primary_target #>> '{provenance,rowNumber}', '?') || ' de "' || coalesce(v_primary_target #>> '{provenance,fileName}', '') || '" carregada neste mesmo lote (arquivo diferente). Escolha explicitamente como tratar.'
            end;

            v_conflict := pg_catalog.jsonb_build_object(
              'kind', 'similar_cross_file_record',
              'sourceScope', v_source_scope,
              'resolutionScope', 'per_row',
              'allowedActions', '["import_as_distinct_occurrence","discard_as_same_record","keep_in_review_decide_later","link_existing_pending_decision"]'::jsonb,
              'candidateIds', pg_catalog.to_jsonb(v_cand_ids),
              'revisionDiffersFromExisting', v_rev_differs,
              'existingRecord', null,
              'similarRecords', v_sim_records,
              'intraBatchSimilarRows', v_intra_rows,
              'fieldComparisons', v_comparisons,
              'message', v_conflict_msg
            );
          end if;
        end if;
      end if;

      -- Validação de competência contra v_today (server-only)
      v_action := coalesce(v_conflict_res ->> 'action', '');
      v_require_period := v_selected and v_disposition = 'confirm_legacy_sale'
        and not (coalesce(v_conflict ->> 'kind', '') = 'similar_cross_file_record' and v_action in ('discard_as_same_record', 'keep_in_review_decide_later'))
        and not (coalesce(v_conflict ->> 'kind', '') = 'exact_origin_already_confirmed' and not coalesce((v_conflict ->> 'revisionDiffersFromExisting')::boolean, false) and (v_action = '' or v_action = 'keep_existing_history'));

      if v_comp_prec = 'unknown' then
        if (v_comp ->> 'businessDate') is not null
          or (v_raw_comp_year is not null and pg_catalog.jsonb_typeof(v_raw_comp_year) <> 'null')
          or (v_raw_comp_month is not null and pg_catalog.jsonb_typeof(v_raw_comp_month) <> 'null')
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Estado temporal "unknown" não pode informar data ou competência.')
          );
        elsif v_require_period then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'missing_competence_period', 'severity', 'error', 'message', 'Competência ausente. Informe mês e ano válidos ou mantenha a linha em revisão/ignorada.')
          );
        end if;
      elsif v_comp_prec = 'month_only' then
        if (v_comp ->> 'businessDate') is not null then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Estado temporal "month_only" não pode preencher dia fictício em businessDate.')
          );
        elsif not v_comp_year_valid or not v_comp_month_valid
          or v_comp_year is null or v_comp_year not between 1970 and 2100
          or v_comp_month is null or v_comp_month not between 1 and 12
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Estado temporal "month_only" exige competenceYear (1970-2100) e competenceMonth (1-12).')
          );
        end if;
      elsif v_comp_prec = 'exact_date' then
        v_comp_date_txt := v_comp ->> 'businessDate';
        if v_comp_date_txt is null or v_comp_date_txt !~ '^\d{4}-\d{2}-\d{2}$' or not v_comp_year_valid or not v_comp_month_valid then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Estado temporal "exact_date" exige businessDate no formato YYYY-MM-DD.')
          );
        else
          begin
            v_comp_date := v_comp_date_txt::date;
            if pg_catalog.to_char(v_comp_date, 'YYYY-MM-DD') <> v_comp_date_txt
              or extract(year from v_comp_date)::integer not between 1970 and 2100
            then
              raise exception 'invalid calendar date';
            end if;
            if (v_comp_year is not null and v_comp_year <> extract(year from v_comp_date)::integer)
              or (v_comp_month is not null and v_comp_month <> extract(month from v_comp_date)::integer)
            then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'competenceYear/competenceMonth diverge de businessDate.')
              );
            elsif v_comp_date > v_today then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'future_business_date_not_allowed', 'severity', 'error', 'message', 'Data de negócio (' || v_comp_date_txt || ') não pode ser posterior à data atual da empresa (' || v_today_iso || ').')
              );
            else
              v_comp_year := extract(year from v_comp_date)::integer;
              v_comp_month := extract(month from v_comp_date)::integer;
              v_comp_key := pg_catalog.lpad(v_comp_year::text, 4, '0') || '-' || pg_catalog.lpad(v_comp_month::text, 2, '0');
            end if;
          exception when others then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Data de negócio inválida para "exact_date".')
            );
          end;
        end if;
      else
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Precisão temporal inválida.')
        );
      end if;

      v_was_revised := (
        pg_catalog.btrim(coalesce(v_orig ->> 'normalizedProductName', '')) <> v_product_name
        or (v_orig -> 'quantity') is distinct from (v_rev -> 'quantity')
        or (v_orig -> 'unitCostCents') is distinct from (v_rev -> 'unitCostCents')
        or (v_orig -> 'unitSalePriceCents') is distinct from (v_rev -> 'unitSalePriceCents')
        or (v_orig -> 'suggestedCompetence') is distinct from v_comp
      );

      -- Guarda D-11/D-18 para operação em andamento
      if v_disposition = 'ongoing_operation_link_pending_decision' then
        if v_ongoing_ref is not null and pg_catalog.jsonb_typeof(v_ongoing_ref) = 'object' then
          if pg_catalog.btrim(coalesce(v_ongoing_ref ->> 'acquisitionId', '')) = '' then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'ongoingAcquisitionRef', 'code', 'invalid_provenance', 'severity', 'error', 'message', 'Referência de aquisição em andamento exige acquisitionId não vazio.')
            );
          end if;
          if (v_ongoing_ref ? 'expectedVersion') and pg_catalog.jsonb_typeof(v_ongoing_ref -> 'expectedVersion') <> 'null' then
            v_expected_ver_txt := (v_ongoing_ref -> 'expectedVersion')::text;
            if pg_catalog.jsonb_typeof(v_ongoing_ref -> 'expectedVersion') <> 'number'
              or v_expected_ver_txt !~ '^[0-9]+$'
              or v_expected_ver_txt::numeric < 1
            then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'ongoingAcquisitionRef', 'code', 'invalid_provenance', 'severity', 'error', 'message', 'Versão esperada da aquisição em andamento deve ser inteiro >= 1.')
              );
            end if;
          end if;
        end if;
        if v_selected then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'rowId', v_row_id, 'rowKind', 'sales', 'field', 'disposition',
              'code', 'pending_decision_scope', 'severity', 'error',
              'pendingDecisionId', 'D-11_D-18',
              'scopeGuardReason', 'ongoing_operation_acquisition_link_pending_d11_d18',
              'message', 'Vínculo de "operação em andamento" com aquisição operacional depende das decisões pendentes D-11/D-18.'
            )
          );
        end if;
      end if;

      -- Classificação final da linha de venda
      if not v_selected then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'excluded_from_selection' end;
      elsif coalesce(v_conflict ->> 'kind', '') = 'exact_origin_already_confirmed' then
        if v_action = 'link_existing_pending_decision' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'pending_decision_scope', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'existing_record_link_or_merge_pending_d11_d18', 'message', 'Revisão ou vínculo sobre registro legado já confirmado aguarda D-11/D-18.')
          );
        elsif v_action <> '' and v_action <> 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'invalid_conflict_action', 'severity', 'error', 'message', 'Origem idêntica já confirmada não pode ser importada como nova venda.')
          );
        elsif coalesce((v_conflict ->> 'revisionDiffersFromExisting')::boolean, false) and v_action <> 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'same_origin_revision_pending_decision', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'same_origin_revision_policy_pending_d11_d18', 'message', 'Valores revisados diferem do histórico já confirmado para a mesma origem.')
          );
        end if;
        v_review_state := case
          when exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') in ('pending_decision_scope', 'same_origin_revision_pending_decision')) then 'pending_decision_blocked'
          when pg_catalog.jsonb_array_length(v_errors) > 0 then 'conflict_unresolved'
          else 'already_existing_same_origin'
        end;
      elsif coalesce(v_conflict ->> 'kind', '') = 'similar_cross_file_record' and v_disposition = 'confirm_legacy_sale' then
        select coalesce(pg_catalog.array_agg(pg_catalog.btrim(c)), array[]::text[])
        into v_ack_ids
        from pg_catalog.jsonb_array_elements_text(coalesce(v_conflict_res -> 'acknowledgedCandidateIds', '[]'::jsonb)) as c;
        select coalesce(pg_catalog.array_agg(c), array[]::text[])
        into v_cand_ids
        from pg_catalog.jsonb_array_elements_text(v_conflict -> 'candidateIds') as c;
        v_ack_ok := pg_catalog.array_length(v_ack_ids, 1) is not null and v_ack_ids @> v_cand_ids;

        if v_action = '' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'similarity_conflict_unresolved', 'severity', 'error', 'message', 'Linha semelhante encontrada em outro arquivo. Decida explicitamente antes de confirmar.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'link_existing_pending_decision' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'pending_decision_scope', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'existing_record_link_or_merge_pending_d11_d18', 'message', 'Vínculo ou mesclagem com registro existente aguarda D-11/D-18.')
          );
          v_review_state := 'pending_decision_blocked';
        elsif v_action = 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'invalid_conflict_action', 'severity', 'error', 'message', 'Ação keep_existing_history é exclusiva de origem idêntica.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action in ('import_as_distinct_occurrence', 'discard_as_same_record') and not v_ack_ok then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'conflict_candidates_changed', 'severity', 'error', 'message', 'A decisão de conflito precisa reconhecer todos os candidatos semelhantes atualmente exibidos (acknowledgedCandidateIds).')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'keep_in_review_decide_later'
          and (v_conflict_res ? 'acknowledgedCandidateIds')
          and pg_catalog.jsonb_typeof(v_conflict_res -> 'acknowledgedCandidateIds') = 'array'
          and not v_ack_ok
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'conflictResolution', 'code', 'conflict_candidates_changed', 'severity', 'error', 'message', 'O conjunto de candidatos semelhantes mudou desde a última revisão.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'discard_as_same_record' then
          v_effective_disposition := 'ignore';
          v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'ignored' end;
        elsif v_action = 'keep_in_review_decide_later' then
          v_effective_disposition := 'keep_in_review';
          v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'pending_review' end;
        else
          -- import_as_distinct_occurrence: segue para validação de venda histórica abaixo
          v_review_state := '';
        end if;
      elsif v_disposition = 'ignore' then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'ignored' end;
      elsif v_disposition = 'keep_in_review' then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'pending_review' end;
      elsif v_disposition = 'ongoing_operation_link_pending_decision' then
        v_review_state := 'pending_decision_blocked';
      else
        v_review_state := '';
      end if;

      -- Validação completa de venda histórica confirmável
      if v_review_state = '' then
        if v_product_name = '' or v_norm_product = '' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'productName', 'code', 'missing_product_name', 'severity', 'error', 'message', 'Informe o nome do produto antes de confirmar a venda histórica.')
          );
        elsif v_product_name ~ '^\d+(?:[.,]\d+)?$' and not coalesce((v_rev ->> 'numericProductNameConfirmed')::boolean, false) then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'productName', 'code', 'numeric_product_name_requires_confirmation', 'severity', 'error', 'message', 'Nome do produto contém apenas dígitos (original preservado). Edite ou confirme explicitamente.')
          );
        end if;

        if v_qty_chk.is_ok then
          if v_qty_chk.parsed_value is null then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'quantity', 'code', 'missing_quantity_blocks_confirmation', 'severity', 'error', 'message', 'Quantidade ausente não pode ser presumida como 0 ou 1.')
            );
          elsif v_qty_chk.parsed_value = 0 then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'quantity', 'code', 'zero_quantity_blocks_legacy_sale', 'severity', 'error', 'message', 'Quantidade zero não pode ser confirmada como venda histórica.')
            );
          end if;
        end if;

        if v_cost_chk.is_ok then
          if v_cost_chk.parsed_value is null then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitCostCents', 'code', 'missing_unit_cost_blocks_confirmation', 'severity', 'error', 'message', 'Custo unitário ausente (diferente de zero).')
            );
          elsif v_cost_chk.parsed_value = 0 and not v_has_zero_cost then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitCostCents', 'code', 'explicit_zero_cost_requires_confirmation', 'severity', 'error', 'message', 'Custo R$ 0,00 exige confirmação explícita nesta linha.')
            );
          end if;
        end if;

        if v_price_chk.is_ok then
          if v_price_chk.parsed_value is null then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitSalePriceCents', 'code', 'missing_unit_sale_price_blocks_confirmation', 'severity', 'error', 'message', 'Preço de venda unitário ausente.')
            );
          elsif v_price_chk.parsed_value = 0 and not v_has_zero_price then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'unitSalePriceCents', 'code', 'explicit_zero_sale_price_requires_confirmation', 'severity', 'error', 'message', 'Preço de venda R$ 0,00 exige confirmação explícita nesta linha.')
            );
          end if;
        end if;

        if ((v_cost_div is not null and v_cost_div <> 0) or (v_rev_div is not null and v_rev_div <> 0))
          and not coalesce((v_rev ->> 'subtotalDivergenceConfirmed')::boolean, false)
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'subtotals', 'code', 'subtotal_divergence_requires_confirmation', 'severity', 'error', 'message', 'Subtotal recalculado diverge do valor informado/em cache na planilha.')
          );
        end if;

        if exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') = 'pending_decision_scope') then
          v_review_state := 'pending_decision_blocked';
        elsif exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') in ('similarity_conflict_unresolved', 'conflict_candidates_changed', 'invalid_conflict_action')) then
          v_review_state := 'conflict_unresolved';
        elsif pg_catalog.jsonb_array_length(v_errors) > 0
          and not exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') not in ('explicit_zero_cost_requires_confirmation', 'explicit_zero_sale_price_requires_confirmation'))
        then
          v_review_state := 'zero_confirmation_required';
        elsif pg_catalog.jsonb_array_length(v_errors) > 0 then
          v_review_state := 'validation_error';
        else
          v_review_state := case when v_was_revised then 'revised_ready' else 'ready_to_confirm' end;
        end if;
      end if;

      if v_has_dup_id_or_origin then
        v_review_state := 'validation_error';
      end if;
      insert into _mig02_competence_buckets (competence_key, precision, competence_year, competence_month, day_recorded)
      values (
        v_comp_key,
        case when v_comp_prec in ('exact_date', 'month_only', 'unknown') then v_comp_prec else 'unknown' end,
        case when v_comp_key = 'unknown' then null else v_comp_year end,
        case when v_comp_key = 'unknown' then null else v_comp_month end,
        (v_comp_prec = 'exact_date')
      )
      on conflict (competence_key) do update set
        day_recorded = _mig02_competence_buckets.day_recorded or excluded.day_recorded,
        precision = case
          when _mig02_competence_buckets.precision = 'exact_date' and excluded.precision = 'month_only' then 'month_only'
          else _mig02_competence_buckets.precision
        end;

      if v_conflict is not null then
        v_conflicts_total := v_conflicts_total + 1;
        if v_review_state = 'conflict_unresolved' then
          v_conflicts_unresolved := v_conflicts_unresolved + 1;
        elsif (v_conflict ->> 'kind') = 'similar_cross_file_record'
          and v_action = 'import_as_distinct_occurrence'
          and v_review_state in ('ready_to_confirm', 'revised_ready')
        then
          v_conflicts_resolved_distinct := v_conflicts_resolved_distinct + 1;
        end if;
      end if;

      if not v_selected then
        v_unselected_in_payload := v_unselected_in_payload + 1;
        update _mig02_competence_buckets set sales_excluded = sales_excluded + 1 where competence_key = v_comp_key;
      else
        v_total_selected := v_total_selected + 1;
        if (v_rev -> 'unitCostCents') is null or pg_catalog.jsonb_typeof(v_rev -> 'unitCostCents') = 'null' then
          update _mig02_competence_buckets set sales_missing_cost = sales_missing_cost + 1 where competence_key = v_comp_key;
        end if;
        if (v_rev -> 'quantity') is null or pg_catalog.jsonb_typeof(v_rev -> 'quantity') = 'null' then
          update _mig02_competence_buckets set sales_missing_qty = sales_missing_qty + 1 where competence_key = v_comp_key;
        end if;

        if v_review_state in ('ready_to_confirm', 'revised_ready') then
          v_sales_ready := v_sales_ready + 1;
          if v_has_zero_cost then v_confirmed_zero_fields := v_confirmed_zero_fields + 1; end if;
          if v_has_zero_price then v_confirmed_zero_fields := v_confirmed_zero_fields + 1; end if;
          v_total_sales_cost := v_total_sales_cost + coalesce(v_calc_cost, 0);
          v_total_sales_revenue := v_total_sales_revenue + coalesce(v_calc_rev, 0);
          v_total_sales_qty := v_total_sales_qty + coalesce(case when v_qty_chk.is_ok then v_qty_chk.parsed_value else 0 end, 0);
          update _mig02_competence_buckets set
            sales_confirmed = sales_confirmed + 1,
            sales_zero_cost = sales_zero_cost + (case when v_has_zero_cost then 1 else 0 end),
            sales_zero_price = sales_zero_price + (case when v_has_zero_price then 1 else 0 end),
            sales_total_cost = sales_total_cost + coalesce(v_calc_cost, 0),
            sales_total_rev = sales_total_rev + coalesce(v_calc_rev, 0),
            sales_total_qty = sales_total_qty + coalesce(case when v_qty_chk.is_ok then v_qty_chk.parsed_value else 0 end, 0)
          where competence_key = v_comp_key;
        elsif v_review_state = 'pending_review' then
          v_sales_in_review := v_sales_in_review + 1;
          update _mig02_competence_buckets set sales_kept_in_review = sales_kept_in_review + 1 where competence_key = v_comp_key;
        elsif v_review_state = 'ignored' then
          v_sales_ignored := v_sales_ignored + 1;
          update _mig02_competence_buckets set sales_ignored = sales_ignored + 1 where competence_key = v_comp_key;
        elsif v_review_state = 'already_existing_same_origin' then
          v_sales_already_existing := v_sales_already_existing + 1;
          update _mig02_competence_buckets set sales_already_existing = sales_already_existing + 1 where competence_key = v_comp_key;
        else
          v_sales_blocked := v_sales_blocked + 1;
        end if;
      end if;

      if pg_catalog.jsonb_array_length(v_errors) > 0 then
        insert into _mig02_field_errors (err_json)
        select e from pg_catalog.jsonb_array_elements(v_errors) with ordinality as t(e, ord) order by ord;
        v_has_blocking_field_err := true;
      end if;

      insert into _mig02_eval_sales (row_order, row_id, eval_json, ctx_json)
      values (
        v_idx,
        v_row_id,
        pg_catalog.jsonb_build_object(
          'rowId', v_row_id,
          'canonicalOriginKey', v_origin_key,
          'selected', v_selected,
          'disposition', v_effective_disposition,
          'reviewState', v_review_state,
          'wasRevisedByUser', v_was_revised,
          'calculatedTotalCostCents', v_calc_cost,
          'calculatedTotalRevenueCents', v_calc_rev,
          'totalCostDivergenceCents', v_cost_div,
          'totalRevenueDivergenceCents', v_rev_div,
          'hasConfirmedZeroCost', v_has_zero_cost,
          'hasConfirmedZeroSalePrice', v_has_zero_price,
          'conflict', v_conflict,
          'fieldErrors', v_errors,
          'effects', pg_catalog.jsonb_build_object(
            'affectsLegacyHistory', (v_review_state in ('ready_to_confirm', 'revised_ready')),
            'createsCashEntry', false,
            'createsStockItem', false,
            'createsOperationalSale', false,
            'createsWarranty', false,
            'turnoverEligible', false
          )
        ),
        pg_catalog.jsonb_build_object(
          'rowId', v_row_id,
          'canonicalOriginKey', v_origin_key,
          'conflict', case when v_conflict is null then null else pg_catalog.jsonb_build_object(
            'kind', v_conflict -> 'kind',
            'sourceScope', v_conflict -> 'sourceScope',
            'candidateIds', v_conflict -> 'candidateIds',
            'revisionDiffersFromExisting', v_conflict -> 'revisionDiffersFromExisting',
            'existingRecord', case when (v_conflict -> 'existingRecord') is null or pg_catalog.jsonb_typeof(v_conflict -> 'existingRecord') = 'null' then null else pg_catalog.jsonb_build_object(
              'recordId', v_conflict #> '{existingRecord,recordId}',
              'canonicalOriginKey', v_conflict #> '{existingRecord,canonicalOriginKey}',
              'productOrLabel', v_conflict #> '{existingRecord,productOrLabel}',
              'competence', v_conflict #> '{existingRecord,competence}',
              'quantity', v_conflict #> '{existingRecord,quantity}',
              'unitCostCents', v_conflict #> '{existingRecord,unitCostCents}',
              'unitSalePriceCents', v_conflict #> '{existingRecord,unitSalePriceCents}',
              'expenseAmountCents', null,
              'expensePercentBasisPoints', null
            ) end
          ) end
        )
      );
    end loop;
  end if;

  -- ===========================================================================
  -- Avaliação das despesas gerenciais legadas
  -- ===========================================================================
  if v_expense_count <= c_max_expense_rows then
    for v_idx in 0..(v_expense_count - 1) loop
      v_row := p_expense_rows -> v_idx;
      v_row_id := coalesce(v_row ->> 'rowId', '');
      v_selected := coalesce((v_row ->> 'selected')::boolean, false);
      v_disposition := coalesce(v_row ->> 'disposition', '');
      v_effective_disposition := v_disposition;
      v_prov := coalesce(v_row -> 'provenance', '{}'::jsonb);
      v_orig := coalesce(v_row -> 'original', '{}'::jsonb);
      v_rev := coalesce(v_row -> 'revised', '{}'::jsonb);
      v_conflict_res := v_row -> 'conflictResolution';
      v_errors := '[]'::jsonb;
      v_conflict := null;
      v_calc_exp := null;
      v_resolved_exp := null;
      v_exp_div := null;
      v_rounding_adj := false;
      v_has_dup_id_or_origin := false;

      if pg_catalog.btrim(v_row_id) = '' then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'invalid_row_id', 'severity', 'error', 'message', 'Identificador estável da despesa (rowId) não pode estar vazio.')
        );
      elsif pg_catalog.char_length(pg_catalog.btrim(v_row_id)) > c_max_row_id_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'batch_limit_exceeded', 'severity', 'error', 'message', 'Identificador da despesa excede o limite de ' || c_max_row_id_len || ' caracteres.')
        );
      elsif exists (select 1 from _mig02_seen_row_ids sri where sri.row_id_trimmed = pg_catalog.btrim(v_row_id)) then
        v_has_dup_id_or_origin := true;
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'duplicate_row_id_in_batch', 'severity', 'error', 'message', 'Identificador de despesa duplicado no lote ("' || v_row_id || '").')
        );
      else
        insert into _mig02_seen_row_ids (row_id_trimmed) values (pg_catalog.btrim(v_row_id));
      end if;

      v_sha := pg_catalog.lower(pg_catalog.btrim(coalesce(v_prov ->> 'contentSha256', '')));
      v_sheet_idx := case when (v_prov ->> 'sheetIndex') ~ '^[0-9]+$' then (v_prov ->> 'sheetIndex')::integer else -1 end;
      v_row_num := case when (v_prov ->> 'rowNumber') ~ '^[0-9]+$' then (v_prov ->> 'rowNumber')::integer else 0 end;

      if v_sha !~ '^[0-9a-f]{64}$' or v_sheet_idx < 0 or v_row_num < 1 then
        v_origin_key := '';
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'invalid_origin_identity', 'severity', 'error', 'message', 'Identidade de origem da despesa inválida.')
        );
      else
        v_origin_key := p_company_id::text || '::' || v_sha || '::s' || v_sheet_idx::text || '::r' || v_row_num::text;
      end if;

      if pg_catalog.btrim(coalesce(v_prov ->> 'fileName', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'sheetName', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'mappingVersion', '')) = ''
        or pg_catalog.btrim(coalesce(v_prov ->> 'preparedAt', '')) = ''
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'invalid_provenance', 'severity', 'error', 'message', 'Proveniência da despesa incompleta.')
        );
      else
        begin
          perform (v_prov ->> 'preparedAt')::timestamptz;
        exception when others then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'invalid_provenance', 'severity', 'error', 'message', 'Proveniência da despesa exige preparedAt ISO válido.')
          );
        end;
      end if;

      if pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'fileName', ''))) > c_max_file_name_len
        or pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'sheetName', ''))) > c_max_sheet_name_len
        or pg_catalog.char_length(pg_catalog.btrim(coalesce(v_prov ->> 'mappingVersion', ''))) > c_max_mapping_ver_len
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'batch_limit_exceeded', 'severity', 'error', 'message', 'Metadados de proveniência da despesa excedem os limites de tamanho permitidos.')
        );
      end if;

      if v_selected and v_origin_key <> '' then
        select so.first_row_id
        into v_first_origin_row_id
        from _mig02_seen_origins so
        where so.origin_key = v_origin_key;

        if found then
          v_has_dup_id_or_origin := true;
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'duplicate_origin_in_batch', 'severity', 'error', 'message', 'Origem canônica de despesa duplicada no mesmo lote (conflita com "' || v_first_origin_row_id || '").')
          );
        else
          insert into _mig02_seen_origins (origin_key, first_row_id) values (v_origin_key, v_row_id);
        end if;
      end if;

      v_source_row_kind := coalesce(v_orig ->> 'sourceRowKind', 'expense_conference');
      if v_source_row_kind in ('control_total', 'control_subtotal', 'control_final_report', 'control_section_header', 'header', 'pre_header_title') then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'control_row_forbidden_as_expense', 'severity', 'error', 'message', 'Linhas de TOTAL, subtotal ou RELATÓRIO FINAL nunca podem ser confirmadas como despesa (CA-30).')
        );
      end if;

      v_exp_label := pg_catalog.btrim(coalesce(v_rev ->> 'label', ''));
      if pg_catalog.char_length(v_exp_label) > c_max_text_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'label', 'code', 'batch_limit_exceeded', 'severity', 'error', 'message', 'Descrição da despesa excede o limite de ' || c_max_text_len || ' caracteres.')
        );
      end if;
      if pg_catalog.char_length(coalesce(v_rev ->> 'notes', '')) > c_max_text_len then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'row', 'code', 'batch_limit_exceeded', 'severity', 'error', 'message', 'Observação da despesa excede o limite de ' || c_max_text_len || ' caracteres.')
        );
      end if;
      if v_conflict_res is not null
        and pg_catalog.jsonb_typeof(v_conflict_res -> 'acknowledgedCandidateIds') = 'array'
        and pg_catalog.jsonb_array_length(v_conflict_res -> 'acknowledgedCandidateIds') > c_max_ack_candidates
      then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'batch_limit_exceeded', 'severity', 'error', 'message', 'Lista de candidatos reconhecidos excede o limite permitido.')
        );
      end if;

      v_input_mode := coalesce(v_rev ->> 'inputMode', 'fixed_amount');
      v_scope_req := coalesce(v_rev ->> 'scopeRequest', 'legacy_period_history');
      select * into v_base_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'baseCents', c_max_safe_cents);
      if not v_base_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'baseCents', 'code', 'invalid_expense_base', 'severity', 'error', 'message', 'Base de cálculo da despesa deve ser inteiro não negativo em centavos.')
        );
      end if;

      select * into v_fixed_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'fixedAmountCents', c_max_unit_cents);
      if not v_fixed_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'fixedAmountCents', 'code', case when v_fixed_chk.is_out_of_range then 'value_out_of_range' else 'invalid_expense_amount' end, 'severity', 'error', 'message', 'Valor fixo da despesa inválido ou fora da faixa segura.')
        );
      end if;

      select * into v_bps_chk from internal.parse_migration_opt_non_neg_bigint(v_rev -> 'percentBasisPoints', c_max_percent_bps);
      if not v_bps_chk.is_ok then
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'percentBasisPoints', 'code', 'invalid_expense_percent', 'severity', 'error', 'message', 'Percentual da despesa deve ser inteiro não negativo em basis points.')
        );
      end if;

      if v_bps_chk.is_ok and v_bps_chk.parsed_value is not null and v_base_chk.is_ok and v_base_chk.parsed_value is not null then
        select * into v_pct_calc from internal.compute_migration_percent_cents(v_base_chk.parsed_value, v_bps_chk.parsed_value::integer);
        if v_pct_calc.is_overflow then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'percentBasisPoints', 'code', 'expense_calculation_overflow', 'severity', 'error', 'message', 'Cálculo percentual da despesa excedeu a faixa segura.')
          );
        else
          v_calc_exp := v_pct_calc.amount_cents;
          v_rounding_adj := v_pct_calc.rounding_adjusted;
        end if;
      end if;

      v_resolved_exp := case
        when v_input_mode = 'percentage_of_base' then v_calc_exp
        when v_fixed_chk.is_ok then v_fixed_chk.parsed_value
        else null
      end;

      v_comp_target := case
        when v_input_mode = 'percentage_with_confirmed_override' then v_calc_exp
        when (v_orig ->> 'informedAmountCents') ~ '^-?[0-9]+$' then (v_orig ->> 'informedAmountCents')::bigint
        else null
      end;
      if v_resolved_exp is not null and v_comp_target is not null then
        v_exp_div := v_resolved_exp - v_comp_target;
      end if;

      v_comp := coalesce(v_rev -> 'competence', '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb);
      v_comp_prec := coalesce(v_comp ->> 'precision', 'unknown');
      v_comp_date := null;
      v_raw_comp_year := v_comp -> 'competenceYear';
      v_raw_comp_month := v_comp -> 'competenceMonth';
      v_comp_year_valid := (
        v_raw_comp_year is null or pg_catalog.jsonb_typeof(v_raw_comp_year) = 'null'
        or (pg_catalog.jsonb_typeof(v_raw_comp_year) = 'number' and (v_raw_comp_year::text) ~ '^[0-9]+$')
      );
      v_comp_month_valid := (
        v_raw_comp_month is null or pg_catalog.jsonb_typeof(v_raw_comp_month) = 'null'
        or (pg_catalog.jsonb_typeof(v_raw_comp_month) = 'number' and (v_raw_comp_month::text) ~ '^[0-9]+$')
      );
      v_comp_year := case when v_comp_year_valid and v_raw_comp_year is not null and pg_catalog.jsonb_typeof(v_raw_comp_year) = 'number'
        then (v_raw_comp_year::text)::integer else null end;
      v_comp_month := case when v_comp_month_valid and v_raw_comp_month is not null and pg_catalog.jsonb_typeof(v_raw_comp_month) = 'number'
        then (v_raw_comp_month::text)::integer else null end;
      v_comp_key := case when v_comp_prec <> 'unknown' and v_comp_year is not null and v_comp_month is not null
        then pg_catalog.lpad(v_comp_year::text, 4, '0') || '-' || pg_catalog.lpad(v_comp_month::text, 2, '0')
        else 'unknown' end;

      -- Detecção INDEXADA de conflitos de despesa
      v_norm_label := internal.normalize_migration_text_token(v_exp_label);
      if v_origin_key <> '' then
        select *
        into v_exact_exp
        from public.legacy_period_expenses e
        where e.company_id = p_company_id
          and e.canonical_origin_key = v_origin_key;

        if found then
          v_rev_differs := (
            v_norm_label <> v_exact_exp.normalized_label
            or v_comp_prec <> v_exact_exp.date_precision
            or (v_comp ->> 'businessDate') is distinct from pg_catalog.to_char(v_exact_exp.business_date, 'YYYY-MM-DD')
            or v_comp_year is distinct from v_exact_exp.competence_year
            or v_comp_month is distinct from v_exact_exp.competence_month
            or v_resolved_exp is distinct from v_exact_exp.resolved_amount_cents
            or (case when v_bps_chk.is_ok then v_bps_chk.parsed_value::integer else null end) is distinct from v_exact_exp.percent_basis_points
          );

          v_primary_target := pg_catalog.jsonb_build_object(
            'recordId', v_exact_exp.id::text,
            'recordKind', 'legacy_expense',
            'companyId', v_exact_exp.company_id::text,
            'canonicalOriginKey', v_exact_exp.canonical_origin_key,
            'provenance', pg_catalog.jsonb_build_object(
              'fileName', v_exact_exp.file_name,
              'contentSha256', v_exact_exp.content_sha256,
              'sheetName', v_exact_exp.sheet_name,
              'sheetIndex', v_exact_exp.sheet_index,
              'rowNumber', v_exact_exp.row_number,
              'mappingVersion', v_exact_exp.mapping_version,
              'preparedAt', v_exact_exp.prepared_at,
              'importedByUserId', v_exact_exp.imported_by::text,
              'importedAt', v_exact_exp.imported_at
            ),
            'productOrLabel', v_exact_exp.label,
            'competence', pg_catalog.jsonb_build_object(
              'precision', v_exact_exp.date_precision,
              'businessDate', pg_catalog.to_char(v_exact_exp.business_date, 'YYYY-MM-DD'),
              'competenceYear', v_exact_exp.competence_year,
              'competenceMonth', v_exact_exp.competence_month
            ),
            'quantity', null,
            'unitCostCents', null,
            'unitSalePriceCents', null,
            'totalCostCents', null,
            'totalRevenueCents', null,
            'expenseAmountCents', v_exact_exp.resolved_amount_cents,
            'expensePercentBasisPoints', v_exact_exp.percent_basis_points
          );

          v_comparisons := pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('field', 'label', 'label', 'Despesa', 'incomingDisplay', coalesce(nullif(v_exp_label, ''), 'Ausente'), 'existingDisplay', v_exact_exp.label, 'comparison', case when v_norm_label = v_exact_exp.normalized_label then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'competence', 'label', 'Competência', 'incomingDisplay', internal.format_migration_competence(v_comp), 'existingDisplay', internal.format_migration_competence(v_primary_target -> 'competence'), 'comparison', case when v_comp_prec = v_exact_exp.date_precision and (v_comp ->> 'businessDate') is not distinct from pg_catalog.to_char(v_exact_exp.business_date, 'YYYY-MM-DD') and v_comp_year is not distinct from v_exact_exp.competence_year and v_comp_month is not distinct from v_exact_exp.competence_month then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'resolvedAmountCents', 'label', 'Valor', 'incomingDisplay', internal.format_migration_brl(v_resolved_exp), 'existingDisplay', internal.format_migration_brl(v_exact_exp.resolved_amount_cents), 'comparison', case when v_resolved_exp = v_exact_exp.resolved_amount_cents then 'equal' else 'different' end),
            pg_catalog.jsonb_build_object('field', 'percentBasisPoints', 'label', 'Percentual', 'incomingDisplay', internal.format_migration_percent(case when v_bps_chk.is_ok then v_bps_chk.parsed_value::integer else null end), 'existingDisplay', internal.format_migration_percent(v_exact_exp.percent_basis_points), 'comparison', case when (case when v_bps_chk.is_ok then v_bps_chk.parsed_value::integer else null end) is not distinct from v_exact_exp.percent_basis_points then 'equal' else 'different' end)
          );

          v_conflict := pg_catalog.jsonb_build_object(
            'kind', 'exact_origin_already_confirmed',
            'sourceScope', 'existing_record',
            'resolutionScope', 'per_row',
            'allowedActions', case when v_rev_differs
              then '["keep_existing_history","link_existing_pending_decision"]'::jsonb
              else '["keep_existing_history"]'::jsonb end,
            'candidateIds', pg_catalog.jsonb_build_array('existing:' || v_exact_exp.id::text),
            'revisionDiffersFromExisting', v_rev_differs,
            'existingRecord', v_primary_target,
            'similarRecords', '[]'::jsonb,
            'intraBatchSimilarRows', '[]'::jsonb,
            'fieldComparisons', v_comparisons,
            'message', 'Esta despesa já foi importada em ' || v_exact_exp.imported_at::text || ' de "' || v_exact_exp.file_name || '" (origem idêntica).'
          );
        elsif pg_catalog.char_length(v_norm_label) > 0 and v_comp_prec <> 'unknown' and v_comp_year is not null and v_comp_month is not null then
          select coalesce(
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'recordId', e.id::text,
                'recordKind', 'legacy_expense',
                'companyId', e.company_id::text,
                'canonicalOriginKey', e.canonical_origin_key,
                'provenance', pg_catalog.jsonb_build_object(
                  'fileName', e.file_name,
                  'contentSha256', e.content_sha256,
                  'sheetName', e.sheet_name,
                  'sheetIndex', e.sheet_index,
                  'rowNumber', e.row_number,
                  'mappingVersion', e.mapping_version,
                  'preparedAt', e.prepared_at,
                  'importedByUserId', e.imported_by::text,
                  'importedAt', e.imported_at
                ),
                'productOrLabel', e.label,
                'competence', pg_catalog.jsonb_build_object(
                  'precision', e.date_precision,
                  'businessDate', pg_catalog.to_char(e.business_date, 'YYYY-MM-DD'),
                  'competenceYear', e.competence_year,
                  'competenceMonth', e.competence_month
                ),
                'quantity', null,
                'unitCostCents', null,
                'unitSalePriceCents', null,
                'totalCostCents', null,
                'totalRevenueCents', null,
                'expenseAmountCents', e.resolved_amount_cents,
                'expensePercentBasisPoints', e.percent_basis_points
              )
              order by e.id::text collate "C"
            ),
            '[]'::jsonb
          )
          into v_sim_records
          from public.legacy_period_expenses e
          where e.company_id = p_company_id
            and e.normalized_label = v_norm_label
            and e.competence_year = v_comp_year
            and e.competence_month = v_comp_month
            and e.content_sha256 <> v_sha;

          select coalesce(
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'candidateId', 'batch:' || pg_catalog.btrim(p.row_id),
                'rowId', p.row_id,
                'rowKind', 'expense',
                'canonicalOriginKey', p.origin_key,
                'provenance', p.provenance,
                'productOrLabel', p.label_display,
                'competence', p.competence,
                'quantity', null,
                'unitCostCents', null,
                'unitSalePriceCents', null,
                'expenseAmountCents', p.resolved_cents,
                'expensePercentBasisPoints', p.percent_bps
              )
              order by p.row_id collate "C"
            ),
            '[]'::jsonb
          )
          into v_intra_rows
          from _mig02_competing_expenses p
          where p.norm_label = v_norm_label
            and p.row_id <> v_row_id
            and p.content_sha256 <> v_sha
            and p.comp_prec <> 'unknown'
            and p.comp_year = v_comp_year
            and p.comp_month = v_comp_month;

          if pg_catalog.jsonb_array_length(v_sim_records) > 0 or pg_catalog.jsonb_array_length(v_intra_rows) > 0 then
            v_source_scope := case
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 and pg_catalog.jsonb_array_length(v_intra_rows) > 0 then 'existing_and_intra_batch'
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 then 'existing_record'
              else 'intra_batch_cross_file'
            end;

            select coalesce(pg_catalog.array_agg(cid order by cid collate "C"), array[]::text[])
            into v_cand_ids
            from (
              select 'existing:' || pg_catalog.btrim(sr ->> 'recordId') as cid
              from pg_catalog.jsonb_array_elements(v_sim_records) as sr
              union
              select pg_catalog.btrim(ir ->> 'candidateId') as cid
              from pg_catalog.jsonb_array_elements(v_intra_rows) as ir
            ) all_cids;

            v_primary_target := case
              when pg_catalog.jsonb_array_length(v_sim_records) > 0 then v_sim_records -> 0
              else v_intra_rows -> 0
            end;

            v_rev_differs := (
              v_norm_label <> internal.normalize_migration_text_token(coalesce(v_primary_target ->> 'productOrLabel', ''))
              or v_comp_prec <> coalesce(v_primary_target #>> '{competence,precision}', 'unknown')
              or (v_comp ->> 'businessDate') is distinct from (v_primary_target #>> '{competence,businessDate}')
              or v_comp_year::text is distinct from (v_primary_target #>> '{competence,competenceYear}')
              or v_comp_month::text is distinct from (v_primary_target #>> '{competence,competenceMonth}')
              or v_resolved_exp::text is distinct from (v_primary_target ->> 'expenseAmountCents')
              or (case when v_bps_chk.is_ok then v_bps_chk.parsed_value::text else null end) is distinct from (v_primary_target ->> 'expensePercentBasisPoints')
            );

            v_comparisons := pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('field', 'label', 'label', 'Despesa', 'incomingDisplay', coalesce(nullif(v_exp_label, ''), 'Ausente'), 'existingDisplay', coalesce(v_primary_target ->> 'productOrLabel', 'Ausente'), 'comparison', case when v_norm_label = internal.normalize_migration_text_token(coalesce(v_primary_target ->> 'productOrLabel', '')) then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'competence', 'label', 'Competência', 'incomingDisplay', internal.format_migration_competence(v_comp), 'existingDisplay', internal.format_migration_competence(v_primary_target -> 'competence'), 'comparison', case when v_comp_prec = coalesce(v_primary_target #>> '{competence,precision}', 'unknown') and (v_comp ->> 'businessDate') is not distinct from (v_primary_target #>> '{competence,businessDate}') and v_comp_year::text is not distinct from (v_primary_target #>> '{competence,competenceYear}') and v_comp_month::text is not distinct from (v_primary_target #>> '{competence,competenceMonth}') then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'resolvedAmountCents', 'label', 'Valor', 'incomingDisplay', internal.format_migration_brl(v_resolved_exp), 'existingDisplay', internal.format_migration_brl(case when (v_primary_target ->> 'expenseAmountCents') ~ '^-?[0-9]+$' then (v_primary_target ->> 'expenseAmountCents')::bigint else null end), 'comparison', case when v_resolved_exp::text is not distinct from (v_primary_target ->> 'expenseAmountCents') then 'equal' else 'different' end),
              pg_catalog.jsonb_build_object('field', 'percentBasisPoints', 'label', 'Percentual', 'incomingDisplay', internal.format_migration_percent(case when v_bps_chk.is_ok then v_bps_chk.parsed_value::integer else null end), 'existingDisplay', internal.format_migration_percent(case when (v_primary_target ->> 'expensePercentBasisPoints') ~ '^-?[0-9]+$' then (v_primary_target ->> 'expensePercentBasisPoints')::integer else null end), 'comparison', case when (case when v_bps_chk.is_ok then v_bps_chk.parsed_value::text else null end) is not distinct from (v_primary_target ->> 'expensePercentBasisPoints') then 'equal' else 'different' end)
            );

            v_conflict := pg_catalog.jsonb_build_object(
              'kind', 'similar_cross_file_record',
              'sourceScope', v_source_scope,
              'resolutionScope', 'per_row',
              'allowedActions', '["import_as_distinct_occurrence","discard_as_same_record","keep_in_review_decide_later","link_existing_pending_decision"]'::jsonb,
              'candidateIds', pg_catalog.to_jsonb(v_cand_ids),
              'revisionDiffersFromExisting', v_rev_differs,
              'existingRecord', null,
              'similarRecords', v_sim_records,
              'intraBatchSimilarRows', v_intra_rows,
              'fieldComparisons', v_comparisons,
              'message', 'Despesa semelhante encontrada em outro arquivo. Escolha explicitamente como tratar esta ocorrência.'
            );
          end if;
        end if;
      end if;

      v_action := coalesce(v_conflict_res ->> 'action', '');
      v_require_period := v_selected and v_disposition = 'confirm_legacy_expense'
        and not (coalesce(v_conflict ->> 'kind', '') = 'similar_cross_file_record' and v_action in ('discard_as_same_record', 'keep_in_review_decide_later'))
        and not (coalesce(v_conflict ->> 'kind', '') = 'exact_origin_already_confirmed' and not coalesce((v_conflict ->> 'revisionDiffersFromExisting')::boolean, false) and (v_action = '' or v_action = 'keep_existing_history'));

      if v_comp_prec = 'unknown' then
        if (v_comp ->> 'businessDate') is not null
          or (v_raw_comp_year is not null and pg_catalog.jsonb_typeof(v_raw_comp_year) <> 'null')
          or (v_raw_comp_month is not null and pg_catalog.jsonb_typeof(v_raw_comp_month) <> 'null')
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Estado temporal "unknown" não pode informar data ou competência.')
          );
        elsif v_require_period then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'missing_competence_period', 'severity', 'error', 'message', 'Competência ausente para a despesa.')
          );
        end if;
      elsif v_comp_prec = 'month_only' then
        if (v_comp ->> 'businessDate') is not null
          or not v_comp_year_valid or not v_comp_month_valid
          or v_comp_year is null or v_comp_year not between 1970 and 2100
          or v_comp_month is null or v_comp_month not between 1 and 12
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Competência mensal da despesa inválida (nunca informe dia fictício).')
          );
        end if;
      elsif v_comp_prec = 'exact_date' then
        v_comp_date_txt := v_comp ->> 'businessDate';
        if v_comp_date_txt is null or v_comp_date_txt !~ '^\d{4}-\d{2}-\d{2}$' or not v_comp_year_valid or not v_comp_month_valid then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Data de negócio inválida para a despesa.')
          );
        else
          begin
            v_comp_date := v_comp_date_txt::date;
            if pg_catalog.to_char(v_comp_date, 'YYYY-MM-DD') <> v_comp_date_txt
              or extract(year from v_comp_date)::integer not between 1970 and 2100
            then
              raise exception 'invalid calendar date';
            end if;
            if (v_comp_year is not null and v_comp_year <> extract(year from v_comp_date)::integer)
              or (v_comp_month is not null and v_comp_month <> extract(month from v_comp_date)::integer)
            then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'competenceYear/competenceMonth diverge de businessDate.')
              );
            elsif v_comp_date > v_today then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'future_business_date_not_allowed', 'severity', 'error', 'message', 'Data da despesa (' || v_comp_date_txt || ') não pode ser posterior à data atual da empresa (' || v_today_iso || ').')
              );
            else
              v_comp_year := extract(year from v_comp_date)::integer;
              v_comp_month := extract(month from v_comp_date)::integer;
              v_comp_key := pg_catalog.lpad(v_comp_year::text, 4, '0') || '-' || pg_catalog.lpad(v_comp_month::text, 2, '0');
            end if;
          exception when others then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Data de negócio inválida para a despesa.')
            );
          end;
        end if;
      else
        v_errors := v_errors || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'competence', 'code', 'invalid_competence_date', 'severity', 'error', 'message', 'Precisão temporal inválida.')
        );
      end if;

      v_was_revised := (
        pg_catalog.btrim(coalesce(v_orig ->> 'label', '')) <> v_exp_label
        or (v_orig -> 'percentBasisPoints') is distinct from (v_rev -> 'percentBasisPoints')
        or (v_orig -> 'baseCents') is distinct from (v_rev -> 'baseCents')
        or ((v_rev -> 'fixedAmountCents') is not null and pg_catalog.jsonb_typeof(v_rev -> 'fixedAmountCents') <> 'null' and (v_rev -> 'fixedAmountCents') is distinct from (v_orig -> 'informedAmountCents'))
      );

      if not v_selected then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'excluded_from_selection' end;
      elsif coalesce(v_conflict ->> 'kind', '') = 'exact_origin_already_confirmed' then
        if v_action = 'link_existing_pending_decision' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'pending_decision_scope', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'existing_record_link_or_merge_pending_d11_d18', 'message', 'Revisão ou vínculo sobre despesa legada já confirmada aguarda D-11/D-18.')
          );
        elsif v_action <> '' and v_action <> 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'invalid_conflict_action', 'severity', 'error', 'message', 'Origem idêntica já confirmada não pode gerar nova despesa.')
          );
        elsif coalesce((v_conflict ->> 'revisionDiffersFromExisting')::boolean, false) and v_action <> 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'same_origin_revision_pending_decision', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'same_origin_revision_policy_pending_d11_d18', 'message', 'Valores revisados da despesa diferem do histórico já confirmado para a mesma origem.')
          );
        end if;
        v_review_state := case
          when exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') in ('pending_decision_scope', 'same_origin_revision_pending_decision')) then 'pending_decision_blocked'
          when pg_catalog.jsonb_array_length(v_errors) > 0 then 'conflict_unresolved'
          else 'already_existing_same_origin'
        end;
      elsif coalesce(v_conflict ->> 'kind', '') = 'similar_cross_file_record' and v_disposition = 'confirm_legacy_expense' then
        select coalesce(pg_catalog.array_agg(pg_catalog.btrim(c)), array[]::text[])
        into v_ack_ids
        from pg_catalog.jsonb_array_elements_text(coalesce(v_conflict_res -> 'acknowledgedCandidateIds', '[]'::jsonb)) as c;
        select coalesce(pg_catalog.array_agg(c), array[]::text[])
        into v_cand_ids
        from pg_catalog.jsonb_array_elements_text(v_conflict -> 'candidateIds') as c;
        v_ack_ok := pg_catalog.array_length(v_ack_ids, 1) is not null and v_ack_ids @> v_cand_ids;

        if v_action = '' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'similarity_conflict_unresolved', 'severity', 'error', 'message', 'Despesa semelhante encontrada em outro arquivo. Decida explicitamente antes de confirmar.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'link_existing_pending_decision' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'pending_decision_scope', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'existing_record_link_or_merge_pending_d11_d18', 'message', 'Vínculo ou mesclagem de despesa aguarda D-11/D-18.')
          );
          v_review_state := 'pending_decision_blocked';
        elsif v_action = 'keep_existing_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'invalid_conflict_action', 'severity', 'error', 'message', 'Ação keep_existing_history aplica-se apenas a origem idêntica.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action in ('import_as_distinct_occurrence', 'discard_as_same_record') and not v_ack_ok then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'conflict_candidates_changed', 'severity', 'error', 'message', 'A decisão de conflito da despesa precisa reconhecer todos os candidatos semelhantes atualmente exibidos.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'keep_in_review_decide_later'
          and (v_conflict_res ? 'acknowledgedCandidateIds')
          and pg_catalog.jsonb_typeof(v_conflict_res -> 'acknowledgedCandidateIds') = 'array'
          and not v_ack_ok
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'conflictResolution', 'code', 'conflict_candidates_changed', 'severity', 'error', 'message', 'O conjunto de despesas semelhantes mudou desde a última revisão.')
          );
          v_review_state := 'conflict_unresolved';
        elsif v_action = 'discard_as_same_record' then
          v_effective_disposition := 'ignore';
          v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'ignored' end;
        elsif v_action = 'keep_in_review_decide_later' then
          v_effective_disposition := 'keep_in_review';
          v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'pending_review' end;
        else
          v_review_state := '';
        end if;
      elsif v_disposition = 'ignore' then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'ignored' end;
      elsif v_disposition = 'keep_in_review' then
        v_review_state := case when pg_catalog.jsonb_array_length(v_errors) > 0 then 'validation_error' else 'pending_review' end;
      else
        v_review_state := '';
      end if;

      if v_review_state = '' then
        if v_scope_req <> 'legacy_period_history' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'scope', 'code', 'pending_decision_scope', 'severity', 'error', 'pendingDecisionId', 'D-11_D-18', 'scopeGuardReason', 'expense_operational_scope_pending_d11_d18', 'message', 'Escopo operacional ou consolidação de despesa depende de D-11/D-18.')
          );
        end if;
        if v_exp_label = '' or v_norm_label = '' then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'label', 'code', 'missing_expense_label', 'severity', 'error', 'message', 'Informe a descrição da despesa antes de confirmar.')
          );
        end if;

        if v_input_mode = 'fixed_amount' then
          if (v_rev -> 'percentBasisPoints') is not null and pg_catalog.jsonb_typeof(v_rev -> 'percentBasisPoints') <> 'null' then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'inputMode', 'code', 'expense_mode_conflict_requires_single_choice', 'severity', 'error', 'message', 'Despesa gera apenas 1 registro (CA-30).')
            );
          end if;
          if v_fixed_chk.is_ok then
            if v_fixed_chk.parsed_value is null then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'fixedAmountCents', 'code', 'missing_expense_amount', 'severity', 'error', 'message', 'Informe o valor fixo da despesa em centavos.')
              );
            elsif v_fixed_chk.parsed_value = 0 and not coalesce((v_rev #>> '{zeroConfirmations,fixedAmountZeroConfirmed}')::boolean, false) then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'fixedAmountCents', 'code', 'explicit_zero_expense_requires_confirmation', 'severity', 'error', 'message', 'Despesa com valor R$ 0,00 exige confirmação explícita nesta linha.')
              );
            end if;
          end if;
        elsif v_input_mode = 'percentage_of_base' then
          if (v_rev -> 'fixedAmountCents') is not null and pg_catalog.jsonb_typeof(v_rev -> 'fixedAmountCents') <> 'null' then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'inputMode', 'code', 'expense_mode_conflict_requires_single_choice', 'severity', 'error', 'message', 'Modo percentual não aceita valor fixo simultâneo sem override explícito.')
            );
          end if;
          if v_bps_chk.is_ok then
            if v_bps_chk.parsed_value is null then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'percentBasisPoints', 'code', 'missing_expense_percent', 'severity', 'error', 'message', 'Informe o percentual da despesa.')
              );
            elsif v_bps_chk.parsed_value = 0 and not coalesce((v_rev #>> '{zeroConfirmations,percentZeroConfirmed}')::boolean, false) then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'percentBasisPoints', 'code', 'explicit_zero_expense_requires_confirmation', 'severity', 'error', 'message', 'Despesa com percentual 0,00% exige confirmação explícita nesta linha.')
              );
            end if;
          end if;
          if coalesce(v_rev ->> 'baseKind', '') not in ('selected_sales_revenue', 'sheet_calculated_revenue', 'sheet_control_revenue', 'manual_confirmed_base')
            or not v_base_chk.is_ok or v_base_chk.parsed_value is null
          then
            v_errors := v_errors || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', case when coalesce(v_rev ->> 'baseKind', '') = '' then 'baseKind' else 'baseCents' end, 'code', 'missing_expense_base', 'severity', 'error', 'message', 'Escolha explicitamente a base de cálculo e confirme o valor-base.')
            );
          end if;
        elsif v_input_mode = 'percentage_with_confirmed_override' then
          if v_fixed_chk.is_ok then
            if v_fixed_chk.parsed_value is null then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'fixedAmountCents', 'code', 'missing_expense_amount', 'severity', 'error', 'message', 'Modo override exige valor final confirmado em R$.')
              );
            elsif v_fixed_chk.parsed_value = 0 and not coalesce((v_rev #>> '{zeroConfirmations,fixedAmountZeroConfirmed}')::boolean, false) then
              v_errors := v_errors || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'fixedAmountCents', 'code', 'explicit_zero_expense_requires_confirmation', 'severity', 'error', 'message', 'Despesa com valor final R$ 0,00 exige confirmação explícita nesta linha.')
              );
            end if;
          end if;
        else
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'inputMode', 'code', 'invalid_expense_amount', 'severity', 'error', 'message', 'Modo de entrada da despesa inválido.')
          );
        end if;

        if v_exp_div is not null and v_exp_div <> 0 and not coalesce((v_rev ->> 'divergenceConfirmed')::boolean, false) then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'acceptance', 'code', 'expense_divergence_requires_confirmation', 'severity', 'error', 'message', 'Há divergência entre valor calculado e informado/cache da despesa.')
          );
        end if;
        if not coalesce((v_rev ->> 'acceptedByUser')::boolean, false) then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'expense', 'field', 'acceptance', 'code', 'expense_acceptance_required', 'severity', 'error', 'message', 'A conferência da despesa exige aceite explícito nesta linha (CA-30).')
          );
        end if;

        if exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') = 'pending_decision_scope') then
          v_review_state := 'pending_decision_blocked';
        elsif exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') in ('similarity_conflict_unresolved', 'conflict_candidates_changed', 'invalid_conflict_action')) then
          v_review_state := 'conflict_unresolved';
        elsif pg_catalog.jsonb_array_length(v_errors) > 0
          and not exists (select 1 from pg_catalog.jsonb_array_elements(v_errors) e where (e ->> 'code') <> 'explicit_zero_expense_requires_confirmation')
        then
          v_review_state := 'zero_confirmation_required';
        elsif pg_catalog.jsonb_array_length(v_errors) > 0 then
          v_review_state := 'validation_error';
        else
          v_review_state := case when v_was_revised then 'revised_ready' else 'ready_to_confirm' end;
        end if;
      end if;

      if v_has_dup_id_or_origin then
        v_review_state := 'validation_error';
      end if;

      insert into _mig02_competence_buckets (competence_key, precision, competence_year, competence_month, day_recorded)
      values (
        v_comp_key,
        case when v_comp_prec in ('exact_date', 'month_only', 'unknown') then v_comp_prec else 'unknown' end,
        case when v_comp_key = 'unknown' then null else v_comp_year end,
        case when v_comp_key = 'unknown' then null else v_comp_month end,
        (v_comp_prec = 'exact_date')
      )
      on conflict (competence_key) do update set
        day_recorded = _mig02_competence_buckets.day_recorded or excluded.day_recorded,
        precision = case
          when _mig02_competence_buckets.precision = 'exact_date' and excluded.precision = 'month_only' then 'month_only'
          else _mig02_competence_buckets.precision
        end;

      if v_conflict is not null then
        v_conflicts_total := v_conflicts_total + 1;
        if v_review_state = 'conflict_unresolved' then
          v_conflicts_unresolved := v_conflicts_unresolved + 1;
        elsif (v_conflict ->> 'kind') = 'similar_cross_file_record'
          and v_action = 'import_as_distinct_occurrence'
          and v_review_state in ('ready_to_confirm', 'revised_ready')
        then
          v_conflicts_resolved_distinct := v_conflicts_resolved_distinct + 1;
        end if;
      end if;

      if not v_selected then
        v_unselected_in_payload := v_unselected_in_payload + 1;
      else
        v_total_selected := v_total_selected + 1;
        if v_review_state in ('ready_to_confirm', 'revised_ready') then
          v_expenses_ready := v_expenses_ready + 1;
          if v_fixed_chk.is_ok and v_fixed_chk.parsed_value = 0 and coalesce((v_rev #>> '{zeroConfirmations,fixedAmountZeroConfirmed}')::boolean, false) then
            v_confirmed_zero_fields := v_confirmed_zero_fields + 1;
          end if;
          if v_bps_chk.is_ok and v_bps_chk.parsed_value = 0 and coalesce((v_rev #>> '{zeroConfirmations,percentZeroConfirmed}')::boolean, false) then
            v_confirmed_zero_fields := v_confirmed_zero_fields + 1;
          end if;
          v_total_expenses := v_total_expenses + coalesce(v_resolved_exp, 0);
          update _mig02_competence_buckets set
            exp_confirmed = exp_confirmed + 1,
            exp_total = exp_total + coalesce(v_resolved_exp, 0)
          where competence_key = v_comp_key;
        elsif v_review_state = 'pending_review' then
          v_expenses_in_review := v_expenses_in_review + 1;
          update _mig02_competence_buckets set exp_kept_in_review = exp_kept_in_review + 1 where competence_key = v_comp_key;
        elsif v_review_state = 'ignored' then
          v_expenses_ignored := v_expenses_ignored + 1;
          update _mig02_competence_buckets set exp_ignored = exp_ignored + 1 where competence_key = v_comp_key;
        elsif v_review_state = 'already_existing_same_origin' then
          v_expenses_already_existing := v_expenses_already_existing + 1;
          update _mig02_competence_buckets set exp_already_existing = exp_already_existing + 1 where competence_key = v_comp_key;
        else
          v_expenses_blocked := v_expenses_blocked + 1;
        end if;
      end if;

      if pg_catalog.jsonb_array_length(v_errors) > 0 then
        insert into _mig02_field_errors (err_json)
        select e from pg_catalog.jsonb_array_elements(v_errors) with ordinality as t(e, ord) order by ord;
        v_has_blocking_field_err := true;
      end if;

      insert into _mig02_eval_expenses (row_order, row_id, eval_json, ctx_json)
      values (
        v_idx,
        v_row_id,
        pg_catalog.jsonb_build_object(
          'rowId', v_row_id,
          'canonicalOriginKey', v_origin_key,
          'selected', v_selected,
          'disposition', v_effective_disposition,
          'reviewState', v_review_state,
          'wasRevisedByUser', v_was_revised,
          'singleRecordGuarantee', true,
          'cashImpactStatus', 'not_paid_not_cash',
          'calculatedAmountCents', v_calc_exp,
          'resolvedAmountCents', v_resolved_exp,
          'divergenceCents', v_exp_div,
          'roundingAdjusted', v_rounding_adj,
          'conflict', v_conflict,
          'fieldErrors', v_errors,
          'effects', pg_catalog.jsonb_build_object(
            'affectsLegacyHistory', (v_review_state in ('ready_to_confirm', 'revised_ready')),
            'createsCashEntry', false,
            'createsStockItem', false,
            'createsOperationalSale', false,
            'createsWarranty', false,
            'turnoverEligible', false
          )
        ),
        pg_catalog.jsonb_build_object(
          'rowId', v_row_id,
          'canonicalOriginKey', v_origin_key,
          'conflict', case when v_conflict is null then null else pg_catalog.jsonb_build_object(
            'kind', v_conflict -> 'kind',
            'sourceScope', v_conflict -> 'sourceScope',
            'candidateIds', v_conflict -> 'candidateIds',
            'revisionDiffersFromExisting', v_conflict -> 'revisionDiffersFromExisting',
            'existingRecord', case when (v_conflict -> 'existingRecord') is null or pg_catalog.jsonb_typeof(v_conflict -> 'existingRecord') = 'null' then null else pg_catalog.jsonb_build_object(
              'recordId', v_conflict #> '{existingRecord,recordId}',
              'canonicalOriginKey', v_conflict #> '{existingRecord,canonicalOriginKey}',
              'productOrLabel', v_conflict #> '{existingRecord,productOrLabel}',
              'competence', v_conflict #> '{existingRecord,competence}',
              'quantity', null,
              'unitCostCents', null,
              'unitSalePriceCents', null,
              'expenseAmountCents', v_conflict #> '{existingRecord,expenseAmountCents}',
              'expensePercentBasisPoints', v_conflict #> '{existingRecord,expensePercentBasisPoints}'
            ) end
          ) end
        )
      );
    end loop;
  end if;

  if v_total_selected = 0 and pg_catalog.jsonb_array_length(v_batch_errors) = 0 then
    v_batch_errors := v_batch_errors || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'rowId', null, 'rowKind', 'batch', 'field', 'batch',
        'code', 'empty_batch_selection', 'severity', 'error',
        'message', 'Selecione ao menos uma linha ou despesa para revisar e confirmar o lote.'
      )
    );
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'competenceKey', b.competence_key,
        'precision', b.precision,
        'competenceYear', b.competence_year,
        'competenceMonth', b.competence_month,
        'dayRecorded', b.day_recorded,
        'salesConfirmedCount', b.sales_confirmed,
        'salesKeptInReviewCount', b.sales_kept_in_review,
        'salesIgnoredCount', b.sales_ignored,
        'salesAlreadyExistingCount', b.sales_already_existing,
        'salesExcludedCount', b.sales_excluded,
        'salesMissingCostCount', b.sales_missing_cost,
        'salesMissingQuantityCount', b.sales_missing_qty,
        'salesConfirmedZeroCostCount', b.sales_zero_cost,
        'salesConfirmedZeroSalePriceCount', b.sales_zero_price,
        'salesTotalCostAggregateCents', b.sales_total_cost::text,
        'salesTotalRevenueAggregateCents', b.sales_total_rev::text,
        'salesTotalQuantity', b.sales_total_qty,
        'expensesConfirmedCount', b.exp_confirmed,
        'expensesKeptInReviewCount', b.exp_kept_in_review,
        'expensesIgnoredCount', b.exp_ignored,
        'expensesAlreadyExistingCount', b.exp_already_existing,
        'expensesTotalAggregateCents', b.exp_total::text
      )
      order by (case when b.competence_key = 'unknown' then 1 else 0 end), b.competence_key collate "C"
    ),
    '[]'::jsonb
  )
  into v_by_competence
  from _mig02_competence_buckets b;

  v_effect_summary := pg_catalog.jsonb_build_object(
    'currencyCode', 'BRL',
    'totalSubmittedSalesRows', v_sales_count,
    'totalSubmittedExpenseRows', v_expense_count,
    'unselectedCandidateRowsCount', coalesce(p_unselected_count, 0) + v_unselected_in_payload,
    'salesReadyToConfirmCount', v_sales_ready,
    'salesKeptInReviewCount', v_sales_in_review,
    'salesIgnoredCount', v_sales_ignored,
    'salesAlreadyExistingCount', v_sales_already_existing,
    'salesBlockedCount', v_sales_blocked,
    'expensesReadyToConfirmCount', v_expenses_ready,
    'expensesKeptInReviewCount', v_expenses_in_review,
    'expensesIgnoredCount', v_expenses_ignored,
    'expensesAlreadyExistingCount', v_expenses_already_existing,
    'expensesBlockedCount', v_expenses_blocked,
    'conflictsTotalCount', v_conflicts_total,
    'conflictsUnresolvedCount', v_conflicts_unresolved,
    'conflictsResolvedAsDistinctCount', v_conflicts_resolved_distinct,
    'confirmedZeroFieldsCount', v_confirmed_zero_fields,
    'totalSalesCostAggregateCents', v_total_sales_cost::text,
    'totalSalesRevenueAggregateCents', v_total_sales_revenue::text,
    'totalSalesQuantity', v_total_sales_qty,
    'totalExpensesAggregateCents', v_total_expenses::text,
    'byCompetence', v_by_competence,
    'nonEffects', pg_catalog.jsonb_build_object(
      'createsCashEntries', false,
      'createsStockItems', false,
      'createsOperationalSales', false,
      'createsWarranties', false,
      'altersOperationalProfit', false,
      'recordsDayWhenMonthOnly', false
    )
  );

  select coalesce(pg_catalog.jsonb_agg(es.eval_json order by es.row_order), '[]'::jsonb),
         coalesce(pg_catalog.jsonb_agg(es.ctx_json order by es.row_id collate "C"), '[]'::jsonb)
  into v_evaluated_sales, v_sales_contexts
  from _mig02_eval_sales es;

  select coalesce(pg_catalog.jsonb_agg(ee.eval_json order by ee.row_order), '[]'::jsonb),
         coalesce(pg_catalog.jsonb_agg(ee.ctx_json order by ee.row_id collate "C"), '[]'::jsonb)
  into v_evaluated_expenses, v_expense_contexts
  from _mig02_eval_expenses ee;

  select coalesce(pg_catalog.jsonb_agg(fe.err_json order by fe.err_seq), '[]'::jsonb)
  into v_all_field_errors
  from _mig02_field_errors fe;

  -- Hashes canônicos com paridade bit-a-bit com TypeScript
  v_canonical_content := internal.canonicalize_migration_content_jsonb(
    p_company_id, p_audit_files, p_sales_rows, p_expense_rows, coalesce(p_unselected_count, 0)
  );
  v_content_hash := internal.compute_migration_sha256_hex(
    internal.canonical_json_text(v_canonical_content)
  );

  v_context_json := pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-02-contract.v1',
    'companyId', p_company_id::text,
    'serverBusinessDate', v_today_iso,
    'serverTimezone', v_timezone,
    'salesContexts', v_sales_contexts,
    'expenseContexts', v_expense_contexts
  );
  v_context_hash := internal.compute_migration_sha256_hex(
    internal.canonical_json_text(v_context_json)
  );
  v_review_version := v_content_hash || '.' || v_context_hash;
  v_can_confirm := (pg_catalog.jsonb_array_length(v_batch_errors) = 0 and not v_has_blocking_field_err);

  return pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-02-contract.v1',
    'companyId', p_company_id::text,
    'contentHash', v_content_hash,
    'reviewContextHash', v_context_hash,
    'reviewVersion', v_review_version,
    'resolvedServerBusinessDate', v_today_iso,
    'canConfirm', v_can_confirm,
    'salesRows', v_evaluated_sales,
    'expenseRows', v_evaluated_expenses,
    'fieldErrors', v_all_field_errors,
    'batchErrors', v_batch_errors,
    'effectSummary', v_effect_summary,
    'pendingPolicies', pg_catalog.jsonb_build_object(
      'consolidationWithOperational', 'pending_d11_d18_approval',
      'expenseOperationalScope', 'pending_d11_d18_approval',
      'ongoingOperationLinkPolicy', 'pending_d11_d18_approval',
      'existingRecordLinkOrMergePolicy', 'pending_d11_d18_approval',
      'batchReversalPolicy', 'pending_d11_d18_approval',
      'bulkZeroConfirmationPolicy', 'pending_product_decision',
      'reportExportPolicy', 'pending_product_decision',
      'expenseDefaultBasePolicy', 'explicit_user_choice_no_silent_default',
      'initialStockOpeningScope', 'deferred_to_mig03',
      'patrimonySnapshotsScope', 'deferred_to_mig04'
    )
  );
end;
$$;

revoke all on function internal.evaluate_migration_batch_review(uuid, jsonb, jsonb, jsonb, integer)
  from public, anon, authenticated;

-- =============================================================================
-- 4. RPCs públicas autorizadas da MIG-02
-- =============================================================================

create or replace function public.review_migration_batch(
  p_company_id uuid,
  p_audit_files jsonb,
  p_sales_rows jsonb,
  p_expense_rows jsonb,
  p_unselected_candidate_rows_count integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
begin
  v_actor_user_id := auth.uid();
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
      and m.status = 'active'
  ) then
    raise exception 'active company membership required for migration review'
      using errcode = '42501';
  end if;

  return internal.evaluate_migration_batch_review(
    p_company_id,
    p_audit_files,
    p_sales_rows,
    p_expense_rows,
    coalesce(p_unselected_candidate_rows_count, 0)
  );
end;
$$;

revoke all on function public.review_migration_batch(uuid, jsonb, jsonb, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.review_migration_batch(uuid, jsonb, jsonb, jsonb, integer)
  to authenticated;

create or replace function public.confirm_migration_batch(
  p_company_id uuid,
  p_idempotency_key text,
  p_expected_review_version text,
  p_user_confirmed_effect boolean,
  p_audit_files jsonb,
  p_sales_rows jsonb,
  p_expense_rows jsonb,
  p_unselected_candidate_rows_count integer default 0
)
returns table (
  replayed boolean,
  execution_id uuid,
  response_payload jsonb
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_expected_version text;
  v_expected_content_hash text;
  v_expected_context_hash text;
  v_canonical_content jsonb;
  v_request_payload jsonb;
  v_begin record;
  v_live_review jsonb;
  v_live_content_hash text;
  v_live_context_hash text;
  v_live_version text;
  v_conflicting_ids text;
  v_first_pending jsonb;
  v_batch_id uuid;
  v_confirmed_at timestamptz;
  v_idx integer;
  v_raw_row jsonb;
  v_eval_row jsonb;
  v_expected_origin_key text;
  v_row_outcomes jsonb := '[]'::jsonb;
  v_expense_outcomes jsonb := '[]'::jsonb;
  v_created_sale_id uuid;
  v_created_exp_id uuid;
  v_existing_rec_id uuid;
  v_outcome_status text;
  v_reason text;
  v_prov jsonb;
  v_rev jsonb;
  v_comp jsonb;
  v_comp_date date;
  v_comp_year integer;
  v_comp_month integer;
  v_norm_comp jsonb;
  v_audit_prov jsonb;
  v_response jsonb;
begin
  v_actor_user_id := auth.uid();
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
      and m.status = 'active'
  ) then
    raise exception 'active company membership required to confirm migration batch'
      using errcode = '42501';
  end if;

  if coalesce(p_user_confirmed_effect, false) <> true then
    raise exception 'effect_confirmation_required: confirme que revisou o efeito somente histórico'
      using errcode = '22023';
  end if;

  v_expected_version := pg_catalog.lower(pg_catalog.btrim(coalesce(p_expected_review_version, '')));
  if v_expected_version !~ '^[0-9a-f]{64}\.[0-9a-f]{64}$' then
    raise exception 'review_version_mismatch: versão de revisão inválida ou ausente'
      using errcode = 'P0413';
  end if;
  v_expected_content_hash := pg_catalog.split_part(v_expected_version, '.', 1);
  v_expected_context_hash := pg_catalog.split_part(v_expected_version, '.', 2);

  if p_audit_files is null or pg_catalog.jsonb_typeof(p_audit_files) <> 'array'
    or p_sales_rows is null or pg_catalog.jsonb_typeof(p_sales_rows) <> 'array'
    or p_expense_rows is null or pg_catalog.jsonb_typeof(p_expense_rows) <> 'array'
  then
    raise exception 'audit_files, sales_rows and expense_rows must be JSON arrays'
      using errcode = '22023';
  end if;

  if pg_catalog.jsonb_array_length(p_sales_rows) > 2000
    or pg_catalog.jsonb_array_length(p_expense_rows) > 500
    or pg_catalog.jsonb_array_length(p_audit_files) > 24
  then
    raise exception 'batch_limit_exceeded: lote excede limites máximos permitidos'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_audit_files) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_sales_rows) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_expense_rows) as elem
    where pg_catalog.jsonb_typeof(elem) <> 'object'
  ) then
    raise exception 'audit_files, sales_rows and expense_rows elements must be JSON objects'
      using errcode = '22023';
  end if;

  -- 1. Construir payload canônico puro do pedido e checar replay/idempotência ANTES
  --    de reler o estado vivo do banco (retry já confirmado nunca invalida pelo próprio commit!).
  v_canonical_content := internal.canonicalize_migration_content_jsonb(
    p_company_id, p_audit_files, p_sales_rows, p_expense_rows, coalesce(p_unselected_candidate_rows_count, 0)
  );
  v_request_payload := pg_catalog.jsonb_build_object(
    'commandType', 'confirm_migration_batch',
    'expectedReviewVersion', v_expected_version,
    'userConfirmedEffect', true,
    'content', v_canonical_content
  );

  select b.status, b.execution_id, b.request_hash, b.response_payload
  into v_begin
  from internal.begin_idempotent_command(
    p_company_id,
    'confirm_migration_batch',
    p_idempotency_key,
    v_request_payload,
    v_actor_user_id,
    'user'
  ) b;

  if v_begin.status = 'replayed' then
    return query
      select
        true,
        v_begin.execution_id,
        pg_catalog.jsonb_set(v_begin.response_payload, '{replayed}', 'true'::jsonb, true);
    return;
  end if;

  -- 2. Primeiro commit: serializar confirmações concorrentes na mesma empresa (cobre
  --    duas sessões com chaves/hashes diferentes e candidatos semelhantes sem deadlock).
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('mig02_company_confirm:' || p_company_id::text, 0)
  );

  -- 3. Recomputar revisão autoritativa sob trava contra o estado vivo do banco
  v_live_review := internal.evaluate_migration_batch_review(
    p_company_id,
    p_audit_files,
    p_sales_rows,
    p_expense_rows,
    coalesce(p_unselected_candidate_rows_count, 0)
  );
  v_live_content_hash := v_live_review ->> 'contentHash';
  v_live_context_hash := v_live_review ->> 'reviewContextHash';
  v_live_version := v_live_review ->> 'reviewVersion';

  if v_expected_content_hash <> v_live_content_hash then
    raise exception 'review_version_mismatch: conteúdo revisado mudou desde o pré-voo'
      using errcode = 'P0413',
            detail = 'current_review_version=' || v_live_version;
  end if;

  if v_expected_context_hash <> v_live_context_hash then
    select coalesce(pg_catalog.string_agg(rid, ','), '')
    into v_conflicting_ids
    from (
      select r ->> 'rowId' as rid
      from pg_catalog.jsonb_array_elements(v_live_review -> 'salesRows') r
      where (r -> 'conflict') is not null and pg_catalog.jsonb_typeof(r -> 'conflict') <> 'null'
      union all
      select r ->> 'rowId' as rid
      from pg_catalog.jsonb_array_elements(v_live_review -> 'expenseRows') r
      where (r -> 'conflict') is not null and pg_catalog.jsonb_typeof(r -> 'conflict') <> 'null'
    ) cids;

    raise exception 'concurrent_conflict_detected: contexto do servidor mudou desde o pré-voo; atualize a revisão'
      using errcode = 'P0412',
            detail = 'current_review_version=' || v_live_version || ' conflicting_row_ids=' || v_conflicting_ids;
  end if;

  if coalesce((v_live_review ->> 'canConfirm')::boolean, false) <> true then
    select e
    into v_first_pending
    from pg_catalog.jsonb_array_elements(v_live_review -> 'fieldErrors') e
    where (e ->> 'code') in ('pending_decision_scope', 'same_origin_revision_pending_decision')
    limit 1;

    if v_first_pending is not null then
      raise exception 'pending_decision_scope: %', coalesce(v_first_pending ->> 'message', 'Escopo pendente de decisão D-11/D-18.')
        using errcode = 'P0428',
              detail = 'pending_decision_id=' || coalesce(v_first_pending ->> 'pendingDecisionId', 'D-11_D-18')
                || ' scope_guard_reason=' || coalesce(v_first_pending ->> 'scopeGuardReason', ''),
              hint = (v_live_review -> 'fieldErrors')::text;
    end if;

    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_live_review -> 'fieldErrors') e
      where (e ->> 'code') in ('similarity_conflict_unresolved', 'conflict_candidates_changed', 'invalid_conflict_action')
    ) then
      select coalesce(pg_catalog.string_agg(distinct (e ->> 'rowId'), ','), '')
      into v_conflicting_ids
      from pg_catalog.jsonb_array_elements(v_live_review -> 'fieldErrors') e
      where (e ->> 'code') in ('similarity_conflict_unresolved', 'conflict_candidates_changed', 'invalid_conflict_action');

      raise exception 'conflict_unresolved: resolva os conflitos antes de confirmar o lote'
        using errcode = 'P0414',
              detail = 'conflicting_row_ids=' || v_conflicting_ids,
              hint = (v_live_review -> 'fieldErrors')::text;
    end if;

    raise exception 'validation: o lote contém erros de validação pendentes'
      using errcode = 'P0422',
            detail = coalesce((v_live_review -> 'batchErrors')::text, '[]'),
            hint = coalesce((v_live_review -> 'fieldErrors')::text, '[]');
  end if;

  -- Indexa linhas avaliadas estritamente por rowId em tabelas temporárias indexadas (O(N), sem O(N²))
  create temp table if not exists _mig02_eval_sales_map (
    row_id text primary key,
    eval_json jsonb not null
  ) on commit drop;
  truncate _mig02_eval_sales_map;

  create temp table if not exists _mig02_eval_exp_map (
    row_id text primary key,
    eval_json jsonb not null
  ) on commit drop;
  truncate _mig02_eval_exp_map;

  create temp table if not exists _mig02_confirm_sales_outcomes (
    row_order integer primary key,
    outcome_json jsonb not null
  ) on commit drop;
  truncate _mig02_confirm_sales_outcomes;

  create temp table if not exists _mig02_confirm_exp_outcomes (
    row_order integer primary key,
    outcome_json jsonb not null
  ) on commit drop;
  truncate _mig02_confirm_exp_outcomes;

  insert into _mig02_eval_sales_map (row_id, eval_json)
  select e ->> 'rowId', e
  from pg_catalog.jsonb_array_elements(v_live_review -> 'salesRows') as e;

  insert into _mig02_eval_exp_map (row_id, eval_json)
  select e ->> 'rowId', e
  from pg_catalog.jsonb_array_elements(v_live_review -> 'expenseRows') as e;

  -- 4. Persistência atômica do lote e dos registros legados confirmados
  insert into public.import_batches (
    company_id,
    command_execution_id,
    idempotency_key,
    contract_version,
    content_hash,
    review_context_hash,
    review_version,
    atomicity_mode,
    confirmed_by,
    audit_files,
    summary,
    reversal_policy_status
  )
  values (
    p_company_id,
    v_begin.execution_id,
    pg_catalog.btrim(p_idempotency_key),
    'mig-02-contract.v1',
    v_live_content_hash,
    v_live_context_hash,
    v_live_version,
    'atomic_logical_batch',
    v_actor_user_id,
    p_audit_files,
    v_live_review -> 'effectSummary',
    'pending_d11_d18_approval'
  )
  returning id, confirmed_at
  into v_batch_id, v_confirmed_at;

  -- Persiste vendas e trilha por linha
  for v_idx in 0..(pg_catalog.jsonb_array_length(p_sales_rows) - 1) loop
    v_raw_row := p_sales_rows -> v_idx;
    select m.eval_json into v_eval_row from _mig02_eval_sales_map m where m.row_id = (v_raw_row ->> 'rowId');
    v_prov := v_raw_row -> 'provenance';
    v_rev := v_raw_row -> 'revised';
    v_comp := v_rev -> 'competence';
    v_expected_origin_key := p_company_id::text || '::' || pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256'))
      || '::s' || (v_prov ->> 'sheetIndex') || '::r' || (v_prov ->> 'rowNumber');
    if v_eval_row is null or (v_eval_row ->> 'canonicalOriginKey') is distinct from v_expected_origin_key then
      raise exception 'review_row_mismatch: divergência de correspondência por rowId/origem na linha de venda'
        using errcode = 'P0422';
    end if;
    if (v_comp ->> 'precision') = 'exact_date' then
      v_comp_date := (v_comp ->> 'businessDate')::date;
      v_comp_year := extract(year from v_comp_date)::integer;
      v_comp_month := extract(month from v_comp_date)::integer;
      v_norm_comp := pg_catalog.jsonb_build_object(
        'precision', 'exact_date',
        'businessDate', pg_catalog.to_char(v_comp_date, 'YYYY-MM-DD'),
        'competenceYear', v_comp_year,
        'competenceMonth', v_comp_month
      );
    elsif (v_comp ->> 'precision') = 'month_only' then
      v_comp_date := null;
      v_comp_year := (v_comp ->> 'competenceYear')::integer;
      v_comp_month := (v_comp ->> 'competenceMonth')::integer;
      v_norm_comp := pg_catalog.jsonb_build_object(
        'precision', 'month_only',
        'businessDate', null,
        'competenceYear', v_comp_year,
        'competenceMonth', v_comp_month
      );
    else
      v_comp_date := null;
      v_comp_year := null;
      v_comp_month := null;
      v_norm_comp := '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb;
    end if;
    v_created_sale_id := null;
    v_existing_rec_id := null;

    if not coalesce((v_eval_row ->> 'selected')::boolean, false) then
      v_outcome_status := 'not_selected';
      v_reason := 'Linha não selecionada pelo usuário para envio neste lote.';
    elsif (v_eval_row ->> 'reviewState') = 'already_existing_same_origin' then
      v_outcome_status := 'already_processed_same_origin';
      v_existing_rec_id := (v_eval_row #>> '{conflict,existingRecord,recordId}')::uuid;
      v_reason := 'Origem idêntica já confirmada anteriormente; nenhum registro duplicado criado.';
    elsif (v_eval_row ->> 'reviewState') = 'pending_review' then
      v_outcome_status := 'kept_in_review';
      v_reason := 'Linha mantida em revisão com proveniência preservada, fora das vendas confirmadas.';
    elsif (v_eval_row ->> 'reviewState') = 'ignored' then
      v_outcome_status := 'ignored';
      v_reason := case when (v_raw_row #>> '{conflictResolution,action}') = 'discard_as_same_record'
        then 'Linha descartada como mesma venda de registro semelhante existente.'
        else 'Linha explicitamente ignorada pelo usuário.' end;
    else
      v_outcome_status := 'confirmed_legacy_sale';
      v_reason := case when (v_raw_row #>> '{conflictResolution,action}') = 'import_as_distinct_occurrence'
        then 'Confirmada como ocorrência legítima distinta no histórico mensal legado (sem efeito operacional).'
        else 'Confirmada no histórico mensal legado (sem movimento de caixa, estoque ou venda operacional).' end;

      insert into public.legacy_sales_records (
        company_id,
        batch_id,
        command_execution_id,
        canonical_origin_key,
        content_sha256,
        sheet_index,
        row_number,
        file_name,
        sheet_name,
        mapping_version,
        prepared_at,
        imported_by,
        imported_at,
        product_name,
        normalized_product_name,
        original_product_name,
        numeric_product_name_confirmed,
        date_precision,
        business_date,
        competence_year,
        competence_month,
        currency_code,
        quantity,
        unit_cost_cents,
        unit_sale_price_cents,
        total_cost_cents,
        total_revenue_cents,
        unit_cost_zero_confirmed,
        unit_sale_price_zero_confirmed,
        subtotal_divergence_confirmed,
        original_snapshot,
        conflict_decision,
        notes
      )
      values (
        p_company_id,
        v_batch_id,
        v_begin.execution_id,
        v_eval_row ->> 'canonicalOriginKey',
        pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
        (v_prov ->> 'sheetIndex')::integer,
        (v_prov ->> 'rowNumber')::integer,
        v_prov ->> 'fileName',
        v_prov ->> 'sheetName',
        v_prov ->> 'mappingVersion',
        (v_prov ->> 'preparedAt')::timestamptz,
        v_actor_user_id,
        v_confirmed_at,
        pg_catalog.btrim(v_rev ->> 'productName'),
        internal.normalize_migration_text_token(v_rev ->> 'productName'),
        v_raw_row #>> '{original,rawProductName}',
        coalesce((v_rev ->> 'numericProductNameConfirmed')::boolean, false),
        v_comp ->> 'precision',
        v_comp_date,
        v_comp_year,
        v_comp_month,
        'BRL',
        (v_rev ->> 'quantity')::integer,
        (v_rev ->> 'unitCostCents')::bigint,
        (v_rev ->> 'unitSalePriceCents')::bigint,
        (v_eval_row ->> 'calculatedTotalCostCents')::bigint,
        (v_eval_row ->> 'calculatedTotalRevenueCents')::bigint,
        coalesce((v_rev #>> '{zeroConfirmations,unitCostZeroConfirmed}')::boolean, false),
        coalesce((v_rev #>> '{zeroConfirmations,unitSalePriceZeroConfirmed}')::boolean, false),
        coalesce((v_rev ->> 'subtotalDivergenceConfirmed')::boolean, false),
        v_raw_row -> 'original',
        v_raw_row -> 'conflictResolution',
        v_rev ->> 'notes'
      )
      returning id into v_created_sale_id;
    end if;

    insert into public.import_batch_rows (
      company_id,
      batch_id,
      row_order,
      row_id,
      row_kind,
      canonical_origin_key,
      file_name,
      content_sha256,
      sheet_name,
      sheet_index,
      row_number,
      mapping_version,
      prepared_at,
      disposition,
      outcome_status,
      date_precision,
      business_date,
      competence_year,
      competence_month,
      calculated_total_cost_cents,
      calculated_total_revenue_cents,
      resolved_expense_amount_cents,
      original_snapshot,
      revised_snapshot,
      conflict_decision,
      created_legacy_sale_id,
      created_legacy_expense_id,
      existing_record_id,
      reason
    )
    values (
      p_company_id,
      v_batch_id,
      v_idx,
      v_raw_row ->> 'rowId',
      'sales',
      v_eval_row ->> 'canonicalOriginKey',
      v_prov ->> 'fileName',
      pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
      v_prov ->> 'sheetName',
      (v_prov ->> 'sheetIndex')::integer,
      (v_prov ->> 'rowNumber')::integer,
      v_prov ->> 'mappingVersion',
      (v_prov ->> 'preparedAt')::timestamptz,
      v_eval_row ->> 'disposition',
      v_outcome_status,
      v_comp ->> 'precision',
      v_comp_date,
      v_comp_year,
      v_comp_month,
      case when (v_eval_row ->> 'calculatedTotalCostCents') ~ '^-?[0-9]+$' then (v_eval_row ->> 'calculatedTotalCostCents')::bigint else null end,
      case when (v_eval_row ->> 'calculatedTotalRevenueCents') ~ '^-?[0-9]+$' then (v_eval_row ->> 'calculatedTotalRevenueCents')::bigint else null end,
      null,
      v_raw_row -> 'original',
      v_rev,
      v_raw_row -> 'conflictResolution',
      v_created_sale_id,
      null,
      v_existing_rec_id,
      v_reason
    );

    v_audit_prov := pg_catalog.jsonb_build_object(
      'fileName', v_prov ->> 'fileName',
      'contentSha256', pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
      'sheetName', v_prov ->> 'sheetName',
      'sheetIndex', (v_prov ->> 'sheetIndex')::integer,
      'rowNumber', (v_prov ->> 'rowNumber')::integer,
      'mappingVersion', v_prov ->> 'mappingVersion',
      'preparedAt', v_prov ->> 'preparedAt',
      'importedByUserId', v_actor_user_id::text,
      'importedAt', v_confirmed_at
    );

    insert into _mig02_confirm_sales_outcomes (row_order, outcome_json)
    values (
      v_idx,
      pg_catalog.jsonb_build_object(
        'rowId', v_raw_row ->> 'rowId',
        'canonicalOriginKey', v_eval_row ->> 'canonicalOriginKey',
        'provenance', v_audit_prov,
        'disposition', v_eval_row ->> 'disposition',
        'outcomeStatus', v_outcome_status,
        'createdLegacyRecordId', v_created_sale_id::text,
        'existingRecordId', v_existing_rec_id::text,
        'competence', v_norm_comp,
        'calculatedTotalCostCents', v_eval_row -> 'calculatedTotalCostCents',
        'calculatedTotalRevenueCents', v_eval_row -> 'calculatedTotalRevenueCents',
        'conflictDecision', coalesce(v_raw_row -> 'conflictResolution', 'null'::jsonb),
        'reason', v_reason,
        'fieldErrors', '[]'::jsonb
      )
    );
  end loop;

  -- Persiste despesas legadas (1 registro por origem) e trilha por linha
  for v_idx in 0..(pg_catalog.jsonb_array_length(p_expense_rows) - 1) loop
    v_raw_row := p_expense_rows -> v_idx;
    select m.eval_json into v_eval_row from _mig02_eval_exp_map m where m.row_id = (v_raw_row ->> 'rowId');
    v_prov := v_raw_row -> 'provenance';
    v_rev := v_raw_row -> 'revised';
    v_comp := v_rev -> 'competence';
    v_expected_origin_key := p_company_id::text || '::' || pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256'))
      || '::s' || (v_prov ->> 'sheetIndex') || '::r' || (v_prov ->> 'rowNumber');
    if v_eval_row is null or (v_eval_row ->> 'canonicalOriginKey') is distinct from v_expected_origin_key then
      raise exception 'review_row_mismatch: divergência de correspondência por rowId/origem na linha de despesa'
        using errcode = 'P0422';
    end if;
    if (v_comp ->> 'precision') = 'exact_date' then
      v_comp_date := (v_comp ->> 'businessDate')::date;
      v_comp_year := extract(year from v_comp_date)::integer;
      v_comp_month := extract(month from v_comp_date)::integer;
      v_norm_comp := pg_catalog.jsonb_build_object(
        'precision', 'exact_date',
        'businessDate', pg_catalog.to_char(v_comp_date, 'YYYY-MM-DD'),
        'competenceYear', v_comp_year,
        'competenceMonth', v_comp_month
      );
    elsif (v_comp ->> 'precision') = 'month_only' then
      v_comp_date := null;
      v_comp_year := (v_comp ->> 'competenceYear')::integer;
      v_comp_month := (v_comp ->> 'competenceMonth')::integer;
      v_norm_comp := pg_catalog.jsonb_build_object(
        'precision', 'month_only',
        'businessDate', null,
        'competenceYear', v_comp_year,
        'competenceMonth', v_comp_month
      );
    else
      v_comp_date := null;
      v_comp_year := null;
      v_comp_month := null;
      v_norm_comp := '{"precision":"unknown","businessDate":null,"competenceYear":null,"competenceMonth":null}'::jsonb;
    end if;
    v_created_exp_id := null;
    v_existing_rec_id := null;

    if not coalesce((v_eval_row ->> 'selected')::boolean, false) then
      v_outcome_status := 'not_selected';
      v_reason := 'Despesa não selecionada pelo usuário neste lote.';
    elsif (v_eval_row ->> 'reviewState') = 'already_existing_same_origin' then
      v_outcome_status := 'already_processed_same_origin';
      v_existing_rec_id := (v_eval_row #>> '{conflict,existingRecord,recordId}')::uuid;
      v_reason := 'Origem idêntica de despesa já confirmada anteriormente; sem duplicação.';
    elsif (v_eval_row ->> 'reviewState') = 'pending_review' then
      v_outcome_status := 'kept_in_review';
      v_reason := 'Despesa mantida em revisão com proveniência preservada.';
    elsif (v_eval_row ->> 'reviewState') = 'ignored' then
      v_outcome_status := 'ignored';
      v_reason := 'Despesa ignorada explicitamente pelo usuário.';
    else
      v_outcome_status := 'confirmed_legacy_expense';
      v_reason := 'Confirmada como registro único no histórico mensal legado (CA-30, sem desembolso de caixa).';

      insert into public.legacy_period_expenses (
        company_id,
        batch_id,
        command_execution_id,
        canonical_origin_key,
        content_sha256,
        sheet_index,
        row_number,
        file_name,
        sheet_name,
        mapping_version,
        prepared_at,
        imported_by,
        imported_at,
        label,
        normalized_label,
        input_mode,
        percent_basis_points,
        base_kind,
        base_cents,
        calculated_amount_cents,
        resolved_amount_cents,
        rounding_adjusted,
        zero_confirmed,
        divergence_confirmed,
        accepted_by_user,
        scope_kind,
        cash_impact_status,
        date_precision,
        business_date,
        competence_year,
        competence_month,
        currency_code,
        original_snapshot,
        conflict_decision,
        notes
      )
      values (
        p_company_id,
        v_batch_id,
        v_begin.execution_id,
        v_eval_row ->> 'canonicalOriginKey',
        pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
        (v_prov ->> 'sheetIndex')::integer,
        (v_prov ->> 'rowNumber')::integer,
        v_prov ->> 'fileName',
        v_prov ->> 'sheetName',
        v_prov ->> 'mappingVersion',
        (v_prov ->> 'preparedAt')::timestamptz,
        v_actor_user_id,
        v_confirmed_at,
        pg_catalog.btrim(v_rev ->> 'label'),
        internal.normalize_migration_text_token(v_rev ->> 'label'),
        v_rev ->> 'inputMode',
        case when (v_rev ->> 'percentBasisPoints') ~ '^[0-9]+$' then (v_rev ->> 'percentBasisPoints')::integer else null end,
        v_rev ->> 'baseKind',
        case when (v_rev ->> 'baseCents') ~ '^[0-9]+$' then (v_rev ->> 'baseCents')::bigint else null end,
        case when (v_eval_row ->> 'calculatedAmountCents') ~ '^[0-9]+$' then (v_eval_row ->> 'calculatedAmountCents')::bigint else null end,
        (v_eval_row ->> 'resolvedAmountCents')::bigint,
        coalesce((v_eval_row ->> 'roundingAdjusted')::boolean, false),
        coalesce((v_rev #>> '{zeroConfirmations,fixedAmountZeroConfirmed}')::boolean, false)
          or coalesce((v_rev #>> '{zeroConfirmations,percentZeroConfirmed}')::boolean, false),
        coalesce((v_rev ->> 'divergenceConfirmed')::boolean, false),
        true,
        'legacy_period_history',
        'not_paid_not_cash',
        v_comp ->> 'precision',
        v_comp_date,
        v_comp_year,
        v_comp_month,
        'BRL',
        v_raw_row -> 'original',
        v_raw_row -> 'conflictResolution',
        v_rev ->> 'notes'
      )
      returning id into v_created_exp_id;
    end if;

    insert into public.import_batch_rows (
      company_id,
      batch_id,
      row_order,
      row_id,
      row_kind,
      canonical_origin_key,
      file_name,
      content_sha256,
      sheet_name,
      sheet_index,
      row_number,
      mapping_version,
      prepared_at,
      disposition,
      outcome_status,
      date_precision,
      business_date,
      competence_year,
      competence_month,
      calculated_total_cost_cents,
      calculated_total_revenue_cents,
      resolved_expense_amount_cents,
      original_snapshot,
      revised_snapshot,
      conflict_decision,
      created_legacy_sale_id,
      created_legacy_expense_id,
      existing_record_id,
      reason
    )
    values (
      p_company_id,
      v_batch_id,
      v_idx,
      v_raw_row ->> 'rowId',
      'expense',
      v_eval_row ->> 'canonicalOriginKey',
      v_prov ->> 'fileName',
      pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
      v_prov ->> 'sheetName',
      (v_prov ->> 'sheetIndex')::integer,
      (v_prov ->> 'rowNumber')::integer,
      v_prov ->> 'mappingVersion',
      (v_prov ->> 'preparedAt')::timestamptz,
      v_eval_row ->> 'disposition',
      v_outcome_status,
      v_comp ->> 'precision',
      v_comp_date,
      v_comp_year,
      v_comp_month,
      null,
      null,
      case when (v_eval_row ->> 'resolvedAmountCents') ~ '^-?[0-9]+$' then (v_eval_row ->> 'resolvedAmountCents')::bigint else null end,
      v_raw_row -> 'original',
      v_rev,
      v_raw_row -> 'conflictResolution',
      null,
      v_created_exp_id,
      v_existing_rec_id,
      v_reason
    );

    v_audit_prov := pg_catalog.jsonb_build_object(
      'fileName', v_prov ->> 'fileName',
      'contentSha256', pg_catalog.lower(pg_catalog.btrim(v_prov ->> 'contentSha256')),
      'sheetName', v_prov ->> 'sheetName',
      'sheetIndex', (v_prov ->> 'sheetIndex')::integer,
      'rowNumber', (v_prov ->> 'rowNumber')::integer,
      'mappingVersion', v_prov ->> 'mappingVersion',
      'preparedAt', v_prov ->> 'preparedAt',
      'importedByUserId', v_actor_user_id::text,
      'importedAt', v_confirmed_at
    );

    insert into _mig02_confirm_exp_outcomes (row_order, outcome_json)
    values (
      v_idx,
      pg_catalog.jsonb_build_object(
        'rowId', v_raw_row ->> 'rowId',
        'canonicalOriginKey', v_eval_row ->> 'canonicalOriginKey',
        'provenance', v_audit_prov,
        'disposition', v_eval_row ->> 'disposition',
        'outcomeStatus', v_outcome_status,
        'singleRecordGuarantee', true,
        'cashImpactStatus', 'not_paid_not_cash',
        'createdLegacyExpenseId', v_created_exp_id::text,
        'existingRecordId', v_existing_rec_id::text,
        'competence', v_norm_comp,
        'resolvedAmountCents', v_eval_row -> 'resolvedAmountCents',
        'conflictDecision', coalesce(v_raw_row -> 'conflictResolution', 'null'::jsonb),
        'reason', v_reason,
        'fieldErrors', '[]'::jsonb
      )
    );
  end loop;

  select coalesce(pg_catalog.jsonb_agg(o.outcome_json order by o.row_order), '[]'::jsonb)
  into v_row_outcomes
  from _mig02_confirm_sales_outcomes o;

  select coalesce(pg_catalog.jsonb_agg(o.outcome_json order by o.row_order), '[]'::jsonb)
  into v_expense_outcomes
  from _mig02_confirm_exp_outcomes o;

  v_response := pg_catalog.jsonb_build_object(
    'contractVersion', 'mig-02-contract.v1',
    'batchId', v_batch_id::text,
    'companyId', p_company_id::text,
    'executionId', v_begin.execution_id::text,
    'idempotencyKey', pg_catalog.btrim(p_idempotency_key),
    'contentHash', v_live_content_hash,
    'reviewContextHash', v_live_context_hash,
    'reviewVersion', v_live_version,
    'replayed', false,
    'atomicityMode', 'atomic_logical_batch',
    'confirmedByUserId', v_actor_user_id::text,
    'confirmedAt', v_confirmed_at,
    'auditFiles', p_audit_files,
    'rowOutcomes', v_row_outcomes,
    'expenseOutcomes', v_expense_outcomes,
    'summary', v_live_review -> 'effectSummary',
    'reversalState', pg_catalog.jsonb_build_object(
      'policyStatus', 'pending_d11_d18_approval',
      'undoAvailable', false,
      'cascadeDeleteForbidden', true,
      'dependencyCheckRequired', true,
      'reason', 'Política de reversão auditável e verificação de dependências aguardam fechamento de D-11/D-18; exclusão em cascata permanece proibida.'
    ),
    'pendingPolicies', v_live_review -> 'pendingPolicies'
  );

  perform internal.complete_idempotent_command(
    v_begin.execution_id,
    p_company_id,
    'confirm_migration_batch',
    p_idempotency_key,
    v_request_payload,
    v_begin.request_hash,
    v_response,
    v_actor_user_id,
    'user'
  );

  return query
    select false, v_begin.execution_id, v_response;
end;
$$;

revoke all on function public.confirm_migration_batch(uuid, text, text, boolean, jsonb, jsonb, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.confirm_migration_batch(uuid, text, text, boolean, jsonb, jsonb, jsonb, integer)
  to authenticated;

-- Consulta paginada do histórico de lotes (SECURITY INVOKER -> RLS ativa nativamente)
create or replace function public.list_import_batches(
  p_company_id uuid,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_limit integer;
  v_offset integer;
  v_total integer;
  v_items jsonb;
begin
  v_actor_user_id := auth.uid();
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
      and m.status = 'active'
  ) then
    raise exception 'active company membership required' using errcode = '42501';
  end if;

  v_limit := greatest(1, least(coalesce(p_limit, 25), 100));
  v_offset := greatest(0, coalesce(p_offset, 0));

  select pg_catalog.count(*)::integer
  into v_total
  from public.import_batches b
  where b.company_id = p_company_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'batchId', sub.id::text,
        'companyId', sub.company_id::text,
        'idempotencyKey', sub.idempotency_key,
        'reviewVersion', sub.review_version,
        'confirmedByUserId', sub.confirmed_by::text,
        'confirmedAt', sub.confirmed_at,
        'fileCount', pg_catalog.jsonb_array_length(sub.audit_files),
        'salesConfirmedCount', coalesce((sub.summary ->> 'salesReadyToConfirmCount')::integer, 0),
        'expensesConfirmedCount', coalesce((sub.summary ->> 'expensesReadyToConfirmCount')::integer, 0),
        'keptInReviewCount', coalesce((sub.summary ->> 'salesKeptInReviewCount')::integer, 0) + coalesce((sub.summary ->> 'expensesKeptInReviewCount')::integer, 0),
        'alreadyExistingCount', coalesce((sub.summary ->> 'salesAlreadyExistingCount')::integer, 0) + coalesce((sub.summary ->> 'expensesAlreadyExistingCount')::integer, 0),
        'reversalState', pg_catalog.jsonb_build_object(
          'policyStatus', 'pending_d11_d18_approval',
          'undoAvailable', false,
          'cascadeDeleteForbidden', true,
          'dependencyCheckRequired', true,
          'reason', 'Política de reversão auditável e verificação de dependências aguardam fechamento de D-11/D-18; exclusão em cascata permanece proibida.'
        )
      )
      order by sub.confirmed_at desc, sub.id desc
    ),
    '[]'::jsonb
  )
  into v_items
  from (
    select b.*
    from public.import_batches b
    where b.company_id = p_company_id
    order by b.confirmed_at desc, b.id desc
    limit v_limit offset v_offset
  ) sub;

  return pg_catalog.jsonb_build_object(
    'companyId', p_company_id::text,
    'items', v_items,
    'totalCount', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
end;
$$;

revoke all on function public.list_import_batches(uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.list_import_batches(uuid, integer, integer)
  to authenticated;

-- Detalhe completo de um lote confirmado (SECURITY INVOKER -> RLS ativa nativamente)
create or replace function public.get_import_batch_detail(
  p_company_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  v_actor_user_id uuid;
  v_batch record;
  v_row_outcomes jsonb;
  v_expense_outcomes jsonb;
begin
  v_actor_user_id := auth.uid();
  if v_actor_user_id is null then
    raise exception 'authenticated session required' using errcode = '42501';
  end if;
  if p_company_id is null or p_batch_id is null then
    raise exception 'company_id and batch_id are required' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.company_memberships m
    where m.company_id = p_company_id
      and m.user_id = v_actor_user_id
      and m.status = 'active'
  ) then
    raise exception 'active company membership required' using errcode = '42501';
  end if;

  select *
  into v_batch
  from public.import_batches b
  where b.company_id = p_company_id
    and b.id = p_batch_id;

  if not found then
    raise exception 'import batch not found' using errcode = 'P0404';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'rowId', r.row_id,
        'canonicalOriginKey', r.canonical_origin_key,
        'provenance', pg_catalog.jsonb_build_object(
          'fileName', r.file_name,
          'contentSha256', r.content_sha256,
          'sheetName', r.sheet_name,
          'sheetIndex', r.sheet_index,
          'rowNumber', r.row_number,
          'mappingVersion', r.mapping_version,
          'preparedAt', r.prepared_at,
          'importedByUserId', v_batch.confirmed_by::text,
          'importedAt', v_batch.confirmed_at
        ),
        'disposition', r.disposition,
        'outcomeStatus', r.outcome_status,
        'createdLegacyRecordId', r.created_legacy_sale_id::text,
        'existingRecordId', r.existing_record_id::text,
        'competence', pg_catalog.jsonb_build_object(
          'precision', r.date_precision,
          'businessDate', pg_catalog.to_char(r.business_date, 'YYYY-MM-DD'),
          'competenceYear', r.competence_year,
          'competenceMonth', r.competence_month
        ),
        'calculatedTotalCostCents', r.calculated_total_cost_cents,
        'calculatedTotalRevenueCents', r.calculated_total_revenue_cents,
        'conflictDecision', r.conflict_decision,
        'reason', r.reason,
        'fieldErrors', '[]'::jsonb
      )
      order by r.row_order
    ),
    '[]'::jsonb
  )
  into v_row_outcomes
  from public.import_batch_rows r
  where r.company_id = p_company_id
    and r.batch_id = p_batch_id
    and r.row_kind = 'sales';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'rowId', r.row_id,
        'canonicalOriginKey', r.canonical_origin_key,
        'provenance', pg_catalog.jsonb_build_object(
          'fileName', r.file_name,
          'contentSha256', r.content_sha256,
          'sheetName', r.sheet_name,
          'sheetIndex', r.sheet_index,
          'rowNumber', r.row_number,
          'mappingVersion', r.mapping_version,
          'preparedAt', r.prepared_at,
          'importedByUserId', v_batch.confirmed_by::text,
          'importedAt', v_batch.confirmed_at
        ),
        'disposition', r.disposition,
        'outcomeStatus', r.outcome_status,
        'singleRecordGuarantee', true,
        'cashImpactStatus', 'not_paid_not_cash',
        'createdLegacyExpenseId', r.created_legacy_expense_id::text,
        'existingRecordId', r.existing_record_id::text,
        'competence', pg_catalog.jsonb_build_object(
          'precision', r.date_precision,
          'businessDate', pg_catalog.to_char(r.business_date, 'YYYY-MM-DD'),
          'competenceYear', r.competence_year,
          'competenceMonth', r.competence_month
        ),
        'resolvedAmountCents', r.resolved_expense_amount_cents,
        'conflictDecision', r.conflict_decision,
        'reason', r.reason,
        'fieldErrors', '[]'::jsonb
      )
      order by r.row_order
    ),
    '[]'::jsonb
  )
  into v_expense_outcomes
  from public.import_batch_rows r
  where r.company_id = p_company_id
    and r.batch_id = p_batch_id
    and r.row_kind = 'expense';

  return pg_catalog.jsonb_build_object(
    'batch', pg_catalog.jsonb_build_object(
      'contractVersion', v_batch.contract_version,
      'batchId', v_batch.id::text,
      'companyId', v_batch.company_id::text,
      'executionId', v_batch.command_execution_id::text,
      'idempotencyKey', v_batch.idempotency_key,
      'contentHash', v_batch.content_hash,
      'reviewContextHash', v_batch.review_context_hash,
      'reviewVersion', v_batch.review_version,
      'replayed', false,
      'atomicityMode', v_batch.atomicity_mode,
      'confirmedByUserId', v_batch.confirmed_by::text,
      'confirmedAt', v_batch.confirmed_at,
      'auditFiles', v_batch.audit_files,
      'rowOutcomes', v_row_outcomes,
      'expenseOutcomes', v_expense_outcomes,
      'summary', v_batch.summary,
      'reversalState', pg_catalog.jsonb_build_object(
        'policyStatus', 'pending_d11_d18_approval',
        'undoAvailable', false,
        'cascadeDeleteForbidden', true,
        'dependencyCheckRequired', true,
        'reason', 'Política de reversão auditável e verificação de dependências aguardam fechamento de D-11/D-18; exclusão em cascata permanece proibida.'
      ),
      'pendingPolicies', pg_catalog.jsonb_build_object(
        'consolidationWithOperational', 'pending_d11_d18_approval',
        'expenseOperationalScope', 'pending_d11_d18_approval',
        'ongoingOperationLinkPolicy', 'pending_d11_d18_approval',
        'existingRecordLinkOrMergePolicy', 'pending_d11_d18_approval',
        'batchReversalPolicy', 'pending_d11_d18_approval',
        'bulkZeroConfirmationPolicy', 'pending_product_decision',
        'reportExportPolicy', 'pending_product_decision',
        'expenseDefaultBasePolicy', 'explicit_user_choice_no_silent_default',
        'initialStockOpeningScope', 'deferred_to_mig03',
        'patrimonySnapshotsScope', 'deferred_to_mig04'
      )
    )
  );
end;
$$;

revoke all on function public.get_import_batch_detail(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.get_import_batch_detail(uuid, uuid)
  to authenticated;

-- =============================================================================
-- 5. Extensão aditiva de reconciliação e tombstone (`confirm_migration_batch`)
-- =============================================================================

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
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'confirm_exchange',
    'confirm_migration_batch'
  ) then
    raise exception 'unsupported command_type for reconciliation: %', v_command_type
      using errcode = '22023';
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
    'create_financial_obligation',
    'record_financial_settlement',
    'create_reservation',
    'record_reservation_payment',
    'record_reservation_refund',
    'close_reservation',
    'confirm_sale',
    'record_sale_receipt',
    'record_sale_charge_settlement',
    'confirm_exchange',
    'confirm_migration_batch'
  ) then
    raise exception 'unsupported command_type for abandonment: %', v_command_type
      using errcode = '22023';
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
