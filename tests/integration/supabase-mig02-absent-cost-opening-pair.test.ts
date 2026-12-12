import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate } from '../../src/domain/contracts'
import type { ExistingLegacyRecordSummary } from '../../src/migration/confirmationTypes'
import { buildOpeningHistoryFromLists, isOverlapPairCostUnknown } from '../../src/migration/openingDomain'
import { OPENING_LIMITS, type OpeningOverlapCandidatePair } from '../../src/migration/openingTypes'
import {
  confirmOpeningWithDecisions,
  seedLegacyBackdated,
  seedOperationalSales,
  type Scope,
} from './bi04-linked-pair-fixtures'
import { cents, createBatch, createOwner, review, serviceAs } from './mig03-opening-fixtures'

/**
 * MIG-02 custo ausente · par da revisão da abertura (MIG-03) até o leitor mensal, migration 20261213060000.
 *
 * Custo desconhecido (em qualquer lado, inclusive nos dois) nunca conta como "valores iguais": o par diverge,
 * o vínculo fica em pending_value_decision e o leitor mensal bloqueia o mês. O domínio TypeScript
 * (`buildOpeningHistoryFromLists`) e o servidor (`internal.build_opening_history_context`) precisam dar o mesmo
 * resultado. Dados sintéticos; uma transação desfeita por caso. Exige DATABASE_URL de um Postgres efêmero.
 */

const MONTH = 3
let client: Client
let scope: Scope

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) throw new Error('DATABASE_URL é obrigatória para a prova do par com custo ausente.')
  client = new Client({ connectionString })
  await client.connect()
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  const { user, company } = await createOwner(client, 'Par custo ausente')
  scope = { company, owner: user, batch: await createBatch(client, company, user) }
  await client.query("select set_config('request.jwt.claim.sub', $1, true)", [user])
})

afterEach(() => client.query('rollback'))

interface PairSpec {
  readonly label: string
  /** `null` = custo ausente declarado no legado. */
  readonly legacyCost: number | null
  /** `null` = custo desconhecido na venda operacional. */
  readonly saleCost: number | null
}

async function seedPair(spec: PairSpec) {
  const [legacy] = await seedLegacyBackdated(client, scope, [
    { label: spec.label, month: MONTH, revenue: 150_000, cost: spec.legacyCost ?? 100_000 },
  ])
  if (spec.legacyCost === null) {
    // Custo ausente declarado (D-11): custo e total nulos, marca de ausência e sem zero confirmado.
    await client.query('set local session_replication_role = replica')
    await client.query(
      `update public.legacy_sales_records
       set unit_cost_cents = null, total_cost_cents = null, unit_cost_zero_confirmed = false,
           unit_cost_absent_confirmed = true
       where id = $1`,
      [legacy],
    )
    await client.query('set local session_replication_role = origin')
  }
  const [sale] = await seedOperationalSales(client, scope.company, [
    { titles: [spec.label], month: MONTH, revenue: 150_000, cost: spec.saleCost },
  ])
  return { legacy: legacy!, sale: sale! }
}

/** Par exibido pela revisão da abertura (lido do servidor). */
async function serverPair(): Promise<OpeningOverlapCandidatePair> {
  const preview = await serviceAs(client, scope.owner).reviewOpening(review(scope.company))
  if (!preview.ok) throw new Error(`${preview.code}: ${preview.message}`)
  const pairs = preview.data.effectSummary.overlap.candidatePairs
  expect(pairs).toHaveLength(1)
  return pairs[0]!.pair
}

/** O mesmo par, montado pelo domínio TypeScript a partir das linhas gravadas. */
async function typescriptPair(legacyId: string, saleId: string): Promise<OpeningOverlapCandidatePair> {
  const legacyRow = (
    await client.query<{ product_name: string; unit_cost_cents: string | null; total_cost_cents: string | null; total_revenue_cents: string }>(
      'select product_name, unit_cost_cents, total_cost_cents, total_revenue_cents from public.legacy_sales_records where id = $1',
      [legacyId],
    )
  ).rows[0]!
  const saleRow = (
    await client.query<{ total_cost_cents: string | null; net_revenue_amount_cents: string; delivery_date: string }>(
      "select total_cost_cents, net_revenue_amount_cents, to_char(delivery_date, 'YYYY-MM-DD') as delivery_date from public.sales where id = $1",
      [saleId],
    )
  ).rows[0]!
  const legacy = {
    recordId: legacyId,
    recordKind: 'legacy_sale',
    companyId: scope.company,
    canonicalOriginKey: `origin-${legacyId}`,
    provenance: null,
    productOrLabel: legacyRow.product_name,
    competence: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: MONTH }),
    quantity: 1,
    unitCostCents: legacyRow.unit_cost_cents === null ? null : cents(Number(legacyRow.unit_cost_cents)),
    unitSalePriceCents: cents(Number(legacyRow.total_revenue_cents)),
    totalCostCents: legacyRow.total_cost_cents === null ? null : cents(Number(legacyRow.total_cost_cents)),
    totalRevenueCents: cents(Number(legacyRow.total_revenue_cents)),
    expenseAmountCents: null,
    expensePercentBasisPoints: null,
  } as unknown as ExistingLegacyRecordSummary
  const history = buildOpeningHistoryFromLists({
    companyId: scope.company,
    referenceDate: '2026-11-18',
    legacyRecords: [legacy],
    operationalSales: [
      {
        saleId,
        companyId: scope.company,
        businessDate: saleRow.delivery_date,
        itemTitles: [legacyRow.product_name],
        totalRevenueCents: cents(Number(saleRow.net_revenue_amount_cents)),
        totalCostCents: saleRow.total_cost_cents === null ? null : cents(Number(saleRow.total_cost_cents)),
      },
    ],
    limits: OPENING_LIMITS,
    sourceCoverage: { legacy: 'complete', operational: 'complete' },
  })
  expect(history.detection.pairs).toHaveLength(1)
  return history.detection.pairs[0]!
}

interface ReaderMonth {
  readonly month: string
  readonly linked: number
  readonly history: unknown
  readonly operation: unknown
  readonly closed: boolean
  readonly details: readonly Record<string, unknown>[]
}

const readerMonth = async (): Promise<ReaderMonth> => {
  const result = await client.query<{ data: { months: ReaderMonth[] } }>(
    "select public.query_bi04_reconciled_months($1, date '2026-03-01', date '2026-03-01') as data",
    [scope.company],
  )
  return result.rows[0]!.data.months[0]!
}

const cases: readonly [string, PairSpec][] = [
  ['legado com custo ausente e venda com custo conhecido', { label: 'Fonte legado sem custo', legacyCost: null, saleCost: 100_000 }],
  ['legado com custo conhecido e venda com custo desconhecido', { label: 'Fonte venda sem custo', legacyCost: 100_000, saleCost: null }],
  ['custo desconhecido nos dois lados', { label: 'Fonte sem custo nos dois', legacyCost: null, saleCost: null }],
]

describe('MIG-02 custo ausente · par da abertura até o leitor mensal', () => {
  it.each(cases)('%s: o par diverge, o vínculo fica pendente e o leitor mensal bloqueia o mês', async (_name, spec) => {
    const { legacy, sale } = await seedPair(spec)

    // Revisão da abertura (servidor): receita igual, custo desconhecido => diverge e avisa antes de vincular.
    const server = await serverPair()
    expect(server.valuesDiverge).toBe(true)
    expect(isOverlapPairCostUnknown(server)).toBe(true)
    const byField = new Map(server.fieldComparisons.map((entry) => [entry.field, entry]))
    expect(byField.get('totalRevenueCents')?.comparison).toBe('equal')
    expect(byField.get('totalCostCents')?.comparison).toBe('different')
    expect(
      [byField.get('totalCostCents')!.incomingDisplay, byField.get('totalCostCents')!.existingDisplay].filter((text) => text === 'Não informado'),
    ).toHaveLength(spec.legacyCost === null && spec.saleCost === null ? 2 : 1)

    // Paridade com o domínio TypeScript sobre as mesmas linhas.
    const local = await typescriptPair(legacy, sale)
    expect(local.valuesDiverge).toBe(server.valuesDiverge)
    expect(local.basis).toEqual(server.basis)
    expect(local.fieldComparisons).toEqual(server.fieldComparisons)
    expect(isOverlapPairCostUnknown(local)).toBe(true)

    // Vincular grava pending_value_decision com divergência e o leitor mensal não consolida o mês.
    await confirmOpeningWithDecisions(client, scope, [{ legacy, sale, decision: 'link_same_fact' }])
    const stored = (
      await client.query(
        'select decision, state, values_diverge, field_comparisons from public.opening_overlap_decisions where company_id = $1',
        [scope.company],
      )
    ).rows
    expect(stored).toEqual([
      expect.objectContaining({ decision: 'link_same_fact', state: 'pending_value_decision', values_diverge: true }),
    ])
    const month = await readerMonth()
    expect(month).toMatchObject({ month: '2026-03' })
    // O mês não consolida: nenhum vínculo conta, não há histórico nem operação e o par aparece como pendente.
    expect(month).toMatchObject({ linked: 0, history: null, operation: null, closed: false })
    expect(month.details).toEqual([expect.objectContaining({ kind: 'pair', historyCost: null === spec.legacyCost ? null : '100000' })])
  })

  it('custos conhecidos e iguais seguem como vínculo limpo, igual no servidor e no TypeScript', async () => {
    const { legacy, sale } = await seedPair({ label: 'Fonte com custo conhecido', legacyCost: 100_000, saleCost: 100_000 })
    const server = await serverPair()
    expect(server.valuesDiverge).toBe(false)
    expect(isOverlapPairCostUnknown(server)).toBe(false)
    expect(server.fieldComparisons.map((entry) => entry.comparison)).toEqual(['equal', 'equal'])
    expect(await typescriptPair(legacy, sale)).toEqual(server)
    await confirmOpeningWithDecisions(client, scope, [{ legacy, sale, decision: 'link_same_fact' }])
    expect(
      (await client.query('select state, values_diverge from public.opening_overlap_decisions where company_id = $1', [scope.company])).rows,
    ).toEqual([{ state: 'linked', values_diverge: false }])
    // O leitor mensal conta o vínculo limpo.
    expect(await readerMonth()).toMatchObject({ linked: 1 })
  })
})
