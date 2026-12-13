-- MIG-03 · Esquema de persistência da abertura (somente estrutura, aditivo sobre 002300).
--
-- Esta migration NÃO expõe comando de gravação. Ela entrega as tabelas, as restrições e as
-- defesas em profundidade que o comando `confirm_migration_opening` (próximo incremento)
-- vai preencher dentro de uma única transação. Sem o comando, nenhuma linha pode ser
-- gravada pela API: as tabelas só concedem `select` ao papel `authenticated`.
--
-- Padrões da versão inicial (`mig-03-initial-defaults.v1`, ver docs/tarefas/MIG-03-EFETIVACAO.md §1):
--   * fotografia de fim do dia no fuso da empresa, corte inclusivo;
--   * uma abertura por empresa, imutável, sem apagamento nem segunda abertura;
--   * três naturezas de saldo, caixa único, caixa negativo recusado, zero só com atestação;
--   * detalhamento a pagar/a receber opcional, com soma exata ao total;
--   * peça reservada fica em revisão, sem reserva, sinal ou caixa;
--   * vínculo de sobreposição estritamente 1:1;
--   * saldo de abertura nunca é `cash_entries`, recebimento, pagamento ou parcela.
-- Nenhuma data de corte real e nenhum valor real são codificados aqui (MIG03-CUTOFF-REAL
-- continua aberta).

-- ---------------------------------------------------------------------------
-- 1. Evento de origem de abertura na trilha física
-- ---------------------------------------------------------------------------

-- A unidade criada pela abertura não tem aquisição fictícia. O evento próprio registra a
-- origem sem inventar compra. `business_date` recebe a data de referência do corte.
alter table public.inventory_item_events
  drop constraint inventory_item_events_event_type_check;

alter table public.inventory_item_events
  add constraint inventory_item_events_event_type_check check (
    event_type in (
      'acquired',
      'inspected',
      'status_changed',
      'maintenance_started',
      'maintenance_completed',
      'reserved',
      'reservation_cancelled',
      'sold',
      'traded_out',
      'traded_in',
      'returned',
      'discarded',
      'adjustment_note',
      'opening_recorded'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Defesa: filhos da abertura só nascem na transação da própria abertura
-- ---------------------------------------------------------------------------

-- `now()` é o instante de início da transação. `company_openings.confirmed_at` usa o mesmo
-- default, então só linhas inseridas na transação que criou a abertura passam. Depois do
-- commit a abertura fica selada: nenhum filho novo entra, nem pelo dono das tabelas.
create function internal.assert_opening_child_in_opening_transaction()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if not exists (
    select 1
    from public.company_openings o
    where o.company_id = new.company_id
      and o.id = new.opening_id
      and o.confirmed_at = pg_catalog.now()
  ) then
    raise exception 'opening % is sealed: % rows can only be written in the transaction that creates it',
      new.opening_id, tg_table_name
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function internal.assert_opening_child_in_opening_transaction()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. public.company_openings — uma abertura por empresa, imutável
-- ---------------------------------------------------------------------------

create table public.company_openings (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  command_execution_id uuid not null,
  idempotency_key text not null check (
    pg_catalog.char_length(pg_catalog.btrim(idempotency_key)) between 1 and 128
    and idempotency_key = pg_catalog.btrim(idempotency_key)
  ),
  contract_version text not null check (contract_version = 'mig-03-contract.v3'),
  defaults_version text not null default 'mig-03-initial-defaults.v1'
    check (defaults_version = 'mig-03-initial-defaults.v1'),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  review_context_hash text not null check (review_context_hash ~ '^[0-9a-f]{64}$'),
  review_version text not null,
  -- Data de referência informada pelo usuário e validada contra o dia de negócio do servidor.
  reference_date date not null check (reference_date between date '1970-01-01' and date '2100-12-31'),
  -- Fotografia do fim do dia, corte inclusivo (padrão inicial, em revisão por Cássio).
  cutoff_semantics text not null default 'end_of_day_inclusive'
    check (cutoff_semantics = 'end_of_day_inclusive'),
  server_timezone text not null check (pg_catalog.char_length(pg_catalog.btrim(server_timezone)) between 1 and 64),
  server_business_date date not null,
  source_kind text not null check (source_kind in ('spreadsheet_conference', 'csv_template', 'manual_conference')),
  source_description text not null check (pg_catalog.char_length(pg_catalog.btrim(source_description)) between 1 and 2000),
  audit_files jsonb not null check (pg_catalog.jsonb_typeof(audit_files) = 'array'),
  unselected_candidate_units_count integer not null default 0 check (unselected_candidate_units_count >= 0),
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default pg_catalog.now(),
  -- Contadores calculados pelo servidor. Nunca copiados do cliente.
  summary jsonb not null check (pg_catalog.jsonb_typeof(summary) = 'object'),
  constraint company_openings_review_version_check check (review_version = content_hash || '.' || review_context_hash),
  constraint company_openings_reference_not_future_check check (reference_date <= server_business_date),
  constraint company_openings_company_id_id_unique unique (company_id, id),
  constraint company_openings_company_execution_unique unique (company_id, command_execution_id),
  constraint company_openings_company_idempotency_unique unique (company_id, idempotency_key),
  -- MIG03-REOPENING (padrão inicial): exatamente uma abertura por empresa.
  constraint company_openings_one_per_company unique (company_id),
  constraint company_openings_command_execution_fk
    foreign key (company_id, command_execution_id)
    references internal.command_executions (company_id, id)
    on delete restrict
    deferrable initially deferred,
  constraint company_openings_confirmed_by_fk
    foreign key (company_id, confirmed_by)
    references public.company_memberships (company_id, user_id)
    on delete restrict
);

create trigger trg_company_openings_append_only
  before update or delete on public.company_openings
  for each row
  execute function internal.prevent_append_only_mutation();

-- ---------------------------------------------------------------------------
-- 4. public.opening_stock_units — destino de cada unidade selecionada
-- ---------------------------------------------------------------------------

create table public.opening_stock_units (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  -- `${rowId}#${unitOrdinal}` e chave canônica `companyId::sha256::s{sheet}::r{row}::u{n}`.
  unit_key text not null check (pg_catalog.char_length(unit_key) between 1 and 256),
  unit_origin_key text not null check (pg_catalog.char_length(unit_origin_key) between 1 and 512),
  origin_kind text not null check (origin_kind in ('spreadsheet_row', 'manual_entry')),
  content_sha256 text check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$'),
  sheet_index integer check (sheet_index is null or sheet_index >= 0),
  row_number integer check (row_number is null or row_number >= 1),
  entry_id text check (entry_id is null or pg_catalog.char_length(pg_catalog.btrim(entry_id)) between 1 and 256),
  unit_ordinal integer not null check (unit_ordinal >= 1),
  declared_row_quantity integer check (declared_row_quantity is null or declared_row_quantity >= 1),
  -- Proveniência de planilha (arquivo, aba, versão do mapeamento). Nula só na conferência manual.
  provenance jsonb check (provenance is null or pg_catalog.jsonb_typeof(provenance) = 'object'),
  -- Valores brutos lado a lado com os revisados. Nenhum é interpretado.
  original jsonb not null check (pg_catalog.jsonb_typeof(original) = 'object'),
  -- O que a pessoa decidiu para esta unidade.
  outcome text not null check (outcome in ('created', 'linked', 'kept_in_review', 'ignored')),
  -- Presente só quando a abertura criou ou vinculou uma unidade física.
  item_id uuid,
  -- Valores declarados na planilha. Nunca aplicados ao item vinculado.
  declared_title text check (declared_title is null or pg_catalog.char_length(declared_title) between 1 and 2000),
  declared_category text check (declared_category is null or pg_catalog.char_length(declared_category) between 1 and 2000),
  declared_condition text check (
    declared_condition is null
    or declared_condition in ('new_sealed', 'new_open_box', 'like_new', 'used', 'defective', 'unknown')
  ),
  declared_status text check (declared_status is null or declared_status in ('available', 'reserved', 'pending_inspection')),
  -- Custo nulo = desconhecido. Zero só com confirmação (`confirmed_zero`).
  cost_kind text check (cost_kind is null or cost_kind in ('declared', 'confirmed_zero', 'unknown')),
  declared_cost_cents bigint check (declared_cost_cents is null or (declared_cost_cents > 0 and declared_cost_cents <= 9007199254740991)),
  -- Data de entrada. `month_only` e `unknown` nunca viram dia.
  entry_date_precision text check (entry_date_precision is null or entry_date_precision in ('exact_date', 'month_only', 'unknown')),
  entry_business_date date,
  entry_competence_year integer,
  entry_competence_month integer check (entry_competence_month is null or entry_competence_month between 1 and 12),
  listed_price_cents bigint check (listed_price_cents is null or (listed_price_cents >= 0 and listed_price_cents <= 9007199254740991)),
  serial_number text,
  notes text,
  acknowledged_suggestion_item_ids jsonb not null default '[]'::jsonb
    check (pg_catalog.jsonb_typeof(acknowledged_suggestion_item_ids) = 'array'),
  constraint opening_stock_units_company_id_id_unique unique (company_id, id),
  constraint opening_stock_units_opening_unit_key_unique unique (opening_id, unit_key),
  -- Reenvio ou corrida nunca recria a unidade da mesma origem.
  constraint opening_stock_units_origin_key_unique unique (company_id, unit_origin_key),
  constraint opening_stock_units_opening_fk
    foreign key (company_id, opening_id)
    references public.company_openings (company_id, id)
    on delete restrict,
  constraint opening_stock_units_item_fk
    foreign key (company_id, item_id)
    references public.inventory_items (company_id, id)
    on delete restrict,
  -- Item físico só existe quando a abertura criou ou vinculou.
  constraint opening_stock_units_outcome_item_check check (
    (outcome in ('created', 'linked')) = (item_id is not null)
  ),
  -- Peça reservada nunca vira unidade pela abertura (MIG03-RESERVED-UNITS, padrão inicial).
  constraint opening_stock_units_reserved_stays_in_review_check check (
    declared_status is distinct from 'reserved' or outcome in ('kept_in_review', 'ignored')
  ),
  constraint opening_stock_units_origin_shape_check check (
    (origin_kind = 'spreadsheet_row'
      and content_sha256 is not null and sheet_index is not null and row_number is not null
      and entry_id is null and provenance is not null)
    or (origin_kind = 'manual_entry'
      and content_sha256 is null and sheet_index is null and row_number is null
      and entry_id is not null and provenance is null)
  ),
  constraint opening_stock_units_cost_shape_check check (
    (cost_kind = 'declared') = (declared_cost_cents is not null)
  ),
  constraint opening_stock_units_entry_shape_check check (
    case entry_date_precision
      when 'exact_date' then entry_business_date is not null
        and entry_competence_year is null and entry_competence_month is null
      when 'month_only' then entry_business_date is null
        and entry_competence_year is not null and entry_competence_month is not null
      when 'unknown' then entry_business_date is null
        and entry_competence_year is null and entry_competence_month is null
      else entry_business_date is null and entry_competence_year is null and entry_competence_month is null
    end
  ),
  -- Unidade com efeito carrega o que foi declarado: situação, custo e data.
  constraint opening_stock_units_effect_declared_check check (
    outcome not in ('created', 'linked')
    or (declared_title is not null and declared_category is not null and declared_condition is not null
      and declared_status is not null and cost_kind is not null and entry_date_precision is not null)
  )
);

-- Vínculo e criação nunca ligam o mesmo item a duas origens.
create unique index opening_stock_units_company_item_unique
  on public.opening_stock_units (company_id, item_id)
  where item_id is not null;

create index idx_opening_stock_units_company_outcome
  on public.opening_stock_units (company_id, outcome);

create trigger trg_opening_stock_units_append_only
  before update or delete on public.opening_stock_units
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_stock_units_sealed
  before insert on public.opening_stock_units
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

-- ---------------------------------------------------------------------------
-- 5. public.opening_balances — fotografia por natureza, jamais caixa ou obrigação
-- ---------------------------------------------------------------------------

create table public.opening_balances (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  nature text not null check (nature in ('cash', 'receivable', 'payable')),
  amount_state text not null check (amount_state in ('declared', 'confirmed_zero')),
  -- Caixa negativo é recusado (MIG03-NEGATIVE-CASH, padrão inicial). Teto = `maxBalanceCents`.
  amount_cents bigint not null check (amount_cents >= 0 and amount_cents <= 100000000000000),
  conferred_by_user boolean not null check (conferred_by_user),
  conference_note text check (conference_note is null or pg_catalog.char_length(conference_note) <= 2000),
  breakdown_item_count integer not null default 0 check (breakdown_item_count >= 0),
  constraint opening_balances_zero_requires_attestation_check check (
    (amount_state = 'confirmed_zero' and amount_cents = 0)
    or (amount_state = 'declared' and amount_cents > 0)
  ),
  -- Detalhe só existe em a receber e a pagar.
  constraint opening_balances_breakdown_nature_check check (
    breakdown_item_count = 0 or nature in ('receivable', 'payable')
  ),
  constraint opening_balances_company_id_id_unique unique (company_id, id),
  constraint opening_balances_item_fk_target unique (company_id, opening_id, id, nature),
  -- Caixa único e uma linha por natureza (MIG03-CASH-BOXES, padrão inicial).
  constraint opening_balances_company_nature_unique unique (company_id, nature),
  constraint opening_balances_opening_fk
    foreign key (company_id, opening_id)
    references public.company_openings (company_id, id)
    on delete restrict
);

create trigger trg_opening_balances_append_only
  before update or delete on public.opening_balances
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_balances_sealed
  before insert on public.opening_balances
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

-- ---------------------------------------------------------------------------
-- 6. public.opening_balance_items — detalhe opcional de a receber e a pagar
-- ---------------------------------------------------------------------------

create table public.opening_balance_items (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  balance_id uuid not null,
  nature text not null check (nature in ('receivable', 'payable')),
  item_key text not null check (pg_catalog.char_length(pg_catalog.btrim(item_key)) between 1 and 256),
  label text not null check (pg_catalog.char_length(pg_catalog.btrim(label)) between 1 and 2000),
  counterparty_label text check (counterparty_label is null or pg_catalog.char_length(counterparty_label) <= 2000),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 100000000000000),
  -- Vencimento nunca é deduzido: `month_only` e `unknown` continuam assim.
  due_date_precision text not null check (due_date_precision in ('exact_date', 'month_only', 'unknown')),
  due_business_date date,
  due_competence_year integer,
  due_competence_month integer check (due_competence_month is null or due_competence_month between 1 and 12),
  constraint opening_balance_items_balance_item_key_unique unique (balance_id, item_key),
  constraint opening_balance_items_balance_fk
    foreign key (company_id, opening_id, balance_id, nature)
    references public.opening_balances (company_id, opening_id, id, nature)
    on delete restrict,
  constraint opening_balance_items_due_shape_check check (
    case due_date_precision
      when 'exact_date' then due_business_date is not null
        and due_competence_year is null and due_competence_month is null
      when 'month_only' then due_business_date is null
        and due_competence_year is not null and due_competence_month is not null
      else due_business_date is null and due_competence_year is null and due_competence_month is null
    end
  )
);

create index idx_opening_balance_items_balance
  on public.opening_balance_items (company_id, balance_id);

create trigger trg_opening_balance_items_append_only
  before update or delete on public.opening_balance_items
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_balance_items_sealed
  before insert on public.opening_balance_items
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

-- A soma do detalhe é exatamente o total do saldo. Avaliado no commit, depois de todos os
-- itens da transação. Complementa a validação do comando (defesa em profundidade).
create function internal.assert_opening_balance_breakdown_exact()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_count integer;
  v_sum numeric;
begin
  select pg_catalog.count(*), coalesce(pg_catalog.sum(i.amount_cents::numeric), 0)
  into v_count, v_sum
  from public.opening_balance_items i
  where i.company_id = new.company_id
    and i.balance_id = new.id;

  if v_count <> new.breakdown_item_count then
    raise exception 'opening balance % declares % breakdown items but has %',
      new.id, new.breakdown_item_count, v_count
      using errcode = '23514';
  end if;
  if v_count > 0 and v_sum <> new.amount_cents::numeric then
    raise exception 'opening balance % breakdown total % differs from amount %',
      new.id, v_sum, new.amount_cents
      using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function internal.assert_opening_balance_breakdown_exact() from public, anon, authenticated;

create constraint trigger trg_opening_balances_breakdown_exact
  after insert on public.opening_balances
  deferrable initially deferred
  for each row
  execute function internal.assert_opening_balance_breakdown_exact();

-- ---------------------------------------------------------------------------
-- 7. public.opening_overlap_decisions — decisões de sobreposição, vínculo 1:1
-- ---------------------------------------------------------------------------

create table public.opening_overlap_decisions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  pair_key text not null,
  legacy_record_id uuid not null,
  operational_sale_id uuid not null,
  decision text not null check (decision in ('link_same_fact', 'distinct_occurrences', 'keep_unreconciled')),
  state text not null check (state in ('linked', 'pending_value_decision', 'distinct', 'unreconciled')),
  basis jsonb not null check (pg_catalog.jsonb_typeof(basis) = 'array'),
  -- Divergência fica pendente e fora do total conciliado (MIG03-OVERLAP-VALUE-PRECEDENCE).
  values_diverge boolean not null,
  field_comparisons jsonb not null check (pg_catalog.jsonb_typeof(field_comparisons) = 'array'),
  acknowledged_pair_keys jsonb not null check (pg_catalog.jsonb_typeof(acknowledged_pair_keys) = 'array'),
  note text check (note is null or pg_catalog.char_length(note) <= 2000),
  constraint opening_overlap_decisions_pair_key_check check (
    pair_key = 'overlap:' || legacy_record_id::text || '::' || operational_sale_id::text
  ),
  constraint opening_overlap_decisions_decision_state_check check (
    (decision = 'link_same_fact'
      and ((state = 'pending_value_decision' and values_diverge) or (state = 'linked' and not values_diverge)))
    or (decision = 'distinct_occurrences' and state = 'distinct')
    or (decision = 'keep_unreconciled' and state = 'unreconciled')
  ),
  constraint opening_overlap_decisions_company_pair_unique unique (company_id, pair_key),
  constraint opening_overlap_decisions_opening_fk
    foreign key (company_id, opening_id)
    references public.company_openings (company_id, id)
    on delete restrict,
  -- As duas fontes seguem consultáveis e protegidas contra remoção.
  constraint opening_overlap_decisions_legacy_fk
    foreign key (company_id, legacy_record_id)
    references public.legacy_sales_records (company_id, id)
    on delete restrict,
  constraint opening_overlap_decisions_sale_fk
    foreign key (company_id, operational_sale_id)
    references public.sales (company_id, id)
    on delete restrict
);

-- MIG03-OVERLAP-CARDINALITY (padrão inicial): vínculo estritamente 1:1.
create unique index opening_overlap_decisions_legacy_link_unique
  on public.opening_overlap_decisions (company_id, legacy_record_id)
  where decision = 'link_same_fact';

create unique index opening_overlap_decisions_sale_link_unique
  on public.opening_overlap_decisions (company_id, operational_sale_id)
  where decision = 'link_same_fact';

create index idx_opening_overlap_decisions_company_state
  on public.opening_overlap_decisions (company_id, state);

create trigger trg_opening_overlap_decisions_append_only
  before update or delete on public.opening_overlap_decisions
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_overlap_decisions_sealed
  before insert on public.opening_overlap_decisions
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

-- ---------------------------------------------------------------------------
-- 8. public.opening_straddling_months — atestação do mês atravessado
-- ---------------------------------------------------------------------------

create table public.opening_straddling_months (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  opening_id uuid not null,
  competence_year integer not null check (competence_year between 1970 and 2100),
  competence_month integer not null check (competence_month between 1 and 12),
  status text not null check (status in ('pending_reconciliation', 'explicitly_reconciled')),
  user_confirmed boolean not null,
  reconciliation_note text check (reconciliation_note is null or pg_catalog.char_length(reconciliation_note) <= 2000),
  legacy_record_count integer not null check (legacy_record_count >= 1),
  -- O lado de cada registro nunca é deduzido e o mês fica fora do consolidado
  -- (MIG03-STRADDLING-METHOD, padrão inicial: só a atestação explícita).
  side_of_cutoff_deduced boolean not null default false check (not side_of_cutoff_deduced),
  included_in_consolidated_view boolean not null default false check (not included_in_consolidated_view),
  constraint opening_straddling_months_attestation_check check (
    (status = 'explicitly_reconciled'
      and user_confirmed
      and reconciliation_note is not null
      and pg_catalog.char_length(pg_catalog.btrim(reconciliation_note)) >= 1)
    or (status = 'pending_reconciliation' and not user_confirmed and reconciliation_note is null)
  ),
  constraint opening_straddling_months_company_month_unique
    unique (company_id, competence_year, competence_month),
  constraint opening_straddling_months_opening_fk
    foreign key (company_id, opening_id)
    references public.company_openings (company_id, id)
    on delete restrict
);

create trigger trg_opening_straddling_months_append_only
  before update or delete on public.opening_straddling_months
  for each row
  execute function internal.prevent_append_only_mutation();

create trigger trg_opening_straddling_months_sealed
  before insert on public.opening_straddling_months
  for each row
  execute function internal.assert_opening_child_in_opening_transaction();

-- ---------------------------------------------------------------------------
-- 9. RLS, grants e leitura: somente `owner` ativo, somente `select`
-- ---------------------------------------------------------------------------

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'company_openings', 'opening_stock_units', 'opening_balances', 'opening_balance_items',
    'opening_overlap_decisions', 'opening_straddling_months'
  ] loop
    execute pg_catalog.format('alter table public.%I enable row level security', v_table);
    execute pg_catalog.format('alter table public.%I force row level security', v_table);
    execute pg_catalog.format('revoke all on table public.%I from public, anon, authenticated', v_table);
    execute pg_catalog.format('grant select on table public.%I to authenticated', v_table);
    execute pg_catalog.format(
      'create policy %I on public.%I for select to authenticated using (
         exists (
           select 1 from public.company_memberships m
           where m.company_id = %I.company_id
             and m.user_id = (select auth.uid())
             and m.role = ''owner''
             and m.status = ''active''
         )
       )',
      v_table || '_select_active_owner', v_table, v_table
    );
  end loop;
end;
$$;
