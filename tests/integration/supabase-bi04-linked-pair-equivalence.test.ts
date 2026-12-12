import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  confirmOpeningWithDecisions,
  expectedDedupedMonth,
  pairKeyOf,
  pairOf,
  seedLegacyBackdated,
  seedOperationalSales,
  type BlockerCode,
  type Scope,
} from './bi04-linked-pair-fixtures'
import { createBatch, createOwner } from './mig03-opening-fixtures'

/**
 * BI-04 · Equivalência de vínculos 1:1 selados (análise e especificação executável).
 *
 * Um par 1:1 só entra uma vez quando receita e custo coincidem com a base operacional da BI-01.
 * Os casos confrontam a consulta real com o oráculo de leitura das fixtures.
 *
 * Não escolhe valor em divergência, não altera migration, tipo nem tela. Dados sintéticos, uma transação por caso,
 * sempre desfeita. Exige DATABASE_URL de um Postgres efêmero com as migrations aplicadas.
 */

let client: Client
let scope: Scope

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) throw new Error('DATABASE_URL é obrigatória para validar a equivalência dos vínculos.')
  client = new Client({ connectionString })
  await client.connect()
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  const { user, company } = await createOwner(client, 'Vínculos sintéticos')
  scope = { company, owner: user, batch: await createBatch(client, company, user) }
  await client.query("select set_config('request.jwt.claim.sub', $1, true)", [user])
})

afterEach(() => client.query('rollback'))

const readMonth = async (month: number) =>
  (await client.query<{ v: Record<string, unknown> }>(
    'select internal.compute_bi04_unambiguous_month_values($1, 2026, $2) as v', [scope.company, month],
  )).rows[0]!.v

const blockersOf = async (legacy: string, sale: string): Promise<readonly BlockerCode[]> =>
  (await pairOf(client, scope.company, legacy, sale)).blockers

const readEquivalentCount = async (openingId: string) =>
  (await client.query<{ count: string }>(
    'select equivalent_count::text as count from internal.compute_bi04_equal_linked_sales($1, $2, 2026, 3)',
    [scope.company, openingId],
  )).rows[0]!.count

/** Um par legado/venda com valores dados e a decisão `link_same_fact`, confirmado numa abertura. */
async function linkedPair(
  spec: { revenue?: number; cost?: number; saleRevenue?: number; saleCost?: number | null; label?: string; month?: number } = {},
) {
  const month = spec.month ?? 3
  const label = spec.label ?? 'Placa de vídeo equivalente'
  const [legacy] = await seedLegacyBackdated(client, scope, [
    { label, month, revenue: spec.revenue ?? 150_000, cost: spec.cost ?? 100_000 },
  ])
  const [sale] = await seedOperationalSales(client, scope.company, [
    { titles: [label], month, revenue: spec.saleRevenue ?? spec.revenue ?? 150_000, cost: spec.saleCost === undefined ? (spec.cost ?? 100_000) : spec.saleCost },
  ])
  const opening = await confirmOpeningWithDecisions(client, scope, [{ legacy: legacy!, sale: sale!, decision: 'link_same_fact' }])
  return { legacy: legacy!, sale: sale!, opening, month }
}

describe('BI-04 · vínculos 1:1 · par equivalente', () => {
  it('o par equivalente é selado e contado uma vez', async () => {
    const { legacy, sale, month } = await linkedPair()
    const stored = (await client.query(
      'select decision, state, values_diverge, field_comparisons from public.opening_overlap_decisions where company_id = $1',
      [scope.company],
    )).rows
    expect(stored).toEqual([expect.objectContaining({ decision: 'link_same_fact', state: 'linked', values_diverge: false })])
    expect(stored[0].field_comparisons.map((entry: { comparison: string }) => entry.comparison)).toEqual(['equal', 'equal'])
    expect(await readMonth(month)).toEqual({
      status: 'candidate', competenceKey: '2026-03', netRevenueCents: '150000', recognizedCostCents: '100000', salesProfitCents: '50000',
    })
    expect(await pairOf(client, scope.company, legacy, sale)).toMatchObject({ equivalent: true, blockers: [] })
  })

  it('o oráculo confere com a BI-01: soma das linhas da venda = receita e custo operacionais do mês', async () => {
    const { month } = await linkedPair()
    const [extra] = await seedOperationalSales(client, scope.company, [
      { titles: ['Venda avulsa'], month, revenue: 70_000, cost: 30_000 },
    ])
    expect(extra).toBeTruthy()
    const lines = (await client.query<{ net: string; cost: string }>(
      `select sum(net_revenue_amount_cents)::text as net, sum(total_cost_cents)::text as cost
       from public.sale_lines where company_id = $1 and competence_year = 2026 and competence_month = $2`,
      [scope.company, month],
    )).rows[0]!
    const bi01 = (await client.query<{ s: Record<string, string> }>(
      "select internal.compute_bi01_period_evidence($1, 'operational', 2026, $2) -> 'snapshot_summary' as s", [scope.company, month],
    )).rows[0]!.s
    expect(lines).toEqual({ net: bi01.net_revenue_cents, cost: bi01.recognized_known_cost_cents })
  })

  it('o par equivalente entra uma vez: legado e operacional não se somam', async () => {
    const month = 3
    const [legacy] = await seedLegacyBackdated(client, scope, [
      { label: 'Placa de vídeo equivalente', month, revenue: 150_000, cost: 100_000 },
      { label: 'Cabo avulso legado', month, revenue: 12_000, cost: 2_000 },
    ])
    const [sale] = await seedOperationalSales(client, scope.company, [
      { titles: ['Placa de vídeo equivalente'], month, revenue: 150_000, cost: 100_000 },
      { titles: ['Venda avulsa operacional'], month, revenue: 70_000, cost: 30_000 },
    ])
    await confirmOpeningWithDecisions(client, scope, [{ legacy: legacy!, sale: sale!, decision: 'link_same_fact' }])
    const expected = await expectedDedupedMonth(client, scope.company, month)
    expect(expected).toMatchObject({
      operationalRevenueCents: 220_000n, legacyRevenueCents: 162_000n, duplicatedRevenueCents: 150_000n,
      duplicatedCostCents: 100_000n, revenueCents: 232_000n, costCents: 132_000n, profitCents: 100_000n,
    })
    const values = {
      status: 'candidate', competenceKey: '2026-03', netRevenueCents: '232000', recognizedCostCents: '132000', salesProfitCents: '100000',
    }
    expect(await readMonth(month)).toEqual(values)
    const query = "select public.query_opening_monthly_sales_values($1, '2026-03', '2026-03') as v"
    expect((await client.query(query, [scope.company])).rows[0]?.v).toMatchObject({ status: 'ready', months: [values] })
    await seedLegacyBackdated(client, scope, [{ label: 'Venda retroativa', month, revenue: 55_000, cost: 30_000 }])
    expect((await client.query(query, [scope.company])).rows[0]?.v).toEqual({ companyId: scope.company, status: 'proof_unverified' })
  })
})

describe('BI-04 · vínculos 1:1 · o que bloqueia a equivalência', () => {
  it.each(['operacional', 'legado'] as const)(
    'candidato %s acrescentado depois da abertura apenas pelo título bloqueia na leitura viva',
    async (source) => {
      const { opening, month } = await linkedPair({ label: 'Placa de vídeo equivalente' })
      expect(await readEquivalentCount(opening.openingId)).toBe('1')

      if (source === 'operacional') {
        await seedOperationalSales(client, scope.company, [
          { titles: ['PLACA DE VIDEO EQUIVALENTE revisada'], month, revenue: 75_000, cost: 25_000 },
        ])
      } else {
        await seedLegacyBackdated(client, scope, [
          { label: 'PLACA DE VIDEO EQUIVALENTE revisada', month, revenue: 75_000, cost: 25_000 },
        ])
      }

      expect(await readEquivalentCount(opening.openingId)).toBe('0')
      expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
    },
  )

  it('venda restaurada com contador de ajuste mas sem evento não é equivalente', async () => {
    const { sale, opening, month } = await linkedPair()
    expect(await readEquivalentCount(opening.openingId)).toBe('1')
    await client.query('set local session_replication_role = replica')
    await client.query('update public.sales set adjusted_revenue_total_cents = 1000 where id = $1', [sale])

    expect(await readEquivalentCount(opening.openingId)).toBe('0')
    expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'linked_values_pending' })
  })

  it('receita divergente fica selada como pendente e o oráculo bloqueia', async () => {
    const { legacy, sale, month } = await linkedPair({ revenue: 90_000, saleRevenue: 80_000, label: 'Fonte divergente' })
    const sealed = (await client.query('select state, values_diverge from public.opening_overlap_decisions where company_id = $1', [scope.company])).rows
    expect(sealed).toEqual([{ state: 'pending_value_decision', values_diverge: true }])
    expect(await blockersOf(legacy, sale)).toEqual(expect.arrayContaining(['sealed_not_linked', 'sealed_comparison_unequal', 'revenue_differs']))
    expect(await expectedDedupedMonth(client, scope.company, month)).toBeNull()
    expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'overlap_unresolved' })
  })

  it('custo divergente, com receita igual, também fica pendente e bloqueia', async () => {
    const { legacy, sale } = await linkedPair({ cost: 100_000, saleCost: 90_000, label: 'Gabinete custo divergente' })
    expect((await client.query('select state from public.opening_overlap_decisions where company_id = $1', [scope.company])).rows)
      .toEqual([{ state: 'pending_value_decision' }])
    expect(await blockersOf(legacy, sale)).toEqual(expect.arrayContaining(['sealed_not_linked', 'cost_differs']))
  })

  it('custo operacional desconhecido NÃO diverge no selo (coalesce), mas o oráculo bloqueia', async () => {
    const { legacy, sale, month } = await linkedPair({ saleCost: null, label: 'Fonte sem custo conhecido' })
    // Achado: a divergência selada trata custo NULL como "não diverge"; a comparação selada, porém, é "different".
    const sealed = (await client.query(
      'select state, values_diverge, field_comparisons from public.opening_overlap_decisions where company_id = $1',
      [scope.company],
    )).rows[0]
    expect(sealed).toMatchObject({ state: 'linked', values_diverge: false })
    expect(sealed.field_comparisons.map((entry: { comparison: string }) => entry.comparison)).toEqual(['equal', 'different'])
    const blockers = await blockersOf(legacy, sale)
    expect(blockers).toEqual(expect.arrayContaining(['sealed_comparison_unequal', 'operational_cost_unknown', 'cost_differs']))
    expect(blockers).not.toContain('sealed_not_linked')
    expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'linked_values_pending' })
  })

  it('taxa ou frete mudam a receita líquida da BI-01 e bloqueiam, mesmo com a receita cobrada igual', async () => {
    const { legacy, sale } = await linkedPair({ label: 'Placa com taxa' })
    await client.query('savepoint with_fee')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `update public.sale_lines set fee_amount_cents = 1000, allocated_charges_cents = 1000, net_revenue_amount_cents = charged_amount_cents - 1000,
         profit_cents = charged_amount_cents - 1000 - total_cost_cents where sale_id = $1`, [sale])
    await client.query(
      `update public.sales set fee_amount_cents = 1000, total_charges_cents = 1000, net_revenue_amount_cents = charged_amount_cents - 1000,
         profit_cents = charged_amount_cents - 1000 - total_cost_cents where id = $1`, [sale])
    expect(await blockersOf(legacy, sale)).toEqual(expect.arrayContaining(['sale_has_charges', 'revenue_differs']))
    await client.query('rollback to savepoint with_fee')
    expect(await blockersOf(legacy, sale)).toEqual([])
  })

  it('cardinalidade do lado legado: dois candidatos de venda bloqueiam o vínculo, qualquer que seja a decisão', async () => {
    const [legacy] = await seedLegacyBackdated(client, scope, [{ label: 'Notebook duas vendas', month: 3, revenue: 150_000, cost: 100_000 }])
    const [first, second] = await seedOperationalSales(client, scope.company, [
      { titles: ['Notebook duas vendas'], month: 3, revenue: 150_000, cost: 100_000 },
      { titles: ['Outra venda mesma receita'], month: 3, revenue: 150_000, cost: 100_000 },
    ])
    await confirmOpeningWithDecisions(client, scope, [
      { legacy: legacy!, sale: first!, decision: 'link_same_fact' },
      { legacy: legacy!, sale: second!, decision: 'distinct_occurrences' },
    ])
    expect(await blockersOf(legacy!, first!)).toEqual(expect.arrayContaining(['legacy_cardinality']))
    expect(await readMonth(3)).toEqual({ status: 'blocked', reason: 'overlap_unresolved' })
  })

  it('cardinalidade do lado da venda: dois registros legados para a mesma venda bloqueiam', async () => {
    const [first, second] = await seedLegacyBackdated(client, scope, [
      { label: 'Mouse primeiro registro', month: 3, revenue: 150_000, cost: 100_000 },
      { label: 'Teclado segundo registro', month: 3, revenue: 150_000, cost: 100_000 },
    ])
    const [sale] = await seedOperationalSales(client, scope.company, [{ titles: ['Mouse primeiro registro'], month: 3, revenue: 150_000, cost: 100_000 }])
    await confirmOpeningWithDecisions(client, scope, [
      { legacy: first!, sale: sale!, decision: 'link_same_fact' },
      { legacy: second!, sale: sale!, decision: 'distinct_occurrences' },
    ])
    expect(await blockersOf(first!, sale!)).toEqual(expect.arrayContaining(['sale_cardinality']))
    expect(await readMonth(3)).toEqual({ status: 'blocked', reason: 'linked_values_pending' })
  })

  it('o banco recusa um segundo vínculo link_same_fact da mesma venda ou do mesmo legado, mesmo em restauração privilegiada', async () => {
    const { legacy, sale, opening } = await linkedPair()
    const [otherLegacy] = await seedLegacyBackdated(client, scope, [{ label: 'Outro registro legado', month: 3, revenue: 150_000, cost: 100_000 }])
    const [otherSale] = await seedOperationalSales(client, scope.company, [{ titles: ['Outra venda'], month: 3, revenue: 150_000, cost: 100_000 }])
    const insert = (l: string, s: string) => client.query(
      `insert into public.opening_overlap_decisions (company_id, opening_id, pair_key, legacy_record_id, operational_sale_id, decision,
         state, basis, values_diverge, field_comparisons, acknowledged_pair_keys)
       values ($1, $2, $3, $4, $5, 'link_same_fact', 'linked', '[]', false, '[]', '[]')`,
      [scope.company, opening.openingId, pairKeyOf(l, s), l, s],
    )
    await client.query('set local session_replication_role = replica')
    await client.query('savepoint same_sale')
    await expect(insert(otherLegacy!, sale)).rejects.toMatchObject({ code: '23505' })
    await client.query('rollback to savepoint same_sale')
    await client.query('savepoint same_legacy')
    await expect(insert(legacy, otherSale!)).rejects.toMatchObject({ code: '23505' })
    await client.query('rollback to savepoint same_legacy')
  })

  it('custo zero confirmado nos dois lados é equivalente e o banco recusa zero legado sem confirmação', async () => {
    const zero = await linkedPair({ cost: 0, saleCost: 0, label: 'Brinde custo zero' })
    expect(await blockersOf(zero.legacy, zero.sale)).toEqual([])
    const bi01Legacy = (await client.query<{ s: Record<string, string | number> }>(
      "select internal.compute_bi01_period_evidence($1, 'legacy', 2026, 3) -> 'snapshot_summary' as s", [scope.company],
    )).rows[0]!.s
    expect(bi01Legacy).toMatchObject({ incomplete_record_count: 0, known_cost_cents: '0' })
    expect(await readMonth(zero.month)).toEqual({
      status: 'candidate', competenceKey: '2026-03', netRevenueCents: '150000', recognizedCostCents: '0', salesProfitCents: '150000',
    })

    // O próprio banco recusa custo zero legado sem confirmação (mesmo em restauração privilegiada), então a guarda
    // `legacy_value_unconfirmed` do oráculo é defesa em profundidade, igual à regra de incompletude da BI-01.
    await client.query('savepoint unconfirmed_zero')
    await client.query('set local session_replication_role = replica')
    await expect(client.query('update public.legacy_sales_records set unit_cost_zero_confirmed = false where id = $1', [zero.legacy]))
      .rejects.toMatchObject({ code: '23514' })
    await client.query('rollback to savepoint unconfirmed_zero')
  })

  it('custo zero confirmado no legado contra custo operacional desconhecido não é equivalente', async () => {
    const unknown = await linkedPair({ cost: 0, saleCost: null, label: 'Cabo zero com venda sem custo' })
    expect(await blockersOf(unknown.legacy, unknown.sale)).toEqual(expect.arrayContaining(['operational_cost_unknown', 'cost_differs']))
  })

  it('movimento depois da venda (ajuste ou recuperação de encargo) bloqueia o par e invalida a prova do mês', async () => {
    const { legacy, sale, month } = await linkedPair()
    await client.query('savepoint adjustment')
    await client.query(
      `insert into public.sale_adjustments (company_id, sale_id, adjustment_kind, effective_date, competence_year,
         competence_month, reason, affected_line_count, revenue_adjustment_cents, cost_completeness,
         reintegrated_cost_cents, profit_impact_cents, actor_source, command_execution_id)
       values ($1, $2, 'post_sale_discount', '2026-04-02', 2026, 4, 'Ajuste sintético', 1, 500, 'not_applicable', 0, -500,
         'system', gen_random_uuid())`, [scope.company, sale])
    expect(await blockersOf(legacy, sale)).toEqual(['post_sale_movement'])
    // O ajuste cai em outra competência, mas entra no pareamento: a prova do mês muda e nada é apurado.
    expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
    await client.query('rollback to savepoint adjustment')

    await client.query('savepoint recovery')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `insert into public.sale_charge_recoveries (company_id, sale_id, charge_id, charge_kind, amount_cents, effective_date,
         competence_year, competence_month, reason, actor_source, command_execution_id)
       values ($1, $2, gen_random_uuid(), 'sale_fee', 700, '2026-04-20', 2026, 4, 'Recuperação sintética', 'system', gen_random_uuid())`,
      [scope.company, sale])
    expect(await blockersOf(legacy, sale)).toEqual(['post_sale_movement'])
    expect(await readMonth(month)).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
    await client.query('rollback to savepoint recovery')
  })

  it('restaurado com cabeçalho e linhas incoerentes bloqueia', async () => {
    const { legacy, sale, month } = await linkedPair()
    const mutations: readonly [string, string, BlockerCode[]][] = [
      ['custo do cabeçalho diferente das linhas', 'update public.sales set total_cost_cents = 99000, profit_cents = net_revenue_amount_cents - 99000 where id = $1', ['header_lines_incoherent']],
      ['receita do cabeçalho diferente das linhas', 'update public.sales set gross_amount_cents = 151000, charged_amount_cents = 151000, net_revenue_amount_cents = 151000, profit_cents = 51000 where id = $1', ['header_lines_incoherent']],
      ['competência da linha diferente da do cabeçalho', "update public.sale_lines set delivery_date = '2026-04-10', competence_month = 4 where sale_id = $1", ['header_lines_incoherent']],
      ['venda sem linhas', 'delete from public.sale_lines where sale_id = $1', ['header_lines_incoherent', 'operational_cost_unknown']],
    ]
    for (const [name, sql, expected] of mutations) {
      await client.query('savepoint restored')
      await client.query('set local session_replication_role = replica')
      await client.query(sql, [sale])
      const blockers = await blockersOf(legacy, sale)
      expect(blockers, name).toEqual(expect.arrayContaining(expected))
      expect(blockers.length, name).toBeGreaterThan(0)
      expect(await readMonth(month), name).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
      await client.query('rollback to savepoint restored')
    }
    expect(await blockersOf(legacy, sale)).toEqual([])
  })

  it('restaurado com ponta ausente ou competências diferentes bloqueia', async () => {
    const { legacy, sale } = await linkedPair()
    await client.query('savepoint missing_sale')
    await client.query('set local session_replication_role = replica')
    await client.query('delete from public.sale_lines where sale_id = $1', [sale])
    await client.query('delete from public.sales where id = $1', [sale])
    expect(await blockersOf(legacy, sale)).toEqual(expect.arrayContaining(['sale_missing']))
    await client.query('rollback to savepoint missing_sale')

    await client.query('savepoint other_month')
    await client.query('set local session_replication_role = replica')
    await client.query('update public.legacy_sales_records set competence_month = 4 where id = $1', [legacy])
    expect(await blockersOf(legacy, sale)).toEqual(expect.arrayContaining(['competence_mismatch']))
    await client.query('rollback to savepoint other_month')
  })

  it('o selo exige divergência não nula e coerente com o estado', async () => {
    const { legacy, sale, opening } = await linkedPair()
    const insert = (state: string, diverge: boolean | null) => client.query(
      `insert into public.opening_overlap_decisions (company_id, opening_id, pair_key, legacy_record_id, operational_sale_id, decision,
         state, basis, values_diverge, field_comparisons, acknowledged_pair_keys)
       values ($1, $2, $3, $4, $5, 'link_same_fact', $6, '[]', $7, '[]', '[]')`,
      [scope.company, opening.openingId, `${pairKeyOf(legacy, sale)}-x`, legacy, sale, state, diverge],
    )
    await client.query('set local session_replication_role = replica')
    for (const [state, diverge, code] of [['linked', null, '23502'], ['linked', true, '23514'], ['pending_value_decision', false, '23514']] as const) {
      await client.query('savepoint seal_shape')
      await expect(insert(state, diverge)).rejects.toMatchObject({ code })
      await client.query('rollback to savepoint seal_shape')
    }
  })
})
