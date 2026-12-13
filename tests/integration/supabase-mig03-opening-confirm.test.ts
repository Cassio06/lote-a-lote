import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate } from '../../src/domain/contracts'
import {
  callRpc,
  cents,
  confirmFor,
  countRows,
  createOwner,
  review,
  reviewVersionFor,
  rowOf,
  seedItems,
  snapshotUntouched,
  unit,
  type Harness,
} from './mig03-opening-fixtures'

/**
 * Caminho completo do comando de efetivação da MIG-03 no Postgres efêmero real: criação,
 * vínculo, revisão e ignorados com recibo persistido, replay após commit e carga de 5.000 unidades.
 * Cada teste roda numa transação desfeita no fim. Dados sintéticos.
 */

let client: Client
let owner = ''
let company = ''
const harness: Harness = { client: undefined as never, owner: () => owner, company: () => company }
const count = (sql: string, params: unknown[] = [company]) => countRows(client, sql, params)

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a efetivação da MIG-03.')
  }
  client = new Client({ connectionString })
  await client.connect()
  ;(harness as { client: Client }).client = client
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  ;({ user: owner, company } = await createOwner(client, 'Abertura sintética A'))
})

afterEach(() => client.query('rollback'))

describe('MIG-03 · efetivação · caminho completo e recibo persistido', () => {
  it('grava criação, vínculo, revisão e ignorados com recibo, eventos e saldos próprios', async () => {
    const [target] = await seedItems(client, company, [{ title: 'Peça existente', status: 'available' }])
    const input = review(company, {
      stockUnits: [
        unit(company, 1, { serialNumber: 'SN-0001', notes: 'conferida' }),
        unit(company, 2, {
          unitCost: { kind: 'confirmed_zero', confirmedByUser: true },
          entryDate: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 9 }),
          listedPriceCents: cents(150_000),
          status: 'pending_inspection',
        }),
        unit(company, 3, { unitCost: { kind: 'unknown' }, entryDate: parseLegacyBusinessDate({ precision: 'unknown' }) }),
        unit(company, 4, { disposition: 'link_existing_unit', linkTargetItemId: target! }),
        unit(company, 5, { disposition: 'keep_in_review', status: 'reserved' }),
        unit(company, 6, { disposition: 'ignore', status: 'reserved' }),
        unit(company, 7, { selected: false }),
      ],
      unselectedCandidateUnitsCount: 3,
    })
    const before = await snapshotUntouched(client, company)
    const targetBefore = await client.query('select * from public.inventory_items where id = $1', [target])

    const result = rowOf(await confirmFor(harness, input))
    expect(result.replayed).toBe(false)
    const receipt = result.response_payload
    expect(receipt.executionId).toBe(result.execution_id)
    expect(receipt.counters).toMatchObject({
      selectedUnits: 6, createdUnits: 3, linkedUnits: 1, keptInReviewUnits: 1, ignoredUnits: 1,
      reservedKeptOrIgnoredUnits: 2, balances: 3, unselectedCandidateUnits: 3,
    })
    expect(receipt.units).toHaveLength(6)
    const byKey = new Map(receipt.units.map((row) => [row.unitKey, row]))
    expect(byKey.get('linha-4#1')).toMatchObject({ outcome: 'linked', itemId: target })
    expect(byKey.get('linha-5#1')).toMatchObject({ outcome: 'kept_in_review', itemId: null })
    expect(byKey.get('linha-6#1')).toMatchObject({ outcome: 'ignored', itemId: null })
    expect(byKey.has('linha-7#1')).toBe(false)

    // Itens criados: origem de abertura, sem aquisição e sem valor inventado.
    const created = receipt.units.filter((row) => row.outcome === 'created')
    expect(created).toHaveLength(3)
    const items = await client.query(
      `select id, sku, title, serial_number, operational_status, entry_date::text, allocated_cost_cents,
         listed_price_cents, origin_acquisition_id, recorded_by_source, created_by, notes
       from public.inventory_items where id = any($1) order by title`,
      [created.map((row) => row.itemId)],
    )
    expect(items.rows.map((row) => row.title)).toEqual(['Peça sintética 1', 'Peça sintética 2', 'Peça sintética 3'])
    const [first, second, third] = items.rows
    expect(first).toMatchObject({
      serial_number: 'SN-0001', operational_status: 'available', entry_date: '2026-10-02',
      allocated_cost_cents: '10000', origin_acquisition_id: null, recorded_by_source: 'migration',
      created_by: owner, notes: 'conferida',
    })
    expect(second).toMatchObject({ operational_status: 'pending_inspection', entry_date: null, allocated_cost_cents: '0', listed_price_cents: '150000' })
    expect(third).toMatchObject({ entry_date: null, allocated_cost_cents: null })
    expect(new Set(items.rows.map((row) => row.sku)).size).toBe(3)

    // Um evento próprio por unidade criada, com a data de referência. O vínculo não gera evento.
    const events = await client.query(
      `select event_type, previous_status, business_date::text, command_execution_id
       from public.inventory_item_events where company_id = $1`,
      [company],
    )
    expect(events.rows).toHaveLength(3)
    expect(
      events.rows.every(
        (row) => row.event_type === 'opening_recorded' && row.business_date === '2026-11-18'
          && row.command_execution_id === result.execution_id && row.previous_status === null,
      ),
    ).toBe(true)

    // O vínculo não altera o item existente (versão, updated_at, valores).
    expect((await client.query('select * from public.inventory_items where id = $1', [target])).rows[0]).toEqual(targetBefore.rows[0])

    const opening = await client.query('select * from public.company_openings where company_id = $1', [company])
    expect(opening.rows).toHaveLength(1)
    expect(opening.rows[0]).toMatchObject({
      id: receipt.openingId, command_execution_id: result.execution_id, confirmed_by: owner,
      review_version: receipt.reviewVersion, cutoff_semantics: 'end_of_day_inclusive',
      defaults_version: 'mig-03-initial-defaults.v1', unselected_candidate_units_count: 3,
    })
    expect(await count('public.opening_stock_units where company_id = $1')).toBe(6)
    const balances = await client.query(
      'select id, nature, amount_state, amount_cents from public.opening_balances where company_id = $1 order by nature',
      [company],
    )
    expect(balances.rows.map((row) => [row.nature, row.amount_state, row.amount_cents])).toEqual([
      ['cash', 'declared', '250000'], ['payable', 'confirmed_zero', '0'], ['receivable', 'declared', '80000'],
    ])
    expect(new Set(receipt.balances.map((row) => row.balanceId))).toEqual(new Set(balances.rows.map((row) => row.id)))

    // Ausência de efeitos fora do estoque e da abertura.
    expect(await snapshotUntouched(client, company)).toEqual(before)
    expect(receipt.nonEffects).toMatchObject({ cashEntries: 0, financialObligations: 0, sales: 0, reservations: 0 })
    expect(await count('public.cash_entries where company_id = $1')).toBe(0)
    expect(await count('internal.command_executions where company_id = $1')).toBe(1)
  })

  it('replay devolve o MESMO recibo sem reler o estoque alterado e sem gravar de novo', async () => {
    const input = review(company, { stockUnits: [unit(company, 1), unit(company, 2)] })
    const version = await reviewVersionFor(harness, input)
    const key = `abertura-${randomUUID()}`
    const first = rowOf(await confirmFor(harness, input, { key, version }))
    const itemsBefore = await count('public.inventory_items where company_id = $1')

    // O estoque muda depois do commit: a versão atual deixa de ser a esperada, mas o replay não relê.
    await seedItems(client, company, [{ title: 'Entrou depois' }])

    const replay = rowOf(await confirmFor(harness, input, { key, version }))
    expect(replay.replayed).toBe(true)
    expect(replay.execution_id).toBe(first.execution_id)
    expect(replay.response_payload).toEqual(first.response_payload)
    expect(await count('public.inventory_items where company_id = $1')).toBe(itemsBefore + 1)
    expect(await count('public.company_openings where company_id = $1')).toBe(1)
    expect(await count('public.inventory_item_events where company_id = $1')).toBe(2)
  })

  it('o recibo vem do servidor: contadores e ids calculados na transação, nunca do cliente', async () => {
    const input = review(company, { stockUnits: [unit(company, 1), unit(company, 2)] })
    const forged = {
      ...input,
      counters: { createdUnits: 99 },
      receipt: { openingId: randomUUID() },
    }
    const version = await reviewVersionFor(harness, input)
    const refused = await confirmFor(harness, forged as never, { version })
    expect(refused.error?.code).toBe('22023')
    const done = rowOf(await confirmFor(harness, input, { version }))
    const rows = await client.query<{ id: string }>('select id from public.inventory_items where company_id = $1', [company])
    expect(new Set(done.response_payload.units.map((row) => row.itemId))).toEqual(new Set(rows.rows.map((row) => row.id)))
    expect(done.response_payload.counters.createdUnits).toBe(2)
    const stored = await callRpc<{ opening: { receipt: unknown } }>(client, owner, 'get_migration_opening_state', { p_company_id: company })
    expect(stored.data!.opening.receipt).toEqual(done.response_payload)
  })
})

describe('MIG-03 · efetivação · carga', () => {
  it('5.000 unidades confirmam numa transação em tempo limitado e mantêm o SKU único', async () => {
    const units = Array.from({ length: 5_000 }, (_, index) =>
      unit(company, index + 1, { title: `Peça sintética ${index + 1}`, category: index % 2 === 0 ? 'GPU' : 'Memória' }),
    )
    const input = review(company, { stockUnits: units })
    const version = await reviewVersionFor(harness, input)
    const started = Date.now()
    const done = rowOf(await confirmFor(harness, input, { version }))
    const elapsed = Date.now() - started
    expect(done.response_payload.counters).toMatchObject({ selectedUnits: 5_000, createdUnits: 5_000 })
    expect(await count('public.inventory_items where company_id = $1')).toBe(5_000)
    expect(await count('public.inventory_item_events where company_id = $1')).toBe(5_000)
    expect(await count('public.opening_stock_units where company_id = $1')).toBe(5_000)
    const skus = await client.query<{ n: string }>('select count(distinct sku) as n from public.inventory_items where company_id = $1', [company])
    expect(Number(skus.rows[0]!.n)).toBe(5_000)
    // Cabe nos 8 s da API (statement_timeout do papel authenticated).
    expect(elapsed).toBeLessThan(8_000)
  }, 60_000)
})
