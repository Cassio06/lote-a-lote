import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { ReviewOpeningInput } from '../../src/migration/openingTypes'
import { review, seedLegacySales, serviceAs } from './mig03-opening-fixtures'

/**
 * BI-04 · Fixtures e oráculo da equivalência de vínculos 1:1 selados (somente dados sintéticos).
 *
 * O oráculo é a ESPECIFICAÇÃO EXECUTÁVEL, escrita só em SQL de leitura dentro do teste, do que a SQL de
 * produção precisa provar antes de deduplicar um par `link_same_fact` selado na abertura. Ele não é
 * política de escolha de valor: um par que diverge em qualquer centavo de receita ou custo fica bloqueado,
 * nunca resolvido. Reuse-o para comparar a futura função de apuração com o mesmo conjunto de cenários.
 *
 * Invariantes (cada código de bloqueio abaixo corresponde a uma):
 *  - sealed_not_linked          o par selado é `link_same_fact` + `linked` + sem divergência;
 *  - sealed_comparison_unequal  toda comparação selada (receita e custo) é `equal`; a divergência selada
 *                               trata custo NULL como divergente; a comparação selada também é conferida;
 *  - legacy_missing/sale_missing as duas pontas existem (a FK não vale em restauração privilegiada);
 *  - competence_mismatch        mesma competência nas duas pontas;
 *  - legacy_cardinality         o registro legado tem exatamente um candidato e uma decisão;
 *  - sale_cardinality           a venda tem exatamente um candidato e uma decisão;
 *  - header_lines_incoherent    cabeçalho da venda = soma das linhas (receita cobrada, líquida, encargos,
 *                               custo) e competência das linhas = a do cabeçalho; a BI-01 lê as linhas;
 *  - operational_cost_unknown   toda linha com custo conhecido (a BI-01 só reconhece custo conhecido);
 *  - legacy_value_unconfirmed   zero no legado só vale se confirmado (mesma regra da BI-01);
 *  - sale_has_charges           taxa ou frete mudam a receita líquida da BI-01;
 *  - post_sale_movement         ajuste ou recuperação de encargo depois da venda;
 *  - revenue_differs/cost_differs  igualdade EXATA contra a base operacional da BI-01 (soma das linhas).
 */

export const PAIR_YEAR = 2026

export interface LegacySpec {
  readonly label: string
  readonly month: number
  readonly revenue: number
  readonly cost: number
}

export interface SaleSpec {
  readonly titles: readonly string[]
  readonly month: number
  readonly day?: number
  readonly revenue: number
  /** `null` = custo desconhecido (venda `unknown`). */
  readonly cost: number | null
}

export interface Seeded {
  readonly legacy: readonly string[]
  readonly sales: readonly string[]
}

export interface Scope {
  readonly company: string
  readonly owner: string
  readonly batch: string
}

/** Registros legados com `imported_at` anterior à confirmação, como exige a prova mensal. */
export async function seedLegacyBackdated(client: Client, scope: Scope, specs: readonly LegacySpec[]): Promise<string[]> {
  const ids = await seedLegacySales(
    client,
    scope,
    specs.map((spec) => ({ label: spec.label, month: spec.month, revenue: spec.revenue, cost: spec.cost })),
  )
  await client.query('set local session_replication_role = replica')
  await client.query("update public.legacy_sales_records set imported_at = now() - interval '1 day' where id = any($1::uuid[])", [ids])
  await client.query('set local session_replication_role = origin')
  return ids
}

/** Vendas com cabeçalho e linhas coerentes (soma das linhas = cabeçalho). Uma unidade por título. */
export async function seedOperationalSales(client: Client, company: string, specs: readonly SaleSpec[]): Promise<string[]> {
  const ids: string[] = []
  for (const spec of specs) {
    const id = randomUUID()
    ids.push(id)
    const date = `${PAIR_YEAR}-${String(spec.month).padStart(2, '0')}-${String(spec.day ?? 10).padStart(2, '0')}`
    const known = spec.cost !== null
    await client.query(
      `insert into public.sales (id, company_id, origin_kind, delivery_date, competence_year, competence_month,
         gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
         known_cost_item_count, unknown_cost_item_count, total_cost_cents, profit_cents, recorded_by_source,
         command_execution_id)
       values ($1, $2, 'direct', $3, $4, $5, $6, $6, 0, $6, $7, $8, $9, $10, $11, 'system', gen_random_uuid())`,
      [
        id, company, date, PAIR_YEAR, spec.month, spec.revenue,
        known ? 'complete' : 'unknown', known ? spec.titles.length : 0, known ? 0 : spec.titles.length,
        spec.cost, known ? spec.revenue - spec.cost! : null,
      ],
    )
    for (const [index, title] of spec.titles.entries()) {
      const item = randomUUID()
      const revenue = index === 0 ? spec.revenue : 0
      const cost = known ? (index === 0 ? spec.cost : 0) : null
      await client.query(
        `insert into public.inventory_items (id, company_id, sku, category, title, operational_status, recorded_by_source, version)
         values ($1::uuid, $2, 'VENDIDO-' || $1::text, 'GPU', $3, 'sold', 'system', 2)`,
        [item, company, title],
      )
      await client.query(
        `insert into public.sale_lines (company_id, sale_id, line_order, item_id, sku, title, category, condition,
           item_version_after_sale, gross_amount_cents, charged_amount_cents, allocated_charges_cents,
           net_revenue_amount_cents, cost_state, cost_origin, allocated_cost_cents, total_cost_cents, profit_cents,
           delivery_date, competence_year, competence_month)
         values ($1, $2, $3, $4::uuid, 'VENDIDO-' || $4::text, $5, 'GPU', 'used', 2, $6, $6, 0, $6,
           $7, $8, $9, $9, $10, $11, $12, $13)`,
        [
          company, id, index + 1, item, title, revenue,
          known ? 'known' : 'unknown', known ? 'acquisition_allocation' : 'unknown', cost,
          known ? revenue - cost! : null, date, PAIR_YEAR, spec.month,
        ],
      )
    }
  }
  return ids
}

export type LinkDecision = 'link_same_fact' | 'distinct_occurrences' | 'keep_unreconciled'

export interface PairDecision {
  readonly legacy: string
  readonly sale: string
  readonly decision: LinkDecision
}

export const pairKeyOf = (legacy: string, sale: string) => `overlap:${legacy}::${sale}`

/**
 * Confirma a abertura com a prova mensal (opt-in) e as decisões dadas. Reconhece, em cada decisão, todos os
 * pares exibidos do mesmo registro legado, como o domínio exige. Pares sem decisão ficam sem conciliar.
 */
export async function confirmOpeningWithDecisions(
  client: Client,
  scope: Scope,
  decisions: readonly PairDecision[],
): Promise<{ openingId: string; version: string }> {
  const preview = await serviceAs(client, scope.owner).reviewOpening(review(scope.company))
  if (!preview.ok) throw new Error(`${preview.code}: ${preview.message}`)
  const shown = preview.data.effectSummary.overlap.candidatePairs.map((item) => item.pair)
  const input = {
    ...review(scope.company),
    includeMonthlyHistoryProof: true,
    overlapDecisions: decisions.map((item) => ({
      pairKey: pairKeyOf(item.legacy, item.sale),
      decision: item.decision,
      acknowledgedPairKeys: shown.filter((pair) => pair.legacyRecordId === item.legacy).map((pair) => pair.pairKey),
      note: null,
    })),
  } as ReviewOpeningInput
  await client.query("select set_config('request.jwt.claim.sub', $1, true)", [scope.owner])
  const raw = await client.query<{ data: { contentHash: string; reviewContextHash: string } }>(
    'select public.review_migration_opening($1, $2) as data', [scope.company, JSON.stringify(input)],
  )
  const version = `${raw.rows[0]!.data.contentHash}.${raw.rows[0]!.data.reviewContextHash}`
  const confirmed = await client.query<{ response_payload: { openingId: string } }>(
    'select * from public.confirm_migration_opening($1, $2, $3, true, $4)',
    [scope.company, randomUUID(), version, JSON.stringify(input)],
  )
  return { openingId: confirmed.rows[0]!.response_payload.openingId, version }
}

// -----------------------------------------------------------------------------
// Oráculo
// -----------------------------------------------------------------------------

export const BLOCKER_CODES = [
  'sealed_not_linked',
  'sealed_comparison_unequal',
  'legacy_missing',
  'sale_missing',
  'competence_mismatch',
  'legacy_cardinality',
  'sale_cardinality',
  'header_lines_incoherent',
  'operational_cost_unknown',
  'legacy_value_unconfirmed',
  'sale_has_charges',
  'post_sale_movement',
  'revenue_differs',
  'cost_differs',
] as const

export type BlockerCode = (typeof BLOCKER_CODES)[number]

export interface PairEquivalence {
  readonly pairKey: string
  readonly legacyId: string
  readonly saleId: string
  readonly decision: string
  readonly state: string
  readonly sealedValuesDiverge: boolean
  readonly blockers: readonly BlockerCode[]
  readonly equivalent: boolean
  /** Receita e custo do registro legado que seriam contados uma vez só quando equivalente. */
  readonly legacyRevenueCents: string | null
  readonly legacyCostCents: string | null
}

/**
 * Lê TODA decisão selada da empresa e a confronta com a base viva: o legado, o cabeçalho e as linhas da venda
 * (a base que a BI-01 soma), os movimentos posteriores e a cardinalidade dos candidatos. Só leitura.
 */
const PAIR_EQUIVALENCE_SQL = `
with decisions as (
  select d.* from public.opening_overlap_decisions d where d.company_id = $1
),
decision_counts_legacy as (
  select legacy_record_id as id, count(*) as n from decisions group by 1
),
decision_counts_sale as (
  select operational_sale_id as id, count(*) as n from decisions group by 1
),
candidates as (
  select l.id as legacy_id, s.id as sale_id
  from public.legacy_sales_records l
  join public.sales s
    on s.company_id = l.company_id and s.competence_year = l.competence_year and s.competence_month = l.competence_month
  where l.company_id = $1
    and (
      l.total_revenue_cents = s.charged_amount_cents
      or exists (
        select 1 from public.sale_lines sl
        where sl.company_id = s.company_id and sl.sale_id = s.id
          and pg_catalog.char_length(internal.normalize_migration_text_token(sl.title)) >= 4
          and pg_catalog.char_length(l.normalized_product_name) >= 4
          and (
            pg_catalog.strpos(internal.normalize_migration_text_token(sl.title) collate "C", l.normalized_product_name collate "C") > 0
            or pg_catalog.strpos(l.normalized_product_name collate "C", internal.normalize_migration_text_token(sl.title) collate "C") > 0
          )
      )
    )
),
candidates_per_legacy as (select legacy_id as id, count(*) as n from candidates group by 1),
candidates_per_sale as (select sale_id as id, count(*) as n from candidates group by 1),
lines as (
  select sl.sale_id,
    count(*) as line_count,
    sum(sl.charged_amount_cents)::numeric as charged,
    sum(sl.allocated_charges_cents)::numeric as charges,
    sum(sl.net_revenue_amount_cents)::numeric as net_revenue,
    count(*) filter (where sl.cost_state <> 'known' or sl.total_cost_cents is null or sl.profit_cents is null) as unknown_cost_lines,
    sum(sl.total_cost_cents) filter (where sl.cost_state = 'known' and sl.total_cost_cents is not null and sl.profit_cents is not null)::numeric as known_cost,
    pg_catalog.bool_or(sl.competence_year <> s.competence_year or sl.competence_month <> s.competence_month) as competence_differs
  from public.sale_lines sl
  join public.sales s on s.company_id = sl.company_id and s.id = sl.sale_id
  where sl.company_id = $1
  group by sl.sale_id
),
movements as (
  select sale_id from public.sale_adjustments where company_id = $1
  union
  select sale_id from public.sale_charge_recoveries where company_id = $1
)
select
  d.pair_key, d.legacy_record_id, d.operational_sale_id, d.decision, d.state, d.values_diverge,
  l.total_revenue_cents::text as legacy_revenue, l.total_cost_cents::text as legacy_cost,
  pg_catalog.array_remove(array[
    case when d.decision <> 'link_same_fact' or d.state <> 'linked' or d.values_diverge then 'sealed_not_linked' end,
    case when not (
        pg_catalog.jsonb_typeof(d.field_comparisons) = 'array'
        and pg_catalog.jsonb_array_length(d.field_comparisons) = 2
        and not exists (
          select 1 from pg_catalog.jsonb_array_elements(d.field_comparisons) e
          where e.value ->> 'comparison' is distinct from 'equal')
      ) then 'sealed_comparison_unequal' end,
    case when l.id is null then 'legacy_missing' end,
    case when s.id is null then 'sale_missing' end,
    case when l.id is not null and s.id is not null
      and (l.competence_year <> s.competence_year or l.competence_month <> s.competence_month) then 'competence_mismatch' end,
    case when coalesce(dl.n, 0) <> 1 or coalesce(cl.n, 0) <> 1 then 'legacy_cardinality' end,
    case when coalesce(ds.n, 0) <> 1 or coalesce(cs.n, 0) <> 1 then 'sale_cardinality' end,
    case when s.id is not null and (
        ln.sale_id is null
        or ln.charged is distinct from s.charged_amount_cents::numeric
        or ln.net_revenue is distinct from s.net_revenue_amount_cents::numeric
        or ln.charges is distinct from s.total_charges_cents::numeric
        or ln.competence_differs
        or (ln.unknown_cost_lines = 0 and ln.known_cost is distinct from s.total_cost_cents::numeric)
      ) then 'header_lines_incoherent' end,
    case when s.id is not null and (s.cost_completeness <> 'complete' or s.total_cost_cents is null
        or coalesce(ln.unknown_cost_lines, 1) > 0) then 'operational_cost_unknown' end,
    case when l.id is not null and (
        (l.total_cost_cents = 0 and not l.unit_cost_zero_confirmed)
        or (l.total_revenue_cents = 0 and not l.unit_sale_price_zero_confirmed)
      ) then 'legacy_value_unconfirmed' end,
    case when s.id is not null and (s.total_charges_cents <> 0 or coalesce(ln.charges, 0) <> 0) then 'sale_has_charges' end,
    case when exists (select 1 from movements m where m.sale_id = d.operational_sale_id) then 'post_sale_movement' end,
    case when l.id is not null and ln.sale_id is not null
      and ln.net_revenue is distinct from l.total_revenue_cents::numeric then 'revenue_differs' end,
    case when l.id is not null and ln.sale_id is not null
      and ln.known_cost is distinct from l.total_cost_cents::numeric then 'cost_differs' end
  ], null) as blockers
from decisions d
left join public.legacy_sales_records l on l.company_id = d.company_id and l.id = d.legacy_record_id
left join public.sales s on s.company_id = d.company_id and s.id = d.operational_sale_id
left join lines ln on ln.sale_id = d.operational_sale_id
left join decision_counts_legacy dl on dl.id = d.legacy_record_id
left join decision_counts_sale ds on ds.id = d.operational_sale_id
left join candidates_per_legacy cl on cl.id = d.legacy_record_id
left join candidates_per_sale cs on cs.id = d.operational_sale_id
order by d.pair_key
`

export async function readPairEquivalence(client: Client, company: string): Promise<readonly PairEquivalence[]> {
  const { rows } = await client.query<{
    pair_key: string
    legacy_record_id: string
    operational_sale_id: string
    decision: string
    state: string
    values_diverge: boolean
    legacy_revenue: string | null
    legacy_cost: string | null
    blockers: BlockerCode[]
  }>(PAIR_EQUIVALENCE_SQL, [company])
  return rows.map((row) => ({
    pairKey: row.pair_key,
    legacyId: row.legacy_record_id,
    saleId: row.operational_sale_id,
    decision: row.decision,
    state: row.state,
    sealedValuesDiverge: row.values_diverge,
    blockers: row.blockers,
    equivalent: row.blockers.length === 0,
    legacyRevenueCents: row.legacy_revenue,
    legacyCostCents: row.legacy_cost,
  }))
}

export async function pairOf(client: Client, company: string, legacy: string, sale: string): Promise<PairEquivalence> {
  const found = (await readPairEquivalence(client, company)).find((pair) => pair.pairKey === pairKeyOf(legacy, sale))
  if (!found) throw new Error('Par selado não encontrado.')
  return found
}

export interface DedupedMonth {
  readonly operationalRevenueCents: bigint
  readonly operationalCostCents: bigint
  readonly legacyRevenueCents: bigint
  readonly legacyCostCents: bigint
  /** Receita e custo do legado dos pares equivalentes, contados uma vez só (já presentes na base operacional). */
  readonly duplicatedRevenueCents: bigint
  readonly duplicatedCostCents: bigint
  readonly revenueCents: bigint
  readonly costCents: bigint
  readonly profitCents: bigint
}

/**
 * Valores esperados do mês quando todo vínculo selado é equivalente: BI-01 operacional + BI-01 legado menos o
 * legado dos pares equivalentes. `null` se qualquer vínculo do mês tem bloqueio (nada é escolhido nem somado).
 */
export async function expectedDedupedMonth(
  client: Client,
  company: string,
  month: number,
  year = PAIR_YEAR,
): Promise<DedupedMonth | null> {
  const summaries = await client.query<{ source: string; summary: Record<string, string | number> }>(
    `select 'operational' as source, internal.compute_bi01_period_evidence($1, 'operational', $2, $3) -> 'snapshot_summary' as summary
     union all
     select 'legacy', internal.compute_bi01_period_evidence($1, 'legacy', $2, $3) -> 'snapshot_summary'`,
    [company, year, month],
  )
  const operational = summaries.rows.find((row) => row.source === 'operational')!.summary
  const legacy = summaries.rows.find((row) => row.source === 'legacy')!.summary
  const monthPairs = await client.query<{ pair_key: string }>(
    `select d.pair_key from public.opening_overlap_decisions d
     left join public.legacy_sales_records l on l.company_id = d.company_id and l.id = d.legacy_record_id
     left join public.sales s on s.company_id = d.company_id and s.id = d.operational_sale_id
     where d.company_id = $1 and ((l.competence_year = $2 and l.competence_month = $3) or (s.competence_year = $2 and s.competence_month = $3))`,
    [company, year, month],
  )
  const keys = new Set(monthPairs.rows.map((row) => row.pair_key))
  const pairs = (await readPairEquivalence(client, company)).filter((pair) => keys.has(pair.pairKey))
  if (pairs.some((pair) => !pair.equivalent)) return null
  const duplicatedRevenueCents = pairs.reduce((sum, pair) => sum + BigInt(pair.legacyRevenueCents ?? '0'), 0n)
  const duplicatedCostCents = pairs.reduce((sum, pair) => sum + BigInt(pair.legacyCostCents ?? '0'), 0n)
  const operationalRevenueCents = BigInt(operational.net_revenue_cents as string)
  const operationalCostCents = BigInt(operational.recognized_known_cost_cents as string)
  const legacyRevenueCents = BigInt(legacy.known_revenue_cents as string)
  const legacyCostCents = BigInt(legacy.known_cost_cents as string)
  const revenueCents = operationalRevenueCents + legacyRevenueCents - duplicatedRevenueCents
  const costCents = operationalCostCents + legacyCostCents - duplicatedCostCents
  return {
    operationalRevenueCents, operationalCostCents, legacyRevenueCents, legacyCostCents,
    duplicatedRevenueCents, duplicatedCostCents, revenueCents, costCents, profitCents: revenueCents - costCents,
  }
}
