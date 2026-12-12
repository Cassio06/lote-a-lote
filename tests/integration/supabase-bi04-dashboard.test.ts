import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import {
  buildBi04ExportDocument,
  createSupabaseBi04DashboardService,
  serializeBi04ExportToCsv,
  serializeBi04ExportToJson,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type CompetenceMonthKey,
} from '../../src/analytics'
import { parseLegacyBusinessDate, parseMoneyCents, type MoneyCents } from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import type { ReviewOpeningInput } from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningService } from '../../src/migration/supabaseMigrationOpeningReviewService'
import { createSupabaseReservationsService } from '../../src/reservations/supabaseReservationsService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'
import { createBatch, seedLegacySales } from './mig03-opening-fixtures'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  return value
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

function shiftIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

function monthDay(iso: string, deltaMonths: number, day: number): string {
  const [y, m] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1 + deltaMonths, day)).toISOString().slice(0, 10)
}

const monthOf = (iso: string) => iso.slice(0, 7) as CompetenceMonthKey

const cents = (value: number): MoneyCents => parseMoneyCents(value)

interface Outcome<T> {
  readonly ok: boolean
  readonly data?: T
  readonly message?: string
}

function must<T>(result: Outcome<T>, label: string): T {
  if (!result.ok) throw new Error(`${label}: ${result.message ?? 'falha sem mensagem'}`)
  return result.data as T
}

describe('BI-04 · leitor do Painel no Supabase real (fontes, períodos, parciais, sem gravação e isolamento)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const run = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaBi04!${run}`

  let adminClient: SupabaseClient
  let pg: PgClient
  let clientA: SupabaseClient
  let clientB: SupabaseClient
  let companyA = ''
  let companyB = ''
  let ownerA = ''
  let batch = ''
  let lotA = ''
  /** Empresa com corte no próprio dia e caixa confirmado em zero. */
  let clientC: SupabaseClient
  let companyC = ''
  const userIds: string[] = []

  let today = ''
  /** Mês anterior ao corte, mês atravessado pelo corte, mês posterior e mês corrente. */
  let before: CompetenceMonthKey
  let straddling: CompetenceMonthKey
  let after: CompetenceMonthKey
  let current: CompetenceMonthKey

  let step = 0
  const key = (label: string) => `bi04-${label}-${(step += 1)}-${run}`

  const query = (overrides: Partial<Bi04DashboardQuery> = {}): Bi04DashboardQuery => ({
    source: 'operational',
    startMonth: before,
    endMonth: current,
    cashWindow: { startDate: `${current}-01`, endDate: today },
    ...overrides,
  })

  async function payExpense(client: SupabaseClient, companyId: string, date: string, amount: number) {
    const finance = createSupabaseFinanceService(client)
    const obligation = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('exp'),
        obligationOrigin: 'general_expense',
        description: 'Despesa sintética',
        competenceDate: date,
        originalAmountCents: cents(amount),
      }),
      'despesa',
    )
    must(
      await finance.recordSettlement({
        companyId,
        idempotencyKey: key('exp-set'),
        obligationId: obligation.obligationId,
        amountCents: cents(amount),
        settlementDate: date,
        paymentMethod: 'pix',
      }),
      'baixa da despesa',
    )
  }

  async function confirmOpening(client: SupabaseClient, input: ReviewOpeningInput) {
    const service = createSupabaseMigrationOpeningService(client)
    const review = must(await service.reviewOpening(input), 'conferência da abertura')
    must(
      await service.confirmOpening({
        ...input,
        idempotencyKey: key('opening'),
        expectedReviewVersion: review.reviewVersion,
        userConfirmedEffect: true,
      }),
      'abertura',
    )
  }

  async function dashboard(
    overrides: Partial<Bi04DashboardQuery> = {},
    client = clientA,
    companyId = companyA,
  ): Promise<Bi04DashboardReport> {
    return must(await createSupabaseBi04DashboardService(client).queryDashboard(companyId, query(overrides)), 'Painel')
  }

  /** Resumo do conteúdo de toda tabela da empresa, para provar que a leitura não grava. */
  async function fingerprint(companyId: string): Promise<Record<string, string>> {
    const tables = await pg.query<{ name: string }>(
      `select c.table_name as name from information_schema.columns c
         join information_schema.tables t using (table_schema, table_name)
        where c.table_schema = 'public' and c.column_name = 'company_id' and t.table_type = 'BASE TABLE'
        order by 1`,
    )
    const out: Record<string, string> = {}
    for (const { name } of tables.rows) {
      const result = await pg.query<{ digest: string }>(
        `select count(*) || ':' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as digest
           from public.${name} t where t.company_id = $1`,
        [companyId],
      )
      out[name] = result.rows[0]!.digest
    }
    return out
  }

  /**
   * Legado sintético direto no banco efêmero, como nas provas da MIG-03: sem o comando de
   * importação da MIG-02, os gatilhos de integridade são desligados só nesta transação.
   */
  async function seedLegacy(label: string, date: string, revenue: number, cost: number) {
    await pg.query('begin')
    await pg.query("set local session_replication_role = 'replica'")
    batch ||= await createBatch(pg, companyA, ownerA)
    await seedLegacySales(pg, { company: companyA, owner: ownerA, batch }, [{ label, date, revenue, cost }])
    await pg.query('commit')
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pg = new PgClient({ connectionString: databaseUrl })
    await pg.connect()
    today = (
      await pg.query<{ today: string }>(
        `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
      )
    ).rows[0]!.today
    before = monthOf(monthDay(today, -3, 1))
    straddling = monthOf(monthDay(today, -2, 1))
    after = monthOf(monthDay(today, -1, 1))
    current = monthOf(today)

    const signIn = async (suffix: string) => {
      const email = `bi04-owner-${suffix}-${run}@exemplo.invalid`
      const provisioned = await provisionOwner({
        supabaseUrl,
        serviceRoleKey,
        email,
        password,
        companyName: `BI-04 ${suffix} ${run}`,
        timezone: 'America/Sao_Paulo',
      })
      userIds.push(provisioned.userId)
      const client = createPublicClient(supabaseUrl, publishableKey)
      const session = await client.auth.signInWithPassword({ email, password })
      if (session.error) throw new Error(`Falha ao autenticar: ${session.error.message}`)
      return { client, companyId: provisioned.company.id, userId: provisioned.userId }
    }
    ;({ client: clientA, companyId: companyA, userId: ownerA } = await signIn('a'))
    ;({ client: clientB, companyId: companyB } = await signIn('b'))

    // Operação pós-corte: um lote com venda, reserva e unidade livre; outro sem custo conhecido.
    const acquisitions = createSupabaseAcquisitionsService(clientA)
    const inventory = createSupabaseInventoryService(clientA)
    const bought = `${after}-03`
    const acquire = async (title: string, contracted: number | null, costs: readonly (number | null)[]) => {
      const created = must(
        await acquisitions.createAcquisition({
          companyId: companyA,
          idempotencyKey: key('acq'),
          acquisitionType: 'lot',
          title,
          competenceDate: bought,
          contractedAmountCents: contracted === null ? null : cents(contracted),
          allocationMode: contracted === null ? 'unknown_cost' : 'manual',
          items: costs.map((cost, index) => ({
            category: 'GPU',
            title: `${title} #${index + 1}`,
            condition: 'used' as const,
            allocated_cost_cents: cost === null ? null : cents(cost),
            listed_price_cents: cents(90_000),
          })),
        }),
        `aquisição ${title}`,
      )
      for (const item of created.items) {
        must(
          await inventory.recordTechnicalEvent!({
            companyId: companyA,
            idempotencyKey: key('insp'),
            itemId: item.id,
            expectedVersion: 1,
            recordKind: 'inspection',
            businessDate: bought,
            summary: 'Triagem sintética',
            targetStatus: 'available',
            details: { inspection_result: 'approved' },
          }),
          'triagem',
        )
      }
      return { id: created.acquisitionId, itemIds: created.items.map((item) => item.id) }
    }

    const lot = await acquire('Lote BI-04', 120_000, [60_000, 40_000, 20_000])
    await acquire('Sem custo BI-04', null, [null])

    const finance = createSupabaseFinanceService(clientA)
    const obligation = must(
      await finance.createObligation({
        companyId: companyA,
        idempotencyKey: key('obl'),
        obligationOrigin: 'acquisition_supplier',
        description: 'Principal sintético',
        competenceDate: bought,
        originalAmountCents: cents(120_000),
        originAcquisitionId: lot.id,
      }),
      'obrigação',
    )
    must(
      await finance.recordSettlement({
        companyId: companyA,
        idempotencyKey: key('set'),
        obligationId: obligation.obligationId,
        amountCents: cents(120_000),
        settlementDate: bought,
        paymentMethod: 'pix',
      }),
      'baixa',
    )
    must(
      await createSupabaseSalesService(clientA).confirmSale({
        originKind: 'direct',
        companyId: companyA,
        idempotencyKey: key('sale'),
        deliveryDate: `${after}-10`,
        salesChannel: 'direct_local',
        items: [{ itemId: lot.itemIds[0]!, expectedVersion: 2, grossAmountCents: cents(150_000) }],
        initialReceipt: { grossAmountCents: cents(150_000), effectiveDate: `${after}-10`, paymentMethod: 'pix' },
      }),
      'venda',
    )
    must(
      await createSupabaseReservationsService(clientA).createReservation({
        companyId: companyA,
        idempotencyKey: key('res'),
        items: [{ itemId: lot.itemIds[1]!, expectedVersion: 2 }],
        agreedAmountCents: cents(90_000),
        expiresOn: shiftIso(today, 5),
        initialPayment: { amountCents: cents(10_000), effectiveDate: today, paymentMethod: 'pix' },
      }),
      'reserva',
    )

    lotA = lot.id
    // Despesas pagas no próprio dia do corte (já dentro do saldo conferido) e no dia seguinte.
    await payExpense(clientA, companyA, `${straddling}-15`, 11_000)
    await payExpense(clientA, companyA, `${straddling}-16`, 3_000)

    // Legado anterior ao corte e abertura confirmada no meio do mês seguinte.
    await seedLegacy('Venda legada sintética', `${before}-08`, 80_000, 50_000)
    const balance = { conferredByUser: true, conferenceNote: null, breakdown: null }
    const opening: ReviewOpeningInput = {
      companyId: companyA,
      cutoff: {
        referenceDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: `${straddling}-15` })
          .businessDate!,
        sourceKind: 'manual_conference',
        sourceDescription: 'Conferência sintética BI-04',
      },
      auditFiles: [],
      stockUnits: [],
      unselectedCandidateUnitsCount: 0,
      balances: [
        { nature: 'cash', amount: { kind: 'declared', cents: cents(250_000) }, ...balance },
        { nature: 'receivable', amount: { kind: 'confirmed_zero', confirmedByUser: true }, ...balance },
        { nature: 'payable', amount: { kind: 'confirmed_zero', confirmedByUser: true }, ...balance },
      ],
      overlapDecisions: [],
      straddlingMonthDecisions: [],
    }
    await confirmOpening(clientA, opening)

    // Empresa C: corte hoje, caixa zero, com um pagamento do dia antes e outro depois de confirmar.
    ;({ client: clientC, companyId: companyC } = await signIn('c'))
    await payExpense(clientC, companyC, today, 7_000)
    await confirmOpening(clientC, {
      ...opening,
      companyId: companyC,
      cutoff: {
        ...opening.cutoff,
        referenceDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: today }).businessDate!,
      },
      balances: (['cash', 'receivable', 'payable'] as const).map((nature) => ({
        nature,
        amount: { kind: 'confirmed_zero' as const, confirmedByUser: true },
        ...balance,
      })),
    })
    await payExpense(clientC, companyC, today, 2_000)
  }, 180_000)

  afterAll(async () => {
    await pg.end()
    for (const userId of userIds) await adminClient.auth.admin.deleteUser(userId)
  })

  it('operacional: competência e caixa em janelas independentes, com compromissos, estoque e parciais', async () => {
    const data = await dashboard()

    const sold = data.result.series.find((month) => month.competenceKey === after)!
    // Mês sem fechamento conferido: o valor conhecido sai como parcial, nunca como definitivo.
    expect(sold.netRevenue).toMatchObject({ status: 'partial', knownValue: 150_000n })
    expect(sold.realizedProfit).toMatchObject({ status: 'partial', knownValue: 90_000n })
    // A venda é do mês anterior; a janela de caixa é o mês corrente e só vê o sinal de hoje.
    expect(data.finance.cashWindowFlow).toMatchObject({
      status: 'available',
      inflowsCents: 10_000n,
      outflowsCents: 0n,
      entryCount: 1,
    })
    expect(data.finance.commitments.refundableReservationDeposits).toMatchObject({
      status: 'available',
      value: 10_000n,
    })
    expect(data.finance.commitments.payablesRemaining).toMatchObject({ status: 'available', value: 0n })

    expect(data.stockAndAlerts).toMatchObject({
      status: 'partial',
      physicalUnitCount: 3,
      availableUnitCount: 2,
      costMissingCount: 1,
    })
    expect(data.stockAndAlerts.costCapital?.coverageStatus).not.toBe('complete')
    expect(data.stockAndAlerts.alerts).not.toBeNull()
    expect(data.rankings.bi02.status).not.toBe('unavailable')
    expect(data.rankings.bi03.status).not.toBe('unavailable')
    expect(data.rankings.bi03.inProgressCount).toBe(2)
  }, 60_000)

  it('o recorte de competência e o de caixa mudam um sem o outro', async () => {
    const onlyBefore = await dashboard({ endMonth: before })
    expect(onlyBefore.result.series.map((month) => month.competenceKey)).toEqual([before])
    expect(onlyBefore.finance.cashWindowFlow.inflowsCents).toBe(10_000n)

    const earlierCash = await dashboard({ cashWindow: { startDate: `${after}-01`, endDate: `${after}-28` } })
    expect(earlierCash.finance.cashWindowFlow).toMatchObject({ inflowsCents: 150_000n, outflowsCents: 120_000n })
    expect(earlierCash.result.series.find((month) => month.competenceKey === after)?.netRevenue).toMatchObject({
      knownValue: 150_000n,
    })
  }, 60_000)

  it('data passada mantém o caixa da janela e bloqueia o que só existe na posição atual', async () => {
    const data = await dashboard({ positionDate: shiftIso(today, -1) })

    expect(data.finance.cashWindowFlow.status).toBe('available')
    expect(data.finance.commitments.payablesRemaining).toMatchObject({
      status: 'unavailable',
      reason: 'position_history_not_supported',
    })
    expect(data.finance.commitments.refundableReservationDeposits.status).toBe('unavailable')
    expect(data.stockAndAlerts).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'position_history_not_supported',
      physicalUnitCount: null,
      costCapital: null,
      alerts: null,
    })
  }, 60_000)

  it('legado separado: sem caixa nem compromissos, e filtro não suportado não vira zero', async () => {
    const data = await dashboard({ source: 'legacy', endMonth: before })
    expect(data.result.series.map((month) => month.source)).toEqual(['legacy'])
    expect(data.result.series[0]?.netRevenue).toMatchObject({ status: 'partial', knownValue: 80_000n })
    expect(data.finance.status).toBe('unavailable')
    expect(data.finance.unavailableReason).toBe('legacy_history_does_not_create_cash_entries')
    expect(data.rankings.bi03.unavailableReason).toBe('not_applicable_for_source')

    const filtered = await dashboard({ source: 'legacy', filters: { category: 'GPU' } })
    expect(filtered.result).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'unsupported_filter_for_source',
      series: [],
    })
  }, 60_000)

  it('conciliado: pré-corte bloqueado, mês atravessado excluído e pós-corte só com ausência comprovada', async () => {
    const month = (data: Bi04DashboardReport, competence: CompetenceMonthKey) =>
      data.reconciled.months.find((candidate) => candidate.competenceKey === competence)!

    const clean = await dashboard({ source: 'reconciled' })
    expect(clean.reconciled.hasConfirmedOpening).toBe(true)
    expect(clean.reconciled.snapshotFreshness).toBe('stale_or_unverified')
    expect(month(clean, before).includedInTotals).toBe(false)
    expect(month(clean, straddling)).toMatchObject({ includedInTotals: false, isStraddlingCompetence: true })
    expect(month(clean, after)).toMatchObject({ includedInTotals: true })
    expect(month(clean, after).realizedProfit).toMatchObject({ status: 'partial', knownValue: 90_000n })

    await seedLegacy('Legado lançado depois do corte', `${after}-12`, 70_000, 40_000)
    const contaminated = await dashboard({ source: 'reconciled' })
    expect(month(contaminated, after).includedInTotals).toBe(false)
    expect(month(contaminated, after).blockingReasons).toContain('mig03_legacy_records_after_cutoff')

    const narrowed = await dashboard({ source: 'reconciled', filters: { category: 'GPU' } })
    expect(narrowed.reconciled.months.filter((candidate) => candidate.includedInTotals)).toEqual([])
  }, 90_000)

  it('caixa na posição: saldo do corte mais o que veio do dia seguinte em diante, sem filtro do painel', async () => {
    // 250_000 − 3_000 (dia seguinte) − 120_000 + 150_000 + 10_000; os 11_000 do dia do corte não entram.
    const expected = { status: 'available', value: 287_000n, isConfirmedZero: false }

    const data = await dashboard()
    expect(data.finance.cashPosition.reconciledCashBalance).toEqual(expected)
    // A janela do painel segue só com o mês corrente.
    expect(data.finance.cashWindowFlow).toMatchObject({ entryCount: 1, netCashFlowCents: 10_000n })

    const filtered = await dashboard({
      filters: { acquisitionId: lotA },
      cashWindow: { startDate: `${after}-01`, endDate: `${after}-28` },
    })
    expect(filtered.finance.cashWindowFlow.netCashFlowCents).toBe(-120_000n)
    expect(filtered.finance.cashPosition.reconciledCashBalance).toEqual(expected)

    const past = await dashboard({ positionDate: shiftIso(today, -1) })
    expect(past.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'position_history_not_supported',
    })
  }, 60_000)

  it('FIN-01 totaliza o período inteiro, sem depender da página nem da situação das obrigações', async () => {
    const read = async (args: Record<string, unknown>) => {
      const { data, error } = await clientA.rpc('query_company_financial_overview', {
        p_company_id: companyA,
        p_date_from: `${straddling}-16`,
        p_date_to: today,
        ...args,
      })
      if (error) throw new Error(error.message)
      return data as {
        cash_filtered: { entry_count: number; net_registered_movements_cents: string | number }
        cash_entries: unknown[]
      }
    }
    const onePage = await read({ p_cash_limit: 1, p_obligation_status: 'open' })
    const beyond = await read({ p_cash_limit: 1, p_cash_offset: 1_000 })

    for (const result of [onePage, beyond]) {
      expect(result.cash_filtered.entry_count).toBe(4)
      expect(String(result.cash_filtered.net_registered_movements_cents)).toBe('37000')
    }
    expect(onePage.cash_entries).toHaveLength(1)
    expect(beyond.cash_entries).toHaveLength(0)
  }, 60_000)

  it('no dia do corte vale o saldo gravado; sem abertura ou com outro fuso fica a lacuna', async () => {
    const cutoffDay = await dashboard({}, clientC, companyC)
    expect(cutoffDay.finance.cashWindowFlow.outflowsCents).toBe(9_000n)
    expect(cutoffDay.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: true,
    })

    const withoutOpening = await dashboard({}, clientB, companyB)
    expect(withoutOpening.finance.cashPosition.reconciledCashBalance).toMatchObject({
      status: 'partial',
      reason: 'opening_cash_balance_unconfirmed',
    })

    await pg.query(`update public.companies set timezone = 'America/Manaus' where id = $1`, [companyC])
    const otherZone = await dashboard({}, clientC, companyC)
    expect(otherZone.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 0n,
      reason: 'cash_cutoff_reconciliation_unproven',
    })
  }, 90_000)

  it('não grava nada em nenhuma fonte, filtro ou data', async () => {
    const snapshot = await fingerprint(companyA)
    expect(Object.keys(snapshot).length).toBeGreaterThan(20)

    for (const overrides of [
      {},
      { source: 'legacy' as const },
      { source: 'reconciled' as const },
      { positionDate: shiftIso(today, -1) },
      { filters: { category: 'GPU' } },
    ]) {
      await dashboard(overrides)
    }
    expect(await fingerprint(companyA)).toEqual(snapshot)
  }, 90_000)

  it('exporta o mesmo recorte lido, sem transformar indisponível em zero', async () => {
    const data = await dashboard({ positionDate: shiftIso(today, -1) })
    const document = buildBi04ExportDocument(data)
    const csv = serializeBi04ExportToCsv(document)
    const json = serializeBi04ExportToJson(document)

    expect(csv.content).toContain(after)
    expect(json).toContain(data.temporalAxes.positionDate)
    const stock = document.rows.filter((row) => row.section === 'stock_and_alerts')
    expect(stock.length).toBeGreaterThan(0)
    expect(stock.every((row) => row.valueState === 'unavailable' && row.rawValue === null)).toBe(true)
  }, 60_000)

  it('isola empresas: B não lê A, vê só os próprios dados e a sessão anônima é recusada', async () => {
    const service = createSupabaseBi04DashboardService(clientB)
    expect(await service.queryDashboard(companyA, query())).toMatchObject({ ok: false, code: 'forbidden' })

    const own = await dashboard({}, clientB, companyB)
    expect(own.companyId).toBe(companyB)
    expect(own.finance.cashWindowFlow.entryCount).toBe(0)
    expect(own.stockAndAlerts.physicalUnitCount).toBe(0)
    expect(own.reconciled.hasConfirmedOpening).toBe(false)

    const anonymous = createSupabaseBi04DashboardService(createPublicClient(supabaseUrl, publishableKey))
    const refused = await anonymous.queryDashboard(companyA, query())
    expect(refused.ok).toBe(false)
  }, 60_000)
})
