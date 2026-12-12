import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import {
  createSupabaseStockAlertsService,
  evaluateStockAgingAlerts,
  type StockAgingAlertCandidate,
  type StockAlertListItem,
  type StockAlertsService,
} from '../../src/alerts'
import { parseMoneyCents, type ItemOperationalStatus } from '../../src/domain/contracts'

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

interface Tenant {
  readonly companyId: string
  readonly userId: string
  readonly client: SupabaseClient
  readonly service: StockAlertsService
  readonly email: string
}

describe('ALT-01 · Alertas de estoque parado no Supabase real (deduplicação, D-08, política, capital, RLS e concorrência)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaAlt01!${runSuffix}`
  const TZ_SP = 'America/Sao_Paulo'

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let anonClient: SupabaseClient
  let skuCounter = 0

  async function newTenant(label: string, timezone = TZ_SP): Promise<Tenant> {
    const email = `alt01-${label}-${runSuffix}@exemplo.invalid`
    const provisioned = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email,
      password,
      companyName: `Empresa ${label} ALT01 ${runSuffix}`,
      timezone,
    })
    const client = createPublicClient(supabaseUrl, publishableKey)
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull()
    return {
      companyId: provisioned.company.id,
      userId: provisioned.userId,
      client,
      service: createSupabaseStockAlertsService(client),
      email,
    }
  }

  async function businessDate(timezone = TZ_SP, offsetDays = 0): Promise<string> {
    const res = await pgAdmin.query<{ d: string }>(
      `select (((now() at time zone $1)::date) + $2::integer)::text as d`,
      [timezone, offsetDays],
    )
    return res.rows[0]!.d
  }

  async function addItem(
    tenant: Tenant,
    input: {
      readonly category?: string
      readonly status?: ItemOperationalStatus
      readonly ageDays?: number | null
      readonly entryDate?: string | null
      readonly cost?: number | null
      readonly price?: number | null
      readonly timezone?: string
    },
  ): Promise<string> {
    skuCounter += 1
    const entry =
      input.entryDate !== undefined
        ? input.entryDate
        : input.ageDays === null || input.ageDays === undefined
          ? null
          : await businessDate(input.timezone ?? TZ_SP, -input.ageDays)
    const res = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, condition, operational_status,
          entry_date, allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
        )
        values ($1, null, $2, $3, $4, 'used', $5, $6, $7, $8, 'user', $9)
        returning id
      `,
      [
        tenant.companyId,
        `ALT-${runSuffix}-${skuCounter}`,
        input.category ?? 'GPU',
        `Peça sintética ${skuCounter}`,
        input.status ?? 'available',
        entry,
        input.cost ?? null,
        input.price ?? null,
        tenant.userId,
      ],
    )
    return res.rows[0]!.id
  }

  async function setEntryAge(tenant: Tenant, itemId: string, ageDays: number): Promise<void> {
    await pgAdmin.query(`update public.inventory_items set entry_date = $3 where company_id = $1 and id = $2`, [
      tenant.companyId,
      itemId,
      await businessDate(TZ_SP, -ageDays),
    ])
  }

  async function setStatus(tenant: Tenant, itemId: string, status: ItemOperationalStatus): Promise<void> {
    await pgAdmin.query(
      `update public.inventory_items set operational_status = $3 where company_id = $1 and id = $2`,
      [tenant.companyId, itemId, status],
    )
  }

  async function evaluate(tenant: Tenant, trigger: 'app_open' | 'manual_refresh' = 'manual_refresh') {
    const res = await tenant.service.evaluateOnAppOpen({ companyId: tenant.companyId, trigger })
    if (!res.ok) throw new Error(`avaliação falhou: ${res.code} ${res.message}`)
    return res.data
  }

  async function listAll(
    tenant: Tenant,
    status: 'actionable' | 'all' | 'suspended' | 'resolved' | 'snoozed' | 'read' | 'unread' = 'all',
  ): Promise<readonly StockAlertListItem[]> {
    const res = await tenant.service.listAlerts(tenant.companyId, {
      status,
      band: 'all',
      page: 1,
      limit: 100,
    })
    if (!res.ok) throw new Error(`lista falhou: ${res.code} ${res.message}`)
    return res.data.items
  }

  async function alertRows(tenant: Tenant, itemId?: string) {
    const res = await pgAdmin.query<{
      id: string
      item_id: string
      cycle_number: number
      band: string
      status: string
      resolution_reason: string | null
      skipped_lower_bands: string[]
      snooze_count: number
      read_at: string | null
    }>(
      `
        select id, item_id, cycle_number, band, status, resolution_reason, skipped_lower_bands, snooze_count, read_at
        from public.stock_alerts
        where company_id = $1 and ($2::uuid is null or item_id = $2)
        order by cycle_number, array_position(array['attention','stalled','critical'], band)
      `,
      [tenant.companyId, itemId ?? null],
    )
    return res.rows
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()
    anonClient = createPublicClient(supabaseUrl, publishableKey)
  })

  afterAll(async () => {
    await pgAdmin.end()
  })

  // ---------------------------------------------------------------------------------------------
  it('CA-13: cruza 15/16, 30/31 e 45/46, deduplica verificações repetidas e ordena a fila pela gravidade', async () => {
    const t = await newTenant('faixas')
    const ids: Record<number, string> = {}
    for (const age of [15, 16, 30, 31, 45, 46]) {
      ids[age] = await addItem(t, { ageDays: age, cost: 10_000, price: 15_000 })
    }

    const first = await evaluate(t, 'app_open')
    expect(first.createdCount).toBe(5)
    expect(first.actionableCount).toBe(5)
    expect(first.unreadCount).toBe(5)
    expect(first.suspendedCount).toBe(0)
    expect(first.evaluationCount).toBe(1)
    expect(first.timezone).toBe(TZ_SP)
    expect(first.businessDate).toBe(await businessDate())

    const rows = await alertRows(t)
    const bandByItem = new Map(rows.map((row) => [row.item_id, row.band]))
    expect(bandByItem.has(ids[15]!)).toBe(false)
    expect(bandByItem.get(ids[16]!)).toBe('attention')
    expect(bandByItem.get(ids[30]!)).toBe('attention')
    expect(bandByItem.get(ids[31]!)).toBe('stalled')
    expect(bandByItem.get(ids[45]!)).toBe('stalled')
    expect(bandByItem.get(ids[46]!)).toBe('critical')

    // Verificação repetida e abertura repetida do app: nenhuma duplicata nem alteração.
    const before = JSON.stringify(rows)
    const second = await evaluate(t, 'app_open')
    const third = await evaluate(t, 'manual_refresh')
    expect(second.createdCount).toBe(0)
    expect(second.resolvedCount).toBe(0)
    expect(third.createdCount).toBe(0)
    expect(third.evaluationCount).toBe(3)
    expect(JSON.stringify(await alertRows(t))).toBe(before)

    // Lista paginada: críticos primeiro, depois parados, depois atenção; totais independentes da página.
    const page1 = await t.service.listAlerts(t.companyId, { status: 'actionable', band: 'all', page: 1, limit: 2 })
    const page3 = await t.service.listAlerts(t.companyId, { status: 'actionable', band: 'all', page: 3, limit: 2 })
    if (!page1.ok || !page3.ok) throw new Error('lista esperada')
    expect(page1.data.total).toBe(5)
    expect(page1.data.pageCount).toBe(3)
    expect(page1.data.page).toBe(1)
    expect(page1.data.items.map((item) => item.band)).toEqual(['critical', 'stalled'])
    expect(page3.data.items).toHaveLength(1)
    expect(page3.data.items[0]!.band).toBe('attention')
    expect(page1.data.counts).toMatchObject({
      actionableCount: 5,
      unreadCount: 5,
      suspendedCount: 0,
      resolvedCount: 0,
      totalCount: 5,
      actionableByBand: { attention: 2, stalled: 2, critical: 1 },
    })
    expect(page3.data.counts).toEqual(page1.data.counts)

    const onlyCritical = await t.service.listAlerts(t.companyId, { status: 'actionable', band: 'critical', page: 1 })
    if (!onlyCritical.ok) throw new Error('lista esperada')
    expect(onlyCritical.data.total).toBe(1)
    expect(onlyCritical.data.items[0]!.itemId).toBe(ids[46])
    expect(onlyCritical.data.items[0]!.deduplicationKey).toBe(`${t.companyId}:${ids[46]}:c1:critical`)

    const invalid = await t.service.listAlerts(t.companyId, { status: 'actionable', band: 'all', page: 0 })
    expect(invalid.ok).toBe(false)
  })

  it('CA-13: verificação após ausência longa destaca só a faixa atual e registra as faixas puladas', async () => {
    const t = await newTenant('ausencia')
    const itemId = await addItem(t, { ageDays: 60 })
    const result = await evaluate(t)
    expect(result.createdCount).toBe(1)
    const rows = await alertRows(t, itemId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ band: 'critical', skipped_lower_bands: ['attention', 'stalled'] })
  })

  it('CA-13: escalada no mesmo ciclo substitui a faixa inferior e preserva histórico e eventos', async () => {
    const t = await newTenant('escalada')
    const itemId = await addItem(t, { ageDays: 20 })
    await evaluate(t)
    await setEntryAge(t, itemId, 31)
    const result = await evaluate(t)
    expect(result.createdCount).toBe(1)
    expect(result.resolvedCount).toBe(1)

    const rows = await alertRows(t, itemId)
    expect(rows.map((row) => [row.band, row.status, row.resolution_reason])).toEqual([
      ['attention', 'resolved', 'superseded_by_higher_band'],
      ['stalled', 'unread', null],
    ])
    expect(rows[1]!.skipped_lower_bands).toEqual([])

    const events = await pgAdmin.query<{ event_type: string; band: string }>(
      `select event_type, band from public.stock_alert_events where company_id = $1 order by occurred_at, id`,
      [t.companyId],
    )
    expect(events.rows.map((e) => `${e.event_type}:${e.band}`).sort()).toEqual(
      ['created:attention', 'created:stalled', 'resolved:attention'].sort(),
    )
  })

  // ---------------------------------------------------------------------------------------------
  it('CA-14: data de entrada ausente ou futura sinaliza idade indisponível e nunca gera aviso nem faixa', async () => {
    const t = await newTenant('datas')
    await addItem(t, { ageDays: null, cost: 5_000, price: 9_000 })
    await addItem(t, { entryDate: await businessDate(TZ_SP, 3), cost: 7_000, price: 8_000 })
    await addItem(t, { ageDays: 40, cost: 1_000, price: 2_000 })

    const result = await evaluate(t)
    expect(result.createdCount).toBe(1)

    const report = await t.service.getAgingReport(t.companyId)
    if (!report.ok) throw new Error('relatório esperado')
    expect(report.data.allPhysical.itemCount).toBe(3)
    expect(report.data.unavailableAge.itemCount).toBe(2)
    expect(report.data.unavailableAge.countsByReason.no_entry_date).toBe(1)
    expect(report.data.unavailableAge.countsByReason.future_entry_date).toBe(1)
    expect(report.data.byBand.reduce((sum, row) => sum + row.itemCount, 0)).toBe(1)
    // A peça sem idade continua contada no estoque físico e no capital a custo.
    expect(report.data.allPhysical.costCapital.completeTotalCents).toBe(13_000n)
  })

  it('CA-14: custo ausente difere de zero explícito e o capital a custo fica separado do preço anunciado', async () => {
    const t = await newTenant('capital')
    await addItem(t, { category: 'RAM', ageDays: 50, cost: 100_000, price: 150_000 })
    await addItem(t, { category: 'RAM', ageDays: 40, cost: 0, price: 0 })
    await addItem(t, { category: 'RAM', ageDays: 33, cost: null, price: 20_000 })
    await addItem(t, { category: 'RAM', ageDays: 33, cost: 4_000, price: null })
    await addItem(t, { category: 'RAM', ageDays: 5, cost: 999, price: 1_999 })
    await evaluate(t)

    const res = await t.service.getAgingReport(t.companyId)
    if (!res.ok) throw new Error('relatório esperado')
    const report = res.data

    const parado = report.stalledOrCritical
    expect(parado.itemCount).toBe(4)
    // Custo: uma peça sem custo conhecido derruba a cobertura, o zero explícito conta como conhecido.
    expect(parado.costCapital.coverageStatus).toBe('partial')
    expect(parado.costCapital.knownItemCount).toBe(3)
    expect(parado.costCapital.unknownItemCount).toBe(1)
    expect(parado.costCapital.declaredZeroItemCount).toBe(1)
    expect(parado.costCapital.knownSubtotalCents).toBe(104_000n)
    expect(parado.costCapital.completeTotalCents).toBeNull()
    expect(parado.costCapital.coverageBasisPoints).toBe(7500)
    // Preço anunciado: eixo próprio, com outra peça sem valor.
    expect(parado.estimatedSaleValue.coverageStatus).toBe('partial')
    expect(parado.estimatedSaleValue.knownItemCount).toBe(3)
    expect(parado.estimatedSaleValue.declaredZeroItemCount).toBe(1)
    expect(parado.estimatedSaleValue.knownSubtotalCents).toBe(170_000n)
    expect(parado.estimatedSaleValue.completeTotalCents).toBeNull()

    const critical = report.criticalOnly
    expect(critical.itemCount).toBe(1)
    expect(critical.costCapital.completeTotalCents).toBe(100_000n)
    expect(critical.estimatedSaleValue.completeTotalCents).toBe(150_000n)

    expect(report.allPhysical.itemCount).toBe(5)
    expect(report.byBand.map((row) => row.itemCount)).toEqual([1, 0, 3, 1])
    const ram = report.byCategory.find((row) => row.category === 'RAM')
    expect(ram?.itemCount).toBe(5)
    expect(ram?.policy.policySource).toBe('default')
    expect(ram?.countsByBand).toEqual({ healthy: 1, attention: 0, stalled: 3, critical: 1 })

    const filtered = await t.service.getAgingReport(t.companyId, { category: ' ram ' })
    if (!filtered.ok) throw new Error('relatório esperado')
    expect(filtered.data.allPhysical.itemCount).toBe(5)
    const none = await t.service.getAgingReport(t.companyId, { category: 'Monitores' })
    if (!none.ok) throw new Error('relatório esperado')
    expect(none.data.allPhysical.itemCount).toBe(0)
    expect(none.data.allPhysical.costCapital.coverageStatus).toBe('empty')
  })

  it('usa o dia de negócio do fuso da empresa', async () => {
    const tz = 'Pacific/Kiritimati'
    const t = await newTenant('fuso', tz)
    const itemId = await addItem(t, { ageDays: 15, timezone: tz })
    const evaluation = await evaluate(t)
    expect(evaluation.timezone).toBe(tz)
    expect(evaluation.businessDate).toBe(await businessDate(tz))
    // A idade é calculada no fuso da empresa: a data de entrada foi gerada nesse mesmo fuso.
    const rows = await alertRows(t, itemId)
    expect(rows).toHaveLength(0)
    await pgAdmin.query(`update public.inventory_items set entry_date = $3 where company_id = $1 and id = $2`, [
      t.companyId,
      itemId,
      await businessDate(tz, -16),
    ])
    const again = await evaluate(t)
    expect(again.createdCount).toBe(1)
    expect((await alertRows(t, itemId))[0]!.band).toBe('attention')
  })

  // ---------------------------------------------------------------------------------------------
  it('transições: leitura, adiamento, reabertura no vencimento e resolução manual preservam histórico imutável', async () => {
    const t = await newTenant('transicoes')
    const itemId = await addItem(t, { ageDays: 33 })
    await evaluate(t)
    const [created] = await listAll(t)
    expect(created!.status).toBe('unread')

    const read = await t.service.markAlertRead({ companyId: t.companyId, alertId: created!.id })
    if (!read.ok) throw new Error(read.message)
    expect(read.data.status).toBe('read')
    expect(read.data.readAt).not.toBeNull()
    const readAgain = await t.service.markAlertRead({ companyId: t.companyId, alertId: created!.id })
    if (!readAgain.ok) throw new Error(readAgain.message)
    expect(readAgain.data.readAt).toBe(read.data.readAt)

    const tomorrow = await businessDate(TZ_SP, 1)
    const past = await t.service.snoozeAlert({
      companyId: t.companyId,
      alertId: created!.id,
      snoozedUntilBusinessDate: await businessDate(TZ_SP, 0),
    })
    expect(past).toMatchObject({ ok: false, code: 'validation' })
    const tooFar = await t.service.snoozeAlert({
      companyId: t.companyId,
      alertId: created!.id,
      snoozedUntilBusinessDate: await businessDate(TZ_SP, 400),
    })
    expect(tooFar).toMatchObject({ ok: false, code: 'validation' })

    const snoozed = await t.service.snoozeAlert({
      companyId: t.companyId,
      alertId: created!.id,
      snoozedUntilBusinessDate: tomorrow,
    })
    if (!snoozed.ok) throw new Error(snoozed.message)
    expect(snoozed.data.status).toBe('snoozed')
    expect(snoozed.data.snoozeCount).toBe(1)
    expect(snoozed.data.isActionable).toBe(false)
    expect(await listAll(t, 'actionable')).toHaveLength(0)
    expect(await listAll(t, 'snoozed')).toHaveLength(1)

    // Enquanto o adiamento vale, a verificação deduplica sem reabrir nem criar outro aviso.
    const during = await evaluate(t)
    expect(during).toMatchObject({ createdCount: 0, reopenedCount: 0, actionableCount: 0 })

    // Vencido o adiamento, o mesmo aviso reabre como lido (já havia leitura) e sem duplicata.
    await pgAdmin.query(
      `update public.stock_alerts set snoozed_until_business_date = $2 where id = $1`,
      [created!.id, await businessDate()],
    )
    const reopened = await evaluate(t)
    expect(reopened).toMatchObject({ createdCount: 0, reopenedCount: 1, actionableCount: 1 })
    const rows = await alertRows(t, itemId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: created!.id, status: 'read', snooze_count: 1 })

    const longNote = await t.service.resolveAlert({
      companyId: t.companyId,
      alertId: created!.id,
      note: 'x'.repeat(241),
    })
    expect(longNote).toMatchObject({ ok: false, code: 'validation' })

    const resolved = await t.service.resolveAlert({
      companyId: t.companyId,
      alertId: created!.id,
      note: ' Preço revisado ',
    })
    if (!resolved.ok) throw new Error(resolved.message)
    expect(resolved.data).toMatchObject({
      status: 'resolved',
      resolutionReason: 'manual',
      resolutionNote: 'Preço revisado',
      snoozeCount: 1,
      isActionable: false,
    })
    expect(resolved.data.readAt).toBe(read.data.readAt)

    for (const attempt of [
      await t.service.resolveAlert({ companyId: t.companyId, alertId: created!.id }),
      await t.service.markAlertRead({ companyId: t.companyId, alertId: created!.id }),
      await t.service.snoozeAlert({
        companyId: t.companyId,
        alertId: created!.id,
        snoozedUntilBusinessDate: tomorrow,
      }),
    ]) {
      expect(attempt).toMatchObject({ ok: false, code: 'already_resolved' })
    }

    // Resolvido na faixa e ciclo: nova verificação não recria o mesmo aviso (deduplicação durável).
    const after = await evaluate(t)
    expect(after.createdCount).toBe(0)
    expect(await listAll(t, 'actionable')).toHaveLength(0)
    expect(await alertRows(t, itemId)).toHaveLength(1)

    await expect(
      pgAdmin.query(`update public.stock_alerts set resolution_note = 'x' where id = $1`, [created!.id]),
    ).rejects.toThrow(/immutable/i)
    await expect(pgAdmin.query(`delete from public.stock_alerts where id = $1`, [created!.id])).rejects.toThrow(
      /cannot be deleted/i,
    )
    await expect(
      pgAdmin.query(`update public.stock_alert_events set details = '{}' where company_id = $1`, [t.companyId]),
    ).rejects.toThrow(/append-only/i)

    const unknown = await t.service.markAlertRead({
      companyId: t.companyId,
      alertId: '00000000-0000-4000-8000-000000000000',
    })
    expect(unknown).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('não cria aviso enquanto a saída da unidade está em outra transação', async () => {
    const tenant = await newTenant('saida-concorrente')
    const soldItem = await addItem(tenant, { ageDays: 33 })
    const availableItem = await addItem(tenant, { ageDays: 33 })
    const saleTransaction = new PgClient({ connectionString: databaseUrl })
    await saleTransaction.connect()

    try {
      await saleTransaction.query('begin')
      await saleTransaction.query(
        `update public.inventory_items set operational_status = 'sold'
          where company_id = $1 and id = $2`,
        [tenant.companyId, soldItem],
      )

      // A avaliação deve progredir nas demais peças enquanto a saída ainda não está visível.
      const result = await evaluate(tenant)
      await saleTransaction.query('commit')

      expect(await alertRows(tenant, soldItem)).toEqual([])
      expect(result).toMatchObject({ createdCount: 1, actionableCount: 1 })
      expect(await listAll(tenant, 'actionable')).toMatchObject([{ itemId: availableItem }])
      expect(await evaluate(tenant)).toMatchObject({ createdCount: 0, actionableCount: 1 })
    } finally {
      await saleTransaction.end()
    }
  })

  it('resolve o aviso na saída quando a avaliação mantém a unidade bloqueada primeiro', async () => {
    const tenant = await newTenant('avaliacao-concorrente')
    const itemId = await addItem(tenant, { ageDays: 33 })
    const evaluationTransaction = new PgClient({ connectionString: databaseUrl })
    const saleTransaction = new PgClient({ connectionString: databaseUrl })
    await evaluationTransaction.connect()
    await saleTransaction.connect()

    try {
      const evaluationPid = (await evaluationTransaction.query<{ pid: number }>(
        'select pg_backend_pid() as pid',
      )).rows[0]!.pid
      const salePid = (await saleTransaction.query<{ pid: number }>(
        'select pg_backend_pid() as pid',
      )).rows[0]!.pid

      await evaluationTransaction.query('begin')
      await evaluationTransaction.query('set local role authenticated')
      await evaluationTransaction.query("select set_config('request.jwt.claim.sub', $1, true)", [tenant.userId])
      await evaluationTransaction.query(
        "select public.evaluate_stock_aging_alerts($1, 'manual_refresh')",
        [tenant.companyId],
      )
      const sale = saleTransaction.query(
        `update public.inventory_items set operational_status = 'sold'
          where company_id = $1 and id = $2`,
        [tenant.companyId, itemId],
      ).then(() => ({ committed: true }), (error: unknown) => ({ committed: false, error }))

      await expect.poll(async () => {
        const result = await pgAdmin.query<{ blockers: number[] }>(
          'select pg_blocking_pids($1) as blockers',
          [salePid],
        )
        return result.rows[0]!.blockers
      }).toContain(evaluationPid)
      await evaluationTransaction.query('commit')

      expect(await sale).toEqual({ committed: true })
      expect(await alertRows(tenant, itemId)).toMatchObject([{ status: 'resolved', resolution_reason: 'sold' }])
      expect(await listAll(tenant, 'actionable')).toEqual([])
    } finally {
      await evaluationTransaction.end()
      await saleTransaction.end()
    }
  })

  it('venda, saída em troca e descarte resolvem avisos ativos na mesma transação e mantêm o histórico', async () => {
    const t = await newTenant('saidas')
    const sold = await addItem(t, { ageDays: 33 })
    const traded = await addItem(t, { ageDays: 47 })
    const discarded = await addItem(t, { ageDays: 18 })
    const snoozedSold = await addItem(t, { ageDays: 40 })
    await evaluate(t)

    const [snoozedAlert] = (await listAll(t)).filter((a) => a.itemId === snoozedSold)
    await t.service.markAlertRead({ companyId: t.companyId, alertId: snoozedAlert!.id })
    await t.service.snoozeAlert({
      companyId: t.companyId,
      alertId: snoozedAlert!.id,
      snoozedUntilBusinessDate: await businessDate(TZ_SP, 5),
    })

    await setStatus(t, sold, 'sold')
    await setStatus(t, traded, 'traded')
    await setStatus(t, discarded, 'discarded')
    await setStatus(t, snoozedSold, 'sold')

    // Sem nova avaliação: a resolução já ocorreu junto da mudança de status.
    const rows = await alertRows(t)
    const byItem = new Map(rows.map((row) => [row.item_id, row]))
    expect(byItem.get(sold)).toMatchObject({ status: 'resolved', resolution_reason: 'sold' })
    expect(byItem.get(traded)).toMatchObject({ status: 'resolved', resolution_reason: 'traded_out' })
    expect(byItem.get(discarded)).toMatchObject({ status: 'resolved', resolution_reason: 'discarded' })
    expect(byItem.get(snoozedSold)).toMatchObject({
      status: 'resolved',
      resolution_reason: 'sold',
      snooze_count: 1,
    })
    expect(byItem.get(snoozedSold)!.read_at).not.toBeNull()
    expect(await listAll(t, 'actionable')).toHaveLength(0)

    const second = await evaluate(t)
    expect(second).toMatchObject({ createdCount: 0, resolvedCount: 0, actionableCount: 0 })
    const events = await pgAdmin.query<{ actor_source: string }>(
      `select actor_source from public.stock_alert_events where company_id = $1 and event_type = 'resolved'`,
      [t.companyId],
    )
    expect(events.rows).toHaveLength(4)
    expect(events.rows.every((e) => e.actor_source === 'system')).toBe(true)
  })

  it('a avaliação é a rede de segurança da saída e do ciclo novo (NEG-04) quando o gatilho não rodou', async () => {
    const t = await newTenant('ciclos')
    const exitedItem = await addItem(t, { ageDays: 33 })
    const returnedItem = await addItem(t, { ageDays: 50, cost: 40_000 })
    await evaluate(t)
    expect(await alertRows(t)).toHaveLength(2)

    await pgAdmin.query(`alter table public.inventory_items disable trigger trg_inventory_items_resolve_stock_alerts_on_exit`)
    try {
      await setStatus(t, exitedItem, 'sold')
      await setStatus(t, returnedItem, 'sold')
      expect((await alertRows(t)).every((row) => row.status === 'unread')).toBe(true)

      // Devolução sintética (ciclo 2). A linha de venda de origem é dispensada por FKs de réplica.
      const returnDate = await businessDate(TZ_SP, -2)
      const client = new PgClient({ connectionString: databaseUrl })
      await client.connect()
      try {
        await client.query(`set session_replication_role = replica`)
        await client.query(
          `
            insert into public.inventory_item_cycles (
              company_id, item_id, cycle_number, entry_date, origin_sale_id, base_cost_state, base_cost_cents,
              base_allocated_cost_cents, base_direct_cost_cents, base_direct_cost_entry_count, base_cost_origin,
              previous_item_version, actor_user_id
            )
            values ($1, $2, 2, $3, gen_random_uuid(), 'known', 40000, 40000, 0, 0, 'acquisition_allocation', 1, $4)
          `,
          [t.companyId, returnedItem, returnDate, t.userId],
        )
        await client.query(
          `
            update public.inventory_items
            set operational_status = 'returned_for_inspection', current_cycle_number = 2
            where company_id = $1 and id = $2
          `,
          [t.companyId, returnedItem],
        )
      } finally {
        await client.end()
      }

      const result = await evaluate(t)
      expect(result.resolvedCount).toBe(2)
      expect(result.createdCount).toBe(0)
      const byItem = new Map((await alertRows(t)).map((row) => [row.item_id, row]))
      expect(byItem.get(exitedItem)).toMatchObject({ status: 'resolved', resolution_reason: 'sold' })
      expect(byItem.get(returnedItem)).toMatchObject({
        cycle_number: 1,
        status: 'resolved',
        resolution_reason: 'superseded_by_new_cycle',
      })

      // Ciclo novo recomeça a avaliação com a idade do próprio ciclo (2 dias): saudável, sem aviso.
      expect(await listAll(t, 'actionable')).toHaveLength(0)
    } finally {
      await pgAdmin.query(`alter table public.inventory_items enable trigger trg_inventory_items_resolve_stock_alerts_on_exit`)
    }

    // Envelhece o ciclo 2 ajustando a data de entrada da linha do ciclo (a sessão réplica ignora a trava append-only).
    const client = new PgClient({ connectionString: databaseUrl })
    await client.connect()
    try {
      await client.query(`set session_replication_role = replica`)
      await client.query(`update public.inventory_item_cycles set entry_date = $3 where company_id = $1 and item_id = $2`, [
        t.companyId,
        returnedItem,
        await businessDate(TZ_SP, -47),
      ])
    } finally {
      await client.end()
    }
    const cycle2 = await evaluate(t)
    expect(cycle2.createdCount).toBe(1)
    const rows = await alertRows(t, returnedItem)
    expect(rows.map((row) => [row.cycle_number, row.band, row.status])).toEqual([
      [1, 'critical', 'resolved'],
      [2, 'critical', 'unread'],
    ])
    const [open] = await listAll(t, 'actionable')
    expect(open!.deduplicationKey).toBe(`${t.companyId}:${returnedItem}:c2:critical`)
  })

  // ---------------------------------------------------------------------------------------------
  it('D-08: reservada e em manutenção saem da fila, seguem no histórico com motivo derivado e voltam sem duplicar', async () => {
    const t = await newTenant('suspensao')
    const reservedItem = await addItem(t, { ageDays: 33 })
    const maintenanceItem = await addItem(t, { ageDays: 40, category: 'SSD' })
    await addItem(t, { ageDays: 50, status: 'reserved', category: 'CPU' })
    await addItem(t, { ageDays: 50, status: 'in_maintenance', category: 'CPU' })
    const result = await evaluate(t)
    // Reservada e manutenção criadas já nesses estados não geram avisos por padrão.
    expect(result.createdCount).toBe(2)
    expect(result.suspendedCount).toBe(0)

    await setStatus(t, reservedItem, 'reserved')
    await setStatus(t, maintenanceItem, 'in_maintenance')

    const afterSuspend = await evaluate(t)
    expect(afterSuspend).toMatchObject({ createdCount: 0, resolvedCount: 0, actionableCount: 0, suspendedCount: 2 })

    const suspended = await listAll(t, 'suspended')
    expect(suspended.map((a) => [a.itemId, a.suspensionReason, a.status, a.isActionable]).sort()).toEqual(
      [
        [reservedItem, 'reserved', 'unread', false],
        [maintenanceItem, 'in_maintenance', 'unread', false],
      ].sort(),
    )
    expect(await listAll(t, 'actionable')).toHaveLength(0)
    // A suspensão é derivada: a linha permanece aberta, sem resolução persistida nem motivo gravado.
    for (const row of await alertRows(t)) {
      expect(row.status).toBe('unread')
      expect(row.resolution_reason).toBeNull()
    }
    const counts = await t.service.listAlerts(t.companyId, { status: 'actionable', band: 'all', page: 1 })
    if (!counts.ok) throw new Error('lista esperada')
    expect(counts.data.counts).toMatchObject({ actionableCount: 0, suspendedCount: 2, resolvedCount: 0, totalCount: 2 })

    // O envelhecimento durante a reserva não gera aviso novo.
    await setEntryAge(t, reservedItem, 50)
    const whileReserved = await evaluate(t)
    expect(whileReserved.createdCount).toBe(0)
    expect(await alertRows(t, reservedItem)).toHaveLength(1)

    // Mesma faixa ao voltar (manutenção): o mesmo aviso reaparece, sem duplicata.
    await setStatus(t, maintenanceItem, 'available')
    const backSame = await evaluate(t)
    expect(backSame).toMatchObject({ createdCount: 0, actionableCount: 1, suspendedCount: 1 })
    expect(await alertRows(t, maintenanceItem)).toHaveLength(1)

    // Faixa avançou durante a suspensão: a faixa atual vence e a anterior vai ao histórico.
    await setStatus(t, reservedItem, 'available')
    const backAdvanced = await evaluate(t)
    expect(backAdvanced.createdCount).toBe(1)
    expect((await alertRows(t, reservedItem)).map((row) => [row.band, row.status, row.resolution_reason])).toEqual([
      ['stalled', 'resolved', 'superseded_by_higher_band'],
      ['critical', 'unread', null],
    ])
    expect((await listAll(t, 'actionable')).map((a) => a.itemId).sort()).toEqual(
      [reservedItem, maintenanceItem].sort(),
    )
  })

  it('D-08: a política da categoria habilita reservadas e manutenção e a mudança reavalia a fila de forma atômica', async () => {
    const t = await newTenant('politica-estados')
    const reserved = await addItem(t, { ageDays: 50, status: 'reserved', category: 'GPU' })
    const maintenance = await addItem(t, { ageDays: 50, status: 'in_maintenance', category: 'GPU' })
    const other = await addItem(t, { ageDays: 50, status: 'reserved', category: 'SSD' })
    expect((await evaluate(t)).createdCount).toBe(0)

    const policy = await t.service.upsertCategoryPolicy({
      companyId: t.companyId,
      category: ' gpu ',
      thresholds: { attentionMinDays: 16, stalledMinDays: 31, criticalMinDays: 46 },
      alertOnReserved: true,
      alertOnInMaintenance: false,
    })
    if (!policy.ok) throw new Error(policy.message)
    expect(policy.data.policy).toMatchObject({ category: 'gpu', version: 1, alertOnReserved: true })
    expect(policy.data.evaluation).toMatchObject({ trigger: 'policy_change', createdCount: 1, actionableCount: 1 })

    const rows = await alertRows(t)
    expect(rows.map((row) => row.item_id)).toEqual([reserved])
    expect(rows.some((row) => row.item_id === maintenance || row.item_id === other)).toBe(false)

    // Desabilitar de novo oculta o aviso da fila (suspensão derivada) sem apagar nada.
    const disabled = await t.service.upsertCategoryPolicy({
      companyId: t.companyId,
      category: 'GPU',
      thresholds: { attentionMinDays: 16, stalledMinDays: 31, criticalMinDays: 46 },
      alertOnReserved: false,
      alertOnInMaintenance: true,
      expectedVersion: 1,
    })
    if (!disabled.ok) throw new Error(disabled.message)
    expect(disabled.data.policy.version).toBe(2)
    expect(disabled.data.evaluation).toMatchObject({ createdCount: 1, actionableCount: 1, suspendedCount: 1 })
    const suspended = await listAll(t, 'suspended')
    expect(suspended.map((a) => [a.itemId, a.suspensionReason])).toEqual([[reserved, 'reserved']])
    expect(await alertRows(t)).toHaveLength(2)

    const policies = await t.service.listCategoryPolicies(t.companyId)
    if (!policies.ok) throw new Error('políticas esperadas')
    expect(policies.data).toHaveLength(1)
    expect(policies.data[0]).toMatchObject({ category: 'GPU', version: 2, alertOnInMaintenance: true })
  })

  it('política por categoria: a fila aponta para a faixa atual e preserva histórico, deduplicação e controle de versão', async () => {
    const t = await newTenant('politica')
    const monitor = await addItem(t, { ageDays: 35, category: 'Monitores' })
    const gpu = await addItem(t, { ageDays: 35, category: 'GPU' })
    await evaluate(t)
    expect((await alertRows(t)).map((row) => row.band)).toEqual(['stalled', 'stalled'])

    const base = {
      companyId: t.companyId,
      category: 'Monitores',
      alertOnReserved: false,
      alertOnInMaintenance: false,
    }

    // Limites maiores: a peça vira saudável, o aviso aberto sai da fila e vai ao histórico.
    const relaxed = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 40, stalledMinDays: 60, criticalMinDays: 80 },
    })
    if (!relaxed.ok) throw new Error(relaxed.message)
    expect(relaxed.data.evaluation.resolvedCount).toBe(1)
    expect((await alertRows(t, monitor)).map((r) => [r.band, r.status, r.resolution_reason])).toEqual([
      ['stalled', 'resolved', 'reclassified_healthy'],
    ])
    // Outras categorias seguem a política padrão.
    expect((await alertRows(t, gpu)).map((r) => r.status)).toEqual(['unread'])

    // Limites menores: a faixa atual vira crítica; nasce o aviso crítico.
    const tight = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 30 },
      expectedVersion: 1,
    })
    if (!tight.ok) throw new Error(tight.message)
    expect((await alertRows(t, monitor)).map((r) => [r.band, r.status])).toEqual([
      ['stalled', 'resolved'],
      ['critical', 'unread'],
    ])
    expect((await alertRows(t, monitor))[1]!.skipped_lower_bands).toEqual(['attention'])

    // Critério afrouxado de novo: a faixa atual passa a ser atenção; o crítico aberto sai da fila.
    const loose = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 10, stalledMinDays: 50, criticalMinDays: 90 },
      expectedVersion: 2,
    })
    if (!loose.ok) throw new Error(loose.message)
    expect((await alertRows(t, monitor)).map((r) => [r.band, r.status, r.resolution_reason])).toEqual([
      ['attention', 'unread', null],
      ['stalled', 'resolved', 'reclassified_healthy'],
      ['critical', 'resolved', 'superseded_by_policy_change'],
    ])
    expect((await listAll(t, 'actionable')).filter((a) => a.itemId === monitor).map((a) => a.band)).toEqual([
      'attention',
    ])

    // Controle de versão otimista.
    const stale = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 11, stalledMinDays: 51, criticalMinDays: 91 },
      expectedVersion: 1,
    })
    expect(stale).toMatchObject({ ok: false, code: 'version_conflict', currentVersion: 3 })
    const unversioned = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 11, stalledMinDays: 51, criticalMinDays: 91 },
    })
    expect(unversioned).toMatchObject({ ok: false, code: 'version_conflict' })
    const invalid = await t.service.upsertCategoryPolicy({
      ...base,
      thresholds: { attentionMinDays: 30, stalledMinDays: 20, criticalMinDays: 10 },
      expectedVersion: 3,
    })
    expect(invalid).toMatchObject({ ok: false, code: 'validation' })

    // Remover a política volta ao padrão: a faixa atual é "parado", cujo aviso já foi resolvido neste
    // ciclo; a deduplicação impede a recriação e a atenção aberta é substituída pela faixa atual.
    const removed = await t.service.deleteCategoryPolicy({
      companyId: t.companyId,
      category: 'MONITORES',
      expectedVersion: 3,
    })
    if (!removed.ok) throw new Error(removed.message)
    expect(removed.data.deletedCategory).toBe('Monitores')
    expect(removed.data.evaluation.createdCount).toBe(0)
    const finalRows = await alertRows(t, monitor)
    expect(finalRows).toHaveLength(3)
    expect(finalRows.map((r) => [r.band, r.status])).toEqual([
      ['attention', 'resolved'],
      ['stalled', 'resolved'],
      ['critical', 'resolved'],
    ])
    expect(finalRows[0]!.resolution_reason).toBe('superseded_by_higher_band')
    expect((await listAll(t, 'actionable')).some((a) => a.itemId === monitor)).toBe(false)

    const missing = await t.service.deleteCategoryPolicy({
      companyId: t.companyId,
      category: 'Monitores',
      expectedVersion: 3,
    })
    expect(missing).toMatchObject({ ok: false, code: 'not_found' })
  })

  // ---------------------------------------------------------------------------------------------
  it('atomicidade: avaliações concorrentes não duplicam avisos por empresa/unidade/ciclo/faixa', async () => {
    const t = await newTenant('concorrencia')
    for (const age of [17, 32, 47, 60, 33, 20]) {
      await addItem(t, { ageDays: age })
    }
    const runs = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        t.service.evaluateOnAppOpen({ companyId: t.companyId, trigger: index % 2 === 0 ? 'app_open' : 'manual_refresh' }),
      ),
    )
    for (const run of runs) {
      if (!run.ok) throw new Error(run.message)
    }
    const created = runs.reduce((sum, run) => sum + (run.ok ? run.data.createdCount : 0), 0)
    expect(created).toBe(6)
    const distinct = await pgAdmin.query<{ n: string; d: string }>(
      `
        select count(*)::text as n,
               count(distinct (company_id, item_id, cycle_number, band))::text as d
        from public.stock_alerts where company_id = $1
      `,
      [t.companyId],
    )
    expect(distinct.rows[0]).toEqual({ n: '6', d: '6' })
    const counts = new Set(runs.map((run) => (run.ok ? run.data.evaluationCount : 0)))
    expect(counts.size).toBe(8)

    // O índice único protege inclusive inserções diretas concorrentes.
    const first = (await alertRows(t))[0]!
    await expect(
      pgAdmin.query(
        `
          insert into public.stock_alerts (
            company_id, item_id, cycle_number, band, deduplication_key, item_sku, item_title, item_category,
            triggered_business_date, triggered_age_days, policy_snapshot
          )
          select company_id, item_id, cycle_number, band, deduplication_key, item_sku, item_title, item_category,
                 triggered_business_date, triggered_age_days, policy_snapshot
          from public.stock_alerts where id = $1
        `,
        [first.id],
      ),
    ).rejects.toThrow(/duplicate key|stock_alerts_dedup_unique/i)
  })

  it('ausência em um recorte de avaliação não comprova saída: a avaliação lê o estoque canônico inteiro', async () => {
    const t = await newTenant('recorte')
    const gpu = await addItem(t, { ageDays: 33, category: 'GPU' })
    const ssd = await addItem(t, { ageDays: 33, category: 'SSD' })
    await evaluate(t)

    const gpuOnly = await t.service.listAlerts(t.companyId, {
      status: 'actionable',
      band: 'all',
      category: 'gpu',
      page: 1,
    })
    if (!gpuOnly.ok) throw new Error('lista esperada')
    expect(gpuOnly.data.items.map((a) => a.itemId)).toEqual([gpu])
    expect(gpuOnly.data.total).toBe(1)
    expect(gpuOnly.data.counts.actionableCount).toBe(2)

    const next = await evaluate(t)
    expect(next).toMatchObject({ resolvedCount: 0, createdCount: 0, actionableCount: 2 })
    expect((await alertRows(t, ssd))[0]!.status).toBe('unread')

    // Sem candidatos no payload: o RPC só aceita a empresa e o gatilho.
    const forged = await t.client.rpc('evaluate_stock_aging_alerts', {
      p_company_id: t.companyId,
      p_trigger: 'app_open',
      p_items: [],
    })
    expect(forged.error).not.toBeNull()
  })

  it('paridade: o domínio puro e o banco classificam, criam avisos e totalizam capital do mesmo estado', async () => {
    const t = await newTenant('paridade')
    const specs: Array<{
      readonly category: string
      readonly status: ItemOperationalStatus
      readonly age: number | null
      readonly cost: number | null
      readonly price: number | null
    }> = [
      { category: 'GPU', status: 'available', age: 15, cost: 100, price: 150 },
      { category: 'GPU', status: 'available', age: 16, cost: 0, price: 0 },
      { category: 'GPU', status: 'pending_inspection', age: 31, cost: null, price: 300 },
      { category: 'SSD', status: 'reserved', age: 46, cost: 400, price: null },
      { category: 'SSD', status: 'in_maintenance', age: 70, cost: 500, price: 600 },
      { category: 'RAM', status: 'returned_for_inspection', age: 45, cost: 700, price: 800 },
      { category: 'RAM', status: 'available', age: null, cost: 900, price: 1000 },
      { category: 'RAM', status: 'available', age: 100, cost: 1100, price: 1200 },
    ]
    for (const spec of specs) {
      await addItem(t, { category: spec.category, status: spec.status, ageDays: spec.age, cost: spec.cost, price: spec.price })
    }
    const evaluation = await evaluate(t)

    const items = await pgAdmin.query<{
      id: string
      sku: string
      title: string
      category: string
      operational_status: ItemOperationalStatus
      entry_date: string | null
      allocated_cost_cents: string | null
      listed_price_cents: string | null
    }>(
      `
        select id, sku, title, category, operational_status, entry_date::text, allocated_cost_cents::text, listed_price_cents::text
        from public.inventory_items where company_id = $1
      `,
      [t.companyId],
    )
    const candidates: StockAgingAlertCandidate[] = items.rows.map((row) => ({
      companyId: t.companyId,
      itemId: row.id,
      sku: row.sku,
      title: row.title,
      category: row.category,
      condition: 'used',
      operationalStatus: row.operational_status,
      cycleNumber: 1,
      cycleEntryDate: row.entry_date,
      cycleExitDate: null,
      currencyCode: 'BRL',
      costState: row.allocated_cost_cents === null ? 'unknown' : 'declared',
      totalCostCents: row.allocated_cost_cents === null ? null : parseMoneyCents(Number(row.allocated_cost_cents)),
      listedPriceCents: row.listed_price_cents === null ? null : parseMoneyCents(Number(row.listed_price_cents)),
    }))
    const pure = evaluateStockAgingAlerts({
      companyId: t.companyId,
      now: new Date(),
      businessDateOverride: evaluation.businessDate,
      candidates,
      existingAlerts: [],
    })

    const dbKeys = (await alertRows(t)).map((row) => `${row.item_id}:${row.band}`).sort()
    const pureKeys = pure.createdAlerts.map((alert) => `${alert.itemId}:${alert.band}`).sort()
    expect(dbKeys).toEqual(pureKeys)
    expect(evaluation.createdCount).toBe(pure.createdAlerts.length)
    expect(evaluation.actionableCount).toBe(pure.actionableAlerts.length)

    const dbReport = await t.service.getAgingReport(t.companyId)
    if (!dbReport.ok) throw new Error('relatório esperado')
    const pickBucket = (b: typeof pure.report.allPhysical) => ({
      itemCount: b.itemCount,
      cost: [b.costCapital.coverageStatus, b.costCapital.knownItemCount, b.costCapital.knownSubtotalCents],
      price: [
        b.estimatedSaleValue.coverageStatus,
        b.estimatedSaleValue.knownItemCount,
        b.estimatedSaleValue.knownSubtotalCents,
      ],
    })
    for (const key of ['allPhysical', 'attentionOrOlder', 'stalledOrCritical', 'criticalOnly', 'suspendedByStatus'] as const) {
      expect(pickBucket(dbReport.data[key]), key).toEqual(pickBucket(pure.report[key]))
    }
    expect(dbReport.data.byBand.map((row) => row.itemCount)).toEqual(pure.report.byBand.map((row) => row.itemCount))
    expect(dbReport.data.unavailableAge.itemCount).toBe(pure.report.unavailableAge.itemCount)
    expect(dbReport.data.byCategory.map((row) => [row.category, row.itemCount, row.countsByBand])).toEqual(
      pure.report.byCategory.map((row) => [row.category, row.itemCount, row.countsByBand]),
    )
    expect(dbReport.data.suspendedByStatus.itemCount).toBe(2)
    expect(dbReport.data.allPhysical.countsByStatus.reserved).toBe(1)
    expect(dbReport.data.allPhysical.countsByStatus.in_maintenance).toBe(1)
  })

  // ---------------------------------------------------------------------------------------------
  it('isolamento: sessão anônima, sem vínculo, vínculo revogado e outra empresa não leem nem alteram avisos', async () => {
    const a = await newTenant('iso-a')
    const b = await newTenant('iso-b')
    const itemA = await addItem(a, { ageDays: 40 })
    await addItem(b, { ageDays: 40 })
    await evaluate(a)
    await evaluate(b)
    const [alertA] = await listAll(a)

    // Empresa B não enxerga a empresa A por nenhum leitor, nem diretamente nas tabelas.
    const cross = await b.service.listAlerts(a.companyId, { status: 'all', band: 'all', page: 1 })
    expect(cross).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await b.service.getAgingReport(a.companyId)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await b.service.evaluateOnAppOpen({ companyId: a.companyId, trigger: 'app_open' })).toMatchObject({
      ok: false,
      code: 'forbidden',
    })
    expect(await b.service.listCategoryPolicies(a.companyId)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(
      await b.service.upsertCategoryPolicy({
        companyId: a.companyId,
        category: 'GPU',
        thresholds: { attentionMinDays: 5, stalledMinDays: 10, criticalMinDays: 15 },
        alertOnReserved: false,
        alertOnInMaintenance: false,
      }),
    ).toMatchObject({ ok: false, code: 'forbidden' })
    // Alerta de A usado com o company_id de B: não existe nessa empresa.
    for (const attempt of [
      await b.service.markAlertRead({ companyId: b.companyId, alertId: alertA!.id }),
      await b.service.snoozeAlert({
        companyId: b.companyId,
        alertId: alertA!.id,
        snoozedUntilBusinessDate: await businessDate(TZ_SP, 3),
      }),
      await b.service.resolveAlert({ companyId: b.companyId, alertId: alertA!.id }),
    ]) {
      expect(attempt).toMatchObject({ ok: false, code: 'not_found' })
    }
    // Alerta de A ainda intacto.
    expect((await alertRows(a, itemA))[0]!.status).toBe('unread')

    for (const table of ['stock_alerts', 'stock_alert_events', 'stock_aging_category_policies', 'stock_alert_evaluations']) {
      const leaked = await b.client.from(table).select('company_id').eq('company_id', a.companyId)
      expect(leaked.error).toBeNull()
      expect(leaked.data).toEqual([])
      const own = await a.client.from(table).select('company_id').eq('company_id', a.companyId).limit(1)
      expect(own.error).toBeNull()
    }

    // Escritas diretas pelo papel authenticated são negadas (somente RPCs controladas escrevem).
    const insert = await a.client.from('stock_alerts').insert({ company_id: a.companyId })
    expect(insert.error).not.toBeNull()
    const update = await a.client.from('stock_alerts').update({ status: 'resolved' }).eq('id', alertA!.id)
    expect(update.error).not.toBeNull()
    const del = await a.client.from('stock_alerts').delete().eq('id', alertA!.id)
    expect(del.error).not.toBeNull()

    // Anônimo sem sessão.
    const anon = await anonClient.rpc('list_stock_aging_alerts', { p_company_id: a.companyId })
    expect(anon.error).not.toBeNull()
    const anonEval = await anonClient.rpc('evaluate_stock_aging_alerts', { p_company_id: a.companyId, p_trigger: 'app_open' })
    expect(anonEval.error).not.toBeNull()

    // Usuário autenticado sem vínculo e vínculo revogado.
    const strangerEmail = `alt01-sem-vinculo-${runSuffix}@exemplo.invalid`
    const revokedEmail = `alt01-revogado-${runSuffix}@exemplo.invalid`
    const stranger = await adminClient.auth.admin.createUser({ email: strangerEmail, password, email_confirm: true })
    const revoked = await adminClient.auth.admin.createUser({ email: revokedEmail, password, email_confirm: true })
    expect(stranger.error).toBeNull()
    expect(revoked.error).toBeNull()
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'revoked')`,
      [a.companyId, revoked.data.user!.id],
    )
    for (const email of [strangerEmail, revokedEmail]) {
      const client = createPublicClient(supabaseUrl, publishableKey)
      expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull()
      const service = createSupabaseStockAlertsService(client)
      expect(await service.listAlerts(a.companyId, { status: 'all', band: 'all', page: 1 })).toMatchObject({
        ok: false,
        code: 'forbidden',
      })
      expect(await service.evaluateOnAppOpen({ companyId: a.companyId, trigger: 'app_open' })).toMatchObject({
        ok: false,
        code: 'forbidden',
      })
    }

    // Parâmetros inválidos nos leitores.
    for (const bad of [
      { status: 'inexistente', band: 'all' },
      { status: 'all', band: 'healthy' },
    ]) {
      const res = await a.client.rpc('list_stock_aging_alerts', { p_company_id: a.companyId, p_status: bad.status, p_band: bad.band })
      expect(res.error?.code).toBe('22023')
    }
    const badTrigger = await a.client.rpc('evaluate_stock_aging_alerts', { p_company_id: a.companyId, p_trigger: 'policy_change' })
    expect(badTrigger.error?.code).toBe('22023')
  })
})
