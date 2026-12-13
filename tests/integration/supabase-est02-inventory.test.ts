import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { DEFAULT_INVENTORY_QUERY, extractPriceHistory } from '../../src/domain/inventory'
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

describe('EST-02 · Consulta de estoque, filtros, totais, preço anunciado, concorrência e isolamento no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `est02-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `est02-owner-b-${runSuffix}@exemplo.invalid`
  const ownerPagEmail = `est02-owner-pag-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `est02-sem-vinculo-${runSuffix}@exemplo.invalid`
  const revokedEmail = `est02-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaEst02!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let ownerPagClient: SupabaseClient
  let unlinkedClient: SupabaseClient
  let revokedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let companyPagId = ''
  let ownerAUserId = ''
  let ownerPagUserId = ''
  let revokedUserId = ''

  let acqA1Id = ''
  let acqA2Id = ''
  let acqBId = ''
  let itemA1Id = ''
  let itemA2Id = ''
  let itemSoldId = ''
  let itemBId = ''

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
      companyName: `Empresa Alfa EST02 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta EST02 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id

    const provisionedPag = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerPagEmail,
      password,
      companyName: `Empresa Paginacao EST02 ${runSuffix}`,
    })
    companyPagId = provisionedPag.company.id
    ownerPagUserId = provisionedPag.userId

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

    ownerPagClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await ownerPagClient.auth.signInWithPassword({ email: ownerPagEmail, password })).error).toBeNull()

    unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await unlinkedClient.auth.signInWithPassword({ email: unlinkedEmail, password })).error).toBeNull()

    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    expect((await revokedClient.auth.signInWithPassword({ email: revokedEmail, password })).error).toBeNull()

    anonClient = createPublicClient(supabaseUrl, publishableKey)

    // Cria aquisições reais via fluxo EST-01 para Company A e Company B
    const acqServiceA = createSupabaseAcquisitionsService(ownerAClient)
    const acqA1 = await acqServiceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est02-seed-a1-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote GPUs Alfa',
      competenceDate: '2026-12-01',
      contractedAmountCents: parseMoneyCents(400000),
      allocationMode: 'manual',
      items: [
        {
          title: 'RTX 4070 Dual OC',
          category: 'GPU',
          sku: 'ALFA-GPU-001',
          brand: 'ASUS',
          model: 'RTX 4070',
          condition: 'like_new',
          allocated_cost_cents: parseMoneyCents(200000),
          listed_price_cents: parseMoneyCents(260000),
        },
        {
          title: 'RTX 4070 Dual OC',
          category: 'GPU',
          sku: 'ALFA-GPU-002',
          brand: 'ASUS',
          model: 'RTX 4070',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(200000),
          listed_price_cents: parseMoneyCents(245000),
        },
      ],
    })
    expect(acqA1.ok).toBe(true)
    if (!acqA1.ok) throw new Error(acqA1.message)
    acqA1Id = acqA1.data.acquisitionId
    itemA1Id = acqA1.data.items[0]!.id
    itemA2Id = acqA1.data.items[1]!.id

    // Segunda aquisição com alocação pendente (custo pendente) e item com preço zero e preço ausente
    const acqA2 = await acqServiceA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `est02-seed-a2-${runSuffix}`,
      acquisitionType: 'kit',
      title: 'Kit Memorias Pendente',
      competenceDate: '2026-12-05',
      contractedAmountCents: parseMoneyCents(50000),
      allocationMode: 'pending',
      items: [
        {
          title: 'Memoria DDR5 32GB',
          category: 'Memória RAM',
          sku: 'ALFA-RAM-001',
          brand: 'Corsair',
          model: 'Vengeance 6000',
          condition: 'new_sealed',
          listed_price_cents: parseMoneyCents(0),
        },
        {
          title: 'Fonte Modular 850W para GPU',
          category: 'Fonte',
          sku: 'ALFA-PSU-001',
          brand: 'Seasonic',
          model: 'Focus GX-850',
          condition: 'defective',
          listed_price_cents: null,
        },
      ],
    })
    expect(acqA2.ok).toBe(true)
    if (!acqA2.ok) throw new Error(acqA2.message)
    acqA2Id = acqA2.data.acquisitionId

    // Ajusta status operacionais diversos e adiciona unidades extras em Company A para validar
    // físico vs disponível, saídas (sold/traded/discarded), custo desconhecido e idade desconhecida.
    await pgAdmin.query(
      `
        update public.inventory_items
        set operational_status = 'available'
        where company_id = $1 and id = $2
      `,
      [companyAId, itemA1Id],
    )
    await pgAdmin.query(
      `
        update public.inventory_items
        set operational_status = 'reserved'
        where company_id = $1 and id = $2
      `,
      [companyAId, itemA2Id],
    )
    await pgAdmin.query(
      `
        update public.inventory_items
        set operational_status = 'in_maintenance'
        where company_id = $1 and sku = 'ALFA-PSU-001'
      `,
      [companyAId],
    )

    // Insere unidade sem aquisição (origin null), sem data de entrada (idade indisponível),
    // custo desconhecido, devolvida para inspeção (físico mas não disponível)
    await pgAdmin.query(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, brand, model,
          condition, operational_status, entry_date, allocated_cost_cents, listed_price_cents,
          recorded_by_source, created_by
        )
        values (
          $1, null, 'ALFA-NO-DATE-1', 'SSD', 'SSD NVMe 1TB 100%_Literal', 'Samsung', '980 PRO',
          'unknown', 'returned_for_inspection', null, null, null, 'user', $2
        )
      `,
      [companyAId, ownerAUserId],
    )

    // Insere 3 unidades de saída (sold, traded, discarded) — devem ficar fora de físico e disponível
    const exitedRes = await pgAdmin.query<{ id: string; sku: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, brand, model,
          condition, operational_status, entry_date, allocated_cost_cents, listed_price_cents,
          recorded_by_source, created_by
        )
        values
          ($1, $2, 'ALFA-SOLD-1', 'CPU', 'Ryzen 7 7800X3D', 'AMD', '7800X3D', 'used', 'sold', '2026-12-01', 0, 190000, 'user', $3),
          ($1, $2, 'ALFA-TRADED-1', 'CPU', 'Core i5 13600K', 'Intel', '13600K', 'used', 'traded', '2026-12-01', 100000, 140000, 'user', $3),
          ($1, $2, 'ALFA-DISC-1', 'Placa-mãe', 'B550 Queimada', 'MSI', 'B550M', 'defective', 'discarded', '2026-12-01', 50000, null, 'user', $3)
        returning id, sku
      `,
      [companyAId, acqA1Id, ownerAUserId],
    )
    itemSoldId = exitedRes.rows.find((r) => r.sku === 'ALFA-SOLD-1')!.id

    // Registra evento de saída com data para ALFA-SOLD-1 (idade conhecida = 4 dias)
    await pgAdmin.query(
      `
        insert into public.inventory_item_events (
          company_id, item_id, acquisition_id, event_type, previous_status, new_status,
          business_date, actor_user_id, actor_source, summary, details
        )
        values ($1, $2, $3, 'sold', 'available', 'sold', '2026-12-05', $4, 'user', 'Venda registrada', '{}'::jsonb)
      `,
      [companyAId, itemSoldId, acqA1Id, ownerAUserId],
    )

    // Cria aquisição e unidade em Company B para teste de isolamento
    const acqServiceB = createSupabaseAcquisitionsService(ownerBClient)
    const acqB = await acqServiceB.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `est02-seed-b1-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Aquisicao Secreta Beta',
      competenceDate: '2026-12-03',
      contractedAmountCents: parseMoneyCents(300000),
      allocationMode: 'manual',
      items: [
        {
          title: 'RTX 4090 Exclusiva Beta',
          category: 'GPU',
          sku: 'BETA-GPU-001',
          brand: 'MSI',
          model: 'Suprim X',
          condition: 'new_open_box',
          allocated_cost_cents: parseMoneyCents(300000),
          listed_price_cents: parseMoneyCents(450000),
        },
      ],
    })
    expect(acqB.ok).toBe(true)
    if (!acqB.ok) throw new Error(acqB.message)
    acqBId = acqB.data.acquisitionId
    itemBId = acqB.data.items[0]!.id
  }, 60000)

  afterAll(async () => {
    await ownerAClient?.auth.signOut().catch(() => undefined)
    await ownerBClient?.auth.signOut().catch(() => undefined)
    await ownerPagClient?.auth.signOut().catch(() => undefined)
    await unlinkedClient?.auth.signOut().catch(() => undefined)
    await revokedClient?.auth.signOut().catch(() => undefined)
    await pgAdmin?.end().catch(() => undefined)
  })

  it('critério 1 e 2: busca por modelo, marca, categoria e SKU, distingue unidades idênticas, filtra combinações e calcula físico vs disponível + ausências', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)

    // Total sem filtros na Company A:
    // 8 itens no total:
    // - ALFA-GPU-001: available (físico + disponível)
    // - ALFA-GPU-002: reserved (físico, fora do disponível)
    // - ALFA-RAM-001: pending_inspection (físico, fora do disponível; custo pendente; preço 0)
    // - ALFA-PSU-001: in_maintenance (físico, fora do disponível; custo pendente; preço null)
    // - ALFA-NO-DATE-1: returned_for_inspection (físico, fora do disponível; custo unknown; preço null; idade indisponível)
    // - ALFA-SOLD-1: sold (fora dos dois; custo 0 declarado; idade conhecida 4 dias)
    // - ALFA-TRADED-1: traded (fora dos dois; saída sem evento -> idade indisponível)
    // - ALFA-DISC-1: discarded (fora dos dois; preço null; saída sem evento -> idade indisponível)
    const allRes = await serviceA.queryInventory(companyAId, DEFAULT_INVENTORY_QUERY)
    expect(allRes.ok).toBe(true)
    if (!allRes.ok) throw new Error(allRes.message)

    expect(allRes.data.company).toEqual({
      total: 8,
      physical: 5,
      available: 1,
      costMissing: 3,
      priceMissing: 3,
      ageUnavailable: 3,
    })
    expect(allRes.data.filtered).toEqual(allRes.data.company)
    expect(allRes.data.timezone).toBe('America/Sao_Paulo')

    // Duas unidades idênticas com SKUs distintos encontradas por modelo, marca e categoria
    const byModel = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'RTX 4070',
    })
    expect(byModel.ok).toBe(true)
    if (!byModel.ok) throw new Error(byModel.message)
    expect(byModel.data.items.map((r) => r.item.sku).sort()).toEqual(['ALFA-GPU-001', 'ALFA-GPU-002'])
    expect(byModel.data.filtered.physical).toBe(2)
    expect(byModel.data.filtered.available).toBe(1)
    expect(byModel.data.company.total).toBe(8)

    // Busca por marca
    const byBrand = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'Corsair',
    })
    expect(byBrand.ok && byBrand.data.items.map((r) => r.item.sku)).toEqual(['ALFA-RAM-001'])

    // Busca por categoria
    const byCategory = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'Fonte',
    })
    expect(byCategory.ok && byCategory.data.items.map((r) => r.item.sku)).toEqual(['ALFA-PSU-001'])

    // Busca por SKU específico (distingue unidades idênticas)
    const bySku = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'ALFA-GPU-002',
    })
    expect(bySku.ok && bySku.data.items.map((r) => r.item.sku)).toEqual(['ALFA-GPU-002'])

    // Escapamento literal de % e _ no ILIKE
    const literalWildcard = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: '100%_',
    })
    expect(literalWildcard.ok && literalWildcard.data.items.map((r) => r.item.sku)).toEqual([
      'ALFA-NO-DATE-1',
    ])

    // Filtro por preço zero declarado (nunca confunde com ausente!)
    const zeroPrice = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      priceMode: 'zero',
    })
    expect(zeroPrice.ok).toBe(true)
    if (!zeroPrice.ok) throw new Error(zeroPrice.message)
    expect(zeroPrice.data.items.map((r) => r.item.sku)).toEqual(['ALFA-RAM-001'])
    expect(zeroPrice.data.items[0]?.item.listed_price_cents).toBe(0)
    expect(zeroPrice.data.items[0]?.costState).toBe('pending')

    // Filtro por preço ausente (nunca inclui zero!)
    const missingPrice = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      priceMode: 'missing',
    })
    expect(missingPrice.ok).toBe(true)
    if (!missingPrice.ok) throw new Error(missingPrice.message)
    expect(missingPrice.data.items.map((r) => r.item.sku).sort()).toEqual([
      'ALFA-DISC-1',
      'ALFA-NO-DATE-1',
      'ALFA-PSU-001',
    ])

    // Filtro por origem acqA2Id (kit pendente) e opções de origem
    const originOpts = await serviceA.listOriginOptions(companyAId)
    expect(originOpts.ok).toBe(true)
    if (originOpts.ok) {
      expect(originOpts.data.map((o) => o.id)).toContain(acqA2Id)
    }
    const byOriginA2 = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      origin: acqA2Id,
    })
    expect(byOriginA2.ok && byOriginA2.data.items.map((r) => r.item.sku).sort()).toEqual([
      'ALFA-PSU-001',
      'ALFA-RAM-001',
    ])

    // Filtro por faixa de preço combinada com origem e condição
    const combined = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      origin: acqA1Id,
      condition: 'like_new',
      status: 'available',
      priceMode: 'range',
      priceMinCents: parseMoneyCents(250000),
      priceMaxCents: parseMoneyCents(270000),
    })
    expect(combined.ok && combined.data.items.map((r) => r.item.sku)).toEqual(['ALFA-GPU-001'])

    // Filtro por idade indisponível + sem aquisição vinculada
    const unknownAgeNoOrigin = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      origin: 'none',
      ageMode: 'unavailable',
    })
    expect(unknownAgeNoOrigin.ok).toBe(true)
    if (!unknownAgeNoOrigin.ok) throw new Error(unknownAgeNoOrigin.message)
    expect(unknownAgeNoOrigin.data.items.map((r) => r.item.sku)).toEqual(['ALFA-NO-DATE-1'])
    expect(unknownAgeNoOrigin.data.items[0]?.ageState).toBe('no_entry_date')
    expect(unknownAgeNoOrigin.data.items[0]?.ageDays).toBeNull()
    expect(unknownAgeNoOrigin.data.items[0]?.costState).toBe('unknown')

    // Verifica item vendido com custo zero declarado e idade calculada até data de saída (4 dias)
    const soldRes = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      status: 'sold',
    })
    expect(soldRes.ok).toBe(true)
    if (!soldRes.ok) throw new Error(soldRes.message)
    expect(soldRes.data.items[0]?.item.allocated_cost_cents).toBe(0)
    expect(soldRes.data.items[0]?.costState).toBe('declared')
    expect(soldRes.data.items[0]?.ageDays).toBe(4)
    expect(soldRes.data.filtered.physical).toBe(0)
    expect(soldRes.data.filtered.available).toBe(0)

    // Filtro sem resultados (vazio) preserva contagem da empresa
    const emptyRes = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'NAO-EXISTE-999',
    })
    expect(emptyRes.ok).toBe(true)
    if (!emptyRes.ok) throw new Error(emptyRes.message)
    expect(emptyRes.data.items).toHaveLength(0)
    expect(emptyRes.data.filtered.total).toBe(0)
    expect(emptyRes.data.company.total).toBe(8)
  })

  it('filtra por categoria exata antes de paginar e mantém os totais da empresa e o isolamento', async () => {
    const service = createSupabaseInventoryService(ownerAClient, 1)
    const query = { ...DEFAULT_INVENTORY_QUERY, category: ' gpu ', sort: 'sku_asc' as const }

    const textOnly = await createSupabaseInventoryService(ownerAClient).queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'GPU',
    })
    expect(textOnly.ok && textOnly.data.items.map(({ item }) => item.sku)).toContain('ALFA-PSU-001')

    const first = await service.queryInventory(companyAId, query)
    const second = await service.queryInventory(companyAId, { ...query, page: 1 })
    expect(first.ok && first.data.items.map(({ item }) => item.sku)).toEqual(['ALFA-GPU-001'])
    expect(second.ok && second.data.items.map(({ item }) => item.sku)).toEqual(['ALFA-GPU-002'])
    expect(first.ok && first.data.filtered.total).toBe(2)
    expect(first.ok && first.data.company.total).toBe(8)

    const combined = await service.queryInventory(companyAId, { ...query, search: 'Fonte' })
    expect(combined.ok && combined.data.filtered.total).toBe(0)

    const crossCompany = await service.queryInventory(companyBId, query)
    const anonymous = await createSupabaseInventoryService(anonClient).queryInventory(companyAId, query)
    expect(crossCompany).toMatchObject({ ok: false, code: 'forbidden' })
    expect(anonymous).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('critério 1: pagina além do limite de 1000 linhas do PostgREST com ordenação estável e contagem exata', async () => {
    const totalInserted = 1050
    await pgAdmin.query(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, brand, model,
          condition, operational_status, entry_date, allocated_cost_cents, listed_price_cents,
          recorded_by_source, created_by
        )
        select
          $1,
          null,
          'PAG-' || lpad(gs::text, 4, '0'),
          'GPU',
          'Unidade Paginacao ' || lpad(gs::text, 4, '0'),
          'MarcaPag',
          'ModeloPag',
          'used',
          case when gs % 2 = 0 then 'available' else 'reserved' end,
          '2026-12-01'::date,
          10000,
          15000 + gs,
          'user',
          $2
        from generate_series(1, $3) as gs
      `,
      [companyPagId, ownerPagUserId, totalInserted],
    )

    const pagService = createSupabaseInventoryService(ownerPagClient, 25)

    const firstPage = await pagService.queryInventory(companyPagId, {
      ...DEFAULT_INVENTORY_QUERY,
      sort: 'sku_asc',
      page: 0,
    })
    expect(firstPage.ok).toBe(true)
    if (!firstPage.ok) throw new Error(firstPage.message)
    expect(firstPage.data.filtered.total).toBe(totalInserted)
    expect(firstPage.data.filtered.physical).toBe(totalInserted)
    expect(firstPage.data.filtered.available).toBe(525)
    expect(firstPage.data.pageCount).toBe(42)
    expect(firstPage.data.items[0]?.item.sku).toBe('PAG-0001')

    // Página 41 (zero-based) contém itens 1026..1050 — além do limite padrão 1000 da API PostgREST
    const lastPage = await pagService.queryInventory(companyPagId, {
      ...DEFAULT_INVENTORY_QUERY,
      sort: 'sku_asc',
      page: 41,
    })
    expect(lastPage.ok).toBe(true)
    if (!lastPage.ok) throw new Error(lastPage.message)
    expect(lastPage.data.items).toHaveLength(25)
    expect(lastPage.data.items[0]?.item.sku).toBe('PAG-1026')
    expect(lastPage.data.items[24]?.item.sku).toBe('PAG-1050')
  }, 30000)

  it('critério 3: detalhe + origem, alteração transacional de preço, rejeições, concorrência, idempotência, tombstone e invariantes', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)
    const acqServiceA = createSupabaseAcquisitionsService(ownerAClient)

    const beforeDetail = await serviceA.getItemDetail(companyAId, itemA1Id)
    expect(beforeDetail.ok).toBe(true)
    if (!beforeDetail.ok) throw new Error(beforeDetail.message)
    expect(beforeDetail.data.origin?.id).toBe(acqA1Id)
    expect(extractPriceHistory(beforeDetail.data.events)).toHaveLength(0)

    // Navegação item -> aquisição de origem
    const originAcqDetail = await acqServiceA.getAcquisitionDetail(
      companyAId,
      beforeDetail.data.origin!.id,
    )
    expect(originAcqDetail.ok).toBe(true)
    if (originAcqDetail.ok) {
      expect(originAcqDetail.data.acquisition.title).toBe('Lote GPUs Alfa')
    }

    // Rejeições de dados inválidos (preço igual, negativo, item vendido)
    const samePriceRes = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: `est02-same-${runSuffix}`,
      itemId: itemA1Id,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(260000),
    })
    expect(samePriceRes.ok).toBe(false)
    if (!samePriceRes.ok) expect(samePriceRes.code).toBe('unchanged_price')

    const negRpc = await ownerAClient.rpc('change_inventory_item_listed_price', {
      p_company_id: companyAId,
      p_idempotency_key: `est02-neg-${runSuffix}`,
      p_item_id: itemA1Id,
      p_expected_version: 1,
      p_new_listed_price_cents: -100,
    })
    expect(negRpc.error?.code).toBe('22023')

    const soldEdit = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: `est02-sold-${runSuffix}`,
      itemId: itemSoldId,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(180000),
    })
    expect(soldEdit.ok).toBe(false)
    if (!soldEdit.ok) expect(soldEdit.code).toBe('status_locked')

    // Alteração válida + retentativa idempotente sem duplicar eventos
    const key1 = `est02-price-change-1-${runSuffix}`
    const change1 = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: key1,
      itemId: itemA1Id,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(239990),
    })
    expect(change1.ok).toBe(true)
    if (!change1.ok) throw new Error(change1.message)
    expect(change1.data.replayed).toBe(false)
    expect(change1.data.previousListedPriceCents).toBe(260000)
    expect(change1.data.listedPriceCents).toBe(239990)
    expect(change1.data.version).toBe(2)

    // Replay idempotente
    const replay1 = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: key1,
      itemId: itemA1Id,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(239990),
    })
    expect(replay1.ok).toBe(true)
    if (!replay1.ok) throw new Error(replay1.message)
    expect(replay1.data.replayed).toBe(true)
    expect(replay1.data.eventId).toBe(change1.data.eventId)

    // Mesma chave com payload divergente -> conflito de idempotência (P0409)
    const divergent = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: key1,
      itemId: itemA1Id,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(210000),
    })
    expect(divergent.ok).toBe(false)
    if (!divergent.ok) expect(divergent.code).toBe('idempotency_conflict')

    // Reconciliação pelo contrato EST-01
    const recon = await serviceA.checkPriceChange(companyAId, key1)
    expect(recon.ok && recon.data.status === 'completed').toBe(true)

    // Tombstone / abandono impede execução atrasada
    const abandonedKey = `est02-abandoned-${runSuffix}`
    const abandonRes = await serviceA.abandonPriceChange(companyAId, abandonedKey)
    expect(abandonRes.ok && abandonRes.data.outcome === 'abandoned').toBe(true)

    const lateArrival = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: abandonedKey,
      itemId: itemA1Id,
      expectedVersion: 2,
      newListedPriceCents: parseMoneyCents(220000),
    })
    expect(lateArrival.ok).toBe(false)
    if (!lateArrival.ok) expect(lateArrival.code).toBe('command_abandoned')

    // Alteração concorrente contra a mesma versão (v2): exatamente uma vence, outra sofre version_conflict
    const [raceA, raceB] = await Promise.all([
      serviceA.changeListedPrice({
        companyId: companyAId,
        idempotencyKey: `est02-race-a-${runSuffix}`,
        itemId: itemA1Id,
        expectedVersion: 2,
        newListedPriceCents: parseMoneyCents(0),
      }),
      serviceA.changeListedPrice({
        companyId: companyAId,
        idempotencyKey: `est02-race-b-${runSuffix}`,
        itemId: itemA1Id,
        expectedVersion: 2,
        newListedPriceCents: parseMoneyCents(299900),
      }),
    ])
    const successes = [raceA, raceB].filter((r) => r.ok)
    const failures = [raceA, raceB].filter((r) => !r.ok)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    const conflict = failures[0]!
    if (!conflict.ok) {
      expect(conflict.code).toBe('version_conflict')
      expect(conflict.currentVersion).toBe(3)
    }

    // Confere detalhe após alterações: histórico exato, ator = ownerAUserId, custo e status preservados
    const afterDetail = await serviceA.getItemDetail(companyAId, itemA1Id)
    expect(afterDetail.ok).toBe(true)
    if (!afterDetail.ok) throw new Error(afterDetail.message)
    expect(afterDetail.data.row.item.version).toBe(3)
    expect(afterDetail.data.row.item.allocated_cost_cents).toBe(200000)
    expect(afterDetail.data.row.item.operational_status).toBe('available')
    expect(afterDetail.data.row.item.origin_acquisition_id).toBe(acqA1Id)

    const history = extractPriceHistory(afterDetail.data.events)
    expect(history).toHaveLength(2)
    expect(history[1]?.previousCents).toBe(260000)
    expect(history[1]?.newCents).toBe(239990)
    expect(history[1]?.actorUserId).toBe(ownerAUserId)
    expect(history[0]?.previousCents).toBe(239990)
    expect(history[0]?.actorUserId).toBe(ownerAUserId)
  })

  it('critério 4: isola duas empresas e bloqueia visitante (anon), sem vínculo e vínculo revogado', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)
    const serviceB = createSupabaseInventoryService(ownerBClient)
    const serviceUnlinked = createSupabaseInventoryService(unlinkedClient)
    const serviceRevoked = createSupabaseInventoryService(revokedClient)
    const serviceAnon = createSupabaseInventoryService(anonClient)

    // Empresa B só vê seus próprios dados
    const queryB = await serviceB.queryInventory(companyBId, DEFAULT_INVENTORY_QUERY)
    expect(queryB.ok).toBe(true)
    if (!queryB.ok) throw new Error(queryB.message)
    expect(queryB.data.company.total).toBe(1)
    expect(queryB.data.items[0]?.item.sku).toBe('BETA-GPU-001')

    // Empresa A tentando consultar Empresa B -> forbidden (42501)
    const crossQuery = await serviceA.queryInventory(companyBId, DEFAULT_INVENTORY_QUERY)
    expect(crossQuery.ok).toBe(false)
    if (!crossQuery.ok) expect(crossQuery.code).toBe('forbidden')

    // Empresa A tentando abrir detalhe do item da Empresa B usando companyAId -> not_found
    const crossDetail = await serviceA.getItemDetail(companyAId, itemBId)
    expect(crossDetail.ok).toBe(false)
    if (!crossDetail.ok) expect(crossDetail.code).toBe('not_found')

    // Empresa A tentando alterar preço de item da Empresa B (usando companyBId ou companyAId)
    const crossChange1 = await serviceA.changeListedPrice({
      companyId: companyBId,
      idempotencyKey: `est02-cross-1-${runSuffix}`,
      itemId: itemBId,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(100),
    })
    expect(crossChange1.ok).toBe(false)
    if (!crossChange1.ok) expect(crossChange1.code).toBe('forbidden')

    const crossChange2 = await serviceA.changeListedPrice({
      companyId: companyAId,
      idempotencyKey: `est02-cross-2-${runSuffix}`,
      itemId: itemBId,
      expectedVersion: 1,
      newListedPriceCents: parseMoneyCents(100),
    })
    expect(crossChange2.ok).toBe(false)
    if (!crossChange2.ok) expect(crossChange2.code).toBe('not_found')

    // Empresa A filtrando por acqBId não vaza dados
    const crossOriginFilter = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      origin: acqBId,
    })
    expect(crossOriginFilter.ok && crossOriginFilter.data.items).toHaveLength(0)

    // Visitante (anon), sem vínculo e revogado bloqueados em consulta, detalhe, comando e reconciliação
    for (const blockedService of [serviceAnon, serviceUnlinked, serviceRevoked]) {
      const qRes = await blockedService.queryInventory(companyAId, DEFAULT_INVENTORY_QUERY)
      expect(qRes.ok).toBe(false)
      if (!qRes.ok) expect(qRes.code).toBe('forbidden')

      const cRes = await blockedService.changeListedPrice({
        companyId: companyAId,
        idempotencyKey: `est02-blocked-${Math.random()}`,
        itemId: itemA1Id,
        expectedVersion: 1,
        newListedPriceCents: parseMoneyCents(12345),
      })
      expect(cRes.ok).toBe(false)
      if (!cRes.ok) expect(cRes.code).toBe('forbidden')

      const rRes = await blockedService.checkPriceChange(companyAId, 'any-key')
      expect(rRes.ok).toBe(false)
      if (!rRes.ok) expect(rRes.code).toBe('forbidden')

      const abRes = await blockedService.abandonPriceChange(companyAId, 'any-key')
      expect(abRes.ok).toBe(false)
      if (!abRes.ok) expect(abRes.code).toBe('forbidden')
    }

    // Confirma que escrita direta em inventory_items continua bloqueada para authenticated
    const directUpdate = await ownerAClient
      .from('inventory_items')
      .update({ listed_price_cents: 1 })
      .eq('id', itemA1Id)
    expect(directUpdate.error).not.toBeNull()
  })

  it('regressão P1 (CA-14): data de saída futura retorna idade indisponível em detalhe, filtros e totais preservando saída passada válida', async () => {
    const serviceA = createSupabaseInventoryService(ownerAClient)

    // Insere unidade vendida com entrada 5 dias atrás e evento de saída 30 dias no futuro (fuso America/Sao_Paulo)
    const futureExitItemRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, brand, model,
          condition, operational_status, entry_date, allocated_cost_cents, listed_price_cents,
          recorded_by_source, created_by
        )
        values (
          $1, $2, 'ALFA-FUT-EXIT-1', 'GPU', 'RTX Saida Futura Fixture', 'ASUS', 'RTX 4060',
          'used', 'sold', ((now() at time zone 'America/Sao_Paulo')::date - 5),
          120000, 150000, 'user', $3
        )
        returning id
      `,
      [companyAId, acqA1Id, ownerAUserId],
    )
    const futureExitItemId = futureExitItemRes.rows[0]!.id

    await pgAdmin.query(
      `
        insert into public.inventory_item_events (
          company_id, item_id, acquisition_id, event_type, previous_status, new_status,
          business_date, actor_user_id, actor_source, summary, details
        )
        values (
          $1, $2, $3, 'sold', 'available', 'sold',
          ((now() at time zone 'America/Sao_Paulo')::date + 30),
          $4, 'user', 'Saida futura sintetica', '{}'::jsonb
        )
      `,
      [companyAId, futureExitItemId, acqA1Id, ownerAUserId],
    )

    // 1. Detalhe sinaliza future_exit_date e ageDays nulo (nunca 35 dias!)
    const detailFuture = await serviceA.getItemDetail(companyAId, futureExitItemId)
    expect(detailFuture.ok).toBe(true)
    if (!detailFuture.ok) throw new Error(detailFuture.message)
    expect(detailFuture.data.row.ageState).toBe('future_exit_date')
    expect(detailFuture.data.row.ageDays).toBeNull()

    // 2. Filtro ageMode = 'unavailable' inclui a unidade e incrementa ageUnavailable nos totais
    const unavailableRes = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      search: 'ALFA-FUT-EXIT-1',
      ageMode: 'unavailable',
    })
    expect(unavailableRes.ok).toBe(true)
    if (!unavailableRes.ok) throw new Error(unavailableRes.message)
    expect(unavailableRes.data.items.map((r) => r.item.sku)).toEqual(['ALFA-FUT-EXIT-1'])
    expect(unavailableRes.data.filtered.ageUnavailable).toBe(1)
    expect(unavailableRes.data.company.ageUnavailable).toBe(4)

    // 3. Filtro numérico de faixa (0..365 dias) EXCLUI saída futura e PRESERVA saída passada válida (4 dias)
    const rangeRes = await serviceA.queryInventory(companyAId, {
      ...DEFAULT_INVENTORY_QUERY,
      status: 'sold',
      ageMode: 'range',
      ageMinDays: 0,
      ageMaxDays: 365,
    })
    expect(rangeRes.ok).toBe(true)
    if (!rangeRes.ok) throw new Error(rangeRes.message)
    expect(rangeRes.data.items.map((r) => r.item.sku)).toEqual(['ALFA-SOLD-1'])
    expect(rangeRes.data.items[0]?.ageState).toBe('known')
    expect(rangeRes.data.items[0]?.ageDays).toBe(4)
  })
})
