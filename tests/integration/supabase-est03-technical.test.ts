import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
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
    const failedRace = [race1, race2].find((r) => !r.ok)!
    if (!failedRace.ok) {
      expect(failedRace.code).toBe('version_conflict')
      expect(failedRace.currentVersion).toBe(5)
    }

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
})
