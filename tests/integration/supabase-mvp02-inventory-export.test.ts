import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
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
    setItem: (key: string, value: string): void => void store.set(key, value),
    removeItem: (key: string): void => void store.delete(key),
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

type Filters = Record<string, unknown>

interface ExportItem {
  readonly id: string
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly brand: string | null
  readonly model: string | null
  readonly serial_number: string | null
  readonly condition: string
  readonly operational_status: string
  readonly cycle_entry_date: string | null
  readonly current_cycle_number: number
  readonly origin_title: string | null
  readonly origin_type: string | null
  readonly cycle_base_cost_cents: number | null
  readonly cost_state: string
  readonly direct_cost_cents: number | null
  readonly total_cost_cents: number | null
  readonly listed_price_cents: number | null
  readonly age_days: number | null
  readonly age_state: string
}

interface ExportEnvelope {
  readonly status: string
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly filters: Record<string, unknown>
  readonly sort: string
  readonly total: number
  readonly max_rows: number
  readonly items: readonly ExportItem[]
}

const EXPORT_FIELDS = [
  'id',
  'sku',
  'category',
  'title',
  'brand',
  'model',
  'serial_number',
  'condition',
  'operational_status',
  'cycle_entry_date',
  'current_cycle_number',
  'origin_title',
  'origin_type',
  'cycle_base_cost_cents',
  'cost_state',
  'direct_cost_cents',
  'total_cost_cents',
  'listed_price_cents',
  'age_days',
  'age_state',
] as const

describe('MVP-02 · export_company_inventory no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaMvp02!${runSuffix}`
  const emails = {
    a: `mvp02-a-${runSuffix}@exemplo.invalid`,
    b: `mvp02-b-${runSuffix}@exemplo.invalid`,
    big: `mvp02-big-${runSuffix}@exemplo.invalid`,
    unlinked: `mvp02-sem-vinculo-${runSuffix}@exemplo.invalid`,
    revoked: `mvp02-revogado-${runSuffix}@exemplo.invalid`,
  }

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let clientA: SupabaseClient
  let clientB: SupabaseClient
  let clientBig: SupabaseClient
  let clientUnlinked: SupabaseClient
  let clientRevoked: SupabaseClient
  let clientAnon: SupabaseClient
  let companyAId = ''
  let companyBId = ''
  let companyBigId = ''
  let ownerAUserId = ''
  let ownerBigUserId = ''
  let originAcqId = ''

  async function exportRpc(
    client: SupabaseClient,
    companyId: string,
    filters: Filters = {},
  ): Promise<{ data: ExportEnvelope | null; error: { code?: string; message: string } | null }> {
    const { data, error } = await client.rpc('export_company_inventory', {
      p_company_id: companyId,
      ...filters,
    })
    return { data: data as ExportEnvelope | null, error }
  }

  async function allPages(companyId: string, filters: Filters): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await clientA.rpc('query_company_inventory_by_category', {
        p_company_id: companyId,
        p_category: null,
        p_limit: 100,
        p_offset: offset,
        ...filters,
      })
      expect(error).toBeNull()
      const items = (data as { items: Record<string, unknown>[] }).items
      rows.push(...items)
      if (items.length < 100) return rows
    }
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.a,
      password,
      companyName: `Empresa Alfa MVP02 ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId
    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.b,
      password,
      companyName: `Empresa Beta MVP02 ${runSuffix}`,
    })
    companyBId = provB.company.id
    const provBig = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.big,
      password,
      companyName: `Empresa Teto MVP02 ${runSuffix}`,
    })
    companyBigId = provBig.company.id
    ownerBigUserId = provBig.userId

    for (const email of [emails.unlinked, emails.revoked]) {
      const res = await adminClient.auth.admin.createUser({ email, password, email_confirm: true })
      expect(res.error).toBeNull()
      if (email === emails.revoked) {
        await pgAdmin.query(
          `insert into public.company_memberships (company_id, user_id, role, status)
           values ($1, $2, 'owner', 'revoked')`,
          [companyAId, res.data.user!.id],
        )
      }
    }

    clientA = createPublicClient(supabaseUrl, publishableKey)
    clientB = createPublicClient(supabaseUrl, publishableKey)
    clientBig = createPublicClient(supabaseUrl, publishableKey)
    clientUnlinked = createPublicClient(supabaseUrl, publishableKey)
    clientRevoked = createPublicClient(supabaseUrl, publishableKey)
    clientAnon = createPublicClient(supabaseUrl, publishableKey)
    expect((await clientA.auth.signInWithPassword({ email: emails.a, password })).error).toBeNull()
    expect((await clientB.auth.signInWithPassword({ email: emails.b, password })).error).toBeNull()
    expect((await clientBig.auth.signInWithPassword({ email: emails.big, password })).error).toBeNull()
    expect(
      (await clientUnlinked.auth.signInWithPassword({ email: emails.unlinked, password })).error,
    ).toBeNull()
    expect(
      (await clientRevoked.auth.signInWithPassword({ email: emails.revoked, password })).error,
    ).toBeNull()

    // Uma aquisição real em A para exercitar origem e tipo de origem.
    const acq = await createSupabaseAcquisitionsService(clientA).createAcquisition({
      companyId: companyAId,
      idempotencyKey: `mvp02-seed-a-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Exportação Alfa',
      competenceDate: '2026-12-01',
      contractedAmountCents: parseMoneyCents(300000),
      allocationMode: 'manual',
      items: [
        {
          title: 'RTX 4070 com origem',
          category: 'GPU',
          sku: 'EXP-ORIG-1',
          brand: 'ASUS',
          model: '4070',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(150000),
          listed_price_cents: parseMoneyCents(200000),
        },
        {
          title: 'RTX 4060 com origem',
          category: 'GPU',
          sku: 'EXP-ORIG-2',
          brand: 'ASUS',
          model: '4060',
          condition: 'like_new',
          allocated_cost_cents: parseMoneyCents(150000),
          listed_price_cents: null,
        },
      ],
    })
    expect(acq.ok).toBe(true)
    if (!acq.ok) throw new Error(acq.message)
    originAcqId = acq.data.acquisitionId

    // 260 itens sintéticos em A, com mistura de categoria, condição, situação, custo (nulo, 0 e valor),
    // preço (nulo, 0 e valor), data de entrada ausente e texto livre com fórmula.
    await pgAdmin.query(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, brand, model, serial_number,
          condition, operational_status, entry_date, allocated_cost_cents, listed_price_cents,
          recorded_by_source, created_by
        )
        select
          $1,
          case when gs % 7 = 0 then $3::uuid else null end,
          'EXP-' || lpad(gs::text, 4, '0'),
          (array['GPU','Memória RAM','SSD','Fonte','CPU'])[1 + gs % 5],
          case when gs % 50 = 0 then '=HYPERLINK("http://x")' else 'Unidade Exportação ' || gs end,
          case when gs % 3 = 0 then null else 'Marca' || (gs % 4) end,
          case when gs % 4 = 0 then null else 'Modelo ' || gs end,
          case when gs % 5 = 0 then 'SN;' || gs else null end,
          (array['new_sealed','new_open_box','like_new','used','defective','unknown'])[1 + gs % 6],
          (array['available','reserved','pending_inspection','in_maintenance','returned_for_inspection'])[1 + gs % 5],
          case when gs % 11 = 0 then null else '2026-11-01'::date + (gs % 40) end,
          case when gs % 9 = 0 then null when gs % 13 = 0 then 0 else 1000 + gs * 37 end,
          case when gs % 8 = 0 then null when gs % 10 = 0 then 0 else 5000 + gs * 91 end,
          'user',
          $2
        from generate_series(1, 260) as gs
      `,
      [companyAId, ownerAUserId, originAcqId],
    )

    // Custos diretos pelo caminho real (RPC de evento técnico): 600 + 50 = 650, direto zero declarado
    // e base sem custo atribuído (total indisponível mesmo com custo direto).
    const businessDate = (
      await pgAdmin.query<{ d: string }>(
        `select (now() at time zone (select timezone from public.companies where id = $1))::date::text as d`,
        [companyAId],
      )
    ).rows[0]!.d
    const direct = [
      { sku: 'EXP-DIR-650', allocated: 60000, direct: 5000 },
      { sku: 'EXP-DIR-ZERO', allocated: 60000, direct: 0 },
      { sku: 'EXP-DIR-NOBASE', allocated: null, direct: 5000 },
    ]
    const inventoryService = createSupabaseInventoryService(clientA)
    for (const d of direct) {
      const inserted = await pgAdmin.query<{ id: string; version: number }>(
        `insert into public.inventory_items (
           company_id, sku, category, title, condition, operational_status, entry_date,
           allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
         ) values ($1, $2, 'GPU', $2, 'used', 'in_maintenance', '2026-11-20', $3, 90000, 'user', $4)
         returning id, version`,
        [companyAId, d.sku, d.allocated, ownerAUserId],
      )
      const done = await inventoryService.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `mvp02-direct-${d.sku}-${runSuffix}`,
        itemId: inserted.rows[0]!.id,
        expectedVersion: Number(inserted.rows[0]!.version),
        recordKind: 'maintenance_complete',
        businessDate,
        summary: 'Limpeza e troca de pasta térmica',
        targetStatus: 'available',
        directCostCents: parseMoneyCents(d.direct),
        costDescription: 'Pasta térmica',
        details: { physical_opening: 'yes' },
      })
      if (!done.ok) throw new Error(`${d.sku}: ${done.message}`)
    }

    await pgAdmin.query(
      `
        insert into public.inventory_items (
          company_id, sku, category, title, condition, operational_status, entry_date,
          allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
        )
        values ($1, 'BETA-SECRETO-1', 'GPU', 'Item secreto da empresa B', 'used', 'available',
          '2026-12-01', 1, 2, 'user', (select user_id from public.company_memberships where company_id = $1 limit 1))
      `,
      [companyBId],
    )
  }, 120000)

  afterAll(async () => {
    for (const c of [clientA, clientB, clientBig, clientUnlinked, clientRevoked]) {
      await c?.auth.signOut().catch(() => undefined)
    }
    await pgAdmin?.end().catch(() => undefined)
  })

  const combos: readonly { readonly name: string; readonly filters: Filters }[] = [
    { name: 'sem filtro, entrada desc', filters: {} },
    { name: 'entrada asc', filters: { p_sort: 'entry_asc' } },
    { name: 'SKU asc', filters: { p_sort: 'sku_asc' } },
    { name: 'SKU desc', filters: { p_sort: 'sku_desc' } },
    { name: 'preço asc', filters: { p_sort: 'price_asc' } },
    { name: 'preço desc', filters: { p_sort: 'price_desc' } },
    { name: 'título asc', filters: { p_sort: 'title_asc' } },
    { name: 'categoria exata (caixa e espaços)', filters: { p_category: '  gpu ', p_sort: 'sku_asc' } },
    { name: 'busca com vários termos', filters: { p_search: 'unidade exportação 1', p_sort: 'price_desc' } },
    { name: 'condição + situação', filters: { p_condition: 'used', p_status: 'available' } },
    { name: 'situação física', filters: { p_status: 'physical', p_sort: 'sku_desc' } },
    { name: 'origem ausente', filters: { p_origin_missing: true, p_sort: 'sku_asc' } },
    { name: 'origem específica', filters: { p_origin_acquisition_id: '__ORIGIN__', p_sort: 'price_asc' } },
    { name: 'idade em faixa', filters: { p_age_mode: 'range', p_age_min_days: 3, p_age_max_days: 25 } },
    { name: 'idade indisponível', filters: { p_age_mode: 'unavailable', p_sort: 'sku_asc' } },
    { name: 'preço ausente', filters: { p_price_mode: 'missing', p_sort: 'sku_asc' } },
    { name: 'preço zero', filters: { p_price_mode: 'zero', p_sort: 'sku_asc' } },
    {
      name: 'faixa de preço + categoria + ordenação',
      filters: { p_price_mode: 'range', p_price_min_cents: 20000, p_price_max_cents: 25000, p_category: 'SSD', p_sort: 'price_desc' },
    },
  ]

  it('paridade: itens, ordem e valores iguais às páginas concatenadas de query_company_inventory', async () => {
    let sawMultiPage = false
    for (const combo of combos) {
      const filters: Filters = JSON.parse(JSON.stringify(combo.filters).replace('__ORIGIN__', originAcqId))
      const { data, error } = await exportRpc(clientA, companyAId, filters)
      expect(error, combo.name).toBeNull()
      expect(data!.status, combo.name).toBe('ok')
      expect(data!.max_rows).toBe(5000)

      const pages = await allPages(companyAId, filters)
      if (pages.length > 100) sawMultiPage = true
      expect(data!.total, combo.name).toBe(pages.length)
      expect(data!.items.length, combo.name).toBe(pages.length)
      expect(
        data!.items.map((i) => i.id),
        combo.name,
      ).toEqual(pages.map((p) => p.id))
      data!.items.forEach((exported, index) => {
        const page = pages[index]!
        for (const field of EXPORT_FIELDS) {
          expect(exported[field], `${combo.name} #${index} ${field}`).toStrictEqual(page[field])
        }
      })
    }
    expect(sawMultiPage).toBe(true)
  }, 120000)

  it('envelope: filtros ecoados, business_date e zero declarado distinto de ausente', async () => {
    const { data, error } = await exportRpc(clientA, companyAId, {
      p_category: ' GPU ',
      p_sort: 'sku_asc',
      p_condition: 'used',
    })
    expect(error).toBeNull()
    expect(data!.company_id).toBe(companyAId)
    expect(data!.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(typeof data!.timezone).toBe('string')
    expect(data!.sort).toBe('sku_asc')
    expect(data!.filters).toMatchObject({ category: 'gpu', condition: 'used', age_mode: 'any', price_mode: 'any' })

    const all = await exportRpc(clientA, companyAId, { p_sort: 'sku_asc' })
    const items = all.data!.items
    const zeroPrice = items.filter((i) => i.listed_price_cents === 0)
    const nullPrice = items.filter((i) => i.listed_price_cents === null)
    const zeroCost = items.filter((i) => i.cycle_base_cost_cents === 0)
    const nullCost = items.filter((i) => i.cycle_base_cost_cents === null)
    expect(zeroPrice.length).toBeGreaterThan(0)
    expect(nullPrice.length).toBeGreaterThan(0)
    expect(zeroCost.length).toBeGreaterThan(0)
    expect(nullCost.length).toBeGreaterThan(0)
    expect(zeroCost.every((i) => i.cost_state === 'declared')).toBe(true)
    expect(nullCost.every((i) => i.cost_state !== 'declared')).toBe(true)
    const withOrigin = items.find((i) => i.sku === 'EXP-ORIG-1')!
    expect(withOrigin).toMatchObject({ origin_title: 'Lote Exportação Alfa', origin_type: 'lot' })
    const bySku = (sku: string) => items.find((i) => i.sku === sku)!
    expect(bySku('EXP-DIR-650')).toMatchObject({ cycle_base_cost_cents: 60000, direct_cost_cents: 5000, total_cost_cents: 65000 })
    expect(bySku('EXP-DIR-ZERO')).toMatchObject({ direct_cost_cents: 0, total_cost_cents: 60000 })
    expect(bySku('EXP-DIR-NOBASE')).toMatchObject({ cycle_base_cost_cents: null, direct_cost_cents: 5000, total_cost_cents: null })
    expect(bySku('EXP-0001')).toMatchObject({ direct_cost_cents: null, total_cost_cents: items.find((i) => i.sku === 'EXP-0001')!.cycle_base_cost_cents })
    expect(items.some((i) => i.age_state !== 'known' && i.age_days === null)).toBe(true)
    // Nada além das 20 colunas planejadas: sem notes, created_by, version, company_id nas linhas.
    expect(Object.keys(items[0]!).sort()).toEqual([...EXPORT_FIELDS].sort())
  })

  it('isolamento: A não exporta B; B só vê o seu; vínculo revogado, sem vínculo e anon são recusados', async () => {
    const own = await exportRpc(clientA, companyAId)
    expect(own.data!.items.some((i) => i.sku.startsWith('BETA-'))).toBe(false)

    const bOwn = await exportRpc(clientB, companyBId)
    expect(bOwn.data!.total).toBe(1)
    expect(bOwn.data!.items[0]!.sku).toBe('BETA-SECRETO-1')

    const cross = await exportRpc(clientA, companyBId)
    expect(cross.data).toBeNull()
    expect(cross.error?.code).toBe('42501')

    expect((await exportRpc(clientRevoked, companyAId)).error?.code).toBe('42501')
    expect((await exportRpc(clientUnlinked, companyAId)).error?.code).toBe('42501')
    expect((await exportRpc(clientAnon, companyAId)).error?.code).toBe('42501')

    const privileges = await pgAdmin.query<{ anon: boolean; authenticated: boolean; pub: boolean }>(
      `select
         has_function_privilege('anon', f.oid, 'execute') as anon,
         has_function_privilege('authenticated', f.oid, 'execute') as authenticated,
         exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a where a.grantee = 0) as pub
       from pg_proc f join pg_namespace n on n.oid = f.pronamespace
       where n.nspname = 'public' and f.proname = 'export_company_inventory'`,
    )
    expect(privileges.rows).toEqual([{ anon: false, authenticated: true, pub: false }])
  })

  it('valida filtros com os mesmos códigos da consulta e exige empresa', async () => {
    const bad: Filters[] = [
      { p_condition: 'inexistente' },
      { p_status: 'inexistente' },
      { p_sort: 'inexistente' },
      { p_age_mode: 'range' },
      { p_age_min_days: 3 },
      { p_price_mode: 'range' },
      { p_price_min_cents: 10 },
      { p_search: 'a '.repeat(9) },
      { p_origin_acquisition_id: originAcqId, p_origin_missing: true },
    ]
    for (const filters of bad) {
      const { error } = await exportRpc(clientA, companyAId, filters)
      expect(error?.code, JSON.stringify(filters)).toBe('22023')
    }
    const nullCompany = await clientA.rpc('export_company_inventory', { p_company_id: null })
    expect(nullCompany.error?.code).toBe('22023')
  })

  it('teto: 5.000 linhas exportam; 5.001 devolve too_large com o total e sem itens', async () => {
    const insert = (count: number, from: number) =>
      pgAdmin.query(
        `insert into public.inventory_items (
           company_id, sku, category, title, condition, operational_status, entry_date,
           allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
         )
         select $1, 'TETO-' || lpad(gs::text, 5, '0'), 'GPU', 'Teto ' || gs, 'used', 'available',
           '2026-12-01'::date, 100, 200, 'user', $2
         from generate_series($3::int, $3::int + $4::int - 1) as gs`,
        [companyBigId, ownerBigUserId, from, count],
      )
    await insert(5000, 1)
    const atCap = await exportRpc(clientBig, companyBigId, { p_sort: 'sku_asc' })
    expect(atCap.error).toBeNull()
    expect(atCap.data!.status).toBe('ok')
    expect(atCap.data!.total).toBe(5000)
    expect(atCap.data!.items).toHaveLength(5000)
    expect(atCap.data!.items[0]!.sku).toBe('TETO-00001')
    expect(atCap.data!.items[4999]!.sku).toBe('TETO-05000')

    await insert(1, 5001)
    const over = await exportRpc(clientBig, companyBigId)
    expect(over.error).toBeNull()
    expect(over.data!.status).toBe('too_large')
    expect(over.data!.total).toBe(5001)
    expect(over.data!.max_rows).toBe(5000)
    expect(over.data!.items).toEqual([])

    // Refinar o recorte volta a exportar.
    const refined = await exportRpc(clientBig, companyBigId, {
      p_search: 'TETO-0000',
      p_sort: 'sku_asc',
    })
    expect(refined.data!.status).toBe('ok')
    expect(refined.data!.total).toBe(refined.data!.items.length)
  }, 120000)

  it('é somente leitura: a função é stable e não altera tabelas de estoque', async () => {
    const meta = await pgAdmin.query<{ provolatile: string; prosecdef: boolean }>(
      `select provolatile, prosecdef from pg_proc f join pg_namespace n on n.oid = f.pronamespace
       where n.nspname = 'public' and f.proname = 'export_company_inventory'`,
    )
    expect(meta.rows).toEqual([{ provolatile: 's', prosecdef: false }])
    const digest = () =>
      pgAdmin.query<{ d: string }>(
        `select md5(string_agg(t::text, '|' order by t.id)) as d
         from public.inventory_items t where company_id = $1`,
        [companyAId],
      )
    const before = (await digest()).rows[0]!.d
    await exportRpc(clientA, companyAId)
    expect((await digest()).rows[0]!.d).toBe(before)
  })
})
