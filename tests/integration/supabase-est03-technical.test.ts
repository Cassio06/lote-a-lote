import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { MAX_SAFE_CENTS } from '../../src/domain/acquisitions'
import { parseMoneyCents } from '../../src/domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../src/domain/inventory'
import { extractTrackedDefects } from '../../src/domain/technicalEvents'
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

describe('EST-03 · Inspeção, avarias, testes, manutenção, custos diretos pré-venda e isolamento no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `est03-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `est03-owner-b-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `est03-sem-vinculo-${runSuffix}@exemplo.invalid`
  const revokedEmail = `est03-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaEst03!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let unlinkedClient: SupabaseClient
  let revokedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let revokedUserId = ''

  let gpuBase600Id = ''
  let gpuBase600WinningRaceDirectCostCents: number | null = null
  let itemZeroDirectId = ''
  let itemPendingCostId = ''
  let itemReservedId = ''
  let itemSoldId = ''
  let itemBId = ''
  let businessDate = ''

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    businessDate = dateRes.rows[0]!.today

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa Alfa EST03 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta EST03 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id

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

    unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await unlinkedClient.auth.signInWithPassword({ email: unlinkedEmail, password })).error).toBeNull()

    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await revokedClient.auth.signInWithPassword({ email: revokedEmail, password })).error).toBeNull()

    anonClient = createPublicClient(supabaseUrl, publishableKey)

    const acqServiceA = createSupabaseAcquisitionsService(ownerAClient)
    const acqA1 = await acqServiceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-seed-a1-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote GPUs EST03',
      competenceDate: businessDate,
      contractedAmountCents: parseMoneyCents(120000),
      allocationMode: 'manual',
      items: [
        {
          title: 'GPU RTX 3070 Bancada',
          category: 'GPU',
          sku: 'EST03-GPU-600',
          brand: 'ASUS',
          model: 'RTX 3070',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(60000),
          listed_price_cents: parseMoneyCents(90000),
        },
        {
          title: 'GPU RX 6600 Zero Direto',
          category: 'GPU',
          sku: 'EST03-GPU-ZERO',
          brand: 'Sapphire',
          model: 'RX 6600',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(60000),
          listed_price_cents: parseMoneyCents(85000),
        },
      ],
    })
    expect(acqA1.ok).toBe(true)
    if (!acqA1.ok) throw new Error(acqA1.message)
    gpuBase600Id = acqA1.data.items[0]!.id
    itemZeroDirectId = acqA1.data.items[1]!.id

    // Aquisição com alocação pendente (custo de aquisição pendente -> total indisponível mesmo com custo direto)
    const acqPending = await acqServiceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-seed-pending-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Pendente EST03',
      competenceDate: businessDate,
      contractedAmountCents: parseMoneyCents(80000),
      allocationMode: 'pending',
      items: [
        {
          title: 'Fonte Pendente EST03',
          category: 'Fonte',
          sku: 'EST03-PSU-PEND',
          brand: 'Corsair',
          model: 'RM750',
          condition: 'used',
        },
      ],
    })
    expect(acqPending.ok).toBe(true)
    if (!acqPending.ok) throw new Error(acqPending.message)
    itemPendingCostId = acqPending.data.items[0]!.id

    // Unidades reservada e vendida (bloqueadas para fluxo técnico pré-venda)
    const blockedItemsRes = await pgAdmin.query<{ id: string; sku: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title,
          condition, operational_status, entry_date, allocated_cost_cents,
          recorded_by_source, created_by
        )
        values
          ($1, null, 'EST03-RES-1', 'GPU', 'GPU Reservada', 'used', 'reserved', $2, 50000, 'user', $3),
          ($1, null, 'EST03-SOLD-1', 'GPU', 'GPU Vendida', 'used', 'sold', $2, 50000, 'user', $3)
        returning id, sku
      `,
      [companyAId, businessDate, ownerAUserId],
    )
    itemReservedId = blockedItemsRes.rows.find((r) => r.sku === 'EST03-RES-1')!.id
    itemSoldId = blockedItemsRes.rows.find((r) => r.sku === 'EST03-SOLD-1')!.id

    // Empresa B para isolamento
    const acqServiceB = createSupabaseAcquisitionsService(ownerBClient)
    const acqB = await acqServiceB.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `est03-seed-b-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Beta EST03',
      competenceDate: businessDate,
      contractedAmountCents: parseMoneyCents(100000),
      allocationMode: 'manual',
      items: [
        {
          title: 'GPU Exclusiva Beta',
          category: 'GPU',
          sku: 'BETA-EST03-1',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(100000),
        },
      ],
    })
    expect(acqB.ok).toBe(true)
    if (!acqB.ok) throw new Error(acqB.message)
    itemBId = acqB.data.items[0]!.id
  }, 60000)

  afterAll(async () => {
    await ownerAClient?.auth.signOut().catch(() => undefined)
    await ownerBClient?.auth.signOut().catch(() => undefined)
    await unlinkedClient?.auth.signOut().catch(() => undefined)
    await revokedClient?.auth.signOut().catch(() => undefined)
    await pgAdmin?.end().catch(() => undefined)
  })

  it('critério 1 (CA-04 / D-05 / CA-14): registra inspeção, abertura e limpeza de R$ 50 sobre R$ 600 (total R$ 650), sem custo, zero declarado e custo pendente indisponível', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)

    // 1. Inspeção sem custo na GPU base 600 (aceita ausência de custo)
    const inspNoCost = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-insp-nocost-${runSuffix}`,
      itemId: gpuBase600Id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Inspeção inicial em bancada sem custo',
      targetStatus: null,
      details: {
        tested_status: 'tested',
        inspection_result: 'inconclusive',
        physical_opening: 'no',
        test: {
          name: 'FurMark',
          result: 'inconclusive',
          duration_minutes: 15,
          temperature_celsius: 84.5,
        },
      },
    })
    expect(inspNoCost.ok).toBe(true)
    if (!inspNoCost.ok) throw new Error(inspNoCost.message)
    expect(inspNoCost.data.costEntryId).toBeNull()
    expect(inspNoCost.data.directCostCents).toBeNull()
    expect(inspNoCost.data.totalCostCents).toBe(60000)
    expect(inspNoCost.data.version).toBe(2)

    // 2. Inicia manutenção -> move para in_maintenance (permanece físico, fora do disponível)
    const startMaint = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-start-maint-${runSuffix}`,
      itemId: gpuBase600Id,
      expectedVersion: 2,
      recordKind: 'maintenance_start',
      businessDate,
      summary: 'Encaminhada para abertura e troca de pasta térmica',
      details: {
        physical_opening: 'yes',
        opening_reason: 'Temperatura elevada no FurMark',
        opening_executor: 'Proprietário',
      },
    })
    expect(startMaint.ok).toBe(true)
    if (!startMaint.ok) throw new Error(startMaint.message)
    expect(startMaint.data.newStatus).toBe('in_maintenance')
    expect(startMaint.data.version).toBe(3)

    const totalsInMaint = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'EST03-GPU-600',
    })
    expect(totalsInMaint.ok).toBe(true)
    if (totalsInMaint.ok) {
      expect(totalsInMaint.data.filtered.physical).toBe(1)
      expect(totalsInMaint.data.filtered.available).toBe(0)
    }

    // 3. Conclui limpeza/manutenção com custo direto pré-venda de R$ 50 (5000 centavos) -> Disponível
    const completeKey = `est03-complete-50-${runSuffix}`
    const completeMaint = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: completeKey,
      itemId: gpuBase600Id,
      expectedVersion: 3,
      recordKind: 'maintenance_complete',
      businessDate,
      summary: 'Abertura, limpeza interna e troca de pasta térmica concluídas',
      targetStatus: 'available',
      newCondition: 'like_new',
      directCostCents: parseMoneyCents(5000),
      costDescription: 'Pasta térmica e limpeza pré-venda',
      details: {
        physical_opening: 'yes',
        opening_reason: 'Troca de pasta térmica',
        opening_executor: 'Proprietário',
        test: {
          name: 'FurMark pós-limpeza',
          result: 'approved',
          duration_minutes: 30,
          temperature_celsius: 67,
        },
        warranty_limitations: 'Lacre rompido para manutenção preventiva',
      },
    })
    expect(completeMaint.ok).toBe(true)
    if (!completeMaint.ok) throw new Error(completeMaint.message)
    expect(completeMaint.data.replayed).toBe(false)
    expect(completeMaint.data.costEntryId).toBeTruthy()
    expect(completeMaint.data.allocatedCostCents).toBe(60000)
    expect(completeMaint.data.directCostCents).toBe(5000)
    expect(completeMaint.data.directCostTotalCents).toBe(5000)
    expect(completeMaint.data.totalCostCents).toBe(65000)
    expect(completeMaint.data.newStatus).toBe('available')
    expect(completeMaint.data.newCondition).toBe('like_new')
    expect(completeMaint.data.version).toBe(4)

    // Replay idempotente NÃO duplica evento nem item_cost_entries!
    const replayComplete = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: completeKey,
      itemId: gpuBase600Id,
      expectedVersion: 3,
      recordKind: 'maintenance_complete',
      businessDate,
      summary: 'Abertura, limpeza interna e troca de pasta térmica concluídas',
      targetStatus: 'available',
      newCondition: 'like_new',
      directCostCents: parseMoneyCents(5000),
      costDescription: 'Pasta térmica e limpeza pré-venda',
      details: {
        physical_opening: 'yes',
        opening_reason: 'Troca de pasta térmica',
        opening_executor: 'Proprietário',
        test: {
          name: 'FurMark pós-limpeza',
          result: 'approved',
          duration_minutes: 30,
          temperature_celsius: 67,
        },
        warranty_limitations: 'Lacre rompido para manutenção preventiva',
      },
    })
    expect(replayComplete.ok).toBe(true)
    if (replayComplete.ok) {
      expect(replayComplete.data.replayed).toBe(true)
      expect(replayComplete.data.eventId).toBe(completeMaint.data.eventId)
      expect(replayComplete.data.costEntryId).toBe(completeMaint.data.costEntryId)
    }

    // Detalhe pós-manutenção confirma 1 único lançamento em item_cost_entries, base 600 preservada e total 650
    const detailAfter = await serviceA.getItemDetail(companyAId, gpuBase600Id)
    expect(detailAfter.ok).toBe(true)
    if (!detailAfter.ok) throw new Error(detailAfter.message)
    expect(detailAfter.data.row.item.allocated_cost_cents).toBe(60000)
    expect(detailAfter.data.row.directCostCents).toBe(5000)
    expect(detailAfter.data.row.directCostEntryCount).toBe(1)
    expect(detailAfter.data.row.totalCostCents).toBe(65000)
    expect(detailAfter.data.row.isPhysical).toBe(true)
    expect(detailAfter.data.row.isAvailable).toBe(true)
    expect(detailAfter.data.costEntries).toHaveLength(1)
    expect(detailAfter.data.costEntries?.[0]?.source_event_id).toBe(completeMaint.data.eventId)
    expect(detailAfter.data.costEntries?.[0]?.cost_origin).toBe('pre_sale_maintenance')

    // 4. Zero declarado (R$ 0,00) é distinto de ausência (null)
    const zeroDirectRes = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-zero-direct-${runSuffix}`,
      itemId: itemZeroDirectId,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Teste em bancada com custo zero declarado',
      directCostCents: parseMoneyCents(0),
      details: { tested_status: 'tested', inspection_result: 'approved', physical_opening: 'no' },
    })
    expect(zeroDirectRes.ok).toBe(true)
    const zeroDetail = await serviceA.getItemDetail(companyAId, itemZeroDirectId)
    expect(zeroDetail.ok).toBe(true)
    if (zeroDetail.ok) {
      expect(zeroDetail.data.row.directCostCents).toBe(0)
      expect(zeroDetail.data.row.directCostEntryCount).toBe(1)
      expect(zeroDetail.data.row.totalCostCents).toBe(60000)
      expect(zeroDetail.data.costEntries?.[0]?.amount_cents).toBe(0)
      expect(zeroDetail.data.costEntries?.[0]?.cost_origin).toBe('pre_sale_testing')
    }

    // 5. Custo de aquisição pendente + custo direto R$ 50 -> total permanece INDISPONÍVEL (null)!
    const pendingDirectRes = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-pending-direct-${runSuffix}`,
      itemId: itemPendingCostId,
      expectedVersion: 1,
      recordKind: 'maintenance_complete',
      businessDate,
      summary: 'Troca de cabo modular antes da alocação do kit',
      targetStatus: 'pending_inspection',
      directCostCents: parseMoneyCents(5000),
      details: { physical_opening: 'not_evaluated' },
    })
    expect(pendingDirectRes.ok).toBe(true)
    if (pendingDirectRes.ok) {
      expect(pendingDirectRes.data.allocatedCostCents).toBeNull()
      expect(pendingDirectRes.data.directCostTotalCents).toBe(5000)
      expect(pendingDirectRes.data.totalCostCents).toBeNull()
    }
    const pendingDetail = await serviceA.getItemDetail(companyAId, itemPendingCostId)
    expect(pendingDetail.ok).toBe(true)
    if (pendingDetail.ok) {
      expect(pendingDetail.data.row.costState).toBe('pending')
      expect(pendingDetail.data.row.directCostCents).toBe(5000)
      expect(pendingDetail.data.row.totalCostCents).toBeNull()
    }
  })

  it('critério 2: registra avaria, reclassifica e resolve por novos eventos ligados ao original preservando linha do tempo e autoria', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)

    const reportDef = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-def-report-${runSuffix}`,
      itemId: itemZeroDirectId,
      expectedVersion: 2,
      recordKind: 'defect_reported',
      businessDate,
      summary: 'Risco na carenagem e vibração no fan',
      newCondition: 'defective',
      targetStatus: 'pending_inspection',
      details: {
        defect_category: 'both',
        defect_severity: 'high',
        defect_description: 'Risco lateral e vibração audível em 70% RPM',
        pricing_impact: 'Redução estimada de R$ 100',
      },
    })
    expect(reportDef.ok).toBe(true)
    if (!reportDef.ok) throw new Error(reportDef.message)
    const defectEventId = reportDef.data.eventId

    const reclassifyDef = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-def-reclass-${runSuffix}`,
      itemId: itemZeroDirectId,
      expectedVersion: 3,
      recordKind: 'defect_update',
      businessDate,
      summary: 'Reclassificada para estética baixa após ajuste do parafuso',
      relatedEventId: defectEventId,
      newCondition: 'used',
      details: {
        resolution_action: 'reclassified',
        defect_category: 'aesthetic',
        defect_severity: 'low',
        resolution_note: 'Vibração eliminada; restou apenas marca leve',
      },
    })
    expect(reclassifyDef.ok).toBe(true)
    if (!reclassifyDef.ok) throw new Error(reclassifyDef.message)

    const resolveDef = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-def-resolve-${runSuffix}`,
      itemId: itemZeroDirectId,
      expectedVersion: 4,
      recordKind: 'defect_update',
      businessDate,
      summary: 'Avaria estética resolvida após polimento e troca da tampa',
      relatedEventId: defectEventId,
      targetStatus: 'available',
      details: {
        resolution_action: 'resolved',
        resolution_note: 'Carenagem substituída e aprovada na revisão final',
      },
    })
    expect(resolveDef.ok).toBe(true)

    const detail = await serviceA.getItemDetail(companyAId, itemZeroDirectId)
    expect(detail.ok).toBe(true)
    if (!detail.ok) throw new Error(detail.message)

    const defects = extractTrackedDefects(detail.data.events)
    expect(defects).toHaveLength(1)
    expect(defects[0]).toMatchObject({
      eventId: defectEventId,
      status: 'resolved',
      initialCategory: 'both',
      initialSeverity: 'high',
      currentCategory: 'aesthetic',
      currentSeverity: 'low',
      actorUserId: ownerAUserId,
      businessDate,
    })
    expect(defects[0]?.updates).toHaveLength(2)
    expect(detail.data.row.item.operational_status).toBe('available')
    expect(detail.data.row.isPhysical).toBe(true)
    expect(detail.data.row.isAvailable).toBe(true)
  })

  it('critério 3: rollback atômico, concorrência (P0411), tombstone/reconciliação, append-only e isolamento entre empresas e contas bloqueadas', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)
    const serviceB = createSupabaseInventoryService(ownerBClient)
    const serviceUnlinked = createSupabaseInventoryService(unlinkedClient)
    const serviceRevoked = createSupabaseInventoryService(revokedClient)
    const serviceAnon = createSupabaseInventoryService(anonClient)

    // 1. Bloqueio de status não elegíveis (reservado e vendido)
    for (const blockedItemId of [itemReservedId, itemSoldId]) {
      const res = await serviceA.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-blocked-status-${blockedItemId}-${runSuffix}`,
        itemId: blockedItemId,
        expectedVersion: 1,
        recordKind: 'inspection',
        businessDate,
        summary: 'Tentativa indevida em item reservado ou vendido',
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('status_locked')
    }

    // 2. Rollback atômico em entrada inválida (ex.: data futura ou related_event_id inexistente)
    const beforeCounts = await pgAdmin.query<{ events: string; costs: string }>(
      `
        select
          (select count(*) from public.inventory_item_events where company_id = $1 and item_id = $2) as events,
          (select count(*) from public.item_cost_entries where company_id = $1 and item_id = $2) as costs
      `,
      [companyAId, gpuBase600Id],
    )

    const badRelated = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-rollback-bad-rel-${runSuffix}`,
      itemId: gpuBase600Id,
      expectedVersion: 4,
      recordKind: 'defect_update',
      businessDate,
      summary: 'Tentativa com avaria inexistente',
      relatedEventId: '00000000-0000-4000-8000-000000000099',
      details: { resolution_action: 'resolved' },
    })
    expect(badRelated.ok).toBe(false)

    const afterCounts = await pgAdmin.query<{ events: string; costs: string }>(
      `
        select
          (select count(*) from public.inventory_item_events where company_id = $1 and item_id = $2) as events,
          (select count(*) from public.item_cost_entries where company_id = $1 and item_id = $2) as costs
      `,
      [companyAId, gpuBase600Id],
    )
    expect(afterCounts.rows[0]).toEqual(beforeCounts.rows[0])

    // 3. Concorrência contra a mesma versão (v4): exatamente uma vence, outra sofre version_conflict (P0411)
    const [race1, race2] = await Promise.all([
      serviceA.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-race-1-${runSuffix}`,
        itemId: gpuBase600Id,
        expectedVersion: 4,
        recordKind: 'inspection',
        businessDate,
        summary: 'Revisão concorrente A',
        directCostCents: parseMoneyCents(1000),
      }),
      serviceA.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-race-2-${runSuffix}`,
        itemId: gpuBase600Id,
        expectedVersion: 4,
        recordKind: 'inspection',
        businessDate,
        summary: 'Revisão concorrente B',
        directCostCents: parseMoneyCents(2000),
      }),
    ])
    const okCount = [race1, race2].filter((r) => r.ok).length
    const failCount = [race1, race2].filter((r) => !r.ok).length
    expect(okCount).toBe(1)
    expect(failCount).toBe(1)
    const winningRace = [race1, race2].find((r) => r.ok)!
    const failedRace = [race1, race2].find((r) => !r.ok)!
    if (!failedRace.ok) {
      expect(failedRace.code).toBe('version_conflict')
      expect(failedRace.currentVersion).toBe(5)
    }
    if (winningRace.ok) {
      expect([1000, 2000]).toContain(winningRace.data.directCostCents)
      gpuBase600WinningRaceDirectCostCents = winningRace.data.directCostCents!
      expect(winningRace.data.directCostTotalCents).toBe(5000 + gpuBase600WinningRaceDirectCostCents)
      expect(winningRace.data.totalCostCents).toBe(60000 + 5000 + gpuBase600WinningRaceDirectCostCents)
    }

    const afterRaceCounts = await pgAdmin.query<{ events: string; costs: string }>(
      `
        select
          (select count(*) from public.inventory_item_events where company_id = $1 and item_id = $2) as events,
          (select count(*) from public.item_cost_entries where company_id = $1 and item_id = $2) as costs
      `,
      [companyAId, gpuBase600Id],
    )
    expect(Number(afterRaceCounts.rows[0]!.events)).toBe(Number(beforeCounts.rows[0]!.events) + 1)
    expect(Number(afterRaceCounts.rows[0]!.costs)).toBe(Number(beforeCounts.rows[0]!.costs) + 1)

    // 4. Reconciliação e tombstone no servidor bloqueando chegada atrasada (P0410)
    const abandonedKey = `est03-tombstone-${runSuffix}`
    const abRes = await serviceA.abandonTechnicalEvent!(companyAId, abandonedKey)
    expect(abRes.ok && abRes.data.outcome === 'abandoned').toBe(true)

    const checkAb = await serviceA.checkTechnicalEvent!(companyAId, abandonedKey)
    expect(checkAb.ok && checkAb.data.status === 'abandoned').toBe(true)

    const lateRes = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: abandonedKey,
      itemId: gpuBase600Id,
      expectedVersion: 5,
      recordKind: 'inspection',
      businessDate,
      summary: 'Chegada atrasada após tombstone',
    })
    expect(lateRes.ok).toBe(false)
    if (!lateRes.ok) expect(lateRes.code).toBe('command_abandoned')

    // 5. Imutabilidade append-only em item_cost_entries + ausência de escrita direta para authenticated
    const costEntryRow = await pgAdmin.query<{ id: string }>(
      `select id from public.item_cost_entries where company_id = $1 limit 1`,
      [companyAId],
    )
    const costEntryId = costEntryRow.rows[0]!.id
    await expect(
      pgAdmin.query(`update public.item_cost_entries set amount_cents = 1 where id = $1`, [
        costEntryId,
      ]),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      pgAdmin.query(`delete from public.item_cost_entries where id = $1`, [costEntryId]),
    ).rejects.toMatchObject({ code: '42501' })

    const directInsert = await ownerAClient.from('item_cost_entries').insert({
      company_id: companyAId,
      item_id: gpuBase600Id,
      source_event_id: '00000000-0000-4000-8000-000000000099',
      cost_origin: 'pre_sale_testing',
      amount_cents: 100,
      business_date: businessDate,
      description: 'Escrita direta bloqueada',
    })
    expect(directInsert.error).not.toBeNull()

    // 6. Isolamento entre duas empresas (A vs B) e bloqueio anon / sem vínculo / revogado
    const bReadsACostEntries = await ownerBClient
      .from('item_cost_entries')
      .select('id')
      .eq('company_id', companyAId)
    expect(bReadsACostEntries.error).toBeNull()
    expect(bReadsACostEntries.data).toHaveLength(0)

    const crossWrite = await serviceB.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-cross-company-${runSuffix}`,
      itemId: gpuBase600Id,
      expectedVersion: 5,
      recordKind: 'inspection',
      businessDate,
      summary: 'Tentativa cruzada Beta em Alfa',
    })
    expect(crossWrite.ok).toBe(false)
    if (!crossWrite.ok) expect(crossWrite.code).toBe('forbidden')

    const crossItem = await serviceA.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-cross-item-${runSuffix}`,
      itemId: itemBId,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Tentativa Alfa em item Beta',
    })
    expect(crossItem.ok).toBe(false)
    if (!crossItem.ok) expect(crossItem.code).toBe('not_found')

    for (const blocked of [serviceAnon, serviceUnlinked, serviceRevoked]) {
      const r = await blocked.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-unauth-${Math.random()}`,
        itemId: gpuBase600Id,
        expectedVersion: 5,
        recordKind: 'inspection',
        businessDate,
        summary: 'Tentativa não autorizada',
      })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('forbidden')
    }
  })

  it('EST-03 (revisão P1.1): rejeita categoria, gravidade ou ação obrigatória ausente/nula/inválida sem criar evento nem alterar versão, preservando atualização válida vinculada', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)

    const created = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p11-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Placa Avaria P1.1 ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: parseMoneyCents(40000),
      allocationMode: 'manual',
      items: [
        {
          sku: `P11-GPU-${runSuffix.slice(-4)}`,
          title: 'RTX 3070 Validação Estrita de Avaria',
          category: 'GPU',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(40000),
        },
      ],
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const itemId = created.data.items[0]!.id

    const beforeDetail = await invService.getItemDetail(companyAId, itemId)
    expect(beforeDetail.ok).toBe(true)
    if (!beforeDetail.ok) return
    const initialVersion = beforeDetail.data.row.item.version
    const initialEventCount = beforeDetail.data.events.length
    expect(initialVersion).toBe(1)

    // 1. Tentativas inválidas de defect_reported: omitidos, nulos, espaços em branco, tipo incorreto e fora do domínio
    const invalidDefectReportedCases: Array<{ label: string; details: Record<string, unknown> }> = [
      {
        label: 'omitted-cat-and-sev',
        details: { defect_description: 'Descrição válida sem categoria e gravidade' },
      },
      {
        label: 'null-category',
        details: {
          defect_category: null,
          defect_severity: 'high',
          defect_description: 'Categoria nula',
        },
      },
      {
        label: 'null-severity',
        details: {
          defect_category: 'functional',
          defect_severity: null,
          defect_description: 'Gravidade nula',
        },
      },
      {
        label: 'blank-category',
        details: {
          defect_category: '   ',
          defect_severity: 'medium',
          defect_description: 'Categoria em branco',
        },
      },
      {
        label: 'empty-severity',
        details: {
          defect_category: 'aesthetic',
          defect_severity: '',
          defect_description: 'Gravidade vazia',
        },
      },
      {
        label: 'non-string-category',
        details: {
          defect_category: 123,
          defect_severity: 'low',
          defect_description: 'Categoria numérica',
        },
      },
      {
        label: 'invalid-domain-severity',
        details: {
          defect_category: 'both',
          defect_severity: 'extreme',
          defect_description: 'Gravidade fora do domínio',
        },
      },
      {
        label: 'omitted-description',
        details: {
          defect_category: 'aesthetic',
          defect_severity: 'low',
        },
      },
      {
        label: 'null-description',
        details: {
          defect_category: 'aesthetic',
          defect_severity: 'low',
          defect_description: null,
        },
      },
      {
        label: 'blank-description',
        details: {
          defect_category: 'aesthetic',
          defect_severity: 'low',
          defect_description: '   ',
        },
      },
    ]

    const rejectedKeys: string[] = []
    for (const testCase of invalidDefectReportedCases) {
      const key = `est03-p11-rep-${testCase.label}-${runSuffix}`
      rejectedKeys.push(key)
      const rpcRes = await ownerAClient.rpc('record_inventory_item_technical_event', {
        p_company_id: companyAId,
        p_idempotency_key: key,
        p_item_id: itemId,
        p_expected_version: initialVersion,
        p_record_kind: 'defect_reported',
        p_business_date: businessDate,
        p_summary: `Avaria incompleta ${testCase.label}`,
        p_details: testCase.details,
      })
      expect(rpcRes.error, `Caso ${testCase.label} deveria ser rejeitado`).not.toBeNull()
      expect(rpcRes.error?.code, `Caso ${testCase.label} deveria retornar 22023`).toBe('22023')
    }

    // Nenhuma tentativa rejeitada pode ter criado evento, alterado versão ou gravado command_execution
    const afterInvalidReport = await invService.getItemDetail(companyAId, itemId)
    expect(afterInvalidReport.ok).toBe(true)
    if (!afterInvalidReport.ok) return
    expect(afterInvalidReport.data.row.item.version).toBe(initialVersion)
    expect(afterInvalidReport.data.events).toHaveLength(initialEventCount)
    expect(extractTrackedDefects(afterInvalidReport.data.events)).toHaveLength(0)

    const burnedKeysRes = await pgAdmin.query<{ count: string }>(
      `
        select count(*)::text as count
        from internal.command_executions
        where company_id = $1
          and idempotency_key = any($2::text[])
      `,
      [companyAId, rejectedKeys],
    )
    expect(burnedKeysRes.rows[0]?.count).toBe('0')

    // 2. Registra uma avaria válida (incluindo normalização de espaços ao redor) e confirma acompanhamento
    const validDefect = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p11-valid-defect-${runSuffix}`,
      itemId,
      expectedVersion: initialVersion,
      recordKind: 'defect_reported',
      businessDate,
      summary: 'Ruído no cooler em carga alta',
      details: {
        defect_category: ' functional ',
        defect_severity: ' high ',
        defect_description: '  Cooler faz ruído acima de 75% de rotação  ',
      },
    })
    expect(validDefect.ok).toBe(true)
    if (!validDefect.ok) return
    const defectEventId = validDefect.data.eventId
    const versionAfterDefect = validDefect.data.version
    expect(versionAfterDefect).toBe(initialVersion + 1)

    const detailWithDefect = await invService.getItemDetail(companyAId, itemId)
    expect(detailWithDefect.ok).toBe(true)
    if (!detailWithDefect.ok) return
    const trackedOpen = extractTrackedDefects(detailWithDefect.data.events)
    expect(trackedOpen).toHaveLength(1)
    expect(trackedOpen[0]).toMatchObject({
      eventId: defectEventId,
      status: 'open',
      initialCategory: 'functional',
      initialSeverity: 'high',
      currentCategory: 'functional',
      currentSeverity: 'high',
      description: 'Cooler faz ruído acima de 75% de rotação',
    })
    const eventCountAfterDefect = detailWithDefect.data.events.length

    // 3. Tentativas inválidas de defect_update (resolução/reclassificação com ação/categoria/gravidade ausentes ou nulas)
    const invalidDefectUpdateCases: Array<{ label: string; details: Record<string, unknown> }> = [
      { label: 'omitted-action', details: { resolution_note: 'Sem ação' } },
      { label: 'null-action', details: { resolution_action: null } },
      { label: 'blank-action', details: { resolution_action: '   ' } },
      { label: 'invalid-action', details: { resolution_action: 'ignored' } },
      {
        label: 'reclassified-omitted-cat-and-sev',
        details: { resolution_action: 'reclassified', resolution_note: 'Sem novos campos' },
      },
      {
        label: 'reclassified-null-category',
        details: {
          resolution_action: 'reclassified',
          defect_category: null,
          defect_severity: 'medium',
        },
      },
      {
        label: 'reclassified-null-severity',
        details: {
          resolution_action: 'reclassified',
          defect_category: 'both',
          defect_severity: null,
        },
      },
      {
        label: 'reclassified-blank-severity',
        details: {
          resolution_action: 'reclassified',
          defect_category: 'both',
          defect_severity: '  ',
        },
      },
    ]

    for (const testCase of invalidDefectUpdateCases) {
      const rpcRes = await ownerAClient.rpc('record_inventory_item_technical_event', {
        p_company_id: companyAId,
        p_idempotency_key: `est03-p11-upd-${testCase.label}-${runSuffix}`,
        p_item_id: itemId,
        p_expected_version: versionAfterDefect,
        p_record_kind: 'defect_update',
        p_business_date: businessDate,
        p_summary: `Atualização incompleta ${testCase.label}`,
        p_related_event_id: defectEventId,
        p_details: testCase.details,
      })
      expect(rpcRes.error, `Caso ${testCase.label} deveria ser rejeitado`).not.toBeNull()
      expect(rpcRes.error?.code, `Caso ${testCase.label} deveria retornar 22023`).toBe('22023')
    }

    // Sem evento nem versão novos após todas as atualizações inválidas
    const afterInvalidUpdate = await invService.getItemDetail(companyAId, itemId)
    expect(afterInvalidUpdate.ok).toBe(true)
    if (!afterInvalidUpdate.ok) return
    expect(afterInvalidUpdate.data.row.item.version).toBe(versionAfterDefect)
    expect(afterInvalidUpdate.data.events).toHaveLength(eventCountAfterDefect)

    // 4. Reclassificação válida e resolução válida vinculadas à avaria original continuam funcionando
    const reclassRes = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p11-valid-reclass-${runSuffix}`,
      itemId,
      expectedVersion: versionAfterDefect,
      recordKind: 'defect_update',
      businessDate,
      summary: 'Avaria reclassificada após bancada',
      relatedEventId: defectEventId,
      details: {
        resolution_action: 'reclassified',
        defect_category: 'both',
        defect_severity: 'critical',
        resolution_note: 'Fan desgastado e risco estético na carcaça',
      },
    })
    expect(reclassRes.ok).toBe(true)
    if (!reclassRes.ok) return

    const resolveRes = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p11-valid-resolve-${runSuffix}`,
      itemId,
      expectedVersion: reclassRes.data.version,
      recordKind: 'defect_update',
      businessDate,
      summary: 'Avaria resolvida após troca de fan',
      relatedEventId: defectEventId,
      details: {
        resolution_action: 'resolved',
        resolution_note: 'Fan substituído e validado em teste térmico',
      },
    })
    expect(resolveRes.ok).toBe(true)
    if (!resolveRes.ok) return

    const finalDetail = await invService.getItemDetail(companyAId, itemId)
    expect(finalDetail.ok).toBe(true)
    if (!finalDetail.ok) return
    const trackedFinal = extractTrackedDefects(finalDetail.data.events)
    expect(trackedFinal).toHaveLength(1)
    expect(trackedFinal[0]).toMatchObject({
      eventId: defectEventId,
      status: 'resolved',
      initialCategory: 'functional',
      initialSeverity: 'high',
      currentCategory: 'both',
      currentSeverity: 'critical',
    })
    expect(trackedFinal[0]!.updates).toHaveLength(2)
    expect(trackedFinal[0]!.updates[0]?.action).toBe('reclassified')
    expect(trackedFinal[0]!.updates[1]?.action).toBe('resolved')
  })

  it('EST-03 (revisão P1.2): aplica limite de 9007199254740991 centavos no custo direto e na conclusão de alocação pendente (ordem direta, inversa, fronteira exata, concorrência e rollback)', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const maxSafe = parseMoneyCents(MAX_SAFE_CENTS)

    // --- Cenário A: ordem direta (custo alocado primeiro -> custo direto na fronteira exata e +1 com rollback) ---
    const directOrderAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p12-direct-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Fronteira Direta ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: parseMoneyCents(MAX_SAFE_CENTS - 10),
      allocationMode: 'manual',
      items: [
        {
          sku: `P12-DIR-${runSuffix.slice(-4)}`,
          title: 'Unidade Fronteira Direta',
          category: 'GPU',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(MAX_SAFE_CENTS - 10),
        },
      ],
    })
    expect(directOrderAcq.ok).toBe(true)
    if (!directOrderAcq.ok) return
    const directItemId = directOrderAcq.data.items[0]!.id

    // +11 excede MAX_SAFE_CENTS por 1 centavo -> rejeitado com rollback completo
    const overflowDirect = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p12-direct-overflow-${runSuffix}`,
      itemId: directItemId,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Teste direto acima do limite',
      directCostCents: parseMoneyCents(11),
      costDescription: 'Estouro de 1 centavo',
    })
    expect(overflowDirect.ok).toBe(false)
    if (!overflowDirect.ok) expect(overflowDirect.code).toBe('validation')

    const afterOverflowDirect = await invService.getItemDetail(companyAId, directItemId)
    expect(afterOverflowDirect.ok).toBe(true)
    if (!afterOverflowDirect.ok) return
    expect(afterOverflowDirect.data.row.item.version).toBe(1)
    expect(afterOverflowDirect.data.costEntries).toHaveLength(0)
    expect(afterOverflowDirect.data.events).toHaveLength(1)

    // +10 fecha exatamente em 9007199254740991 -> aceito e legível na lista e no detalhe
    const exactBoundaryDirect = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p12-direct-exact-${runSuffix}`,
      itemId: directItemId,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Teste direto exatamente no limite',
      directCostCents: parseMoneyCents(10),
      costDescription: 'Fechamento exato no teto seguro',
    })
    expect(exactBoundaryDirect.ok).toBe(true)
    if (!exactBoundaryDirect.ok) return
    expect(exactBoundaryDirect.data.totalCostCents).toBe(maxSafe)

    // +1 adicional sobre o teto -> rejeitado sem efeitos parciais
    const plusOneAfterBoundary = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p12-direct-plus1-${runSuffix}`,
      itemId: directItemId,
      expectedVersion: exactBoundaryDirect.data.version,
      recordKind: 'maintenance_complete',
      businessDate,
      summary: 'Reparo que ultrapassa teto',
      targetStatus: 'available',
      directCostCents: parseMoneyCents(1),
    })
    expect(plusOneAfterBoundary.ok).toBe(false)
    if (!plusOneAfterBoundary.ok) expect(plusOneAfterBoundary.code).toBe('validation')

    const detailBoundaryDirect = await invService.getItemDetail(companyAId, directItemId)
    expect(detailBoundaryDirect.ok).toBe(true)
    if (!detailBoundaryDirect.ok) return
    expect(detailBoundaryDirect.data.row.item.version).toBe(2)
    expect(detailBoundaryDirect.data.row.totalCostCents).toBe(maxSafe)
    expect(detailBoundaryDirect.data.costEntries).toHaveLength(1)

    // --- Cenário B: ordem inversa (alocação pendente -> custo direto primeiro -> conclusão manual e proporcional) ---
    const reverseAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p12-rev-acq-${runSuffix}`,
      acquisitionType: 'kit',
      title: `Kit Ordem Inversa ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: maxSafe,
      allocationMode: 'pending',
      items: [
        {
          sku: `P12-RV1-${runSuffix.slice(-4)}`,
          title: 'Item 1 Ordem Inversa',
          category: 'GPU',
          condition: 'used',
        },
        {
          sku: `P12-RV2-${runSuffix.slice(-4)}`,
          title: 'Item 2 Ordem Inversa',
          category: 'RAM',
          condition: 'used',
        },
      ],
    })
    expect(reverseAcq.ok).toBe(true)
    if (!reverseAcq.ok) return
    const reverseAcqId = reverseAcq.data.acquisitionId
    const reverseItem1Id = reverseAcq.data.items[0]!.id
    const reverseItem2Id = reverseAcq.data.items[1]!.id

    // Registra 1 centavo de custo direto no Item 1 enquanto a alocação ainda está pendente
    const directOnPending = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `est03-p12-rev-direct-${runSuffix}`,
      itemId: reverseItem1Id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate,
      summary: 'Teste pré-venda antes da alocação inicial',
      directCostCents: parseMoneyCents(1),
      costDescription: 'Teste inicial de 1 centavo',
    })
    expect(directOnPending.ok).toBe(true)

    // Tentativa manual que coloca MAX_SAFE_CENTS no Item 1 (total seria 9007199254740992) e 0 no Item 2 -> rejeitada
    const overflowManualAlloc = await acqService.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `est03-p12-rev-alloc-overflow-${runSuffix}`,
      acquisitionId: reverseAcqId,
      allocationMode: 'manual',
      allocations: [
        { item_id: reverseItem1Id, allocated_cost_cents: maxSafe },
        { item_id: reverseItem2Id, allocated_cost_cents: parseMoneyCents(0) },
      ],
    })
    expect(overflowManualAlloc.ok).toBe(false)
    if (!overflowManualAlloc.ok) expect(overflowManualAlloc.code).toBe('validation')

    // Prova rollback atômico completo: aquisição segue pendente, ambos os itens seguem com custo null, zero eventos de alocação
    const acqAfterRollback = await acqService.getAcquisitionDetail(companyAId, reverseAcqId)
    expect(acqAfterRollback.ok).toBe(true)
    if (!acqAfterRollback.ok) return
    expect(acqAfterRollback.data.acquisition.cost_allocated_at).toBeNull()
    expect(acqAfterRollback.data.acquisition.cost_allocation_method).toBeNull()
    expect(acqAfterRollback.data.items.every((it) => it.allocated_cost_cents === null)).toBe(true)

    const allocEventsAfterRollback = await pgAdmin.query<{ count: string }>(
      `
        select count(*)::text as count
        from public.inventory_item_events
        where company_id = $1
          and acquisition_id = $2
          and details->>'action' = 'initial_cost_allocation'
      `,
      [companyAId, reverseAcqId],
    )
    expect(allocEventsAfterRollback.rows[0]?.count).toBe('0')

    // Conclui alocação manual exatamente no limite para o Item 1 (MAX_SAFE - 1 + 1 direto = MAX_SAFE) e 1 para o Item 2
    const exactBoundaryAlloc = await acqService.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `est03-p12-rev-alloc-exact-${runSuffix}`,
      acquisitionId: reverseAcqId,
      allocationMode: 'manual',
      allocations: [
        { item_id: reverseItem1Id, allocated_cost_cents: parseMoneyCents(MAX_SAFE_CENTS - 1) },
        { item_id: reverseItem2Id, allocated_cost_cents: parseMoneyCents(1) },
      ],
    })
    expect(exactBoundaryAlloc.ok).toBe(true)

    const detailRev1 = await invService.getItemDetail(companyAId, reverseItem1Id)
    expect(detailRev1.ok).toBe(true)
    if (!detailRev1.ok) return
    expect(detailRev1.data.row.item.allocated_cost_cents).toBe(MAX_SAFE_CENTS - 1)
    expect(detailRev1.data.row.directCostCents).toBe(1)
    expect(detailRev1.data.row.totalCostCents).toBe(maxSafe)

    // Modo proporcional em unidade pendente no limite + 1 centavo direto também deve ser rejeitado com rollback
    const propAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p12-prop-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Proporcional Estouro ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: maxSafe,
      allocationMode: 'pending',
      items: [
        {
          sku: `P12-PRP-${runSuffix.slice(-4)}`,
          title: 'Item Proporcional no Limite',
          category: 'GPU',
          condition: 'used',
        },
      ],
    })
    expect(propAcq.ok).toBe(true)
    if (!propAcq.ok) return
    const propItemId = propAcq.data.items[0]!.id
    expect(
      (
        await invService.recordTechnicalEvent!({
          companyId: companyAId,
          idempotencyKey: `est03-p12-prop-direct-${runSuffix}`,
          itemId: propItemId,
          expectedVersion: 1,
          recordKind: 'inspection',
          businessDate,
          summary: 'Teste 1 centavo antes da alocação proporcional',
          directCostCents: parseMoneyCents(1),
        })
      ).ok,
    ).toBe(true)

    const overflowPropAlloc = await acqService.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `est03-p12-prop-alloc-overflow-${runSuffix}`,
      acquisitionId: propAcq.data.acquisitionId,
      allocationMode: 'proportional',
      allocations: [{ item_id: propItemId, allocation_weight: 1 }],
    })
    expect(overflowPropAlloc.ok).toBe(false)
    if (!overflowPropAlloc.ok) expect(overflowPropAlloc.code).toBe('validation')

    // --- Cenário C: concorrência real sob lock FOR UPDATE nas duas ordens ---
    // C1: custo direto segura lock -> conclusão de alocação aguarda -> ao commit do custo direto, alocação vê o +1 e rejeita (22023)
    const race1Acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p12-race1-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Concorrencia C1 ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: maxSafe,
      allocationMode: 'pending',
      items: [
        {
          sku: `P12-RC1-${runSuffix.slice(-4)}`,
          title: 'Item Concorrencia Direto Primeiro',
          category: 'GPU',
          condition: 'used',
        },
      ],
    })
    expect(race1Acq.ok).toBe(true)
    if (!race1Acq.ok) return
    const race1AcqId = race1Acq.data.acquisitionId
    const race1ItemId = race1Acq.data.items[0]!.id

    const pgRace1 = new PgClient({ connectionString: databaseUrl })
    await pgRace1.connect()
    try {
      await pgRace1.query('begin')
      await pgRace1.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerAUserId])
      await pgRace1.query(
        `select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [ownerAUserId],
      )
      await pgRace1.query(
        `
          select *
          from public.record_inventory_item_technical_event(
            $1, $2, $3, 1, 'inspection', $4::date, 'Custo direto concorrente C1',
            null, null, null, 1, 'Teste concorrente', '{}'::jsonb
          )
        `,
        [companyAId, `est03-p12-race1-tech-${runSuffix}`, race1ItemId, businessDate],
      )

      // Inicia conclusão de alocação concorrente via PostgREST/Supabase (aguarda lock FOR UPDATE do item)
      const pendingAllocPromise = acqService.completeInitialCostAllocation({
        companyId: companyAId,
        idempotencyKey: `est03-p12-race1-alloc-${runSuffix}`,
        acquisitionId: race1AcqId,
        allocationMode: 'manual',
        allocations: [{ item_id: race1ItemId, allocated_cost_cents: maxSafe }],
      })

      await new Promise((resolve) => setTimeout(resolve, 150))
      await pgRace1.query('commit')

      const race1AllocResult = await pendingAllocPromise
      expect(race1AllocResult.ok).toBe(false)
      if (!race1AllocResult.ok) expect(race1AllocResult.code).toBe('validation')

      const race1Detail = await invService.getItemDetail(companyAId, race1ItemId)
      expect(race1Detail.ok).toBe(true)
      if (!race1Detail.ok) return
      expect(race1Detail.data.row.item.allocated_cost_cents).toBeNull()
      expect(race1Detail.data.row.directCostCents).toBe(1)
      expect(race1Detail.data.row.totalCostCents).toBeNull()
    } catch (err) {
      await pgRace1.query('rollback').catch(() => undefined)
      throw err
    } finally {
      await pgRace1.end()
    }

    // C2: alocação segura lock -> custo direto concorrente aguarda -> ao commit da alocação, custo direto falha (P0411) e nova tentativa na versão 2 falha (22023)
    const race2Acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est03-p12-race2-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Concorrencia C2 ${runSuffix}`,
      competenceDate: businessDate,
      contractedAmountCents: maxSafe,
      allocationMode: 'pending',
      items: [
        {
          sku: `P12-RC2-${runSuffix.slice(-4)}`,
          title: 'Item Concorrencia Alocacao Primeiro',
          category: 'GPU',
          condition: 'used',
        },
      ],
    })
    expect(race2Acq.ok).toBe(true)
    if (!race2Acq.ok) return
    const race2AcqId = race2Acq.data.acquisitionId
    const race2ItemId = race2Acq.data.items[0]!.id

    const pgRace2 = new PgClient({ connectionString: databaseUrl })
    await pgRace2.connect()
    try {
      await pgRace2.query('begin')
      await pgRace2.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerAUserId])
      await pgRace2.query(
        `select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [ownerAUserId],
      )
      await pgRace2.query(
        `
          select *
          from public.complete_acquisition_cost_allocation(
            $1, $2, $3, 'manual', $4::jsonb
          )
        `,
        [
          companyAId,
          `est03-p12-race2-alloc-${runSuffix}`,
          race2AcqId,
          JSON.stringify([{ item_id: race2ItemId, allocated_cost_cents: MAX_SAFE_CENTS }]),
        ],
      )

      const pendingTechPromise = invService.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-p12-race2-tech-${runSuffix}`,
        itemId: race2ItemId,
        expectedVersion: 1,
        recordKind: 'inspection',
        businessDate,
        summary: 'Custo direto concorrente C2',
        directCostCents: parseMoneyCents(1),
      })

      await new Promise((resolve) => setTimeout(resolve, 150))
      await pgRace2.query('commit')

      const race2TechResult = await pendingTechPromise
      expect(race2TechResult.ok).toBe(false)
      if (!race2TechResult.ok) expect(race2TechResult.code).toBe('version_conflict')

      // Mesmo recarregando para a versão 2, o +1 centavo é rejeitado pelo limite seguro (22023)
      const retryOnV2 = await invService.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `est03-p12-race2-tech-v2-${runSuffix}`,
        itemId: race2ItemId,
        expectedVersion: 2,
        recordKind: 'inspection',
        businessDate,
        summary: 'Custo direto após recarga C2',
        directCostCents: parseMoneyCents(1),
      })
      expect(retryOnV2.ok).toBe(false)
      if (!retryOnV2.ok) expect(retryOnV2.code).toBe('validation')
    } catch (err) {
      await pgRace2.query('rollback').catch(() => undefined)
      throw err
    } finally {
      await pgRace2.end()
    }

    // --- Leitura completa da lista de estoque e de registros válidos pré-existentes permanece intacta e legível ---
    const fullListService = createSupabaseInventoryService(ownerAClient, 100)
    const fullList = await fullListService.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      page: 0,
    })
    expect(fullList.ok).toBe(true)
    if (!fullList.ok) return
    expect(fullList.data.items.length).toBeGreaterThanOrEqual(7)

    const gpu600Row = fullList.data.items.find((r) => r.item.id === gpuBase600Id)
    expect(gpu600Row).toBeDefined()
    expect([1000, 2000]).toContain(gpuBase600WinningRaceDirectCostCents)
    const expectedGpu600DirectCost = 5000 + gpuBase600WinningRaceDirectCostCents!
    expect(gpu600Row?.item.allocated_cost_cents).toBe(60000)
    expect(gpu600Row?.directCostCents).toBe(expectedGpu600DirectCost)
    expect(gpu600Row?.totalCostCents).toBe(60000 + expectedGpu600DirectCost)

    const rev1Row = fullList.data.items.find((r) => r.item.id === reverseItem1Id)
    expect(rev1Row?.totalCostCents).toBe(maxSafe)

    const race2Row = fullList.data.items.find((r) => r.item.id === race2ItemId)
    expect(race2Row?.totalCostCents).toBe(maxSafe)
  })
})
