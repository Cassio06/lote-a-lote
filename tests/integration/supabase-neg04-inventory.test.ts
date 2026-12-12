import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { splitEventsIntoCycles } from '../../src/domain/inventory'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

function createMemoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.set(key, value)
    },
    removeItem: (key: string): void => {
      store.delete(key)
    },
  }
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: createMemoryStorage(),
    },
  })
}

function shiftDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function replaceDatabaseName(connectionString: string, dbName: string): string {
  const url = new URL(connectionString)
  url.pathname = `/${dbName}`
  return url.toString()
}

async function expectPgError(
  promise: Promise<unknown>,
  code: string,
  messagePart?: string,
): Promise<{ code?: string; message: string; detail?: string }> {
  try {
    await promise
  } catch (error) {
    const pgError = error as { code?: string; message: string; detail?: string }
    expect(pgError.code).toBe(code)
    if (messagePart) {
      expect(pgError.message).toContain(messagePart)
    }
    return pgError
  }
  throw new Error(`Esperava erro SQLSTATE ${code}, mas a chamada foi concluída.`)
}

const MIGRATIONS_UP_TO_001800 = [
  '20261211000100_fnd02_companies_and_memberships.sql',
  '20261211000200_fnd03_acquisitions_inventory_and_events.sql',
  '20261211000300_fnd03_internal_command_idempotency.sql',
  '20261211000400_est01_acquisitions_and_cost_allocation.sql',
  '20261211000500_est01_review_hardening.sql',
  '20261211000600_est01_reconciliation_tombstone.sql',
  '20261211000700_est02_inventory_query_and_price_change.sql',
  '20261211000800_est02_review_hardening.sql',
  '20261211000900_est03_inspection_maintenance_and_direct_costs.sql',
  '20261211001000_est03_review_hardening.sql',
  '20261211001100_fin01_payables_expenses_and_cash.sql',
  '20261211001200_fin01_review_hardening.sql',
  '20261211001300_neg01_reservations_deposits_and_cash.sql',
  '20261211001400_neg02_sales_conversions_and_receivables.sql',
  '20261211001500_neg02_review_hardening.sql',
  '20261211001600_neg03_exchanges_and_lineage.sql',
  '20261211001700_mig02_legacy_history_confirmation.sql',
  '20261211001800_mig02_p1_consistency_hardening.sql',
]
const NEG04_MIGRATION = '20261211001900_neg04_inventory_cycles_and_disposals.sql'

interface CycleCostRow {
  cycle_number: number
  cycle_entry_date: string | null
  base_cost_cents: string | null
  direct_cost_cents: string
  direct_cost_entry_count: number
  total_cost_cents: string | null
}

describe('NEG-04 · Ciclos de estoque, devolução para avaliação, custo por ciclo e descarte no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `neg04-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `neg04-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaNeg04!${runSuffix}`

  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''
  let today = ''
  let deliveryDate = ''
  let returnDate = ''

  const items: Record<string, string> = {}
  const sales: Record<string, string> = {}

  async function createAcquisition(
    client: SupabaseClient,
    companyId: string,
    key: string,
    specs: {
      sku: string
      title: string
      allocatedCents: number | null
      listedCents?: number
    }[],
    allocationMode: 'manual' | 'pending' = 'manual',
  ): Promise<string[]> {
    const service = createSupabaseAcquisitionsService(client)
    const result = await service.createAcquisition({
      companyId,
      idempotencyKey: `neg04-${key}-${runSuffix}`,
      acquisitionType: specs.length > 1 ? 'lot' : 'single_item',
      title: `Compra ${key} NEG04`,
      competenceDate: shiftDate(today, -30),
      contractedAmountCents: parseMoneyCents(
        allocationMode === 'pending'
          ? 100000
          : specs.reduce((sum, spec) => sum + (spec.allocatedCents ?? 0), 0),
      ),
      allocationMode,
      items: specs.map((spec) => ({
        title: spec.title,
        category: 'GPU',
        sku: spec.sku,
        condition: 'used' as const,
        ...(spec.allocatedCents !== null && allocationMode === 'manual'
          ? { allocated_cost_cents: parseMoneyCents(spec.allocatedCents) }
          : {}),
        ...(spec.listedCents ? { listed_price_cents: parseMoneyCents(spec.listedCents) } : {}),
      })),
    })
    if (!result.ok) throw new Error(result.message)
    return result.data.items.map((item) => item.id)
  }

  async function makeAvailable(itemId: string): Promise<void> {
    await pgAdmin.query(
      `update public.inventory_items set operational_status = 'available' where id = $1`,
      [itemId],
    )
  }

  async function itemRow(itemId: string) {
    const res = await pgAdmin.query<{
      operational_status: string
      version: number
      current_cycle_number: number
      allocated_cost_cents: string | null
      sku: string
      serial_number: string | null
      origin_acquisition_id: string | null
    }>(
      `select operational_status, version, current_cycle_number, allocated_cost_cents::text,
              sku, serial_number, origin_acquisition_id
       from public.inventory_items where id = $1`,
      [itemId],
    )
    return res.rows[0]!
  }

  async function sellItems(
    key: string,
    entries: { itemId: string; grossCents: number }[],
    withReceipt = true,
  ): Promise<string> {
    const grossTotal = entries.reduce((sum, entry) => sum + entry.grossCents, 0)
    const versions = await Promise.all(entries.map((entry) => itemRow(entry.itemId)))
    const res = await ownerAClient.rpc('confirm_sale', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-sale-${key}-${runSuffix}`,
      p_origin_kind: 'direct',
      p_delivery_date: deliveryDate,
      p_items: entries.map((entry, index) => ({
        item_id: entry.itemId,
        expected_version: versions[index]!.version,
        gross_amount_cents: entry.grossCents,
      })),
      p_initial_receipt: withReceipt
        ? { gross_amount_cents: grossTotal, effective_date: deliveryDate, payment_method: 'pix' }
        : null,
    })
    expect(res.error).toBeNull()
    const payload = (res.data as { response_payload: { sale_id: string } }[])[0]!.response_payload
    return payload.sale_id
  }

  async function openCycle(
    itemId: string,
    saleId: string,
    options: { version?: number; date?: string; actor?: string; company?: string; conn?: PgClient } = {},
  ): Promise<number> {
    const conn = options.conn ?? pgAdmin
    const current = (
      await conn.query<{ version: number }>(`select version from public.inventory_items where id = $1`, [itemId])
    ).rows[0]!
    const res = await conn.query<{ cycle: number }>(
      `select internal.open_returned_inventory_cycle(
         $1::uuid, $2::uuid, $3::uuid, $4::integer, $5::date, $6::uuid
       ) as cycle`,
      [
        options.company ?? companyAId,
        itemId,
        saleId,
        options.version ?? current.version,
        options.date ?? returnDate,
        options.actor ?? ownerAUserId,
      ],
    )
    return res.rows[0]!.cycle
  }

  async function cycleCost(itemId: string, companyId = companyAId): Promise<CycleCostRow> {
    const res = await pgAdmin.query<CycleCostRow>(
      `select cycle_number, to_char(cycle_entry_date, 'YYYY-MM-DD') as cycle_entry_date,
              base_cost_cents::text, direct_cost_cents::text, direct_cost_entry_count,
              total_cost_cents::text
       from internal.get_inventory_cycle_cost($1::uuid, $2::uuid)`,
      [companyId, itemId],
    )
    expect(res.rows).toHaveLength(1)
    return res.rows[0]!
  }

  async function cashEntryCount(companyId = companyAId): Promise<number> {
    const res = await pgAdmin.query<{ n: string }>(
      `select count(*)::text as n from public.cash_entries where company_id = $1`,
      [companyId],
    )
    return Number(res.rows[0]!.n)
  }

  async function technical(
    itemId: string,
    kind: string,
    key: string,
    extra: {
      target?: string | null
      cost?: number | null
      details?: Record<string, unknown>
    } = {},
  ) {
    const current = await itemRow(itemId)
    return ownerAClient.rpc('record_inventory_item_technical_event', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-tech-${key}-${runSuffix}`,
      p_item_id: itemId,
      p_expected_version: current.version,
      p_record_kind: kind,
      p_business_date: today,
      p_summary: `Registro técnico ${kind}`,
      p_target_status: extra.target ?? null,
      p_new_condition: null,
      p_related_event_id: null,
      p_direct_cost_cents: extra.cost ?? null,
      p_cost_description: extra.cost !== undefined && extra.cost !== null ? `Gasto ${key}` : null,
      p_details: extra.details ?? {},
    })
  }

  async function queryItem(client: SupabaseClient, companyId: string, itemId: string) {
    const res = await client.rpc('query_company_inventory', {
      p_company_id: companyId,
      p_item_id: itemId,
      p_limit: 1,
      p_offset: 0,
    })
    expect(res.error).toBeNull()
    const payload = res.data as { items: Record<string, unknown>[]; company: Record<string, number> }
    return { row: payload.items[0]!, payload }
  }

  async function dispose(
    itemId: string,
    key: string,
    extra: { date?: string; reason?: string; note?: string | null; version?: number } = {},
  ) {
    const current = await itemRow(itemId)
    return ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-${key}-${runSuffix}`,
      p_item_id: itemId,
      p_expected_version: extra.version ?? current.version,
      p_disposal_date: extra.date ?? today,
      p_reason_code: extra.reason ?? 'irreparable_defect',
      p_reason_note: extra.note ?? null,
    })
  }

  beforeAll(async () => {
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = dateRes.rows[0]!.today
    deliveryDate = shiftDate(today, -10)
    returnDate = shiftDate(today, -3)

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa Alfa NEG04 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta NEG04 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id
    ownerBUserId = provisionedB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })).error).toBeNull()
    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })).error).toBeNull()
    anonClient = createPublicClient(supabaseUrl, publishableKey)

    const [main, other, withDirect, zeroItem, spareZero, kitA, kitB, dispKnown, dispReserved, dispRace, dispReplay] =
      await createAcquisition(ownerAClient, companyAId, 'base', [
        { sku: `N4-MAIN-${runSuffix}`, title: 'GPU principal R$ 650', allocatedCents: 65000, listedCents: 90000 },
        { sku: `N4-OTHER-${runSuffix}`, title: 'GPU de outra venda', allocatedCents: 40000 },
        { sku: `N4-DIRECT-${runSuffix}`, title: 'GPU com direto pré-venda', allocatedCents: 50000 },
        { sku: `N4-ZERO-${runSuffix}`, title: 'GPU custo zero confirmado', allocatedCents: 0 },
        { sku: `N4-ZERO2-${runSuffix}`, title: 'GPU zero (reserva de teste)', allocatedCents: 0 },
        { sku: `N4-KITA-${runSuffix}`, title: 'Kit peça A', allocatedCents: 30000 },
        { sku: `N4-KITB-${runSuffix}`, title: 'Kit peça B', allocatedCents: 20001 },
        { sku: `N4-DKNOWN-${runSuffix}`, title: 'Descarte custo conhecido', allocatedCents: 30000 },
        { sku: `N4-DRES-${runSuffix}`, title: 'Descarte reservada', allocatedCents: 10000 },
        { sku: `N4-DRACE-${runSuffix}`, title: 'Descarte corrida', allocatedCents: 12000 },
        { sku: `N4-DREPLAY-${runSuffix}`, title: 'Descarte replay', allocatedCents: 11000 },
      ])
    items.main = main!
    items.other = other!
    items.withDirect = withDirect!
    items.zero = zeroItem!
    items.spareZero = spareZero!
    items.kitA = kitA!
    items.kitB = kitB!
    items.dispKnown = dispKnown!
    items.dispReserved = dispReserved!
    items.dispRace = dispRace!
    items.dispReplay = dispReplay!

    const [pending] = await createAcquisition(
      ownerAClient,
      companyAId,
      'pending',
      [{ sku: `N4-UNK-${runSuffix}`, title: 'GPU custo desconhecido', allocatedCents: null }],
      'pending',
    )
    items.unknown = pending!

    const [betaItem] = await createAcquisition(ownerBClient, companyBId, 'beta', [
      { sku: `N4-BETA-${runSuffix}`, title: 'GPU Beta', allocatedCents: 70000 },
    ])
    items.beta = betaItem!

    for (const id of Object.values(items)) {
      await makeAvailable(id)
    }
  }, 120000)

  afterAll(async () => {
    await ownerAClient?.auth.signOut().catch(() => undefined)
    await ownerBClient?.auth.signOut().catch(() => undefined)
    await pgAdmin?.end().catch(() => undefined)
  })

  it('ciclo 1 preservado: unidade nunca devolvida mantém custo, idade e eventos anteriores, e a leitura traz ciclo 1', async () => {
    // Custo direto pré-venda de R$ 150 (EST-03) já incorporado antes da venda.
    const inspected = await technical(items.withDirect!, 'inspection', 'direct-pre', {
      cost: 15000,
      details: { inspection_result: 'approved' },
    })
    expect(inspected.error).toBeNull()

    const cost = await cycleCost(items.withDirect!)
    expect(cost).toMatchObject({
      cycle_number: 1,
      cycle_entry_date: shiftDate(today, -30),
      base_cost_cents: '50000',
      direct_cost_cents: '15000',
      direct_cost_entry_count: 1,
      total_cost_cents: '65000',
    })

    const { row } = await queryItem(ownerAClient, companyAId, items.withDirect!)
    expect(row).toMatchObject({
      current_cycle_number: 1,
      allocated_cost_cents: 50000,
      direct_cost_cents: 15000,
      total_cost_cents: 65000,
      cycle_base_cost_cents: 50000,
      cost_state: 'declared',
      cycle_origin_sale_id: null,
    })

    // Custo desconhecido continua nulo (não zero) no ciclo 1, mesmo com gasto direto.
    const unknownCost = await cycleCost(items.unknown!)
    expect(unknownCost).toMatchObject({ cycle_number: 1, base_cost_cents: null, total_cost_cents: null })
    // Zero confirmado continua zero.
    const zeroCost = await cycleCost(items.zero!)
    expect(zeroCost).toMatchObject({ base_cost_cents: '0', total_cost_cents: '0' })

    // Eventos de unidade nunca devolvida pertencem ao ciclo 1.
    const events = await pgAdmin.query<{ cycle_number: number }>(
      `select cycle_number from public.inventory_item_events where item_id = $1`,
      [items.withDirect],
    )
    expect(events.rows.length).toBeGreaterThan(0)
    expect(events.rows.every((event) => event.cycle_number === 1)).toBe(true)
  })

  it('devolução: helper valida versão, venda, data, ator e estado antes de abrir o ciclo', async () => {
    sales.main = await sellItems('main', [{ itemId: items.main!, grossCents: 85000 }])
    sales.other = await sellItems('other', [{ itemId: items.other!, grossCents: 60000 }])

    const main = await itemRow(items.main!)
    expect(main.operational_status).toBe('sold')

    // Versão desatualizada.
    const stale = await expectPgError(
      openCycle(items.main!, sales.main, { version: main.version - 1 }),
      'P0411',
      'version_conflict',
    )
    expect(stale.detail).toBe(`current_version=${main.version}`)

    // Venda de origem que não contém a unidade (chave composta empresa, venda, unidade).
    await expectPgError(openCycle(items.main!, sales.other), '23503', 'sale line')

    // Datas: futura, anterior à entrega e anterior a 1970.
    await expectPgError(openCycle(items.main!, sales.main, { date: shiftDate(today, 1) }), '22023')
    await expectPgError(
      openCycle(items.main!, sales.main, { date: shiftDate(deliveryDate, -1) }),
      '22023',
      'delivery date',
    )
    await expectPgError(openCycle(items.main!, sales.main, { date: '1969-12-31' }), '22023')

    // Empresa e ator: outra empresa não alcança a unidade, e o ator precisa ser membro ativo da empresa.
    await expectPgError(
      openCycle(items.main!, sales.main, { actor: ownerBUserId }),
      '42501',
      'membership',
    )
    await expectPgError(
      openCycle(items.main!, sales.main, { company: companyBId, actor: ownerBUserId }),
      '23503',
    )

    // Estado diferente de sold (simulado em transação revertida; a linha de venda continua existindo).
    await pgAdmin.query('begin')
    try {
      await pgAdmin.query(
        `update public.inventory_items set operational_status = 'available' where id = $1`,
        [items.main],
      )
      await expectPgError(openCycle(items.main!, sales.main), '22023', 'only a sold unit')
    } finally {
      await pgAdmin.query('rollback')
    }

    // Parâmetros obrigatórios.
    await expectPgError(
      pgAdmin.query(
        `select internal.open_returned_inventory_cycle($1::uuid, $2::uuid, null::uuid, 1, $3::date, $4::uuid)`,
        [companyAId, items.main, returnDate, ownerAUserId],
      ),
      '22023',
    )

    // Nada foi aberto por nenhuma das tentativas inválidas.
    const none = await pgAdmin.query(`select 1 from public.inventory_item_cycles where item_id = $1`, [items.main])
    expect(none.rowCount).toBe(0)
    expect((await itemRow(items.main!)).current_cycle_number).toBe(1)
  })

  it('corrida de devolução: duas tentativas concorrentes da mesma unidade abrem um único ciclo', async () => {
    const before = await itemRow(items.main!)
    const salesBefore = await pgAdmin.query<{ snapshot: string }>(
      `select row_to_json(sl)::text as snapshot from public.sale_lines sl where item_id = $1`,
      [items.main],
    )
    const cashBefore = await cashEntryCount()
    const eventsBefore = await pgAdmin.query<{ n: string }>(
      `select count(*)::text as n from public.inventory_item_events where item_id = $1`,
      [items.main],
    )

    const connA = new PgClient({ connectionString: databaseUrl })
    const connB = new PgClient({ connectionString: databaseUrl })
    await Promise.all([connA.connect(), connB.connect()])
    try {
      const results = await Promise.allSettled([
        openCycle(items.main!, sales.main!, { version: before.version, conn: connA }),
        openCycle(items.main!, sales.main!, { version: before.version, conn: connB }),
      ])
      const fulfilled = results.filter((result) => result.status === 'fulfilled')
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(['23505', 'P0411']).toContain((rejected[0]!.reason as { code?: string }).code)
      expect((fulfilled[0] as PromiseFulfilledResult<number>).value).toBe(2)
    } finally {
      await Promise.all([connA.end(), connB.end()])
    }

    const after = await itemRow(items.main!)
    expect(after).toMatchObject({
      operational_status: 'returned_for_inspection',
      current_cycle_number: 2,
      version: before.version + 1,
    })

    // Registro original preservado: custo atribuído, SKU, série, origem de aquisição, venda original e caixa.
    expect(after.allocated_cost_cents).toBe('65000')
    expect(after.sku).toBe(before.sku)
    expect(after.serial_number).toBe(before.serial_number)
    expect(after.origin_acquisition_id).toBe(before.origin_acquisition_id)
    const salesAfter = await pgAdmin.query<{ snapshot: string }>(
      `select row_to_json(sl)::text as snapshot from public.sale_lines sl where item_id = $1`,
      [items.main],
    )
    expect(salesAfter.rows).toEqual(salesBefore.rows)
    expect(await cashEntryCount()).toBe(cashBefore)

    // Exatamente um ciclo novo e um único evento de devolução, já no ciclo 2.
    const cycles = await pgAdmin.query<Record<string, string | number | null>>(
      `select cycle_number, to_char(entry_date, 'YYYY-MM-DD') as entry_date, origin_sale_id, base_cost_state,
              base_cost_cents::text, base_allocated_cost_cents::text, base_direct_cost_cents::text,
              base_direct_cost_entry_count, base_cost_origin, previous_item_version
       from public.inventory_item_cycles where item_id = $1`,
      [items.main],
    )
    expect(cycles.rows).toEqual([
      {
        cycle_number: 2,
        entry_date: returnDate,
        origin_sale_id: sales.main,
        base_cost_state: 'known',
        base_cost_cents: '65000',
        base_allocated_cost_cents: '65000',
        base_direct_cost_cents: '0',
        base_direct_cost_entry_count: 0,
        base_cost_origin: 'acquisition_allocation',
        previous_item_version: before.version,
      },
    ])
    const events = await pgAdmin.query<{
      event_type: string
      cycle_number: number
      previous_status: string
      new_status: string
      business_date: string
    }>(
      `select event_type, cycle_number, previous_status, new_status, to_char(business_date, 'YYYY-MM-DD') as business_date
       from public.inventory_item_events where item_id = $1 order by recorded_at, id`,
      [items.main],
    )
    expect(events.rows.filter((event) => event.event_type === 'returned')).toEqual([
      {
        event_type: 'returned',
        cycle_number: 2,
        previous_status: 'sold',
        new_status: 'returned_for_inspection',
        business_date: returnDate,
      },
    ])
    // Saídas anteriores permanecem no ciclo 1 e não se misturam ao ciclo vigente.
    expect(events.rows.filter((event) => event.new_status === 'sold').every((event) => event.cycle_number === 1)).toBe(true)
    expect(events.rows).toHaveLength(Number(eventsBefore.rows[0]!.n) + 1)

    // Devolução repetida da mesma linha nunca abre outro ciclo.
    await expectPgError(
      openCycle(items.main!, sales.main!, { version: after.version }),
      '23505',
      'inventory_cycle_already_opened',
    )
    await expectPgError(openCycle(items.main!, sales.main!), '23505')
  })

  it('retorno em avaliação: não fica disponível, conta como físico e a idade parte da entrada do ciclo', async () => {
    const { row, payload } = await queryItem(ownerAClient, companyAId, items.main!)
    expect(row).toMatchObject({
      operational_status: 'returned_for_inspection',
      current_cycle_number: 2,
      is_physical: true,
      is_available: false,
      entry_date: shiftDate(today, -30),
      cycle_entry_date: returnDate,
      cycle_base_cost_cents: 65000,
      cycle_origin_sale_id: sales.main,
      allocated_cost_cents: 65000,
      direct_cost_cents: null,
      total_cost_cents: 65000,
      cost_state: 'declared',
      age_state: 'known',
      age_days: 3,
    })
    expect(payload.company).toMatchObject({ cost_missing: expect.any(Number) })

    const statusFilter = await ownerAClient.rpc('query_company_inventory', {
      p_company_id: companyAId,
      p_status: 'returned_for_inspection',
      p_limit: 10,
    })
    expect(statusFilter.error).toBeNull()
    const ids = (statusFilter.data as { items: { id: string }[] }).items.map((item) => item.id)
    expect(ids).toContain(items.main)
  })

  it('EST-03 reaproveitado: disponibilidade só após avaliação aprovada e gastos técnicos pertencem ao ciclo 2 (650 + 40 = 690)', async () => {
    // Sem avaliação aprovada não vira disponível: inspeção reprovada, inconclusiva ou sem resultado.
    for (const [index, details] of [
      { inspection_result: 'rejected' },
      { inspection_result: 'inconclusive' },
      {},
    ].entries()) {
      const blocked = await technical(items.main!, 'inspection', `blocked-${index}`, {
        target: 'available',
        details,
      })
      expect(blocked.error?.code).toBe('22023')
      expect(blocked.error?.message).toContain('explicit approved evaluation')
    }
    const blockedDefect = await technical(items.main!, 'defect_reported', 'blocked-defect', {
      target: 'available',
      details: {
        inspection_result: 'approved',
        defect_category: 'functional',
        defect_severity: 'low',
        defect_description: 'Ruído no ventilador',
      },
    })
    expect(blockedDefect.error?.code).toBe('22023')
    expect((await itemRow(items.main!)).operational_status).toBe('returned_for_inspection')

    // Inspeção sem mudar de situação continua permitida e entra no ciclo 2.
    const inspected = await technical(items.main!, 'inspection', 'eval-1', {
      details: { inspection_result: 'inconclusive', tested_status: 'tested' },
    })
    expect(inspected.error).toBeNull()

    // Reparo em manutenção; concluir sem aprovação continua bloqueado.
    expect((await technical(items.main!, 'maintenance_start', 'maint-start')).error).toBeNull()
    const completeBlocked = await technical(items.main!, 'maintenance_complete', 'maint-blocked', {
      target: 'available',
      cost: 4000,
    })
    expect(completeBlocked.error?.code).toBe('22023')

    const completed = await technical(items.main!, 'maintenance_complete', 'maint-ok', {
      target: 'available',
      cost: 4000,
      details: { inspection_result: 'approved' },
    })
    expect(completed.error).toBeNull()
    const payload = (completed.data as { response_payload: Record<string, unknown> }[])[0]!.response_payload
    expect(payload).toMatchObject({
      cycle_number: 2,
      cycle_base_cost_cents: 65000,
      allocated_cost_cents: 65000,
      direct_cost_total_cents: 4000,
      total_cost_cents: 69000,
      new_status: 'available',
    })

    // O gasto pertence ao ciclo 2 e o ciclo 1 não ganhou lançamentos.
    const entries = await pgAdmin.query<{ cycle_number: number; amount_cents: string }>(
      `select cycle_number, amount_cents::text from public.item_cost_entries where item_id = $1`,
      [items.main],
    )
    expect(entries.rows).toEqual([{ cycle_number: 2, amount_cents: '4000' }])

    expect(await cycleCost(items.main!)).toMatchObject({
      cycle_number: 2,
      cycle_entry_date: returnDate,
      base_cost_cents: '65000',
      direct_cost_cents: '4000',
      direct_cost_entry_count: 1,
      total_cost_cents: '69000',
    })

    const { row } = await queryItem(ownerAClient, companyAId, items.main!)
    expect(row).toMatchObject({
      operational_status: 'available',
      is_available: true,
      allocated_cost_cents: 65000,
      cycle_base_cost_cents: 65000,
      direct_cost_cents: 4000,
      direct_cost_entry_count: 1,
      total_cost_cents: 69000,
      cost_state: 'declared',
    })

    // Detalhe pelo serviço: ciclos, base histórica e eventos separados por ciclo.
    const detail = await createSupabaseInventoryService(ownerAClient).getItemDetail(companyAId, items.main!)
    expect(detail.ok).toBe(true)
    if (!detail.ok) throw new Error(detail.message)
    expect(detail.data.row.cycleNumber).toBe(2)
    expect(detail.data.cycles).toHaveLength(1)
    expect(detail.data.cycles![0]).toMatchObject({
      cycleNumber: 2,
      entryDate: returnDate,
      originSaleId: sales.main,
      baseCostState: 'known',
      baseCostCents: 65000,
      baseCostOrigin: 'acquisition_allocation',
    })
    expect(detail.data.disposal).toBeNull()
    const grouped = splitEventsIntoCycles(detail.data.events)
    expect(grouped.map((cycle) => cycle.number)).toEqual([1, 2])
    expect(grouped[0]!.events.some((event) => event.event_type === 'returned')).toBe(false)
    expect(grouped[1]!.events.some((event) => event.event_type === 'returned')).toBe(true)
    expect(detail.data.costEntries!.every((entry) => entry.cycle_number === 2)).toBe(true)
  })

  it('custo base incorpora gastos diretos já feitos, mantém nulo distinto de zero e custo zero confirmado', async () => {
    // Base com custos diretos incorporados: R$ 500 + R$ 150 pré-venda = R$ 650 congelados.
    sales.withDirect = await sellItems('with-direct', [{ itemId: items.withDirect!, grossCents: 90000 }])
    expect(await openCycle(items.withDirect!, sales.withDirect)).toBe(2)
    const incorporated = await pgAdmin.query<Record<string, string | number | null>>(
      `select base_cost_state, base_cost_cents::text, base_allocated_cost_cents::text,
              base_direct_cost_cents::text, base_direct_cost_entry_count, base_cost_origin
       from public.inventory_item_cycles where item_id = $1`,
      [items.withDirect],
    )
    expect(incorporated.rows[0]).toEqual({
      base_cost_state: 'known',
      base_cost_cents: '65000',
      base_allocated_cost_cents: '50000',
      base_direct_cost_cents: '15000',
      base_direct_cost_entry_count: 1,
      base_cost_origin: 'acquisition_plus_direct_costs',
    })
    // O gasto antigo continua no ciclo 1 e não é recontado no ciclo 2.
    expect(await cycleCost(items.withDirect!)).toMatchObject({
      cycle_number: 2,
      base_cost_cents: '65000',
      direct_cost_cents: '0',
      direct_cost_entry_count: 0,
      total_cost_cents: '65000',
    })
    const oldEntry = await pgAdmin.query<{ cycle_number: number }>(
      `select cycle_number from public.item_cost_entries where item_id = $1`,
      [items.withDirect],
    )
    expect(oldEntry.rows).toEqual([{ cycle_number: 1 }])

    // Custo desconhecido: base nula permanece nula e o total continua desconhecido mesmo com gasto novo.
    sales.unknown = await sellItems('unknown', [{ itemId: items.unknown!, grossCents: 50000 }])
    expect(await openCycle(items.unknown!, sales.unknown)).toBe(2)
    const unknownCycle = await pgAdmin.query<Record<string, string | number | null>>(
      `select base_cost_state, base_cost_cents::text, base_allocated_cost_cents::text, base_cost_origin
       from public.inventory_item_cycles where item_id = $1`,
      [items.unknown],
    )
    expect(unknownCycle.rows[0]).toEqual({
      base_cost_state: 'unknown',
      base_cost_cents: null,
      base_allocated_cost_cents: null,
      base_cost_origin: 'unknown',
    })
    const unknownRepair = await technical(items.unknown!, 'maintenance_start', 'unk-start')
    expect(unknownRepair.error).toBeNull()
    const unknownDone = await technical(items.unknown!, 'maintenance_complete', 'unk-done', {
      target: 'available',
      cost: 4000,
      details: { inspection_result: 'approved' },
    })
    expect(unknownDone.error).toBeNull()
    expect(await cycleCost(items.unknown!)).toMatchObject({
      cycle_number: 2,
      base_cost_cents: null,
      direct_cost_cents: '4000',
      direct_cost_entry_count: 1,
      total_cost_cents: null,
    })
    const { row: unknownRow } = await queryItem(ownerAClient, companyAId, items.unknown!)
    expect(unknownRow).toMatchObject({
      cost_state: 'unknown',
      cycle_base_cost_cents: null,
      direct_cost_cents: 4000,
      total_cost_cents: null,
    })

    // Zero confirmado: base 0 conhecido, total 0 (não nulo) e soma só com gastos do ciclo.
    sales.zero = await sellItems('zero', [{ itemId: items.zero!, grossCents: 30000 }])
    expect(await openCycle(items.zero!, sales.zero)).toBe(2)
    expect(await cycleCost(items.zero!)).toMatchObject({
      base_cost_cents: '0',
      direct_cost_cents: '0',
      total_cost_cents: '0',
    })
    expect((await technical(items.zero!, 'inspection', 'zero-eval', { cost: 2500, details: { inspection_result: 'approved' }, target: 'available' })).error).toBeNull()
    expect(await cycleCost(items.zero!)).toMatchObject({ base_cost_cents: '0', total_cost_cents: '2500' })
  })

  it('kit parcial: devolver uma peça preserva a venda, o custo rateado e as demais unidades originais', async () => {
    sales.kit = await sellItems('kit', [
      { itemId: items.kitA!, grossCents: 70000 },
      { itemId: items.kitB!, grossCents: 50001 },
    ])
    const kitBBefore = await itemRow(items.kitB!)
    const linesBefore = await pgAdmin.query<{ snapshot: string }>(
      `select row_to_json(sl)::text as snapshot from public.sale_lines sl where sale_id = $1 order by line_order`,
      [sales.kit],
    )
    const kitBEventsBefore = await pgAdmin.query(
      `select id from public.inventory_item_events where item_id = $1 order by recorded_at, id`,
      [items.kitB],
    )

    expect(await openCycle(items.kitA!, sales.kit)).toBe(2)

    const kitBAfter = await itemRow(items.kitB!)
    expect(kitBAfter).toEqual(kitBBefore)
    expect(kitBAfter.operational_status).toBe('sold')
    const linesAfter = await pgAdmin.query<{ snapshot: string }>(
      `select row_to_json(sl)::text as snapshot from public.sale_lines sl where sale_id = $1 order by line_order`,
      [sales.kit],
    )
    expect(linesAfter.rows).toEqual(linesBefore.rows)
    const kitBEventsAfter = await pgAdmin.query(
      `select id from public.inventory_item_events where item_id = $1 order by recorded_at, id`,
      [items.kitB],
    )
    expect(kitBEventsAfter.rows).toEqual(kitBEventsBefore.rows)
    expect(
      (await pgAdmin.query(`select 1 from public.inventory_item_cycles where item_id = $1`, [items.kitB])).rowCount,
    ).toBe(0)

    // A base é o custo total da própria linha rateada da peça devolvida, em centavos exatos.
    const line = await pgAdmin.query<{ total_cost_cents: string }>(
      `select total_cost_cents::text from public.sale_lines where sale_id = $1 and item_id = $2`,
      [sales.kit, items.kitA],
    )
    expect(line.rows[0]!.total_cost_cents).toBe('30000')
    expect((await cycleCost(items.kitA!)).base_cost_cents).toBe('30000')

    // Uma segunda devolução da peça B, depois, abre o ciclo dela sem tocar na peça A.
    const kitAAfterB = await itemRow(items.kitA!)
    expect(await openCycle(items.kitB!, sales.kit)).toBe(2)
    expect(await itemRow(items.kitA!)).toEqual(kitAAfterB)
    expect((await cycleCost(items.kitB!)).base_cost_cents).toBe('20001')
  })

  it('ciclos encadeados: revenda sintética e segunda devolução abrem o ciclo 3 sem apagar o ciclo 2 (transação revertida)', async () => {
    // A venda por (empresa, unidade, ciclo) pertence à migration de vendas (002000). Aqui a restrição atual de
    // venda única por unidade é removida somente dentro de uma transação revertida, e a revenda do ciclo 2
    // (custo 650 + 40 = 690, lucro 160 sobre R$ 850) é materializada por cópia da venda original.
    const conn = new PgClient({ connectionString: databaseUrl })
    await conn.connect()
    try {
      await conn.query('begin')
      await conn.query(
        `alter table public.sale_lines drop constraint sale_lines_company_item_unique_sale_key`,
      )
      await conn.query(
        `create temp table resale_sale on commit drop as select * from public.sales where id = $1`,
        [sales.main],
      )
      await conn.query(
        `create temp table resale_line on commit drop as
           select * from public.sale_lines where sale_id = $1 and item_id = $2`,
        [sales.main, items.main],
      )
      const resaleId = (await conn.query<{ id: string }>(`select gen_random_uuid()::text as id`)).rows[0]!.id
      const resaleDate = shiftDate(today, -1)
      await conn.query(
        `update resale_sale
            set id = $1, delivery_date = $2::date, competence_year = extract(year from $2::date)::integer,
                competence_month = extract(month from $2::date)::integer,
                total_cost_cents = 69000, profit_cents = net_revenue_amount_cents - 69000,
                recorded_at = now()`,
        [resaleId, resaleDate],
      )
      await conn.query(
        `update resale_line
            set id = gen_random_uuid(), sale_id = $1, delivery_date = $2::date,
                competence_year = extract(year from $2::date)::integer,
                competence_month = extract(month from $2::date)::integer,
                allocated_cost_cents = 65000, direct_cost_cents = 4000, direct_cost_entry_count = 1,
                cost_origin = 'acquisition_plus_direct_costs', total_cost_cents = 69000,
                profit_cents = net_revenue_amount_cents - 69000, recorded_at = now()`,
        [resaleId, resaleDate],
      )
      await conn.query(`insert into public.sales select * from resale_sale`)
      await conn.query(`insert into public.sale_lines select * from resale_line`)
      await conn.query(
        `update public.inventory_items set operational_status = 'sold', version = version + 1 where id = $1`,
        [items.main],
      )
      await conn.query(
        `insert into public.inventory_item_events (company_id, item_id, event_type, previous_status, new_status, business_date, actor_user_id, actor_source, summary)
         values ($1, $2, 'sold', 'available', 'sold', $3::date, $4, 'user', 'Revenda sintética do ciclo 2')`,
        [companyAId, items.main, resaleDate, ownerAUserId],
      )

      // A venda do ciclo 1 não pode mais ser devolvida: o ciclo 2 já nasceu dela.
      await conn.query('savepoint duplicate_return')
      await expectPgError(openCycle(items.main!, sales.main!, { conn }), '23505')
      await conn.query('rollback to savepoint duplicate_return')
      const third = await openCycle(items.main!, resaleId, { conn, date: today })
      expect(third).toBe(3)

      const cycles = await conn.query<{ cycle_number: number; base_cost_cents: string; origin_sale_id: string }>(
        `select cycle_number, base_cost_cents::text, origin_sale_id from public.inventory_item_cycles
         where item_id = $1 order by cycle_number`,
        [items.main],
      )
      expect(cycles.rows).toEqual([
        { cycle_number: 2, base_cost_cents: '65000', origin_sale_id: sales.main },
        { cycle_number: 3, base_cost_cents: '69000', origin_sale_id: resaleId },
      ])
      const cost = await conn.query<CycleCostRow>(
        `select cycle_number, base_cost_cents::text, direct_cost_cents::text, total_cost_cents::text
         from internal.get_inventory_cycle_cost($1::uuid, $2::uuid)`,
        [companyAId, items.main],
      )
      expect(cost.rows[0]).toMatchObject({
        cycle_number: 3,
        base_cost_cents: '69000',
        direct_cost_cents: '0',
        total_cost_cents: '69000',
      })
      // Gastos do ciclo 2 não migram para o ciclo 3 e as saídas ficam separadas por ciclo.
      const byCycle = await conn.query<{ cycle_number: number; n: string }>(
        `select cycle_number, count(*)::text as n from public.inventory_item_events
         where item_id = $1 and event_type in ('sold', 'returned') group by cycle_number order by cycle_number`,
        [items.main],
      )
      expect(byCycle.rows).toEqual([
        { cycle_number: 1, n: '1' },
        { cycle_number: 2, n: '2' },
        { cycle_number: 3, n: '1' },
      ])
      // Uma linha de venda anterior ao ciclo vigente também seria recusada pela validação defensiva.
      await conn.query(
        `update public.inventory_items set operational_status = 'available' where id = $1`,
        [items.main],
      )
    } finally {
      await conn.query('rollback').catch(() => undefined)
      await conn.end()
    }
    expect((await itemRow(items.main!)).current_cycle_number).toBe(2)
    expect((await itemRow(items.main!)).operational_status).toBe('available')
  })

  it('descarte seguro: motivo, data, perda gerencial do ciclo, zero caixa, replay idempotente e eventos append-only', async () => {
    const cashBefore = await cashEntryCount()
    const before = await itemRow(items.dispKnown!)
    const dispDate = shiftDate(today, -2)

    // Custo direto no ciclo 1 (R$ 20) + base R$ 300 = perda de R$ 320.
    expect((await technical(items.dispKnown!, 'inspection', 'dk-cost', { cost: 2000 })).error).toBeNull()
    const current = await itemRow(items.dispKnown!)

    const first = await ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-known-${runSuffix}`,
      p_item_id: items.dispKnown,
      p_expected_version: current.version,
      p_disposal_date: dispDate,
      p_reason_code: 'physical_damage',
      p_reason_note: '  Queda durante o transporte  ',
    })
    expect(first.error).toBeNull()
    const firstRow = (first.data as { replayed: boolean; execution_id: string; response_payload: Record<string, unknown> }[])[0]!
    expect(firstRow.replayed).toBe(false)
    expect(firstRow.response_payload).toMatchObject({
      cycle_number: 1,
      disposal_date: dispDate,
      reason_code: 'physical_damage',
      reason_note: 'Queda durante o transporte',
      previous_status: 'available',
      new_status: 'discarded',
      previous_version: current.version,
      version: current.version + 1,
      cost_state: 'known',
      base_cost_cents: 30000,
      direct_cost_cents: 2000,
      direct_cost_entry_count: 1,
      management_loss_cents: 32000,
      loss_state: 'recognized',
      cash_movement_cents: 0,
      competence_year: Number(dispDate.slice(0, 4)),
      competence_month: Number(dispDate.slice(5, 7)),
    })

    const after = await itemRow(items.dispKnown!)
    expect(after.operational_status).toBe('discarded')
    expect(after.allocated_cost_cents).toBe(before.allocated_cost_cents)
    expect(after.sku).toBe(before.sku)

    // Sem lançamento de caixa.
    expect(await cashEntryCount()).toBe(cashBefore)

    // Fato e evento append-only vinculados.
    const disposal = await pgAdmin.query<Record<string, string | number | null>>(
      `select d.cycle_number, to_char(d.disposal_date, 'YYYY-MM-DD') as disposal_date, d.reason_code, d.reason_note,
              d.previous_status, d.management_loss_cents::text, d.loss_state, d.cash_movement_cents::text,
              e.event_type, e.cycle_number as event_cycle, e.new_status
       from public.inventory_item_disposals d
       join public.inventory_item_events e on e.company_id = d.company_id and e.id = d.event_id
       where d.item_id = $1`,
      [items.dispKnown],
    )
    expect(disposal.rows).toEqual([
      {
        cycle_number: 1,
        disposal_date: dispDate,
        reason_code: 'physical_damage',
        reason_note: 'Queda durante o transporte',
        previous_status: 'available',
        management_loss_cents: '32000',
        loss_state: 'recognized',
        cash_movement_cents: '0',
        event_type: 'discarded',
        event_cycle: 1,
        new_status: 'discarded',
      },
    ])

    // Disponibilidade e estoque físico não incluem a unidade descartada.
    const { row } = await queryItem(ownerAClient, companyAId, items.dispKnown!)
    expect(row).toMatchObject({ operational_status: 'discarded', is_physical: false, is_available: false })

    // Replay com a mesma chave e o mesmo corpo: mesma resposta, sem novo evento nem nova perda.
    const replay = await ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-known-${runSuffix}`,
      p_item_id: items.dispKnown,
      p_expected_version: current.version,
      p_disposal_date: dispDate,
      p_reason_code: 'physical_damage',
      p_reason_note: '  Queda durante o transporte  ',
    })
    expect(replay.error).toBeNull()
    const replayRow = (replay.data as { replayed: boolean; execution_id: string; response_payload: Record<string, unknown> }[])[0]!
    expect(replayRow.replayed).toBe(true)
    expect(replayRow.execution_id).toBe(firstRow.execution_id)
    expect(replayRow.response_payload).toEqual(firstRow.response_payload)
    expect(
      (await pgAdmin.query(`select 1 from public.inventory_item_disposals where item_id = $1`, [items.dispKnown])).rowCount,
    ).toBe(1)
    expect(
      (
        await pgAdmin.query(
          `select 1 from public.inventory_item_events where item_id = $1 and event_type = 'discarded'`,
          [items.dispKnown],
        )
      ).rowCount,
    ).toBe(1)

    // Mesma chave com corpo diferente é conflito de idempotência.
    const conflict = await ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-known-${runSuffix}`,
      p_item_id: items.dispKnown,
      p_expected_version: current.version,
      p_disposal_date: dispDate,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(conflict.error?.code).toBe('P0409')

    // Nova tentativa para unidade já descartada, ajuste técnico e preço são bloqueados.
    const again = await dispose(items.dispKnown!, 'known-again')
    expect(again.error?.code).toBe('22023')
    expect(again.error?.message).toContain('disposal is not permitted for unit in status discarded')
    expect((await technical(items.dispKnown!, 'inspection', 'dk-after')).error?.code).toBe('22023')

    // Tabelas append-only.
    await expectPgError(
      pgAdmin.query(`update public.inventory_item_disposals set reason_note = 'x' where item_id = $1`, [items.dispKnown]),
      '42501',
    )
    await expectPgError(
      pgAdmin.query(`delete from public.inventory_item_disposals where item_id = $1`, [items.dispKnown]),
      '42501',
    )
    await expectPgError(
      pgAdmin.query(`update public.inventory_item_cycles set entry_date = entry_date where item_id = $1`, [items.main]),
      '42501',
    )
    await expectPgError(
      pgAdmin.query(`delete from public.inventory_item_cycles where item_id = $1`, [items.main]),
      '42501',
    )
  })

  it('descarte: custo do ciclo 2 (690), custo desconhecido sem valor, zero confirmado e serviço de detalhe', async () => {
    const service = createSupabaseInventoryService(ownerAClient)

    // Unidade do ciclo 2 com base 650 + reparo 40: perda gerencial de R$ 690 e ciclo 2 registrado.
    const main = await itemRow(items.main!)
    const result = await service.recordDisposal!({
      companyId: companyAId,
      idempotencyKey: `neg04-disp-main-${runSuffix}`,
      itemId: items.main!,
      expectedVersion: main.version,
      disposalDate: today,
      reasonCode: 'other',
      reasonNote: 'Placa com falha intermitente após reparo',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.data).toMatchObject({
      replayed: false,
      cycleNumber: 2,
      costState: 'known',
      baseCostCents: 65000,
      directCostCents: 4000,
      directCostEntryCount: 1,
      managementLossCents: 69000,
      lossState: 'recognized',
      cashMovementCents: 0,
      newStatus: 'discarded',
      previousStatus: 'available',
    })
    const detail = await service.getItemDetail(companyAId, items.main!)
    expect(detail.ok).toBe(true)
    if (!detail.ok) throw new Error(detail.message)
    expect(detail.data.disposal).toMatchObject({
      cycleNumber: 2,
      managementLossCents: 69000,
      reasonCode: 'other',
      reasonNote: 'Placa com falha intermitente após reparo',
      cashMovementCents: 0,
    })
    expect(detail.data.row.item.operational_status).toBe('discarded')

    // Custo base desconhecido: baixa física registrada, perda indisponível (nunca zero) e gasto direto preservado.
    const unknown = await dispose(items.unknown!, 'unknown', { reason: 'irreparable_defect' })
    expect(unknown.error).toBeNull()
    const unknownPayload = (unknown.data as { response_payload: Record<string, unknown> }[])[0]!.response_payload
    expect(unknownPayload).toMatchObject({
      cycle_number: 2,
      cost_state: 'unknown',
      base_cost_cents: null,
      direct_cost_cents: 4000,
      management_loss_cents: null,
      loss_state: 'unavailable',
      cash_movement_cents: 0,
    })

    // Zero confirmado reconhece perda zero (diferente de indisponível), com o gasto do ciclo.
    const zero = await dispose(items.zero!, 'zero', { reason: 'obsolete' })
    expect(zero.error).toBeNull()
    expect((zero.data as { response_payload: Record<string, unknown> }[])[0]!.response_payload).toMatchObject({
      cycle_number: 2,
      cost_state: 'known',
      base_cost_cents: 0,
      direct_cost_cents: 2500,
      management_loss_cents: 2500,
      loss_state: 'recognized',
    })

    // Descarte direto da unidade ainda em avaliação (devolvida) com perda do ciclo.
    const kitA = await dispose(items.kitA!, 'kit-a', { reason: 'lost_or_theft', date: today })
    expect(kitA.error).toBeNull()
    expect((kitA.data as { response_payload: Record<string, unknown> }[])[0]!.response_payload).toMatchObject({
      previous_status: 'returned_for_inspection',
      cycle_number: 2,
      management_loss_cents: 30000,
    })
  })

  it('descarte incompatível e entradas inválidas são rejeitados sem efeitos', async () => {
    const cashBefore = await cashEntryCount()

    // Unidade vendida (kit B), reservada e já descartada.
    const sold = await dispose(items.main!, 'invalid-discarded')
    expect(sold.error?.code).toBe('22023')
    const stillSold = await ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-sold-${runSuffix}`,
      p_item_id: items.other,
      p_expected_version: (await itemRow(items.other!)).version,
      p_disposal_date: today,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(stillSold.error?.code).toBe('22023')
    expect(stillSold.error?.message).toContain('status sold')
    expect((await itemRow(items.other!)).operational_status).toBe('sold')

    await pgAdmin.query(`update public.inventory_items set operational_status = 'reserved' where id = $1`, [items.dispReserved])
    const reserved = await dispose(items.dispReserved!, 'reserved')
    expect(reserved.error?.code).toBe('22023')
    expect(reserved.error?.message).toContain('status reserved')
    await pgAdmin.query(`update public.inventory_items set operational_status = 'available' where id = $1`, [items.dispReserved])

    // Versão desatualizada.
    const dispReservedRow = await itemRow(items.dispReserved!)
    const stale = await dispose(items.dispReserved!, 'stale', { version: dispReservedRow.version + 5 })
    expect(stale.error?.code).toBe('P0411')

    // Datas: futura e anterior à entrada do ciclo.
    expect((await dispose(items.dispReserved!, 'future', { date: shiftDate(today, 1) })).error?.code).toBe('22023')
    expect((await dispose(items.dispReserved!, 'too-old', { date: shiftDate(today, -31) })).error?.code).toBe('22023')
    expect((await dispose(items.dispReserved!, 'epoch', { date: '1969-12-31' })).error?.code).toBe('22023')

    // Motivo inválido, "outro" sem observação e observação longa demais.
    expect((await dispose(items.dispReserved!, 'bad-reason', { reason: 'nope' })).error?.code).toBe('22023')
    expect((await dispose(items.dispReserved!, 'other-no-note', { reason: 'other' })).error?.code).toBe('22023')
    expect(
      (await dispose(items.dispReserved!, 'long-note', { reason: 'other', note: 'x'.repeat(241) })).error?.code,
    ).toBe('22023')

    // Item inexistente na empresa.
    const missing = await ownerAClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-disp-missing-${runSuffix}`,
      p_item_id: '00000000-0000-4000-8000-000000000001',
      p_expected_version: 1,
      p_disposal_date: today,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(missing.error?.code).toBe('23503')

    expect(await cashEntryCount()).toBe(cashBefore)
    expect((await itemRow(items.dispReserved!)).operational_status).toBe('available')
    expect(
      (await pgAdmin.query(`select 1 from public.inventory_item_disposals where item_id = $1`, [items.dispReserved])).rowCount,
    ).toBe(0)
  })

  it('corrida de descarte: chaves diferentes resultam em um único descarte; mesma chave devolve replay', async () => {
    const connA = new PgClient({ connectionString: databaseUrl })
    const connB = new PgClient({ connectionString: databaseUrl })
    await Promise.all([connA.connect(), connB.connect()])
    try {
      for (const conn of [connA, connB]) {
        await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ownerAUserId])
      }
      const race = await itemRow(items.dispRace!)
      const call = (conn: PgClient, key: string, itemId: string, version: number) =>
        conn.query(
          `select * from public.record_inventory_disposal($1::uuid, $2::text, $3::uuid, $4::integer, $5::date, 'obsolete'::text, null::text)`,
          [companyAId, `neg04-race-${key}-${runSuffix}`, itemId, version, today],
        )

      const different = await Promise.allSettled([
        call(connA, 'a', items.dispRace!, race.version),
        call(connB, 'b', items.dispRace!, race.version),
      ])
      expect(different.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const failure = different.find((result): result is PromiseRejectedResult => result.status === 'rejected')!
      expect(['P0411', '22023']).toContain((failure.reason as { code?: string }).code)
      expect(
        (await pgAdmin.query(`select 1 from public.inventory_item_disposals where item_id = $1`, [items.dispRace])).rowCount,
      ).toBe(1)
      expect(
        (
          await pgAdmin.query(
            `select 1 from public.inventory_item_events where item_id = $1 and event_type = 'discarded'`,
            [items.dispRace],
          )
        ).rowCount,
      ).toBe(1)

      const replay = await itemRow(items.dispReplay!)
      const same = await Promise.all([
        call(connA, 'same', items.dispReplay!, replay.version),
        call(connB, 'same', items.dispReplay!, replay.version),
      ])
      const flags = same.map((result) => (result.rows[0] as { replayed: boolean }).replayed).sort()
      expect(flags).toEqual([false, true])
      expect(
        (await pgAdmin.query(`select 1 from public.inventory_item_disposals where item_id = $1`, [items.dispReplay])).rowCount,
      ).toBe(1)
    } finally {
      await Promise.all([connA.end(), connB.end()])
    }
  })

  it('escopo por empresa e RLS: outra empresa, anônimo e cliente não alcançam ciclos, descartes ou helpers internos', async () => {
    // Empresa B enxerga apenas os próprios dados (nenhum ciclo ou descarte da empresa A).
    for (const table of ['inventory_item_cycles', 'inventory_item_disposals']) {
      const asB = await ownerBClient.from(table).select('id').eq('company_id', companyAId)
      expect(asB.error).toBeNull()
      expect(asB.data).toEqual([])
      const asA = await ownerAClient.from(table).select('id').eq('company_id', companyAId)
      expect(asA.error).toBeNull()
      expect((asA.data ?? []).length).toBeGreaterThan(0)
      const anon = await anonClient.from(table).select('id')
      expect(anon.error !== null || (anon.data ?? []).length === 0).toBe(true)
    }

    // Comando de descarte: membro de outra empresa e anônimo são rejeitados.
    const target = await itemRow(items.beta!)
    const crossCompany = await ownerBClient.rpc('record_inventory_disposal', {
      p_company_id: companyAId,
      p_idempotency_key: `neg04-cross-${runSuffix}`,
      p_item_id: items.dispReserved,
      p_expected_version: 1,
      p_disposal_date: today,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(crossCompany.error?.code).toBe('42501')
    const wrongScope = await ownerBClient.rpc('record_inventory_disposal', {
      p_company_id: companyBId,
      p_idempotency_key: `neg04-wrong-scope-${runSuffix}`,
      p_item_id: items.dispReserved,
      p_expected_version: 1,
      p_disposal_date: today,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(wrongScope.error?.code).toBe('23503')
    const anonCall = await anonClient.rpc('record_inventory_disposal', {
      p_company_id: companyBId,
      p_idempotency_key: `neg04-anon-${runSuffix}`,
      p_item_id: items.beta,
      p_expected_version: target.version,
      p_disposal_date: today,
      p_reason_code: 'obsolete',
      p_reason_note: null,
    })
    expect(anonCall.error).not.toBeNull()
    expect((await itemRow(items.beta!)).operational_status).toBe('available')

    // Leitura de estoque: a empresa B não vê unidades nem ciclos da A.
    const betaView = await ownerBClient.rpc('query_company_inventory', {
      p_company_id: companyAId,
      p_item_id: items.main,
    })
    expect(betaView.error?.code).toBe('42501')

    // Escritas diretas e helpers internos não são expostos ao cliente.
    for (const table of ['inventory_item_cycles', 'inventory_item_disposals']) {
      const insert = await ownerAClient.from(table).insert({ company_id: companyAId })
      expect(insert.error).not.toBeNull()
      const update = await ownerAClient.from(table).update({ company_id: companyAId }).eq('company_id', companyAId)
      expect(update.error !== null || (update.data ?? []).length === 0).toBe(true)
      const remove = await ownerAClient.from(table).delete().eq('company_id', companyAId)
      expect(remove.error !== null || (remove.data ?? []).length === 0).toBe(true)
    }
    const internalCall = await ownerAClient
      .schema('internal' as never)
      .rpc('get_inventory_cycle_cost' as never, { p_company_id: companyAId, p_item_id: items.main } as never)
    expect(internalCall.error).not.toBeNull()
    const grants = await pgAdmin.query<{ fn: string; role: string; allowed: boolean }>(
      `select p.proname as fn, r.rolname as role,
              has_function_privilege(r.rolname, p.oid, 'execute') as allowed
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'internal'
       cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
       where p.proname in ('open_returned_inventory_cycle', 'get_inventory_cycle_cost')`,
    )
    expect(grants.rows).toHaveLength(4)
    expect(grants.rows.every((row) => row.allowed === false)).toBe(true)

    // O ciclo vigente só avança por devolução registrada.
    await expectPgError(
      pgAdmin.query(`update public.inventory_items set current_cycle_number = 9 where id = $1`, [items.beta]),
      '42501',
    )
    await expectPgError(
      pgAdmin.query(
        `update public.inventory_items set current_cycle_number = current_cycle_number + 1 where id = $1`,
        [items.beta],
      ),
      '42501',
    )
    await expectPgError(
      pgAdmin.query(
        `insert into public.inventory_items (company_id, sku, category, title, current_cycle_number, recorded_by_source)
         values ($1, $2, 'GPU', 'Ciclo forjado', 3, 'system')`,
        [companyAId, `N4-FORGED-${runSuffix}`],
      ),
      '42501',
    )
    // Autoria: devolução sem membro ativo da empresa é rejeitada mesmo com unidade e venda válidas.
    await expectPgError(
      openCycle(items.beta!, sales.main!, { company: companyBId, actor: ownerAUserId }),
      '42501',
    )
    expect(ownerBUserId).not.toBe('')
  })
})

describe('NEG-04 · Upgrade aditivo desde 001800 preservando base histórica e atomicidade', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  async function withTempDatabase<T>(
    prefix: string,
    body: (conn: PgClient) => Promise<T>,
  ): Promise<T> {
    const tempDbName = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const adminConn = new PgClient({ connectionString: databaseUrl })
    await adminConn.connect()
    try {
      await adminConn.query(`create database ${tempDbName}`)
      const conn = new PgClient({ connectionString: replaceDatabaseName(databaseUrl, tempDbName) })
      await conn.connect()
      try {
        await conn.query(`
          create schema if not exists auth;
          create table auth.users (id uuid primary key);
          create or replace function auth.uid()
          returns uuid
          language sql
          stable
          as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        `)
        for (const file of MIGRATIONS_UP_TO_001800) {
          await conn.query(await readFile(resolve(migrationsDir, file), 'utf8'))
        }
        return await body(conn)
      } finally {
        await conn.end()
      }
    } finally {
      await adminConn
        .query(`drop database if exists ${tempDbName} with (force)`)
        .catch(() => undefined)
      await adminConn.end()
    }
  }

  it('aplica 001900 sobre dados da 001800 sem alterar linhas existentes e os leitores seguem retornando o ciclo 1', async () => {
    const neg04Sql = await readFile(resolve(migrationsDir, NEG04_MIGRATION), 'utf8')

    await withTempDatabase('neg04_upgrade', async (conn) => {
      const userId = '88888888-8888-4888-8888-888888888888'
      await conn.query(`insert into auth.users (id) values ($1)`, [userId])
      const company = await conn.query<{ id: string }>(
        `insert into public.companies (name) values ('Empresa Preexistente NEG-04') returning id`,
      )
      const companyId = company.rows[0]!.id
      await conn.query(
        `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
        [companyId, userId],
      )
      await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])
      const today = (
        await conn.query<{ today: string }>(
          `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
        )
      ).rows[0]!.today

      const acquisition = await conn.query<{ response_payload: { items: { id: string }[] } }>(
        `select response_payload from public.create_acquisition_with_items(
           $1::uuid, 'upg-neg04-acq'::text, 'single_item'::text, 'Compra Pré-NEG-04'::text, ($2::date - 20),
           100000::bigint, 'manual'::text,
           '[{"category":"GPU","title":"GPU Pré-NEG-04","condition":"used","allocated_cost_cents":100000}]'::jsonb,
           null::text, null::bigint, 'not_declared'::text,
           jsonb_build_object('supplier', jsonb_build_object(
             'mode', 'paid_now', 'amount_cents', 100000, 'payment_date', ($2::date - 20), 'payment_method', 'pix'))
         )`,
        [companyId, today],
      )
      const itemId = acquisition.rows[0]!.response_payload.items[0]!.id
      await conn.query(`update public.inventory_items set operational_status = 'available' where id = $1`, [itemId])
      await conn.query(
        `select * from public.record_inventory_item_technical_event(
           $1::uuid, 'upg-neg04-tech'::text, $2::uuid, 1, 'inspection'::text, $3::date, 'Teste pré-venda'::text,
           null::text, null::text, null::uuid, 7000::bigint, 'Limpeza'::text,
           '{"inspection_result":"approved"}'::jsonb)`,
        [companyId, itemId, today],
      )
      const sale = await conn.query<{ response_payload: { sale_id: string } }>(
        `select * from public.confirm_sale(
           p_company_id => $1::uuid,
           p_idempotency_key => 'upg-neg04-sale'::text,
           p_origin_kind => 'direct'::text,
           p_delivery_date => ($2::date - 8),
           p_items => jsonb_build_array(jsonb_build_object('item_id', $3::uuid, 'expected_version', 2, 'gross_amount_cents', 150000)),
           p_initial_receipt => jsonb_build_object('gross_amount_cents', 150000, 'effective_date', ($2::date - 8), 'payment_method', 'pix')
         )`,
        [companyId, today, itemId],
      )
      const saleId = sale.rows[0]!.response_payload.sale_id

      const snapshot = async () => {
        const res = await conn.query<Record<string, string>>(`
          select
            (select md5(coalesce(string_agg(to_jsonb(i)::text, '|' order by i.id), '')) from public.inventory_items i) as items,
            (select md5(coalesce(string_agg(to_jsonb(e)::text, '|' order by e.id), '')) from public.inventory_item_events e) as events,
            (select md5(coalesce(string_agg(to_jsonb(c)::text, '|' order by c.id), '')) from public.item_cost_entries c) as costs,
            (select md5(coalesce(string_agg(to_jsonb(s)::text, '|' order by s.id), '')) from public.sale_lines s) as lines,
            (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sales x) as sales,
            (select md5(coalesce(string_agg(to_jsonb(k)::text, '|' order by k.id), '')) from public.cash_entries k) as cash
        `)
        return res.rows[0]!
      }
      // Compara as linhas pré-existentes ignorando as colunas de ciclo acrescentadas pela 001900.
      const legacyProjection = async () => {
        const res = await conn.query<Record<string, string>>(`
          select
            (select md5(coalesce(string_agg((to_jsonb(i) - 'current_cycle_number')::text, '|' order by i.id), '')) from public.inventory_items i) as items,
            (select md5(coalesce(string_agg((to_jsonb(e) - 'cycle_number')::text, '|' order by e.id), '')) from public.inventory_item_events e) as events,
            (select md5(coalesce(string_agg((to_jsonb(c) - 'cycle_number')::text, '|' order by c.id), '')) from public.item_cost_entries c) as costs,
            (select md5(coalesce(string_agg(to_jsonb(s)::text, '|' order by s.id), '')) from public.sale_lines s) as lines,
            (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sales x) as sales,
            (select md5(coalesce(string_agg(to_jsonb(k)::text, '|' order by k.id), '')) from public.cash_entries k) as cash
        `)
        return res.rows[0]!
      }
      const before = await snapshot()
      const costBefore = await conn.query(
        `select (public.query_company_inventory($1::uuid, p_item_id => $2::uuid)->'items'->0) - 'current_cycle_number' - 'cycle_entry_date' - 'cycle_base_cost_cents' - 'cycle_origin_sale_id' as legacy_row`,
        [companyId, itemId],
      )

      await conn.query(neg04Sql)

      const after = await legacyProjection()
      expect(after).toEqual(before)
      const costAfter = await conn.query(
        `select (public.query_company_inventory($1::uuid, p_item_id => $2::uuid)->'items'->0) - 'current_cycle_number' - 'cycle_entry_date' - 'cycle_base_cost_cents' - 'cycle_origin_sale_id' as legacy_row`,
        [companyId, itemId],
      )
      expect(costAfter.rows).toEqual(costBefore.rows)

      // Toda linha pré-existente pertence ao ciclo 1 e a unidade vendida segue vendida.
      const defaults = await conn.query<{ items: string; events: string; costs: string; cycles: string }>(`
        select
          (select count(*) from public.inventory_items where current_cycle_number <> 1)::text as items,
          (select count(*) from public.inventory_item_events where cycle_number <> 1)::text as events,
          (select count(*) from public.item_cost_entries where cycle_number <> 1)::text as costs,
          (select count(*) from public.inventory_item_cycles)::text as cycles
      `)
      expect(defaults.rows[0]).toEqual({ items: '0', events: '0', costs: '0', cycles: '0' })

      // O custo do ciclo 1 mantém os valores atuais (compra + gasto direto) e a base da devolução os congela.
      const cost = await conn.query(
        `select cycle_number, base_cost_cents::text, direct_cost_cents::text, direct_cost_entry_count, total_cost_cents::text
         from internal.get_inventory_cycle_cost($1::uuid, $2::uuid)`,
        [companyId, itemId],
      )
      expect(cost.rows[0]).toEqual({
        cycle_number: 1,
        base_cost_cents: '100000',
        direct_cost_cents: '7000',
        direct_cost_entry_count: 1,
        total_cost_cents: '107000',
      })

      const opened = await conn.query<{ cycle: number }>(
        `select internal.open_returned_inventory_cycle($1::uuid, $2::uuid, $3::uuid, 3, ($4::date - 2), $5::uuid) as cycle`,
        [companyId, itemId, saleId, today, userId],
      )
      expect(opened.rows[0]!.cycle).toBe(2)
      const frozen = await conn.query(
        `select base_cost_cents::text, base_allocated_cost_cents::text, base_direct_cost_cents::text from public.inventory_item_cycles`,
      )
      expect(frozen.rows).toEqual([
        { base_cost_cents: '107000', base_allocated_cost_cents: '100000', base_direct_cost_cents: '7000' },
      ])
    })
  }, 120000)

  it('falha no meio da 001900 desfaz tudo: nenhum objeto novo permanece (rollback atômico)', async () => {
    const neg04Sql = await readFile(resolve(migrationsDir, NEG04_MIGRATION), 'utf8')

    await withTempDatabase('neg04_rollback', async (conn) => {
      await expectPgError(conn.query(`${neg04Sql}\nselect 1 / 0;`), '22012')
      const leftovers = await conn.query<{ n: string }>(`
        select (
          (select count(*) from pg_class where relname in ('inventory_item_cycles', 'inventory_item_disposals'))
          + (select count(*) from information_schema.columns
               where table_schema = 'public'
                 and ((table_name = 'inventory_items' and column_name = 'current_cycle_number')
                   or (table_name in ('inventory_item_events', 'item_cost_entries') and column_name = 'cycle_number')))
          + (select count(*) from pg_proc where proname in (
               'record_inventory_disposal', 'open_returned_inventory_cycle', 'get_inventory_cycle_cost'))
        )::text as n
      `)
      expect(leftovers.rows[0]!.n).toBe('0')

      // Reaplicar depois da falha funciona (o banco ficou exatamente na base 001800).
      await conn.query(neg04Sql)
      const present = await conn.query<{ n: string }>(
        `select count(*)::text as n from pg_class where relname in ('inventory_item_cycles', 'inventory_item_disposals')`,
      )
      expect(present.rows[0]!.n).toBe('2')
    })
  }, 120000)
})
