import type { WarrantyEvent } from '../../src/sales/warranties'
import type { SaleResult } from '../../src/sales/types'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import { createSupabaseReservationsService } from '../../src/reservations/supabaseReservationsService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'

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

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

const cents = (v: number) => parseMoneyCents(v)

describe('GAR-01 · Garantias por venda no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `gar01-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `gar01-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaGar01!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''

  let today = ''
  let nextWeek = ''

  async function createAvailableUnit(
    label: string,
    costCents: number | null,
    directRepairCents = 0,
    entryDate = '2022-01-01',
  ): Promise<{ itemId: string; version: number; acquisitionId: string; entryDate: string }> {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `gar01-acq-${label}-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Compra ${label}`,
      competenceDate: entryDate,
      contractedAmountCents: costCents === null ? null : cents(costCents),
      allocationMode: costCents === null ? 'unknown_cost' : 'manual',
      items: [
        {
          category: 'GPU',
          title: `Unidade ${label}`,
          condition: 'used',
          allocated_cost_cents: costCents === null ? null : cents(costCents),
          listed_price_cents: cents(120000),
        },
      ],
    })
    if (!acq.ok) throw new Error(`Falha ao criar aquisição ${label}: ${acq.message}`)
    const itemId = acq.data.items[0]!.id
    const insp = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `gar01-insp-${label}-${runSuffix}`,
      itemId,
      expectedVersion: 1,
      recordKind: directRepairCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate: shiftIsoDate(entryDate, 1),
      summary: `Preparação ${label}`,
      targetStatus: 'available',
      directCostCents: directRepairCents > 0 ? cents(directRepairCents) : null,
      costDescription: directRepairCents > 0 ? `Reparo técnico ${label}` : null,
    })
    if (!insp.ok) throw new Error(`Falha ao disponibilizar unidade ${label}: ${insp.message}`)
    return { itemId, version: insp.data.version, acquisitionId: acq.data.acquisitionId, entryDate }
  }

  async function itemRow(itemId: string) {
    const r = await pgAdmin.query<{
      operational_status: string
      version: number
      current_cycle_number: number
    }>(
      `select operational_status, version, current_cycle_number from public.inventory_items where id = $1`,
      [itemId],
    )
    return r.rows[0]!
  }

  async function saleRow(saleId: string) {
    const r = await pgAdmin.query<{
      version: number
      cancelled_receivable_cents: string
      adjusted_revenue_total_cents: string
      refunded_amount_total_cents: string
      charge_recovered_total_cents: string
      returned_item_count: number
      direct_receipts_gross_cents: string
      carried_reservation_deposit_cents: string
      charged_amount_cents: string
    }>(
      `select version, cancelled_receivable_cents::text, adjusted_revenue_total_cents::text,
              refunded_amount_total_cents::text, charge_recovered_total_cents::text, returned_item_count,
              direct_receipts_gross_cents::text, carried_reservation_deposit_cents::text, charged_amount_cents::text
         from public.sales where id = $1`,
      [saleId],
    )
    return r.rows[0]!
  }

  async function cashRows(saleId: string) {
    const r = await pgAdmin.query<{
      entry_direction: string
      entry_origin: string
      amount_cents: string
      effective_date: string
    }>(
      `select entry_direction, entry_origin, amount_cents::text, to_char(effective_date, 'YYYY-MM-DD') as effective_date
         from public.cash_entries where origin_sale_id = $1
        order by effective_date, entry_origin, amount_cents`,
      [saleId],
    )
    return r.rows
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()
    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = dateRes.rows[0]!.today
    nextWeek = shiftIsoDate(today, 7)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `GAR-01 Vendas Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId
    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `GAR-01 Vendas Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    anonClient = createPublicClient(supabaseUrl, publishableKey)
    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error) throw signA.error
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error) throw signB.error
  }, 60_000)

  afterAll(async () => {
    await pgAdmin.end().catch(() => {})
    for (const uid of [ownerAUserId, ownerBUserId]) {
      if (uid) await adminClient.auth.admin.deleteUser(uid).catch(() => {})
    }
  })

  function unwrap<T>(result: SaleResult<T>): T {
    if (!result.ok) throw new Error(result.code + ' ' + result.message)
    return result.data
  }

  async function fixture(label: string, deliveryDate = today, count = 1) {
    const service = createSupabaseSalesService(ownerAClient)
    const items = []
    for (let i = 0; i < count; i++) {
      const unit = await createAvailableUnit(label + i, 50000)
      items.push({ itemId: unit.itemId, expectedVersion: unit.version, grossAmountCents: cents(70000) })
    }
    const { saleId } = unwrap(await service.confirmSale({
      originKind: 'direct', companyId: companyAId, idempotencyKey: crypto.randomUUID(),
      deliveryDate, items, customerName: label,
      initialReceipt: { grossAmountCents: cents(70000 * count), effectiveDate: deliveryDate, paymentMethod: 'pix' },
    }))
    const { lines } = unwrap(await service.getSaleDetail(companyAId, saleId))
    const read = async () => unwrap(await service.queryWarranties(companyAId, { saleId }))
    const input = (expectedRevision: number, event: WarrantyEvent, saleVersion = 1) => ({
      companyId: companyAId, saleId, saleVersion, expectedRevision, event, idempotencyKey: crypto.randomUUID(),
    })
    return { saleId, service, read, input, lines }
  }

  const policy = { action: 'set', coverage: 'covered', duration: 1, unit: 'months', terms: 'Balcão' } as const

  it.each([['2023-01-31','2023-02-28'],['2024-01-31','2024-02-29']])(
    'preserva estados, motivo, versões e vencimento de %s', async (start, expiresOn) => {
      const { service, read, input, saleId } = await fixture(start, start)
      expect((await read()).items[0]).toMatchObject({ coverage: 'unspecified', revision: 0 })
      const first = input(0, { action: 'set', coverage: 'none' })
      const saved = unwrap(await service.recordWarranty(first))
      expect(unwrap(await service.recordWarranty(first))).toEqual({ ...saved, replayed: true })
      expect(await service.recordWarranty({ ...first, event: policy })).toMatchObject({ ok: false, code: 'idempotency_conflict' })
      expect((await read()).items[0]?.coverage).toBe('none')
      expect(await service.recordWarranty(input(1, policy))).toMatchObject({ ok: false, code: 'validation' })
      for (const duration of [0,-1,1.5]) {
        expect(await service.recordWarranty(input(1, { ...policy, duration, reason: 'Correção' }))).toMatchObject({ ok: false, code: 'validation' })
      }
      const correction = input(1, { ...policy, reason: 'Correção' })
      const receipt = unwrap(await service.recordWarranty(correction))
      expect((await read()).history).toMatchObject([
        { coverage: 'covered', version: 2, expiresOn, reason: 'Correção', terms: 'Balcão' },
        { coverage: 'none', version: 1 },
      ])
      expect(unwrap(await service.checkCommandResult(companyAId,'record_sale_warranty',correction.idempotencyKey)))
        .toMatchObject({ status: 'completed', result: { ...receipt, replayed: true } })
      expect(unwrap(await service.abandonCommand(companyAId,'record_sale_warranty',correction.idempotencyKey)))
        .toMatchObject({ outcome: 'completed', result: { saleId } })
      const lost = input(2, { ...policy, reason: 'Não chegou' })
      expect(unwrap(await service.abandonCommand(companyAId,'record_sale_warranty',lost.idempotencyKey))).toMatchObject({ outcome: 'abandoned' })
      expect(await service.recordWarranty(lost)).toMatchObject({ ok: false })
    },
  )

  it('serializa duas sessões, congela o prazo do atendimento e não altera valores nem estoque', async () => {
    const { saleId, lines, service, read, input } = await fixture('Concorrência', shiftIsoDate(today,-31))
    const other = createPublicClient(supabaseUrl,publishableKey)
    const login = await other.auth.signInWithPassword({ email: ownerAEmail, password })
    if (login.error) throw login.error
    const line = lines[0]!
    const snapshot = async () => [
      await saleRow(saleId), await cashRows(saleId), await itemRow(line.itemId),
      unwrap(await service.getSaleDetail(companyAId,saleId)).lines,
    ]
    const before = await snapshot()
    const days = { ...policy, duration: 30, unit: 'days' } as const
    const results = await Promise.all([service, createSupabaseSalesService(other)].map(
      s => s.recordWarranty(input(0, days))))
    expect(results.filter(r => r.ok)).toHaveLength(1)
    expect(results.find(r => !r.ok)).toMatchObject({ code: 'version_conflict' })
    expect((await read()).items[0]).toMatchObject({ state: 'expired', expiring: false })
    const matching = async (filter: 'expired' | 'active' | 'open' | 'expiring') =>
      unwrap(await service.queryWarranties(companyAId, { filter })).items.some(w => w.saleId === saleId)
    expect(await matching('expired')).toBe(true)
    expect(await matching('active')).toBe(false)
    const open = { action: 'open', lineId: line.id, date: today, problem: 'Sem vídeo' } as const
    for (const date of ['2024-02-30', nextWeek, shiftIsoDate(today,-32)]) {
      expect(await service.recordWarranty(input(1,{ ...open, date }))).toMatchObject({ code: 'validation' })
    }
    expect(await service.recordWarranty(input(1,{ ...open, problem: ' ' }))).toMatchObject({ code: 'validation' })
    const onTime = unwrap(await service.recordWarranty(input(1,{ ...open, date: shiftIsoDate(today,-1) })))
    const late = unwrap(await service.recordWarranty(input(2,open)))
    expect(await matching('open')).toBe(true)
    const close = input(3,{ action: 'close', date: today, caseId: late.caseId!, outcome: 'Testada' })
    expect(await service.recordWarranty(input(3, { action: 'close', caseId: late.caseId!,
      date: shiftIsoDate(today,-1), outcome: 'Teste' }))).toMatchObject({ code: 'validation' })
    unwrap(await service.recordWarranty(close))
    expect(unwrap(await service.recordWarranty(close)).replayed).toBe(true)
    expect(await service.recordWarranty(input(4,close.event))).toMatchObject({ ok: false })
    unwrap(await service.recordWarranty(input(4,{ ...days, duration: 31, reason: 'Novo prazo' })))
    const detail = await read()
    expect(detail.items[0]).toMatchObject({ revision: 5, openCount: 1, state: 'active', expiring: true, expiresOn: today })
    expect(await matching('active')).toBe(true)
    expect(await matching('expiring')).toBe(true)
    expect(await matching('expired')).toBe(false)
    expect(detail.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: onTime.caseId, outsideCoverage: false, closedOn: null }),
      expect.objectContaining({ id: late.caseId, outsideCoverage: true, outcome: 'Testada', version: 1 }),
    ]))
    expect(await snapshot()).toEqual(before)
    const differentZone = (await pgAdmin.query("select name from pg_timezone_names where (now() at time zone name)::date <> $1::date limit 1",[today])).rows[0].name
    try {
      await pgAdmin.query('update public.companies set timezone=$1 where id=$2',[differentZone,companyAId])
      const zoned = await read()
      expect(zoned.today).not.toBe(today)
      expect(zoned.items[0]?.state).toBe(zoned.today > today ? 'expired' : 'active')
    } finally {
      await pgAdmin.query("update public.companies set timezone='America/Sao_Paulo' where id=$1",[companyAId])
    }
  })

  it('desativa apenas as linhas devolvidas e encerra os alertas após devolução total', async () => {
    const { service, read, input, saleId, lines } = await fixture('Kit',today,2)
    const alerts = async () => unwrap(await service.queryWarranties(companyAId,{ filter: 'alerts' })).items.some(w => w.saleId === saleId)
    unwrap(await service.recordWarranty(input(0,{ ...policy, duration: 31, unit: 'days' })))
    expect(await alerts()).toBe(false)
    unwrap(await service.recordWarranty(input(1,{ ...policy, duration: 30, unit: 'days', reason: 'Prazo correto' })))
    expect(await alerts()).toBe(true)
    async function giveBack(index: number) {
      const line = lines[index]!
      unwrap(await service.recordAdjustment!({
        companyId: companyAId, saleId, idempotencyKey: crypto.randomUUID(), expectedVersion: index+1,
        adjustmentKind: 'physical_return', effectiveDate: today, reason: 'Retorno',
        lines: [{ saleLineId: line.id, physicalReturn: true, expectedItemVersion: (await itemRow(line.itemId)).version,
          revenueAdjustmentCents: cents(70000) }],
      }))
    }
    await giveBack(0)
    expect((await read()).returnedIds).toEqual([lines[0]!.id])
    const event = { action: 'open', date: today, lineId: lines[0]!.id, problem: 'Falha' } as const
    expect(await service.recordWarranty(input(2,event))).toMatchObject({ code: 'version_conflict' })
    expect(await service.recordWarranty(input(2,event,2))).toMatchObject({ code: 'validation' })
    unwrap(await service.recordWarranty(input(2,{ ...event, lineId: lines[1]!.id },2)))
    expect(await alerts()).toBe(true)
    await giveBack(1)
    expect((await read()).items[0]).toMatchObject({ state: 'returned', expiring: false, openCount: 1 })
    expect(await alerts()).toBe(false)
  })

  it('isola empresas, impede escrita direta e nega anon e vínculo revogado', async () => {
    const { service, input, saleId } = await fixture('Acesso')
    unwrap(await service.recordWarranty(input(0,policy)))
    expect((await ownerBClient.from('sale_warranties').select('*').eq('sale_id',saleId)).data).toEqual([])
    expect((await ownerAClient.from('sale_warranties').delete().eq('sale_id',saleId)).error?.code).toBe('42501')
    expect(await service.queryWarranties(companyBId,{})).toMatchObject({ ok: false, code: 'forbidden' })
    const other = createSupabaseSalesService(ownerBClient)
    expect(await other.queryWarranties(companyBId,{ saleId })).toMatchObject({ code: 'not_found' })
    expect(await other.recordWarranty({ ...input(0, policy), companyId: companyBId })).toMatchObject({ code: 'not_found' })
    await expect(pgAdmin.query('delete from public.sale_warranties where sale_id=$1',[saleId]))
      .rejects.toThrow(/append.only|immutable/i)
    const check = async (client: SupabaseClient) => {
      const query = await client.rpc('query_sale_warranties',{ p_company_id: companyAId })
      expect(query.error?.code).toBe('42501')
      const write = await client.rpc('record_sale_warranty',{ p_company_id: companyAId,
        p_sale_id: saleId, p_idempotency_key: crypto.randomUUID(), p_sale_version: 1,
        p_expected_revision: 1, p_event: { ...policy, reason: 'Teste' } })
      expect(write.error?.code).toBe('42501')
    }
    await check(ownerBClient)
    await check(anonClient)
    await pgAdmin.query("update public.company_memberships set status='revoked' where company_id=$1",[companyAId])
    try { await check(ownerAClient) } finally {
      await pgAdmin.query("update public.company_memberships set status='active' where company_id=$1",[companyAId])
    }
  })

  it('cobre a venda convertida de reserva', async () => {
    const unit = await createAvailableUnit('Reserva', 60000)
    const service = createSupabaseSalesService(ownerAClient)
    const reservation = await createSupabaseReservationsService(ownerAClient).createReservation({
      companyId: companyAId, idempotencyKey: crypto.randomUUID(), expiresOn: nextWeek,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version }], agreedAmountCents: cents(70000),
    })
    if (!reservation.ok) throw new Error(reservation.message)
    const reservationId = reservation.data.reservationId
    const eligible = unwrap(await service.getEligibleReservationForSale(companyAId,reservationId))
    const { saleId } = unwrap(await service.confirmSale({
      companyId: companyAId, idempotencyKey: crypto.randomUUID(), originKind: 'reservation_conversion',
      deliveryDate: today, reservationId, expectedReservationVersion: 1, expectedNetDepositCents: cents(0),
      items: [{ itemId: unit.itemId, expectedVersion: eligible.items[0]!.itemVersion, grossAmountCents: cents(70000) }],
    }))
    unwrap(await service.recordWarranty({ companyId: companyAId, saleId, saleVersion: 1,
      expectedRevision: 0, idempotencyKey: crypto.randomUUID(), event: policy }))
    expect(unwrap(await service.queryWarranties(companyAId,{ saleId })).items[0]?.coverage).toBe('covered')
  })
})
