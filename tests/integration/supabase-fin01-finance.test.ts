import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { MAX_SAFE_CENTS } from '../../src/domain/acquisitions'
import { parseMoneyCents } from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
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
    getItem(key: string): string | null {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.set(key, value)
    },
    removeItem(key: string): void {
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
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

describe('FIN-01 · Frete direto, obrigações, pagamentos parciais, caixa, precisão agregada e isolamento no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `fin01-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `fin01-owner-b-${runSuffix}@exemplo.invalid`
  const ownerBigEmail = `fin01-owner-big-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `fin01-sem-vinculo-${runSuffix}@exemplo.invalid`
  const revokedEmail = `fin01-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaFin01!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let ownerBigClient: SupabaseClient
  let unlinkedClient: SupabaseClient
  let revokedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let companyBigId = ''
  let ownerAUserId = ''
  let revokedUserId = ''
  let today = ''
  let yesterday = ''
  let tomorrow = ''

  let acqWithFreightId = ''
  let acqWithFreightItem1Id = ''
  let acqWithFreightItem2Id = ''
  let supplierObligationId = ''
  let freightObligationId = ''
  let directCostEntryId = ''
  let directCostItemId = ''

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
    yesterday = shiftIsoDate(today, -1)
    tomorrow = shiftIsoDate(today, 1)

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa Alfa FIN01 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta FIN01 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id

    const provisionedBig = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBigEmail,
      password,
      companyName: `Empresa Precisao FIN01 ${runSuffix}`,
    })
    companyBigId = provisionedBig.company.id

    const unlinkedRes = await adminClient.auth.admin.createUser({
      email: unlinkedEmail,
      password,
      email_confirm: true,
    })
    expect(unlinkedRes.error).toBeNull()

    const revokedRes = await adminClient.auth.admin.createUser({
      email: revokedEmail,
      password,
      email_confirm: true,
    })
    expect(revokedRes.error).toBeNull()
    revokedUserId = revokedRes.data.user!.id

    await pgAdmin.query(
      `
        insert into public.company_memberships (company_id, user_id, role, status)
        values ($1, $2, 'owner', 'revoked')
      `,
      [companyAId, revokedUserId],
    )

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })).error).toBeNull()

    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })).error).toBeNull()

    ownerBigClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerBigClient.auth.signInWithPassword({ email: ownerBigEmail, password })).error).toBeNull()

    unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await unlinkedClient.auth.signInWithPassword({ email: unlinkedEmail, password })).error).toBeNull()

    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await revokedClient.auth.signInWithPassword({ email: revokedEmail, password })).error).toBeNull()

    anonClient = createPublicClient(supabaseUrl, publishableKey)
  })

  afterAll(async () => {
    await pgAdmin?.end()
  })

  it('1. Compra R$ 1.000 + R$ 50 de frete adicional tem base R$ 1.050 (produtos seguem R$ 1.000) e cobre frete incluído, zero, ausente e alocação pendente', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)

    // R$ 1.000 + R$ 50 adicional = R$ 1.050 com obrigações separadas (fornecedor R$ 1.000 em aberto + frete R$ 50 em aberto)
    const created = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-add-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Placas com Frete Adicional',
      competenceDate: yesterday,
      contractedAmountCents: parseMoneyCents(100000),
      directFreightCents: parseMoneyCents(5000),
      freightMode: 'additional',
      allocationMode: 'manual',
      paymentSetup: {
        supplier: {
          mode: 'open',
          counterparty_name: 'Fornecedor Alfa',
          due_date: tomorrow,
        },
        freight: {
          mode: 'open',
          counterparty_name: 'Transportadora Terceira',
        },
      },
      items: [
        {
          title: 'GPU RTX 3060 Lote',
          category: 'GPU',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(60000),
        },
        {
          title: 'CPU Ryzen 5 5600 Lote',
          category: 'CPU',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(45000),
        },
      ],
    })

    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error(created.message)
    expect(created.data.contractedAmountCents).toBe(100000)
    expect(created.data.directFreightCents).toBe(5000)
    expect(created.data.freightMode).toBe('additional')
    expect(created.data.distributableBaseCents).toBe(105000)
    expect(created.data.allocatedTotalCents).toBe(105000)
    expect(created.data.obligations).toHaveLength(2)

    acqWithFreightId = created.data.acquisitionId
    acqWithFreightItem1Id = created.data.items[0]!.id
    acqWithFreightItem2Id = created.data.items[1]!.id
    supplierObligationId = created.data.obligations!.find(
      (o) => o.obligation_origin === 'acquisition_supplier',
    )!.obligation_id
    freightObligationId = created.data.obligations!.find(
      (o) => o.obligation_origin === 'acquisition_freight',
    )!.obligation_id

    // Frete incluído: NÃO soma de novo (base = 100000)
    const included = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-inc-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Frete Incluído',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(100000),
      directFreightCents: parseMoneyCents(5000),
      freightMode: 'included',
      allocationMode: 'manual',
      items: [
        {
          title: 'SSD NVMe 1TB',
          category: 'SSD',
          condition: 'new_sealed',
          allocated_cost_cents: parseMoneyCents(100000),
        },
      ],
    })
    expect(included.ok).toBe(true)
    if (!included.ok) throw new Error(included.message)
    expect(included.data.distributableBaseCents).toBe(100000)

    // Frete incluído > valor contratado é rejeitado
    const invalidIncluded = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-inc-invalid-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Frete Incluído Inválido',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(10000),
      directFreightCents: parseMoneyCents(20000),
      freightMode: 'included',
      allocationMode: 'pending',
      items: [{ title: 'Cooler', category: 'Cooler', condition: 'used' }],
    })
    expect(invalidIncluded.ok).toBe(false)
    if (!invalidIncluded.ok) expect(invalidIncluded.code).toBe('validation')

    // Frete zero declarado vs não informado (null) + alocação pendente concluída com frete adicional
    const zeroFreight = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-zero-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Frete Zero',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(20000),
      directFreightCents: parseMoneyCents(0),
      freightMode: 'additional',
      allocationMode: 'manual',
      items: [
        {
          title: 'RAM 16GB',
          category: 'RAM',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(20000),
        },
      ],
    })
    expect(zeroFreight.ok).toBe(true)
    if (!zeroFreight.ok) throw new Error(zeroFreight.message)
    expect(zeroFreight.data.directFreightCents).toBe(0)
    expect(zeroFreight.data.distributableBaseCents).toBe(20000)

    const pendingWithFreight = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-pend-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Pendente com Frete Adicional',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(50000),
      directFreightCents: parseMoneyCents(5000),
      freightMode: 'additional',
      allocationMode: 'pending',
      items: [
        { title: 'Placa-mãe B550', category: 'Placa-mãe', condition: 'used' },
        { title: 'Memória DDR4', category: 'RAM', condition: 'used' },
      ],
    })
    expect(pendingWithFreight.ok).toBe(true)
    if (!pendingWithFreight.ok) throw new Error(pendingWithFreight.message)

    const completedPending = await acqService.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `fin01-alloc-pend-${runSuffix}`,
      acquisitionId: pendingWithFreight.data.acquisitionId,
      allocationMode: 'manual',
      allocations: [
        { item_id: pendingWithFreight.data.items[0]!.id, allocated_cost_cents: parseMoneyCents(35000) },
        { item_id: pendingWithFreight.data.items[1]!.id, allocated_cost_cents: parseMoneyCents(20000) },
      ],
    })
    expect(completedPending.ok).toBe(true)
    if (!completedPending.ok) throw new Error(completedPending.message)
    expect(completedPending.data.distributableBaseCents).toBe(55000)
    expect(completedPending.data.allocatedTotalCents).toBe(55000)

    // Mutação direta do frete em aquisição já confirmada é bloqueada pelo trigger (42501)
    await expect(
      pgAdmin.query(`update public.acquisitions set direct_freight_cents = 9999 where id = $1`, [
        acqWithFreightId,
      ]),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('2. Duas liquidações parciais em datas distintas atualizam saldo/caixa e preservam valor contratado, frete e custos', async () => {
    const finService = createSupabaseFinanceService(ownerAClient)

    const pay1 = await finService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `fin01-pay-1-${runSuffix}`,
      obligationId: supplierObligationId,
      amountCents: parseMoneyCents(40000),
      settlementDate: yesterday,
      expectedVersion: 1,
      paymentMethod: 'pix',
      notes: 'Parcela 1 de 2',
    })
    expect(pay1.ok).toBe(true)
    if (!pay1.ok) throw new Error(pay1.message)
    expect(pay1.data).toMatchObject({
      replayed: false,
      amountCents: 40000,
      settlementDate: yesterday,
      paidAmountCents: 40000,
      remainingAmountCents: 60000,
      status: 'partially_paid',
      previousVersion: 1,
      version: 2,
    })

    // Conflito de versão com versão defasada (expectedVersion = 1) devolve version_conflict com currentVersion = 2
    const stale = await finService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `fin01-pay-stale-${runSuffix}`,
      obligationId: supplierObligationId,
      amountCents: parseMoneyCents(10000),
      settlementDate: today,
      expectedVersion: 1,
      paymentMethod: 'pix',
    })
    expect(stale.ok).toBe(false)
    if (!stale.ok) {
      expect(stale.code).toBe('version_conflict')
      expect(stale.currentVersion).toBe(2)
    }

    const pay2 = await finService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `fin01-pay-2-${runSuffix}`,
      obligationId: supplierObligationId,
      amountCents: parseMoneyCents(60000),
      settlementDate: today,
      expectedVersion: 2,
      paymentMethod: 'bank_transfer',
      notes: 'Parcela 2 de 2',
    })
    expect(pay2.ok).toBe(true)
    if (!pay2.ok) throw new Error(pay2.message)
    expect(pay2.data).toMatchObject({
      replayed: false,
      amountCents: 60000,
      settlementDate: today,
      paidAmountCents: 100000,
      remainingAmountCents: 0,
      status: 'paid',
      previousVersion: 2,
      version: 3,
    })

    // Detalhe traz 2 liquidações com datas corretas e vínculo 1:1 no caixa
    const detail = await finService.getObligationDetail(companyAId, supplierObligationId)
    expect(detail.ok).toBe(true)
    if (!detail.ok) throw new Error(detail.message)
    expect(detail.data.obligation.status).toBe('paid')
    expect(detail.data.obligation.remainingAmountCents).toBe(0)
    expect(detail.data.settlements).toHaveLength(2)
    expect(detail.data.settlements.map((s) => s.settlementDate).sort()).toEqual([yesterday, today])

    // Valor contratado, frete e custos alocados permanecem intactos
    const acqRes = await pgAdmin.query<{
      contracted_amount_cents: string
      direct_freight_cents: string
    }>(
      `select contracted_amount_cents, direct_freight_cents from public.acquisitions where id = $1`,
      [acqWithFreightId],
    )
    expect(acqRes.rows[0]).toEqual({
      contracted_amount_cents: '100000',
      direct_freight_cents: '5000',
    })
    const itemsRes = await pgAdmin.query<{ id: string; allocated_cost_cents: string }>(
      `select id, allocated_cost_cents from public.inventory_items where id = any($1::uuid[]) order by allocated_cost_cents desc`,
      [[acqWithFreightItem1Id, acqWithFreightItem2Id]],
    )
    expect(itemsRes.rows.map((r) => Number(r.allocated_cost_cents))).toEqual([60000, 45000])
  })

  it('3. Despesa geral, liquidação única de custo direto EST-03 e bloqueio de duplicidade de vínculo em frete e custo direto (inclusive concorrente)', async () => {
    const invService = createSupabaseInventoryService(ownerAClient)
    const finService = createSupabaseFinanceService(ownerAClient)

    // Registra custo direto pré-venda (EST-03) de R$ 50 sobre GPU de R$ 600 -> custo total R$ 650
    directCostItemId = acqWithFreightItem1Id
    const tech = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `fin01-est03-cost-${runSuffix}`,
      itemId: directCostItemId,
      expectedVersion: 1,
      recordKind: 'maintenance_complete',
      businessDate: today,
      summary: 'Troca de thermal pads pré-venda',
      targetStatus: 'available',
      directCostCents: parseMoneyCents(5000),
      costDescription: 'Thermal pads GPU',
    })
    expect(tech.ok).toBe(true)
    if (!tech.ok) throw new Error(tech.message)
    expect(tech.data.totalCostCents).toBe(65000)
    directCostEntryId = tech.data.costEntryId!

    // Aparece em unlinkedDirectCosts antes do vínculo
    const overviewBefore = await finService.queryOverview(companyAId)
    expect(overviewBefore.ok).toBe(true)
    if (!overviewBefore.ok) throw new Error(overviewBefore.message)
    expect(
      overviewBefore.data.unlinkedDirectCosts.some((u) => u.costEntryId === directCostEntryId),
    ).toBe(true)

    // Concorrência: duas tentativas simultâneas de vincular o MESMO gasto direto com chaves diferentes -> apenas 1 vence, outra dá duplicate_link (23505)
    const [raceDirect1, raceDirect2] = await Promise.all([
      finService.createObligation({
        companyId: companyAId,
        idempotencyKey: `fin01-direct-race-1-${runSuffix}`,
        obligationOrigin: 'direct_item_cost',
        description: 'Liquidação thermal pads A',
        competenceDate: today,
        originalAmountCents: parseMoneyCents(5000),
        originCostEntryId: directCostEntryId,
        initialPaymentCents: parseMoneyCents(5000),
        initialPaymentDate: today,
        paymentMethod: 'pix',
      }),
      finService.createObligation({
        companyId: companyAId,
        idempotencyKey: `fin01-direct-race-2-${runSuffix}`,
        obligationOrigin: 'direct_item_cost',
        description: 'Liquidação thermal pads B',
        competenceDate: today,
        originalAmountCents: parseMoneyCents(5000),
        originCostEntryId: directCostEntryId,
        initialPaymentCents: parseMoneyCents(5000),
        initialPaymentDate: today,
        paymentMethod: 'pix',
      }),
    ])
    const directSuccesses = [raceDirect1, raceDirect2].filter((r) => r.ok)
    const directFailures = [raceDirect1, raceDirect2].filter((r) => !r.ok)
    expect(directSuccesses).toHaveLength(1)
    expect(directFailures).toHaveLength(1)
    if (!directFailures[0]!.ok) {
      expect(directFailures[0]!.code).toBe('duplicate_link')
    }

    // Gasto direto não repete custo no item (continua R$ 600 + R$ 50 = R$ 650) e some de unlinkedDirectCosts
    const itemAfter = await invService.getItemDetail(companyAId, directCostItemId)
    expect(itemAfter.ok).toBe(true)
    if (!itemAfter.ok) throw new Error(itemAfter.message)
    expect(itemAfter.data.row.directCostCents).toBe(5000)
    expect(itemAfter.data.row.totalCostCents).toBe(65000)
    expect(itemAfter.data.costEntries).toHaveLength(1)

    const overviewAfter = await finService.queryOverview(companyAId)
    expect(overviewAfter.ok).toBe(true)
    if (!overviewAfter.ok) throw new Error(overviewAfter.message)
    expect(
      overviewAfter.data.unlinkedDirectCosts.some((u) => u.costEntryId === directCostEntryId),
    ).toBe(false)

    // Duplicidade de vínculo em frete: aquisição já possui obrigação de frete ativa -> segunda tentativa dá duplicate_link (23505)
    const dupFreight = await finService.createObligation({
      companyId: companyAId,
      idempotencyKey: `fin01-dup-freight-${runSuffix}`,
      obligationOrigin: 'acquisition_freight',
      description: 'Frete duplicado',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(5000),
      originAcquisitionId: acqWithFreightId,
    })
    expect(dupFreight.ok).toBe(false)
    if (!dupFreight.ok) expect(dupFreight.code).toBe('duplicate_link')

    // Concorrência em frete de outra aquisição (cria aquisição sem obrigação e disputa abertura concorrente do mesmo frete)
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const acqRaceFreight = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-acq-race-freight-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Disputa Frete',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(50000),
      directFreightCents: parseMoneyCents(4000),
      freightMode: 'additional',
      allocationMode: 'pending',
      items: [{ title: 'Fonte 650W', category: 'Fonte', condition: 'used' }],
    })
    expect(acqRaceFreight.ok).toBe(true)
    if (!acqRaceFreight.ok) throw new Error(acqRaceFreight.message)

    const [frRace1, frRace2] = await Promise.all([
      finService.createObligation({
        companyId: companyAId,
        idempotencyKey: `fin01-freight-race-1-${runSuffix}`,
        obligationOrigin: 'acquisition_freight',
        description: 'Frete corrida 1',
        competenceDate: today,
        originalAmountCents: parseMoneyCents(2000),
        originAcquisitionId: acqRaceFreight.data.acquisitionId,
      }),
      finService.createObligation({
        companyId: companyAId,
        idempotencyKey: `fin01-freight-race-2-${runSuffix}`,
        obligationOrigin: 'acquisition_freight',
        description: 'Frete corrida 2',
        competenceDate: today,
        originalAmountCents: parseMoneyCents(2000),
        originAcquisitionId: acqRaceFreight.data.acquisitionId,
      }),
    ])
    const frSuccesses = [frRace1, frRace2].filter((r) => r.ok)
    const frFailures = [frRace1, frRace2].filter((r) => !r.ok)
    expect(frSuccesses).toHaveLength(1)
    expect(frFailures).toHaveLength(1)
    if (!frFailures[0]!.ok) {
      expect(frFailures[0]!.code).toBe('duplicate_link')
    }

    // Despesa geral registrada sem afetar peça (com quitação à vista e sem vencimento obrigatório)
    const genExp = await finService.createObligation({
      companyId: companyAId,
      idempotencyKey: `fin01-gen-exp-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Embalagens antiestáticas e etiquetas',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(7500),
      initialPaymentCents: parseMoneyCents(7500),
      initialPaymentDate: today,
      paymentMethod: 'debit_card',
    })
    expect(genExp.ok).toBe(true)
    if (!genExp.ok) throw new Error(genExp.message)
    expect(genExp.data.status).toBe('paid')
    expect(genExp.data.cashEntryId).not.toBeNull()
  })

  it('4. Rollback, reenvio idêntico, payload divergente, reconciliação/abandono e corrida concorrente de pagamentos', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const finService = createSupabaseFinanceService(ownerAClient)

    // Rollback em create_acquisition_with_items com pagamento futuro inválido: nada persiste
    const rollbackAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `fin01-rollback-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Rollback Futuro',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(30000),
      allocationMode: 'pending',
      paymentSetup: {
        supplier: {
          mode: 'paid_now',
          payment_date: tomorrow,
          payment_method: 'pix',
        },
      },
      items: [{ title: 'Peça Rollback', category: 'RAM', condition: 'used' }],
    })
    expect(rollbackAcq.ok).toBe(false)
    if (!rollbackAcq.ok) expect(rollbackAcq.code).toBe('validation')

    const acqCheck = await pgAdmin.query<{ cnt: string }>(
      `select count(*)::text as cnt from public.acquisitions where company_id = $1 and title = 'Compra Rollback Futuro'`,
      [companyAId],
    )
    expect(acqCheck.rows[0]?.cnt).toBe('0')

    // Cria obrigação de R$ 1.000 para testar replay idêntico, divergente e corrida concorrente
    const raceOb = await finService.createObligation({
      companyId: companyAId,
      idempotencyKey: `fin01-race-ob-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa teste concorrência e idempotência',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(100000),
    })
    expect(raceOb.ok).toBe(true)
    if (!raceOb.ok) throw new Error(raceOb.message)
    const raceObId = raceOb.data.obligationId

    // Replay idêntico da criação retorna replayed=true sem duplicar
    const raceObReplay = await finService.createObligation({
      companyId: companyAId,
      idempotencyKey: `fin01-race-ob-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa teste concorrência e idempotência',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(100000),
    })
    expect(raceObReplay.ok).toBe(true)
    if (!raceObReplay.ok) throw new Error(raceObReplay.message)
    expect(raceObReplay.data.replayed).toBe(true)
    expect(raceObReplay.data.obligationId).toBe(raceObId)

    // Conteúdo divergente com a mesma chave -> idempotency_conflict (P0409)
    const divergent = await finService.createObligation({
      companyId: companyAId,
      idempotencyKey: `fin01-race-ob-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Valor alterado na mesma chave',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(99900),
    })
    expect(divergent.ok).toBe(false)
    if (!divergent.ok) expect(divergent.code).toBe('idempotency_conflict')

    // Corrida concorrente: dois pagamentos simultâneos de R$ 600 cada sobre saldo de R$ 1.000
    const [s1, s2] = await Promise.all([
      finService.recordSettlement({
        companyId: companyAId,
        idempotencyKey: `fin01-settle-race-1-${runSuffix}`,
        obligationId: raceObId,
        amountCents: parseMoneyCents(60000),
        settlementDate: today,
        paymentMethod: 'pix',
      }),
      finService.recordSettlement({
        companyId: companyAId,
        idempotencyKey: `fin01-settle-race-2-${runSuffix}`,
        obligationId: raceObId,
        amountCents: parseMoneyCents(60000),
        settlementDate: today,
        paymentMethod: 'pix',
      }),
    ])
    const settleOk = [s1, s2].filter((r) => r.ok)
    const settleErr = [s1, s2].filter((r) => !r.ok)
    expect(settleOk).toHaveLength(1)
    expect(settleErr).toHaveLength(1)
    if (!settleErr[0]!.ok) {
      expect(settleErr[0]!.code).toBe('validation')
    }

    const detailAfterRace = await finService.getObligationDetail(companyAId, raceObId)
    expect(detailAfterRace.ok).toBe(true)
    if (!detailAfterRace.ok) throw new Error(detailAfterRace.message)
    expect(detailAfterRace.data.obligation.paidAmountCents).toBe(60000)
    expect(detailAfterRace.data.obligation.remainingAmountCents).toBe(40000)
    expect(detailAfterRace.data.settlements).toHaveLength(1)

    // Reconciliação e abandono (tombstone bloqueia chegada atrasada com command_abandoned)
    const abandonedKey = `fin01-abandon-pay-${runSuffix}`
    const checkBefore = await finService.checkCommandResult(
      companyAId,
      'record_financial_settlement',
      abandonedKey,
    )
    expect(checkBefore.ok).toBe(true)
    if (checkBefore.ok) expect(checkBefore.data.status).toBe('not_found')

    const abandonRes = await finService.abandonCommand(
      companyAId,
      'record_financial_settlement',
      abandonedKey,
    )
    expect(abandonRes.ok).toBe(true)
    if (abandonRes.ok) expect(abandonRes.data.outcome).toBe('abandoned')

    const lateArrival = await finService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: abandonedKey,
      obligationId: raceObId,
      amountCents: parseMoneyCents(10000),
      settlementDate: today,
    })
    expect(lateArrival.ok).toBe(false)
    if (!lateArrival.ok) expect(lateArrival.code).toBe('command_abandoned')
  })

  it('5. Precisão exata dos totais agregados acima de Number.MAX_SAFE_INTEGER e cobertura total não paginada', async () => {
    const finBig = createSupabaseFinanceService(ownerBigClient)
    const acqBig = createSupabaseAcquisitionsService(ownerBigClient)

    // Duas saídas individuais válidas cuja soma é 9_007_199_254_740_991 + 2 = 9_007_199_254_740_993 (ímpar acima de 2^53-1!)
    const big1 = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-1-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa limite máximo seguro',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(MAX_SAFE_CENTS),
      initialPaymentCents: parseMoneyCents(MAX_SAFE_CENTS),
      initialPaymentDate: today,
      paymentMethod: 'bank_transfer',
    })
    expect(big1.ok).toBe(true)
    if (!big1.ok) throw new Error(big1.message)

    const big2 = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-2-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa de 2 centavos acima da fronteira 2^53-1',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(2),
      initialPaymentCents: parseMoneyCents(2),
      initialPaymentDate: today,
      paymentMethod: 'pix',
    })
    expect(big2.ok).toBe(true)
    if (!big2.ok) throw new Error(big2.message)

    // Duas obrigações vencidas em aberto somando 2 * MAX_SAFE_CENTS = 18_014_398_509_481_982
    const bigOpen1 = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-open-1-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Obrigação vencida A',
      competenceDate: yesterday,
      dueDate: yesterday,
      originalAmountCents: parseMoneyCents(MAX_SAFE_CENTS),
    })
    expect(bigOpen1.ok).toBe(true)

    const bigOpen2 = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-open-2-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Obrigação vencida B',
      competenceDate: yesterday,
      dueDate: yesterday,
      originalAmountCents: parseMoneyCents(MAX_SAFE_CENTS),
    })
    expect(bigOpen2.ok).toBe(true)

    const overviewBig = await finBig.queryOverview(companyBigId)
    expect(overviewBig.ok).toBe(true)
    if (!overviewBig.ok) throw new Error(overviewBig.message)

    const expectedOddOutflow = BigInt(MAX_SAFE_CENTS) + 2n // 9007199254740993n
    const expectedDoubleOpen = BigInt(MAX_SAFE_CENTS) * 2n // 18014398509481982n

    expect(overviewBig.data.cashCompany.totalOutflowsCents).toBe(expectedOddOutflow)
    expect(overviewBig.data.cashCompany.netRegisteredMovementsCents).toBe(-expectedOddOutflow)
    expect(overviewBig.data.cashFiltered.totalOutflowsCents).toBe(expectedOddOutflow)
    expect(overviewBig.data.cashFiltered.byOrigin.general_expense).toBe(expectedOddOutflow)
    expect(overviewBig.data.obligationsSummary.totalExpectedRemainingCents).toBe(expectedDoubleOpen)
    expect(overviewBig.data.obligationsSummary.overdueRemainingCents).toBe(expectedDoubleOpen)

    // Cobertura total da aquisição calculada pelo servidor independentemente de paginação (limit=1 com 2 obrigações)
    const acqPaged = await acqBig.createAcquisition({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-cov-acq-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Compra Cobertura Não Paginada',
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(100000),
      directFreightCents: parseMoneyCents(5000),
      freightMode: 'additional',
      allocationMode: 'pending',
      items: [{ title: 'GPU Cobertura', category: 'GPU', condition: 'used' }],
    })
    expect(acqPaged.ok).toBe(true)
    if (!acqPaged.ok) throw new Error(acqPaged.message)

    const obSup = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-cov-sup-${runSuffix}`,
      obligationOrigin: 'acquisition_supplier',
      description: 'Parcela fornecedor 1',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(60000),
      originAcquisitionId: acqPaged.data.acquisitionId,
    })
    expect(obSup.ok).toBe(true)

    const obFrt = await finBig.createObligation({
      companyId: companyBigId,
      idempotencyKey: `fin01-big-cov-frt-${runSuffix}`,
      obligationOrigin: 'acquisition_freight',
      description: 'Frete terceiro',
      competenceDate: today,
      originalAmountCents: parseMoneyCents(5000),
      originAcquisitionId: acqPaged.data.acquisitionId,
    })
    expect(obFrt.ok).toBe(true)

    // Chama RPC diretamente com p_obligations_limit=1 para provar independência de paginação
    const rawPaged = await ownerBigClient.rpc('query_company_financial_overview', {
      p_company_id: companyBigId,
      p_acquisition_id: acqPaged.data.acquisitionId,
      p_obligations_limit: 1,
      p_obligations_offset: 0,
    })
    expect(rawPaged.error).toBeNull()
    const payload = rawPaged.data as {
      obligations: unknown[]
      obligations_filtered_total: number
      acquisition_coverage: {
        active_obligation_count: number
        covered_total_cents: string
        covered_supplier_cents: string
        covered_freight_cents: string
        has_active_freight_obligation: boolean
        uncovered_total_cents: number
      }
    }
    expect(payload.obligations).toHaveLength(1)
    expect(payload.obligations_filtered_total).toBe(2)
    expect(payload.acquisition_coverage).toMatchObject({
      active_obligation_count: 2,
      covered_total_cents: '65000',
      covered_supplier_cents: '60000',
      covered_freight_cents: '5000',
      has_active_freight_obligation: true,
      uncovered_total_cents: 40000,
    })
  })

  it('6. Isolamento entre empresas, conta sem vínculo, vínculo revogado, visitante anônimo e bloqueio de escrita direta', async () => {
    const finB = createSupabaseFinanceService(ownerBClient)
    const finUnlinked = createSupabaseFinanceService(unlinkedClient)
    const finRevoked = createSupabaseFinanceService(revokedClient)
    const finAnon = createSupabaseFinanceService(anonClient)

    // Empresa B não enxerga nem altera dados da Empresa A
    const bOverviewA = await finB.queryOverview(companyAId)
    expect(bOverviewA.ok).toBe(false)
    if (!bOverviewA.ok) expect(bOverviewA.code).toBe('forbidden')

    const bDetailA = await finB.getObligationDetail(companyBId, freightObligationId)
    expect(bDetailA.ok).toBe(false)
    if (!bDetailA.ok) expect(bDetailA.code).toBe('not_found')

    const bSettleA = await finB.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `fin01-cross-b-${runSuffix}`,
      obligationId: freightObligationId,
      amountCents: parseMoneyCents(1000),
      settlementDate: today,
    })
    expect(bSettleA.ok).toBe(false)
    if (!bSettleA.ok) expect(bSettleA.code).toBe('forbidden')

    // Conta sem vínculo, vínculo revogado e visitante anônimo bloqueados em leitura e escrita
    for (const [label, svc] of [
      ['unlinked', finUnlinked],
      ['revoked', finRevoked],
      ['anon', finAnon],
    ] as const) {
      const ov = await svc.queryOverview(companyAId)
      expect(ov.ok, `${label} queryOverview`).toBe(false)
      if (!ov.ok) expect(ov.code, `${label} queryOverview code`).toBe('forbidden')

      const cr = await svc.createObligation({
        companyId: companyAId,
        idempotencyKey: `fin01-block-${label}-${runSuffix}`,
        obligationOrigin: 'general_expense',
        description: `Bloqueado ${label}`,
        competenceDate: today,
        originalAmountCents: parseMoneyCents(1000),
      })
      expect(cr.ok, `${label} createObligation`).toBe(false)
      if (!cr.ok) expect(cr.code, `${label} createObligation code`).toBe('forbidden')

      const st = await svc.recordSettlement({
        companyId: companyAId,
        idempotencyKey: `fin01-block-settle-${label}-${runSuffix}`,
        obligationId: freightObligationId,
        amountCents: parseMoneyCents(1000),
        settlementDate: today,
      })
      expect(st.ok, `${label} recordSettlement`).toBe(false)
      if (!st.ok) expect(st.code, `${label} recordSettlement code`).toBe('forbidden')
    }

    // Tabelas bloqueiam escrita direta pelo cliente autenticado e respeitam RLS no SELECT
    const directInsert = await ownerAClient.from('financial_obligations').insert({
      company_id: companyAId,
      obligation_origin: 'general_expense',
      description: 'Bypass direto proibido',
      competence_date: today,
      original_amount_cents: 1000,
    })
    expect(directInsert.error?.code).toBe('42501')

    const bDirectSelect = await ownerBClient
      .from('cash_entries')
      .select('id')
      .eq('company_id', companyAId)
    expect(bDirectSelect.error).toBeNull()
    expect(bDirectSelect.data).toEqual([])

    const revokedDirectSelect = await revokedClient
      .from('financial_obligations')
      .select('id')
      .eq('company_id', companyAId)
    expect(revokedDirectSelect.error).toBeNull()
    expect(revokedDirectSelect.data).toEqual([])

    // Append-only em financial_settlements e cash_entries bloqueia UPDATE/DELETE até via admin
    await expect(
      pgAdmin.query(`delete from public.cash_entries where company_id = $1`, [companyAId]),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      pgAdmin.query(`delete from public.financial_settlements where company_id = $1`, [companyAId]),
    ).rejects.toMatchObject({ code: '42501' })

    // Verifica autoria da sessão nas liquidações gravadas
    const actorCheck = await pgAdmin.query<{ actor_user_id: string }>(
      `select actor_user_id from public.financial_settlements where company_id = $1 and obligation_id = $2`,
      [companyAId, supplierObligationId],
    )
    expect(actorCheck.rows.length).toBe(2)
    for (const row of actorCheck.rows) {
      expect(row.actor_user_id).toBe(ownerAUserId)
    }
  })
})
