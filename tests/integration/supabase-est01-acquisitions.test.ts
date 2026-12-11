import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'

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

describe('EST-01 · Aquisições, unidades físicas, alocação D-04, idempotência, concorrência e isolamento no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `est01-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `est01-owner-b-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `est01-sem-vinculo-${runSuffix}@exemplo.invalid`
  const revokedEmail = `est01-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaEst01!${runSuffix}`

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
  let ownerBUserId = ''
  let revokedUserId = ''
  let pendingAcqBId = ''

  async function countCompanyRows(companyId: string) {
    const res = await pgAdmin.query<{
      acquisitions: string
      items: string
      events: string
      commands: string
    }>(
      `
        select
          (select count(*) from public.acquisitions where company_id = $1) as acquisitions,
          (select count(*) from public.inventory_items where company_id = $1) as items,
          (select count(*) from public.inventory_item_events where company_id = $1) as events,
          (select count(*) from internal.command_executions where company_id = $1) as commands
      `,
      [companyId],
    )
    const row = res.rows[0]!
    return {
      acquisitions: Number(row.acquisitions),
      items: Number(row.items),
      events: Number(row.events),
      commands: Number(row.commands),
    }
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa Alfa EST01 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta EST01 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id
    ownerBUserId = provisionedB.userId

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
  })

  afterAll(async () => {
    await pgAdmin?.end()
  })

  it('cadastra todos os tipos (pc, kit, lot, single_item) e lote de R$ 3.500 com 7 unidades (2 idênticas) consultável após recarga', async () => {
    const serviceA = createSupabaseAcquisitionsService(ownerAClient)

    // 1. Lote de R$ 3.500,00 com 7 unidades, sendo 2 pentes idênticos de memória RAM
    const lotResult = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `lot-3500-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Gamer Completo 7 Peças',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(350000),
      allocationMode: 'manual',
      notes: 'Lote sintético para validação EST-01',
      items: [
        { title: 'RTX 3060 12GB', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(130000) },
        { title: 'Ryzen 5 5600', category: 'CPU', condition: 'used', allocated_cost_cents: parseMoneyCents(65000) },
        { title: 'B550M Pro', category: 'Placa-mãe', condition: 'used', allocated_cost_cents: parseMoneyCents(45000) },
        { title: 'Memória DDR4 8GB 3200MHz', category: 'Memória RAM', condition: 'used', allocated_cost_cents: parseMoneyCents(15000) },
        { title: 'Memória DDR4 8GB 3200MHz', category: 'Memória RAM', condition: 'used', allocated_cost_cents: parseMoneyCents(15000) },
        { title: 'SSD NVMe 1TB', category: 'SSD', condition: 'like_new', allocated_cost_cents: parseMoneyCents(40000) },
        { title: 'Fonte 650W 80 Plus Bronze', category: 'Fonte', condition: 'used', allocated_cost_cents: parseMoneyCents(40000) },
      ],
    })

    expect(lotResult.ok).toBe(true)
    if (!lotResult.ok) return
    expect(lotResult.data.replayed).toBe(false)
    expect(lotResult.data.itemCount).toBe(7)
    expect(lotResult.data.allocatedTotalCents).toBe(350000)

    const ids = new Set(lotResult.data.items.map((item) => item.id))
    const skus = new Set(lotResult.data.items.map((item) => item.sku.toLowerCase()))
    expect(ids.size).toBe(7)
    expect(skus.size).toBe(7)

    // Simula recarga: reconsulta via serviço autenticado (RLS SELECT)
    const detailRes = await serviceA.getAcquisitionDetail(companyAId, lotResult.data.acquisitionId)
    expect(detailRes.ok).toBe(true)
    if (!detailRes.ok) return

    expect(detailRes.data.acquisition.contracted_amount_cents).toBe(350000)
    expect(detailRes.data.acquisition.cost_allocation_method).toBe('manual')
    expect(detailRes.data.acquisition.cost_allocated_at).toBeTruthy()
    expect(detailRes.data.items).toHaveLength(7)
    expect(detailRes.data.events).toHaveLength(7)
    expect(detailRes.data.allocatedSumCents).toBe(350000)
    expect(detailRes.data.items.every((item) => item.origin_acquisition_id === lotResult.data.acquisitionId)).toBe(true)
    expect(detailRes.data.events.every((evt) => evt.event_type === 'acquired' && evt.command_execution_id === lotResult.data.executionId)).toBe(true)

    const identicalRamUnits = detailRes.data.items.filter((i) => i.title === 'Memória DDR4 8GB 3200MHz')
    expect(identicalRamUnits).toHaveLength(2)
    expect(identicalRamUnits[0]!.id).not.toBe(identicalRamUnits[1]!.id)
    expect(identicalRamUnits[0]!.sku).not.toBe(identicalRamUnits[1]!.sku)

    // 2. Tipos pc, kit e single_item
    const pcRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `pc-${runSuffix}`,
      acquisitionType: 'pc',
      title: 'PC Escritório i5',
      competenceDate: '2026-12-09',
      contractedAmountCents: parseMoneyCents(150000),
      allocationMode: 'proportional',
      items: [
        { title: 'Core i5-12400', category: 'CPU', condition: 'used', allocation_weight: 60 },
        { title: 'Placa-mãe H610M', category: 'Placa-mãe', condition: 'used', allocation_weight: 40 },
      ],
    })
    expect(pcRes.ok).toBe(true)

    const kitRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `kit-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Upgrade AM4',
      competenceDate: '2026-12-08',
      contractedAmountCents: parseMoneyCents(90000),
      allocationMode: 'proportional',
      items: [
        { title: 'Ryzen 5 3600', category: 'CPU', condition: 'used', allocation_weight: 2 },
        { title: 'B450M', category: 'Placa-mãe', condition: 'used', allocation_weight: 1 },
      ],
    })
    expect(kitRes.ok).toBe(true)

    const singleRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `single-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'RTX 4060 Avulsa',
      competenceDate: '2026-12-07',
      contractedAmountCents: parseMoneyCents(175000),
      allocationMode: 'manual',
      items: [
        { title: 'RTX 4060 8GB', category: 'GPU', condition: 'like_new', allocated_cost_cents: parseMoneyCents(175000) },
      ],
    })
    expect(singleRes.ok).toBe(true)

    // single_item com 2 unidades deve ser rejeitado
    const badSingleRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bad-single-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Avulso Inválido',
      competenceDate: '2026-12-07',
      contractedAmountCents: parseMoneyCents(10000),
      allocationMode: 'manual',
      items: [
        { title: 'Item 1', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(5000) },
        { title: 'Item 2', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(5000) },
      ],
    })
    expect(badSingleRes.ok).toBe(false)
    if (!badSingleRes.ok) {
      expect(badSingleRes.code).toBe('validation')
    }
  })

  it('rateia 100 centavos igualmente em 34/33/33, cobre zero explícito, custo desconhecido e conclusão auditável de alocação pendente', async () => {
    const serviceA = createSupabaseAcquisitionsService(ownerAClient)

    // 1. 100 centavos em 3 unidades iguais -> 34 / 33 / 33
    const prop100 = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `prop-100-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote 100 Centavos 3 Unidades',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(100),
      allocationMode: 'proportional',
      items: [
        { title: 'Unidade A', category: 'Cabo', condition: 'used', allocation_weight: 1 },
        { title: 'Unidade B', category: 'Cabo', condition: 'used', allocation_weight: 1 },
        { title: 'Unidade C', category: 'Cabo', condition: 'used', allocation_weight: 1 },
      ],
    })
    expect(prop100.ok).toBe(true)
    if (!prop100.ok) return
    expect(prop100.data.items.map((item) => item.allocated_cost_cents)).toEqual([34, 33, 33])

    // 2. Zero explícito permanece 0 (nunca null)
    const zeroRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `zero-explicit-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Bonificação Zero Explícito',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(0),
      allocationMode: 'proportional',
      items: [
        { title: 'Fan 120mm A', category: 'Cooler', condition: 'new_open_box', allocation_weight: 1 },
        { title: 'Fan 120mm B', category: 'Cooler', condition: 'new_open_box', allocation_weight: 1 },
      ],
    })
    expect(zeroRes.ok).toBe(true)
    if (!zeroRes.ok) return
    expect(zeroRes.data.contractedAmountCents).toBe(0)
    expect(zeroRes.data.items.map((i) => i.allocated_cost_cents)).toEqual([0, 0])

    // 3. Custo desconhecido permanece null (nunca 0) e não aceita conclusão de alocação
    const unknownRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `unknown-cost-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Placa Legada Custo Desconhecido',
      competenceDate: '2026-12-10',
      contractedAmountCents: null,
      allocationMode: 'unknown_cost',
      items: [{ title: 'GTX 1660 Super', category: 'GPU', condition: 'unknown' }],
    })
    expect(unknownRes.ok).toBe(true)
    if (!unknownRes.ok) return
    expect(unknownRes.data.contractedAmountCents).toBeNull()
    expect(unknownRes.data.items[0]!.allocated_cost_cents).toBeNull()

    const tryAllocUnknown = await serviceA.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `try-alloc-unknown-${runSuffix}`,
      acquisitionId: unknownRes.data.acquisitionId,
      allocationMode: 'manual',
      allocations: [{ item_id: unknownRes.data.items[0]!.id, allocated_cost_cents: parseMoneyCents(0) }],
    })
    expect(tryAllocUnknown.ok).toBe(false)

    // 4. Alocação pendente -> conclusão atômica e auditável -> bloqueio de segunda alocação
    const pendingRes = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `pending-alloc-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Alocação Pendente',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(100),
      allocationMode: 'pending',
      items: [
        { title: 'Peça P1', category: 'RAM', condition: 'used' },
        { title: 'Peça P2', category: 'RAM', condition: 'used' },
        { title: 'Peça P3', category: 'RAM', condition: 'used' },
      ],
    })
    expect(pendingRes.ok).toBe(true)
    if (!pendingRes.ok) return
    expect(pendingRes.data.allocationStatus).toBe('pending')
    expect(pendingRes.data.items.every((i) => i.allocated_cost_cents === null)).toBe(true)

    const allocKey = `complete-pending-${runSuffix}`
    const completeRes = await serviceA.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: allocKey,
      acquisitionId: pendingRes.data.acquisitionId,
      allocationMode: 'proportional',
      allocations: pendingRes.data.items.map((item) => ({
        item_id: item.id,
        allocation_weight: 1,
      })),
    })
    expect(completeRes.ok).toBe(true)
    if (!completeRes.ok) return
    expect(completeRes.data.replayed).toBe(false)
    expect(completeRes.data.items.map((i) => i.allocated_cost_cents)).toEqual([34, 33, 33])

    // Replay idêntico da conclusão reaproveita resultado sem falhar
    const replayComplete = await serviceA.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: allocKey,
      acquisitionId: pendingRes.data.acquisitionId,
      allocationMode: 'proportional',
      allocations: pendingRes.data.items.map((item) => ({
        item_id: item.id,
        allocation_weight: 1,
      })),
    })
    expect(replayComplete.ok).toBe(true)
    if (replayComplete.ok) {
      expect(replayComplete.data.replayed).toBe(true)
      expect(replayComplete.data.executionId).toBe(completeRes.data.executionId)
    }

    // Segunda alocação com nova chave DEVE ser bloqueada (histórico confirmado protegido)
    const secondAllocAttempt = await serviceA.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: `second-alloc-${runSuffix}`,
      acquisitionId: pendingRes.data.acquisitionId,
      allocationMode: 'manual',
      allocations: [
        { item_id: pendingRes.data.items[0]!.id, allocated_cost_cents: parseMoneyCents(50) },
        { item_id: pendingRes.data.items[1]!.id, allocated_cost_cents: parseMoneyCents(25) },
        { item_id: pendingRes.data.items[2]!.id, allocated_cost_cents: parseMoneyCents(25) },
      ],
    })
    expect(secondAllocAttempt.ok).toBe(false)
    if (!secondAllocAttempt.ok) {
      expect(secondAllocAttempt.code).toBe('already_allocated')
    }

    // Confirma eventos imutáveis de auditoria no detalhe
    const detailAfterAlloc = await serviceA.getAcquisitionDetail(companyAId, pendingRes.data.acquisitionId)
    expect(detailAfterAlloc.ok).toBe(true)
    if (!detailAfterAlloc.ok) return
    expect(detailAfterAlloc.data.allocationStatus).toBe('allocated')
    expect(detailAfterAlloc.data.acquisition.cost_allocation_method).toBe('proportional')
    expect(detailAfterAlloc.data.events.filter((e) => e.event_type === 'acquired')).toHaveLength(3)
    expect(detailAfterAlloc.data.events.filter((e) => e.event_type === 'adjustment_note')).toHaveLength(3)

    // Proteção no banco contra mutação direta do custo confirmado mesmo via admin SQL
    await expect(
      pgAdmin.query(
        `update public.inventory_items set allocated_cost_cents = 99 where id = $1`,
        [pendingRes.data.items[0]!.id],
      ),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      pgAdmin.query(
        `update public.acquisitions set contracted_amount_cents = 999 where id = $1`,
        [pendingRes.data.acquisitionId],
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('rejeita soma divergente, negativos, pesos inválidos, faixa excedida e faz rollback completo quando uma unidade falha', async () => {
    const before = await countCompanyRows(companyAId)

    // 1. Soma manual divergente
    const badSum = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `bad-sum-${runSuffix}`,
      p_acquisition_type: 'kit',
      p_title: 'Soma Divergente',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 10000,
      p_allocation_mode: 'manual',
      p_items: [
        { title: 'P1', category: 'CPU', condition: 'used', allocated_cost_cents: 6000 },
        { title: 'P2', category: 'RAM', condition: 'used', allocated_cost_cents: 3999 },
      ],
    })
    expect(badSum.error?.code).toBe('22023')

    // 2. Valor negativo
    const badNeg = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `bad-neg-${runSuffix}`,
      p_acquisition_type: 'single_item',
      p_title: 'Negativo',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: -100,
      p_allocation_mode: 'manual',
      p_items: [{ title: 'P1', category: 'CPU', condition: 'used', allocated_cost_cents: -100 }],
    })
    expect(badNeg.error?.code).toBe('22023')

    // 3. Peso proporcional zero / negativo / fracionário
    const badWeightZero = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `bad-w0-${runSuffix}`,
      p_acquisition_type: 'kit',
      p_title: 'Peso Zero',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 1000,
      p_allocation_mode: 'proportional',
      p_items: [
        { title: 'P1', category: 'CPU', condition: 'used', allocation_weight: 1 },
        { title: 'P2', category: 'RAM', condition: 'used', allocation_weight: 0 },
      ],
    })
    expect(badWeightZero.error?.code).toBe('22023')

    const badWeightFloat = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `bad-wf-${runSuffix}`,
      p_acquisition_type: 'kit',
      p_title: 'Peso Fracionário',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 1000,
      p_allocation_mode: 'proportional',
      p_items: [
        { title: 'P1', category: 'CPU', condition: 'used', allocation_weight: 1.5 },
        { title: 'P2', category: 'RAM', condition: 'used', allocation_weight: 1 },
      ],
    })
    expect(badWeightFloat.error?.code).toBe('22023')

    // 4. Valor fora da faixa segura (> 9007199254740991)
    const badRange = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `bad-range-${runSuffix}`,
      p_acquisition_type: 'single_item',
      p_title: 'Fora da Faixa',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 9007199254740992,
      p_allocation_mode: 'pending',
      p_items: [{ title: 'P1', category: 'CPU', condition: 'used' }],
    })
    expect(badRange.error?.code).toBe('22023')

    // 5. Rollback total quando a 3ª unidade falha por SKU duplicado dentro do mesmo lote
    const dupSku = `DUP-ROLLBACK-${runSuffix}`
    const badUnitRollback = await ownerAClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `rollback-unit-${runSuffix}`,
      p_acquisition_type: 'lot',
      p_title: 'Lote Deve Fazer Rollback Completo',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 30000,
      p_allocation_mode: 'proportional',
      p_items: [
        { title: 'Unidade 1', category: 'GPU', sku: dupSku, condition: 'used', allocation_weight: 1 },
        { title: 'Unidade 2', category: 'CPU', condition: 'used', allocation_weight: 1 },
        { title: 'Unidade 3 Colisão', category: 'RAM', sku: dupSku.toLowerCase(), condition: 'used', allocation_weight: 1 },
      ],
    })
    expect(badUnitRollback.error?.code).toBe('23505')

    // Zero gravações parciais em todas as tabelas
    const after = await countCompanyRows(companyAId)
    expect(after).toEqual(before)
  })

  it('garante replay seguro, concorrência sem duplicação e rejeição (P0409) para mesma chave com conteúdo diferente', async () => {
    const serviceA = createSupabaseAcquisitionsService(ownerAClient)
    const before = await countCompanyRows(companyAId)
    const concKey = `conc-create-${runSuffix}`

    const basePayload = {
      companyId: companyAId,
      idempotencyKey: concKey,
      acquisitionType: 'kit' as const,
      title: 'Kit Concorrência Idempotente',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(50000),
      allocationMode: 'proportional' as const,
      items: [
        { title: 'CPU Concorrência', category: 'CPU', condition: 'used' as const, allocation_weight: 3 },
        { title: 'Placa Concorrência', category: 'Placa-mãe', condition: 'used' as const, allocation_weight: 2 },
      ],
    }

    // 4 chamadas concorrentes simultâneas com a mesma chave e mesmo payload
    const concurrentResults = await Promise.all([
      serviceA.createAcquisition(basePayload),
      serviceA.createAcquisition(basePayload),
      serviceA.createAcquisition(basePayload),
      serviceA.createAcquisition(basePayload),
    ])

    for (const res of concurrentResults) {
      expect(res.ok).toBe(true)
    }

    const okResults = concurrentResults.filter((r) => r.ok)
    const executionIds = new Set(okResults.map((r) => r.data.executionId))
    const acquisitionIds = new Set(okResults.map((r) => r.data.acquisitionId))
    expect(executionIds.size).toBe(1)
    expect(acquisitionIds.size).toBe(1)
    expect(okResults.filter((r) => !r.data.replayed)).toHaveLength(1)
    expect(okResults.filter((r) => r.data.replayed)).toHaveLength(3)

    // Exatamente 1 lote, 2 unidades, 2 eventos e 1 comando criados
    const afterConc = await countCompanyRows(companyAId)
    expect(afterConc.acquisitions - before.acquisitions).toBe(1)
    expect(afterConc.items - before.items).toBe(2)
    expect(afterConc.events - before.events).toBe(2)
    expect(afterConc.commands - before.commands).toBe(1)

    // Mesma chave com payload divergente -> conflito P0409
    const divergentRes = await serviceA.createAcquisition({
      ...basePayload,
      title: 'Kit Payload Divergente',
    })
    expect(divergentRes.ok).toBe(false)
    if (!divergentRes.ok) {
      expect(divergentRes.code).toBe('idempotency_conflict')
    }
  })

  it('isola duas empresas nos fluxos de consulta e comando e bloqueia anon, sem vínculo, revogado e escrita direta', async () => {
    const serviceA = createSupabaseAcquisitionsService(ownerAClient)
    const serviceB = createSupabaseAcquisitionsService(ownerBClient)

    // Empresa B cria uma aquisição pendente
    const createdB = await serviceB.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `beta-pending-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'GPU Exclusiva Empresa Beta',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(200000),
      allocationMode: 'pending',
      items: [{ title: 'RTX 4070 Beta', category: 'GPU', condition: 'like_new' }],
    })
    expect(createdB.ok).toBe(true)
    if (!createdB.ok) return
    pendingAcqBId = createdB.data.acquisitionId
    const itemBId = createdB.data.items[0]!.id

    // Owner A não enxerga aquisição da Empresa B na lista nem no detalhe
    const listA = await serviceA.listAcquisitions(companyAId)
    expect(listA.ok).toBe(true)
    if (listA.ok) {
      expect(listA.data.some((s) => s.acquisition.id === pendingAcqBId)).toBe(false)
    }

    const crossRead = await serviceA.getAcquisitionDetail(companyBId, pendingAcqBId)
    expect(crossRead.ok).toBe(false)
    if (!crossRead.ok) {
      expect(crossRead.code).toBe('not_found')
    }

    // Owner A não pode criar aquisição na Empresa B nem alocar custo na Empresa B
    const crossCreate = await serviceA.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `cross-create-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Tentativa Cruzada',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(1000),
      allocationMode: 'pending',
      items: [{ title: 'Item', category: 'GPU', condition: 'used' }],
    })
    expect(crossCreate.ok).toBe(false)
    if (!crossCreate.ok) {
      expect(crossCreate.code).toBe('forbidden')
    }

    const crossAlloc = await serviceA.completeInitialCostAllocation({
      companyId: companyBId,
      idempotencyKey: `cross-alloc-${runSuffix}`,
      acquisitionId: pendingAcqBId,
      allocationMode: 'manual',
      allocations: [{ item_id: itemBId, allocated_cost_cents: parseMoneyCents(200000) }],
    })
    expect(crossAlloc.ok).toBe(false)
    if (!crossAlloc.ok) {
      expect(crossAlloc.code).toBe('forbidden')
    }

    // Anon (visitante) bloqueado em consulta e comando
    const anonSelect = await anonClient.from('acquisitions').select('id')
    expect(anonSelect.error).not.toBeNull()

    const anonRpc = await anonClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `anon-${runSuffix}`,
      p_acquisition_type: 'single_item',
      p_title: 'Anon',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 1000,
      p_allocation_mode: 'pending',
      p_items: [{ title: 'Item', category: 'GPU', condition: 'used' }],
    })
    expect(anonRpc.error).not.toBeNull()

    // Conta autenticada sem vínculo bloqueada em leitura (0 linhas) e comando (42501)
    const unlinkedSelect = await unlinkedClient.from('acquisitions').select('id')
    expect(unlinkedSelect.error).toBeNull()
    expect(unlinkedSelect.data).toEqual([])

    const unlinkedRpc = await unlinkedClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `unlinked-${runSuffix}`,
      p_acquisition_type: 'single_item',
      p_title: 'Sem Vínculo',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 1000,
      p_allocation_mode: 'pending',
      p_items: [{ title: 'Item', category: 'GPU', condition: 'used' }],
    })
    expect(unlinkedRpc.error?.code).toBe('42501')

    // Vínculo revogado bloqueado em leitura (0 linhas) e comando (42501)
    const revokedSelect = await revokedClient.from('acquisitions').select('id')
    expect(revokedSelect.error).toBeNull()
    expect(revokedSelect.data).toEqual([])

    const revokedRpc = await revokedClient.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `revoked-${runSuffix}`,
      p_acquisition_type: 'single_item',
      p_title: 'Revogado',
      p_competence_date: '2026-12-10',
      p_contracted_amount_cents: 1000,
      p_allocation_mode: 'pending',
      p_items: [{ title: 'Item', category: 'GPU', condition: 'used' }],
    })
    expect(revokedRpc.error?.code).toBe('42501')

    // Vedação à escrita direta nas tabelas continua intacta para authenticated
    const directInsert = await ownerAClient.from('acquisitions').insert({
      company_id: companyAId,
      acquisition_type: 'single_item',
      title: 'Insert Direto Proibido',
      competence_date: '2026-12-10',
      recorded_by_source: 'user',
      created_by: ownerAUserId,
    })
    expect(directInsert.error).not.toBeNull()

    // Privilégios dos novos RPCs: somente authenticated (sem PUBLIC e sem anon) e internal privado
    const rpcGrants = await pgAdmin.query<{
      routine_schema: string
      routine_name: string
      grantee: string
    }>(
      `
        select routine_schema, routine_name, grantee
        from information_schema.role_routine_grants
        where (
            routine_schema = 'internal'
            or (
              routine_schema = 'public'
              and routine_name in (
                'create_acquisition_with_items',
                'complete_acquisition_cost_allocation',
                'get_idempotent_command_result',
                'abandon_idempotent_command',
                'list_company_acquisitions_summary'
              )
            )
          )
          and grantee in ('PUBLIC', 'anon', 'authenticated')
        order by routine_schema, routine_name, grantee
      `,
    )
    expect(rpcGrants.rows).toEqual([
      {
        routine_schema: 'public',
        routine_name: 'abandon_idempotent_command',
        grantee: 'authenticated',
      },
      {
        routine_schema: 'public',
        routine_name: 'complete_acquisition_cost_allocation',
        grantee: 'authenticated',
      },
      {
        routine_schema: 'public',
        routine_name: 'create_acquisition_with_items',
        grantee: 'authenticated',
      },
      {
        routine_schema: 'public',
        routine_name: 'get_idempotent_command_result',
        grantee: 'authenticated',
      },
      {
        routine_schema: 'public',
        routine_name: 'list_company_acquisitions_summary',
        grantee: 'authenticated',
      },
    ])

    // Isolamento em get_idempotent_command_result, abandon_idempotent_command e list_company_acquisitions_summary
    const reconcileCross = await serviceA.checkIdempotentCommandResult!(
      companyBId,
      'create_acquisition_with_items',
      `beta-pending-${runSuffix}`,
    )
    expect(reconcileCross.ok).toBe(false)
    if (!reconcileCross.ok) {
      expect(reconcileCross.code).toBe('forbidden')
    }

    const abandonCross = await serviceA.abandonIdempotentCommand!(
      companyBId,
      'create_acquisition_with_items',
      `beta-pending-${runSuffix}`,
    )
    expect(abandonCross.ok).toBe(false)
    if (!abandonCross.ok) {
      expect(abandonCross.code).toBe('forbidden')
    }

    const reconcileOwn = await serviceB.checkIdempotentCommandResult!(
      companyBId,
      'create_acquisition_with_items',
      `beta-pending-${runSuffix}`,
    )
    expect(reconcileOwn.ok).toBe(true)
    if (reconcileOwn.ok) {
      expect(reconcileOwn.data.status).toBe('completed')
      if (reconcileOwn.data.status === 'completed') {
        expect(reconcileOwn.data.result.acquisitionId).toBe(pendingAcqBId)
      }
    }

    const reconcileMissing = await serviceB.checkIdempotentCommandResult!(
      companyBId,
      'create_acquisition_with_items',
      `never-committed-${runSuffix}`,
    )
    expect(reconcileMissing).toEqual({ ok: true, data: { status: 'not_found' } })

    const anonReconcile = await anonClient.rpc('get_idempotent_command_result', {
      p_company_id: companyBId,
      p_command_type: 'create_acquisition_with_items',
      p_idempotency_key: `beta-pending-${runSuffix}`,
    })
    expect(anonReconcile.error).not.toBeNull()

    const anonAbandon = await anonClient.rpc('abandon_idempotent_command', {
      p_company_id: companyBId,
      p_command_type: 'create_acquisition_with_items',
      p_idempotency_key: `beta-pending-${runSuffix}`,
    })
    expect(anonAbandon.error).not.toBeNull()

    const unlinkedSummary = await unlinkedClient.rpc('list_company_acquisitions_summary', {
      p_company_id: companyAId,
      p_limit: 50,
      p_offset: 0,
    })
    expect(unlinkedSummary.error).toBeNull()
    expect(unlinkedSummary.data).toEqual([])

    const revokedSummary = await revokedClient.rpc('list_company_acquisitions_summary', {
      p_company_id: companyAId,
      p_limit: 50,
      p_offset: 0,
    })
    expect(revokedSummary.error).toBeNull()
    expect(revokedSummary.data).toEqual([])

    // Evita aviso de variável não lida
    expect(ownerBUserId).toBeTruthy()
  })

  it('preserva dígitos de SKU após 9.999 com SKU pré-existente e concorrência (regressão P1)', async () => {
    const skuRunSuffix = `${runSuffix}-sku`
    const skuOwnerEmail = `est01-sku-${skuRunSuffix}@exemplo.invalid`
    const provisionedSku = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: skuOwnerEmail,
      password,
      companyName: `Empresa SKU 10k ${skuRunSuffix}`,
    })

    const skuClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await skuClient.auth.signInWithPassword({ email: skuOwnerEmail, password })).error).toBeNull()
    const skuService = createSupabaseAcquisitionsService(skuClient)

    // Cria unidade inicial antes da transição (GPU-0001) e unidade com SKU pré-existente GPU-10000
    const initial = await skuService.createAcquisition({
      companyId: provisionedSku.company.id,
      idempotencyKey: `sku-init-${skuRunSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Inicial SKU',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(200),
      allocationMode: 'manual',
      items: [
        { title: 'GPU Base', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(100) },
        {
          title: 'GPU Pré-Existente 10000',
          category: 'GPU',
          sku: 'GPU-10000',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(100),
        },
      ],
    })
    expect(initial.ok).toBe(true)
    if (!initial.ok) return
    expect(initial.data.items[0]!.sku).toBe('GPU-0001')
    expect(initial.data.items[1]!.sku).toBe('GPU-10000')

    // Avança contador interno para 9.999 e testa transição + salto de SKU pré-existente + concorrência
    await pgAdmin.query(
      `
        insert into internal.company_sku_counters (company_id, last_number)
        values ($1, 9999)
        on conflict (company_id) do update set last_number = 9999
      `,
      [provisionedSku.company.id],
    )

    const [conc1, conc2] = await Promise.all([
      skuService.createAcquisition({
        companyId: provisionedSku.company.id,
        idempotencyKey: `sku-10k-a-${skuRunSuffix}`,
        acquisitionType: 'single_item',
        title: 'GPU Transição A',
        competenceDate: '2026-12-10',
        contractedAmountCents: parseMoneyCents(100),
        allocationMode: 'manual',
        items: [{ title: 'GPU 10k A', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(100) }],
      }),
      skuService.createAcquisition({
        companyId: provisionedSku.company.id,
        idempotencyKey: `sku-10k-b-${skuRunSuffix}`,
        acquisitionType: 'single_item',
        title: 'GPU Transição B',
        competenceDate: '2026-12-10',
        contractedAmountCents: parseMoneyCents(100),
        allocationMode: 'manual',
        items: [{ title: 'GPU 10k B', category: 'GPU', condition: 'used', allocated_cost_cents: parseMoneyCents(100) }],
      }),
    ])

    expect(conc1.ok).toBe(true)
    expect(conc2.ok).toBe(true)
    if (!conc1.ok || !conc2.ok) return

    const generatedSkus = [conc1.data.items[0]!.sku, conc2.data.items[0]!.sku].sort()
    // Pulou GPU-10000 (já existente) e gerou 5 dígitos completos (GPU-10001 e GPU-10002), sem truncar para GPU-1000!
    expect(generatedSkus).toEqual(['GPU-10001', 'GPU-10002'])

    // Confirma que GPU-0001 e GPU-10000 pré-existentes continuam intactos
    const allSkus = await pgAdmin.query<{ sku: string }>(
      `select sku from public.inventory_items where company_id = $1 order by sku asc`,
      [provisionedSku.company.id],
    )
    expect(allSkus.rows.map((r) => r.sku)).toEqual([
      'GPU-0001',
      'GPU-10000',
      'GPU-10001',
      'GPU-10002',
    ])
  })

  it('retorna contagens e totais completos acima de 1.000 unidades (legado e lotes válidos) e acima de 1.000 aquisições sem truncamento (regressão P1)', async () => {
    const scaleSuffix = `${runSuffix}-scale`
    const scaleEmail = `est01-scale-${scaleSuffix}@exemplo.invalid`
    const provisionedScale = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: scaleEmail,
      password,
      companyName: `Empresa Escala >1000 ${scaleSuffix}`,
    })
    const scaleCompanyId = provisionedScale.company.id
    const scaleUserId = provisionedScale.userId

    const scaleClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await scaleClient.auth.signInWithPassword({ email: scaleEmail, password })).error).toBeNull()
    const scaleService = createSupabaseAcquisitionsService(scaleClient)

    // 1. Fixture legada com 1.001 unidades de 1 centavo em uma mesma aquisição
    const legacyAcqRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.acquisitions (
          company_id, acquisition_type, title, competence_date, contracted_amount_cents,
          cost_allocation_method, cost_allocated_at, source_system, recorded_by_source, created_by
        )
        values (
          $1, 'lot', 'Lote Legado 1001 Unidades', '2026-12-01', 1001,
          'manual', now(), 'migration', 'migration', null
        )
        returning id
      `,
      [scaleCompanyId],
    )
    const legacy1001Id = legacyAcqRes.rows[0]!.id

    await pgAdmin.query(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title,
          allocated_cost_cents, recorded_by_source, created_by
        )
        select
          $1,
          $2,
          'LEG-' || lpad(gs::text, 4, '0'),
          'Peca',
          'Unidade Legada ' || gs,
          1,
          'migration',
          null
        from generate_series(1, 1001) as gs
      `,
      [scaleCompanyId, legacy1001Id],
    )

    // 2. Mais de 1.000 unidades distribuídas em 6 lotes válidos (6 x 200 = 1.200 unidades)
    const validLotIds: string[] = []
    for (let lotIdx = 1; lotIdx <= 6; lotIdx += 1) {
      const lotItems = Array.from({ length: 200 }, (_, i) => ({
        title: `Peca Lote ${lotIdx} #${i + 1}`,
        category: 'RAM',
        condition: 'used' as const,
        allocated_cost_cents: parseMoneyCents(10),
      }))
      const createdLot = await scaleService.createAcquisition({
        companyId: scaleCompanyId,
        idempotencyKey: `scale-lot-${lotIdx}-${scaleSuffix}`,
        acquisitionType: 'lot',
        title: `Lote Válido 200u #${lotIdx}`,
        competenceDate: '2026-12-05',
        contractedAmountCents: parseMoneyCents(2000),
        allocationMode: 'manual',
        items: lotItems,
      })
      expect(createdLot.ok).toBe(true)
      if (createdLot.ok) {
        validLotIds.push(createdLot.data.acquisitionId)
      }
    }

    // 3. Mais de 1.000 aquisições na empresa (+998 aquisições sintéticas -> total 1.005 aquisições)
    await pgAdmin.query(
      `
        insert into public.acquisitions (
          company_id, acquisition_type, title, competence_date, contracted_amount_cents,
          recorded_by_source, created_by
        )
        select
          $1,
          'single_item',
          'Aquisicao Paginacao #' || gs,
          '2026-11-01',
          500,
          'user',
          $2
        from generate_series(1, 998) as gs
      `,
      [scaleCompanyId, scaleUserId],
    )

    // Confere página paginada da lista (totalCount = 1005, hasMore = true)
    const firstPage = await scaleService.listAcquisitionsPage!(scaleCompanyId, {
      limit: 50,
      offset: 0,
    })
    expect(firstPage.ok).toBe(true)
    if (!firstPage.ok) return
    expect(firstPage.data.totalCount).toBe(1005)
    expect(firstPage.data.items).toHaveLength(50)
    expect(firstPage.data.hasMore).toBe(true)

    // Confere leitura completa paginada de todas as 1.005 aquisições
    const allAcqs = await scaleService.listAcquisitions(scaleCompanyId)
    expect(allAcqs.ok).toBe(true)
    if (!allAcqs.ok) return
    expect(allAcqs.data).toHaveLength(1005)

    // Confere totais da fixture legada (1.001 unidades e 1.001 centavos) na LISTA e no DETALHE
    const legacySummary = allAcqs.data.find((s) => s.acquisition.id === legacy1001Id)
    expect(legacySummary).toBeDefined()
    expect(legacySummary?.itemCount).toBe(1001)
    expect(legacySummary?.allocatedSumCents).toBe(1001)
    expect(legacySummary?.allocationStatus).toBe('allocated')

    const legacyDetail = await scaleService.getAcquisitionDetail(scaleCompanyId, legacy1001Id)
    expect(legacyDetail.ok).toBe(true)
    if (!legacyDetail.ok) return
    expect(legacyDetail.data.items).toHaveLength(1001)
    expect(legacyDetail.data.allocatedSumCents).toBe(1001)

    // Confere que TODOS os 6 lotes válidos (1.200 unidades no total) têm 200 unidades e 2.000 centavos exatos na lista
    for (const lotId of validLotIds) {
      const found = allAcqs.data.find((s) => s.acquisition.id === lotId)
      expect(found?.itemCount).toBe(200)
      expect(found?.allocatedSumCents).toBe(2000)
    }

    // Isolamento: Owner A (outra empresa) continua vendo 0 registros da Empresa Escala
    const crossList = await createSupabaseAcquisitionsService(ownerAClient).listAcquisitions(
      scaleCompanyId,
    )
    expect(crossList).toEqual({ ok: true, data: [] })
  })

  it('coordena consulta durante transação em curso e impede gravação atrasada após abandono no servidor em aquisição e alocação (regressão P1)', async () => {
    const serviceA = createSupabaseAcquisitionsService(ownerAClient)
    const inFlightKey = `inflight-acq-${runSuffix}`

    // 1. Transação ainda em curso (segurando o advisory lock da chave antes do COMMIT)
    const txConn = new PgClient({ connectionString: databaseUrl })
    await txConn.connect()
    try {
      await txConn.query('begin')
      await txConn.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerAUserId])
      const txInsert = await txConn.query<{
        replayed: boolean
        execution_id: string
        response_payload: { acquisition_id: string }
      }>(
        `
          select replayed, execution_id, response_payload
          from public.create_acquisition_with_items(
            $1, $2, 'single_item', 'Compra Em Curso Lock', '2026-12-10',
            50000, 'manual', $3::jsonb, null
          )
        `,
        [
          companyAId,
          inFlightKey,
          JSON.stringify([
            { title: 'GPU Em Curso', category: 'GPU', condition: 'used', allocated_cost_cents: 50000 },
          ]),
        ],
      )
      expect(txInsert.rows[0]?.replayed).toBe(false)
      const committedAcqId = txInsert.rows[0]!.response_payload.acquisition_id

      // Consulta de recibo ENQUANTO a transação ainda não concluiu -> DEVE retornar 'in_progress'
      const duringTxCheck = await serviceA.checkIdempotentCommandResult!(
        companyAId,
        'create_acquisition_with_items',
        inFlightKey,
      )
      expect(duringTxCheck).toEqual({ ok: true, data: { status: 'in_progress' } })

      // Abandono chamado enquanto a transação está em curso aguarda o lock e devolve 'completed' após COMMIT!
      const abandonPromise = serviceA.abandonIdempotentCommand!(
        companyAId,
        'create_acquisition_with_items',
        inFlightKey,
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      await txConn.query('commit')

      const abandonAfterCommit = await abandonPromise
      expect(abandonAfterCommit.ok).toBe(true)
      if (abandonAfterCommit.ok) {
        expect(abandonAfterCommit.data.outcome).toBe('completed')
        if (abandonAfterCommit.data.outcome === 'completed') {
          expect(abandonAfterCommit.data.result.acquisitionId).toBe(committedAcqId)
        }
      }
    } finally {
      await txConn.query('rollback').catch(() => undefined)
      await txConn.end()
    }

    // 2. Abandono explícito antes da chegada atrasada da aquisição -> tentativa atrasada rejeitada com P0410 sem gravar
    const beforeDelayed = await countCompanyRows(companyAId)
    const delayedAcqKey = `delayed-acq-${runSuffix}`

    const abandonRes = await serviceA.abandonIdempotentCommand!(
      companyAId,
      'create_acquisition_with_items',
      delayedAcqKey,
    )
    expect(abandonRes).toEqual({ ok: true, data: { outcome: 'abandoned' } })

    const checkAbandoned = await serviceA.checkIdempotentCommandResult!(
      companyAId,
      'create_acquisition_with_items',
      delayedAcqKey,
    )
    expect(checkAbandoned).toEqual({ ok: true, data: { status: 'abandoned' } })

    const delayedArrival = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: delayedAcqKey,
      acquisitionType: 'single_item',
      title: 'Compra Atrasada Deve Ser Bloqueada',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(25000),
      allocationMode: 'manual',
      items: [
        { title: 'SSD Atrasado', category: 'SSD', condition: 'used', allocated_cost_cents: parseMoneyCents(25000) },
      ],
    })
    expect(delayedArrival.ok).toBe(false)
    if (!delayedArrival.ok) {
      expect(delayedArrival.code).toBe('command_abandoned')
    }

    const afterDelayed = await countCompanyRows(companyAId)
    expect(afterDelayed.acquisitions).toBe(beforeDelayed.acquisitions)
    expect(afterDelayed.items).toBe(beforeDelayed.items)
    expect(afterDelayed.events).toBe(beforeDelayed.events)

    // 3. Mesmo contrato para conclusão da primeira alocação pendente:
    //    - consulta durante transação em curso -> 'in_progress'
    //    - abandono antes de chegada atrasada -> rejeita chegada atrasada com P0410 sem alocar
    const pendForAbandon = await serviceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `pend-abandon-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Pendente Para Abandono de Alocação',
      competenceDate: '2026-12-10',
      contractedAmountCents: parseMoneyCents(100),
      allocationMode: 'pending',
      items: [
        { title: 'Item A', category: 'RAM', condition: 'used' },
        { title: 'Item B', category: 'RAM', condition: 'used' },
      ],
    })
    expect(pendForAbandon.ok).toBe(true)
    if (!pendForAbandon.ok) return

    const delayedAllocKey = `delayed-alloc-${runSuffix}`
    const abandonAllocRes = await serviceA.abandonIdempotentCommand!(
      companyAId,
      'complete_acquisition_cost_allocation',
      delayedAllocKey,
    )
    expect(abandonAllocRes).toEqual({ ok: true, data: { outcome: 'abandoned' } })

    const delayedAllocArrival = await serviceA.completeInitialCostAllocation({
      companyId: companyAId,
      idempotencyKey: delayedAllocKey,
      acquisitionId: pendForAbandon.data.acquisitionId,
      allocationMode: 'proportional',
      allocations: pendForAbandon.data.items.map((item) => ({
        item_id: item.id,
        allocation_weight: 1,
      })),
    })
    expect(delayedAllocArrival.ok).toBe(false)
    if (!delayedAllocArrival.ok) {
      expect(delayedAllocArrival.code).toBe('command_abandoned')
    }

    // Aquisição continua pendente (nenhum item foi alocado pela chegada atrasada)
    const detailStillPending = await serviceA.getAcquisitionDetail(
      companyAId,
      pendForAbandon.data.acquisitionId,
    )
    expect(detailStillPending.ok).toBe(true)
    if (detailStillPending.ok) {
      expect(detailStillPending.data.allocationStatus).toBe('pending')
      expect(detailStillPending.data.items.every((i) => i.allocated_cost_cents === null)).toBe(true)
    }

    // Transação em curso na conclusão de alocação -> consulta retorna 'in_progress'
    const inFlightAllocKey = `inflight-alloc-${runSuffix}`
    const allocTxConn = new PgClient({ connectionString: databaseUrl })
    await allocTxConn.connect()
    try {
      await allocTxConn.query('begin')
      await allocTxConn.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerAUserId])
      await allocTxConn.query(
        `
          select * from public.complete_acquisition_cost_allocation(
            $1, $2, $3, 'proportional', $4::jsonb
          )
        `,
        [
          companyAId,
          inFlightAllocKey,
          pendForAbandon.data.acquisitionId,
          JSON.stringify(
            pendForAbandon.data.items.map((item) => ({ item_id: item.id, allocation_weight: 1 })),
          ),
        ],
      )

      const allocInProgressCheck = await serviceA.checkIdempotentCommandResult!(
        companyAId,
        'complete_acquisition_cost_allocation',
        inFlightAllocKey,
      )
      expect(allocInProgressCheck).toEqual({ ok: true, data: { status: 'in_progress' } })

      await allocTxConn.query('commit')

      const allocAfterCommitCheck = await serviceA.checkIdempotentCommandResult!(
        companyAId,
        'complete_acquisition_cost_allocation',
        inFlightAllocKey,
      )
      expect(allocAfterCommitCheck.ok).toBe(true)
      if (allocAfterCommitCheck.ok) {
        expect(allocAfterCommitCheck.data.status).toBe('completed')
      }
    } finally {
      await allocTxConn.query('rollback').catch(() => undefined)
      await allocTxConn.end()
    }
  })
})
