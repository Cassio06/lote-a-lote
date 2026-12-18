import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { DEFAULT_INVENTORY_QUERY } from '../../src/domain/inventory'
import { buildInventoryCsv } from '../../src/inventory/inventoryCsv'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { buildFinanceCsv } from '../../src/finance/financeCsv'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import type { CreateObligationInput } from '../../src/finance/types'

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

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays))
  return dt.toISOString().slice(0, 10)
}

type Row = Record<string, unknown>
type Kind = 'cash' | 'obligations'

interface ExportEnvelope {
  readonly status: string
  readonly kind: string
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly filters: Record<string, unknown>
  readonly total: number
  readonly max_rows: number
  readonly items: readonly Row[]
}

interface Filters {
  p_date_from?: string | null
  p_date_to?: string | null
  p_origin?: string | null
  p_obligation_status?: string | null
  p_acquisition_id?: string | null
}

const CASH_FIELDS = [
  'id',
  'effective_date',
  'entry_direction',
  'entry_origin',
  'amount_cents',
  'description',
  'payment_method',
  'expense_category',
] as const

const OBLIGATION_FIELDS = [
  'id',
  'obligation_origin',
  'status',
  'is_overdue',
  'description',
  'original_amount_cents',
  'remaining_amount_cents',
  'due_date',
  'counterparty_name',
  'expense_category',
] as const

const MAX_SAFE_CENTS = 9007199254740991

function project(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(fields.map((f) => [f, row[f] ?? null]))
}

describe('MVP-02 · export_company_financial_entries no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaMvp02Fin!${runSuffix}`
  const emails = {
    a: `mvp02f-a-${runSuffix}@exemplo.invalid`,
    b: `mvp02f-b-${runSuffix}@exemplo.invalid`,
    big: `mvp02f-big-${runSuffix}@exemplo.invalid`,
    unlinked: `mvp02f-sem-vinculo-${runSuffix}@exemplo.invalid`,
    revoked: `mvp02f-revogado-${runSuffix}@exemplo.invalid`,
  }

  let today = ''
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
  let acquisitionId = ''
  let distinctionObligationId = ''

  async function exportRpc(
    client: SupabaseClient,
    companyId: string,
    kind: string | null,
    filters: Filters = {},
  ): Promise<{ data: ExportEnvelope | null; error: { code?: string; message: string } | null }> {
    const { data, error } = await client.rpc('export_company_financial_entries', {
      p_company_id: companyId,
      p_kind: kind,
      ...filters,
    })
    return { data: data as ExportEnvelope | null, error }
  }

  async function overviewRaw(
    client: SupabaseClient,
    companyId: string,
    filters: Filters,
    offset: number,
  ) {
    const { data, error } = await client.rpc('query_company_financial_overview', {
      p_company_id: companyId,
      ...filters,
      p_obligations_limit: 200,
      p_obligations_offset: offset,
      p_cash_limit: 200,
      p_cash_offset: offset,
    })
    expect(error).toBeNull()
    return data as {
      cash_filtered: { entry_count: number }
      obligations_filtered_total: number
      obligations: Row[]
      cash_entries: Row[]
    }
  }

  /** Páginas concatenadas de 200 em 200 da visão geral, para a base pedida. */
  async function overviewRows(client: SupabaseClient, companyId: string, kind: Kind, filters: Filters) {
    const rows: Row[] = []
    for (let offset = 0; ; offset += 200) {
      const page = await overviewRaw(client, companyId, filters, offset)
      const pageRows = kind === 'cash' ? page.cash_entries : page.obligations
      rows.push(...pageRows)
      if (pageRows.length < 200) {
        const total = kind === 'cash' ? page.cash_filtered.entry_count : page.obligations_filtered_total
        return { rows, total }
      }
    }
  }

  /** Insere N obrigações quitadas, com a liquidação e o lançamento de caixa correspondentes (FKs e CHECKs reais). */
  async function seedBulkCash(
    companyId: string,
    userId: string,
    count: number,
    from: number,
    tag: string,
    spreadDays: number,
  ) {
    await pgAdmin.query(
      `with params as (
         select $1::uuid as company_id, $2::uuid as actor_id, $5::text as tag, $6::date as base_date,
                $7::int as spread
       ),
       series as (
         select g as idx from generate_series($3::int, $3::int + $4::int - 1) g
       ),
       ins_exec as (
         insert into internal.command_executions (
           id, company_id, command_type, idempotency_key, request_hash, request_payload, response_payload,
           actor_user_id, actor_source, status
         )
         select
           pg_catalog.gen_random_uuid(), p.company_id, 'record_financial_settlement',
           p.tag || '-' || s.idx,
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.tag || '-' || s.idx, 'UTF8')), 'hex'),
           '{}'::jsonb, '{}'::jsonb, p.actor_id, 'user', 'completed'
         from params p, series s
         returning id, idempotency_key
       ),
       keyed as (
         select s.idx,
                p.base_date - (s.idx % p.spread) as dt,
                (100 + s.idx)::bigint as amount,
                e.id as exec_id
         from params p
         cross join series s
         join ins_exec e on e.idempotency_key = p.tag || '-' || s.idx
       ),
       ins_obl as (
         insert into public.financial_obligations (
           id, company_id, direction, obligation_origin, description, competence_date,
           original_amount_cents, paid_amount_cents, status, created_by, command_execution_id
         )
         select
           pg_catalog.gen_random_uuid(), p.company_id, 'payable', 'general_expense',
           'Despesa sintética ' || p.tag || ' #' || k.idx,
           k.dt, k.amount, k.amount, 'paid', p.actor_id, k.exec_id
         from params p, keyed k
         returning id, command_execution_id
       ),
       ins_set as (
         insert into public.financial_settlements (
           id, company_id, obligation_id, settlement_date, amount_cents, payment_method,
           actor_user_id, actor_source, command_execution_id
         )
         select
           pg_catalog.gen_random_uuid(), p.company_id, o.id, k.dt, k.amount, 'pix',
           p.actor_id, 'user', k.exec_id
         from params p
         join keyed k on true
         join ins_obl o on o.command_execution_id = k.exec_id
         returning id, obligation_id, command_execution_id, settlement_date, amount_cents
       )
       insert into public.cash_entries (
         company_id, entry_direction, entry_origin, settlement_id, obligation_id,
         effective_date, amount_cents, description, payment_method,
         actor_user_id, actor_source, command_execution_id
       )
       select
         p.company_id, 'outflow', 'general_expense', st.id, st.obligation_id,
         st.settlement_date, st.amount_cents, 'Lançamento sintético ' || p.tag, 'pix',
         p.actor_id, 'user', st.command_execution_id
       from params p, ins_set st`,
      [companyId, userId, from, count, tag, today, spreadDays],
    )
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()
    today = (
      await pgAdmin.query<{ d: string }>(
        `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d`,
      )
    ).rows[0]!.d

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.a,
      password,
      companyName: `Empresa Alfa Fin ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId
    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.b,
      password,
      companyName: `Empresa Beta Fin ${runSuffix}`,
    })
    companyBId = provB.company.id
    const provBig = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: emails.big,
      password,
      companyName: `Empresa Teto Fin ${runSuffix}`,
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

    // Dados reais pelas RPCs: aquisição, obrigações abertas/vencidas/parciais/quitadas e caixa efetivo.
    const acq = await createSupabaseAcquisitionsService(clientA).createAcquisition({
      companyId: companyAId,
      idempotencyKey: `mvp02f-acq-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Financeiro Alfa',
      competenceDate: shiftIsoDate(today, -10),
      contractedAmountCents: parseMoneyCents(300000),
      allocationMode: 'manual',
      items: [
        {
          title: 'RTX 4070',
          category: 'GPU',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(300000),
        },
      ],
    })
    expect(acq.ok).toBe(true)
    if (!acq.ok) throw new Error(acq.message)
    acquisitionId = acq.data.acquisitionId

    const fin = createSupabaseFinanceService(clientA)
    const create = async (
      key: string,
      input: Omit<CreateObligationInput, 'companyId' | 'idempotencyKey'>,
    ) => {
      const res = await fin.createObligation({
        companyId: companyAId,
        idempotencyKey: `mvp02f-${key}-${runSuffix}`,
        ...input,
      })
      if (!res.ok) throw new Error(`${key}: ${res.message}`)
      return res.data
    }
    await create('supplier', {
      obligationOrigin: 'acquisition_supplier',
      description: 'Compra · Lote Financeiro Alfa',
      competenceDate: shiftIsoDate(today, -10),
      dueDate: shiftIsoDate(today, 10),
      originAcquisitionId: acquisitionId,
      counterpartyName: 'Fornecedor Alfa',
      originalAmountCents: parseMoneyCents(100000),
      initialPaymentCents: parseMoneyCents(40000),
      initialPaymentDate: shiftIsoDate(today, -6),
      paymentMethod: 'pix',
    })
    await create('energia', {
      obligationOrigin: 'general_expense',
      description: 'Energia da loja',
      competenceDate: shiftIsoDate(today, -20),
      dueDate: shiftIsoDate(today, -3),
      originalAmountCents: parseMoneyCents(20000),
    })
    await create('internet', {
      obligationOrigin: 'general_expense',
      description: 'Internet',
      competenceDate: shiftIsoDate(today, -4),
      counterpartyName: 'ISP; "Rápida"',
      originalAmountCents: parseMoneyCents(9900),
    })
    await create('formula', {
      obligationOrigin: 'general_expense',
      description: '=SOMA(1;2)',
      competenceDate: shiftIsoDate(today, -4),
      originalAmountCents: parseMoneyCents(1),
      initialPaymentCents: parseMoneyCents(1),
      initialPaymentDate: shiftIsoDate(today, -4),
      paymentMethod: 'cash',
    })
    await create('maximo', {
      obligationOrigin: 'general_expense',
      description: 'Pagamento no teto seguro',
      competenceDate: shiftIsoDate(today, -5),
      originalAmountCents: parseMoneyCents(MAX_SAFE_CENTS),
      initialPaymentCents: parseMoneyCents(MAX_SAFE_CENTS),
      initialPaymentDate: shiftIsoDate(today, -5),
      paymentMethod: 'bank_transfer',
    })
    const distinction = await create('distincao', {
      obligationOrigin: 'general_expense',
      description: 'Obrigação a liquidar parcialmente',
      competenceDate: shiftIsoDate(today, -2),
      dueDate: shiftIsoDate(today, 7),
      originalAmountCents: parseMoneyCents(50000),
    })
    distinctionObligationId = distinction.obligationId

    // Volume para passar de 200 linhas por base (páginas concatenadas da visão geral).
    await seedBulkCash(companyAId, ownerAUserId, 450, 1, `mvp02f-bulk-a-${runSuffix}`, 40)

    // Empresa B: dados que A nunca pode ver.
    const finB = createSupabaseFinanceService(clientB)
    const secret = await finB.createObligation({
      companyId: companyBId,
      idempotencyKey: `mvp02f-beta-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'BETA-SECRETO despesa',
      competenceDate: shiftIsoDate(today, -3),
      originalAmountCents: parseMoneyCents(77700),
      initialPaymentCents: parseMoneyCents(77700),
      initialPaymentDate: shiftIsoDate(today, -3),
      paymentMethod: 'pix',
    })
    expect(secret.ok).toBe(true)
    const secretOpen = await finB.createObligation({
      companyId: companyBId,
      idempotencyKey: `mvp02f-beta-open-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'BETA-SECRETO em aberto',
      competenceDate: shiftIsoDate(today, -3),
      originalAmountCents: parseMoneyCents(12300),
    })
    expect(secretOpen.ok).toBe(true)
  }, 180000)

  afterAll(async () => {
    await pgAdmin?.end()
  })

  it('devolve o envelope com a base pedida, os filtros ecoados e só os campos da tela', async () => {
    const cash = await exportRpc(clientA, companyAId, 'cash')
    expect(cash.error).toBeNull()
    expect(cash.data).toMatchObject({
      status: 'ok',
      kind: 'cash',
      company_id: companyAId,
      max_rows: 5000,
      business_date: today,
    })
    expect(cash.data!.total).toBe(cash.data!.items.length)
    expect(cash.data!.total).toBeGreaterThan(450)
    for (const item of cash.data!.items) {
      expect(Object.keys(item).sort()).toEqual([...CASH_FIELDS].sort())
    }
    const ob = await exportRpc(clientA, companyAId, 'obligations', {
      p_origin: 'general_expense',
      p_obligation_status: 'open_or_partial',
    })
    expect(ob.error).toBeNull()
    expect(ob.data).toMatchObject({
      status: 'ok',
      kind: 'obligations',
      filters: {
        origin: 'general_expense',
        obligation_status: 'open_or_partial',
        date_from: null,
        date_to: null,
      },
    })
    for (const item of ob.data!.items) {
      expect(Object.keys(item).sort()).toEqual([...OBLIGATION_FIELDS, 'competence_date'].sort())
    }
    expect(ob.data!.items.map((i) => i.description)).toEqual(
      expect.arrayContaining(['Energia da loja', 'Internet', 'Obrigação a liquidar parcialmente']),
    )
  })

  it('paridade: cada base tem as mesmas linhas, ordem e valores das páginas concatenadas da visão geral', async () => {
    const combos: { label: string; filters: Filters }[] = [
      { label: 'sem filtros', filters: {} },
      {
        label: 'período',
        filters: { p_date_from: shiftIsoDate(today, -12), p_date_to: shiftIsoDate(today, -2) },
      },
      { label: 'só início', filters: { p_date_from: shiftIsoDate(today, -6) } },
      { label: 'só fim', filters: { p_date_to: shiftIsoDate(today, -30) } },
      {
        label: 'dia único',
        filters: { p_date_from: shiftIsoDate(today, -5), p_date_to: shiftIsoDate(today, -5) },
      },
      { label: 'origem despesa geral', filters: { p_origin: 'general_expense' } },
      { label: 'origem fornecedor', filters: { p_origin: 'acquisition_supplier' } },
      { label: 'origem sem linhas', filters: { p_origin: 'sale_receipt' } },
      {
        label: 'origem + período',
        filters: {
          p_origin: 'general_expense',
          p_date_from: shiftIsoDate(today, -20),
          p_date_to: shiftIsoDate(today, -1),
        },
      },
      { label: 'status em aberto ou parcial', filters: { p_obligation_status: 'open_or_partial' } },
      { label: 'status em aberto', filters: { p_obligation_status: 'open' } },
      { label: 'status parcial', filters: { p_obligation_status: 'partially_paid' } },
      { label: 'status quitada', filters: { p_obligation_status: 'paid' } },
      { label: 'status cancelada', filters: { p_obligation_status: 'cancelled' } },
      { label: 'aquisição', filters: { p_acquisition_id: acquisitionId } },
      {
        label: 'tudo junto',
        filters: {
          p_origin: 'acquisition_supplier',
          p_obligation_status: 'open_or_partial',
          p_acquisition_id: acquisitionId,
          p_date_from: shiftIsoDate(today, -10),
          p_date_to: today,
        },
      },
      { label: 'futuro vazio', filters: { p_date_from: shiftIsoDate(today, 30) } },
    ]
    let multiPage = false
    let nonEmpty = 0
    for (const { label, filters } of combos) {
      for (const kind of ['cash', 'obligations'] as const) {
        const fields = kind === 'cash' ? CASH_FIELDS : OBLIGATION_FIELDS
        const expected = await overviewRows(clientA, companyAId, kind, filters)
        const actual = await exportRpc(clientA, companyAId, kind, filters)
        expect(actual.error, `${label}/${kind}`).toBeNull()
        expect(actual.data!.status, `${label}/${kind}`).toBe('ok')
        expect(actual.data!.total, `${label}/${kind} total`).toBe(expected.total)
        expect(actual.data!.items, `${label}/${kind} comprimento`).toHaveLength(expected.rows.length)
        expect(
          actual.data!.items.map((r) => project(r, fields)),
          `${label}/${kind} linhas`,
        ).toEqual(expected.rows.map((r) => project(r, fields)))
        if (expected.rows.length > 200) multiPage = true
        if (expected.rows.length > 0) nonEmpty += 1
      }
    }
    expect(multiPage, 'ao menos um recorte exigiu mais de uma página de 200').toBe(true)
    expect(nonEmpty).toBeGreaterThan(20)
  }, 180000)

  it('guardas: mesmos códigos e mensagens da visão geral e kind obrigatório', async () => {
    const bad: { label: string; filters: Filters }[] = [
      { label: 'data invertida', filters: { p_date_from: '2026-12-10', p_date_to: '2026-12-01' } },
      { label: 'origem inválida', filters: { p_origin: 'inexistente' } },
      { label: 'status inválido', filters: { p_obligation_status: 'inexistente' } },
    ]
    for (const { label, filters } of bad) {
      for (const kind of ['cash', 'obligations', 'receivables'] as const) {
        const exp = await exportRpc(clientA, companyAId, kind, filters)
        const ov = await clientA.rpc('query_company_financial_overview', {
          p_company_id: companyAId,
          ...filters,
        })
        expect(exp.error?.code, `${label}/${kind}`).toBe('22023')
        expect(exp.error?.code).toBe(ov.error?.code)
        expect(exp.error?.message).toBe(ov.error?.message)
      }
    }
    for (const kind of [null, '', 'tudo', 'Cash']) {
      const { error } = await exportRpc(clientA, companyAId, kind)
      expect(error?.code, String(kind)).toBe('22023')
    }
    const nullCompany = await clientA.rpc('export_company_financial_entries', {
      p_company_id: null,
      p_kind: 'cash',
    })
    expect(nullCompany.error?.code).toBe('22023')
  })

  it('isolamento e acesso: A não exporta B, revogado, sem vínculo e anon são recusados, B só vê o seu', async () => {
    for (const kind of ['cash', 'obligations', 'receivables'] as const) {
      const aOwn = await exportRpc(clientA, companyAId, kind)
      expect(JSON.stringify(aOwn.data)).not.toContain('BETA-SECRETO')
      const bOwn = await exportRpc(clientB, companyBId, kind)
      expect(bOwn.error).toBeNull()
      expect(JSON.stringify(bOwn.data)).not.toContain('Energia da loja')

      const cross = await exportRpc(clientA, companyBId, kind)
      expect(cross.data).toBeNull()
      expect(cross.error?.code).toBe('42501')
      expect((await exportRpc(clientRevoked, companyAId, kind)).error?.code).toBe('42501')
      expect((await exportRpc(clientUnlinked, companyAId, kind)).error?.code).toBe('42501')
      expect((await exportRpc(clientAnon, companyAId, kind)).error?.code).toBe('42501')
    }
    const bCash = await exportRpc(clientB, companyBId, 'cash')
    expect(bCash.data!.items.map((i) => i.description)).toEqual(['BETA-SECRETO despesa'])
    const bOb = await exportRpc(clientB, companyBId, 'obligations')
    expect(bOb.data!.items.map((i) => i.description).sort()).toEqual([
      'BETA-SECRETO despesa',
      'BETA-SECRETO em aberto',
    ])

    const privileges = await pgAdmin.query<{ anon: boolean; authenticated: boolean; pub: boolean }>(
      `select
         has_function_privilege('anon', f.oid, 'execute') as anon,
         has_function_privilege('authenticated', f.oid, 'execute') as authenticated,
         exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a where a.grantee = 0) as pub
       from pg_proc f join pg_namespace n on n.oid = f.pronamespace
       where n.nspname = 'public' and f.proname = 'export_company_financial_entries'`,
    )
    expect(privileges.rows).toEqual([{ anon: false, authenticated: true, pub: false }])
  })

  it('distinção: liquidar parcialmente gera caixa efetivo e mantém a obrigação com saldo, cada um no seu arquivo', async () => {
    const before = await exportRpc(clientA, companyAId, 'cash')
    const fin = createSupabaseFinanceService(clientA)
    const settle = await fin.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `mvp02f-settle-${runSuffix}`,
      obligationId: distinctionObligationId,
      amountCents: parseMoneyCents(20000),
      settlementDate: shiftIsoDate(today, -1),
      paymentMethod: 'boleto',
    })
    expect(settle.ok).toBe(true)
    if (!settle.ok) throw new Error(settle.message)
    expect(settle.data.remainingAmountCents).toBe(30000)

    const day = shiftIsoDate(today, -1)
    const cash = await exportRpc(clientA, companyAId, 'cash', { p_date_from: day, p_date_to: day })
    const settledRow = cash.data!.items.find((i) => i.id === settle.data.cashEntryId)
    expect(settledRow).toMatchObject({
      amount_cents: 20000,
      entry_direction: 'outflow',
      payment_method: 'boleto',
      effective_date: day,
    })
    expect((await exportRpc(clientA, companyAId, 'cash')).data!.total).toBe(before.data!.total + 1)
    // A obrigação não vira linha de caixa por si só: o caixa só tem o que foi liquidado.
    expect(cash.data!.items.some((i) => i.id === distinctionObligationId)).toBe(false)

    const ob = await exportRpc(clientA, companyAId, 'obligations', {
      p_obligation_status: 'open_or_partial',
    })
    const obRow = ob.data!.items.find((i) => i.id === distinctionObligationId)
    expect(obRow).toMatchObject({
      status: 'partially_paid',
      original_amount_cents: 50000,
      remaining_amount_cents: 30000,
      is_overdue: false,
      due_date: shiftIsoDate(today, 7),
    })
    // Nenhuma linha do arquivo de obrigações é um lançamento de caixa, e vice-versa.
    const allCash = new Set((await exportRpc(clientA, companyAId, 'cash')).data!.items.map((i) => i.id))
    expect(ob.data!.items.some((i) => allCash.has(i.id))).toBe(false)
    expect(Object.keys(obRow!)).not.toContain('effective_date')
    expect(Object.keys(settledRow!)).not.toContain('remaining_amount_cents')

    // CSV final pelo serviço real: centavos exatos, zero contra ausente, escape e fórmula neutralizada.
    const cashAll = await fin.exportEntries!(companyAId, 'cash')
    const obAll = await fin.exportEntries!(companyAId, 'obligations')
    if (!cashAll.ok || !obAll.ok) throw new Error('esperava exportação')
    const cashCsv = buildFinanceCsv(cashAll.data, 'cash')
    const obCsv = buildFinanceCsv(obAll.data, 'obligations')
    if (!cashCsv.ok || !obCsv.ok) throw new Error('esperava CSV')
    expect(cashCsv.file.content).toContain(';90071992547409,91;')
    expect(cashCsv.file.content).toContain(`"'=SOMA(1;2)"`)
    expect(cashCsv.file.content).toContain(';0,01;')
    expect(obCsv.file.content).toContain('"ISP; ""Rápida"""')
    expect(obCsv.file.content).toContain(';500,00;300,00;')
    expect(obCsv.file.content).toContain(';0,00;')
    expect(obCsv.file.content).not.toContain('Data efetiva')
    expect(cashCsv.file.content).not.toContain('Em aberto (R$)')
  }, 60000)

  async function seedBulkSales(count: number) {
    await pgAdmin.query(
      `with executions as (
         insert into internal.command_executions
           (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
         select $1, 'confirm_sale', gen_random_uuid()::text, $2, repeat('c', 64), '{}', '{}'
         from generate_series(1, $3::int) returning id
       )
       insert into public.sales (company_id, origin_kind, delivery_date, competence_year, competence_month,
         gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
         known_cost_item_count, unknown_cost_item_count, recorded_by_source, command_execution_id)
       select $1, 'direct', '2026-12-01', 2026, 12, 100, 100, 0, 100, 'unknown', 0, 1, 'system', id
       from executions`,
      [companyBigId, ownerBigUserId, count],
    )
  }

  it('teto: 5.000 linhas exportam nas três bases; 5.001 devolve too_large com o total e sem itens', async () => {
    await seedBulkSales(5000)
    await seedBulkCash(companyBigId, ownerBigUserId, 5000, 1, `mvp02f-cap-${runSuffix}`, 60)
    for (const kind of ['cash', 'obligations', 'receivables'] as const) {
      const atCap = await exportRpc(clientBig, companyBigId, kind)
      expect(atCap.error, kind).toBeNull()
      expect(atCap.data!.status, kind).toBe('ok')
      expect(atCap.data!.total).toBe(5000)
      expect(atCap.data!.items).toHaveLength(5000)
    }
    await seedBulkSales(1)
    await seedBulkCash(companyBigId, ownerBigUserId, 1, 5001, `mvp02f-cap-${runSuffix}`, 60)
    for (const kind of ['cash', 'obligations', 'receivables'] as const) {
      const over = await exportRpc(clientBig, companyBigId, kind)
      expect(over.error).toBeNull()
      expect(over.data!.status, kind).toBe('too_large')
      expect(over.data!.total).toBe(5001)
      expect(over.data!.max_rows).toBe(5000)
      expect(over.data!.items).toEqual([])
    }
    // Refinar o período volta a exportar o caixa.
    const refined = await exportRpc(clientBig, companyBigId, 'cash', {
      p_date_from: today,
      p_date_to: today,
    })
    expect(refined.data!.status).toBe('ok')
    expect(refined.data!.total).toBe(refined.data!.items.length)
    expect(refined.data!.total).toBeLessThan(5001)
    // O período não se aplica a contas a pagar: a base de obrigações continua acima do teto.
    const obWithDates = await exportRpc(clientBig, companyBigId, 'obligations', {
      p_date_from: today,
      p_date_to: today,
    })
    expect(obWithDates.data!.status).toBe('too_large')
  }, 180000)

  it('reconcilia vendas, parcelas e devolução com o Painel e exporta o custo do segundo ciclo', async () => {
    const sales = createSupabaseSalesService(clientA)
    const inventory = createSupabaseInventoryService(clientA)
    const next = shiftIsoDate(today, 1)
    const later = shiftIsoDate(today, 2)
    const cents = (value: number) => parseMoneyCents(value)
    const repair = async (itemId: string, expectedVersion: number, amount: number) => {
      const event = await inventory.recordTechnicalEvent!({
        companyId: companyAId, itemId, expectedVersion, businessDate: today,
        idempotencyKey: `mvp02-repair-${amount}-${runSuffix}`,
        recordKind: 'maintenance_complete', targetStatus: 'available', summary: 'Reparo de teste',
        directCostCents: cents(amount), costDescription: 'Reparo', details: { inspection_result: 'approved' },
      })
      if (!event.ok) throw new Error(event.message)
      return event.data.version
    }

    for (const name of ['Parcial', 'Quitada', 'Ajustada', 'Devolvida']) {
      const returned = name === 'Devolvida'
      const adjusted = name === 'Ajustada'
      const received = name === 'Parcial' ? 4000 : name === 'Quitada' ? 10000 : 0
      const { rows } = await pgAdmin.query<{ id: string; version: number }>(
        `insert into public.inventory_items (company_id, sku, category, title, condition, operational_status,
           entry_date, allocated_cost_cents, recorded_by_source, created_by)
         values ($1, $2, 'GPU', 'Peça sintética', 'used', $3, $4, 60000, 'user', $5) returning id, version`,
        [companyAId, 'EXP-' + name, returned ? 'in_maintenance' : 'available', today, ownerAUserId],
      )
      const { id: itemId, version } = rows[0]!
      const expectedVersion = returned ? await repair(itemId, version, 5000) : version
      const sale = await sales.confirmSale({
        companyId: companyAId, originKind: 'direct', deliveryDate: today, customerName: name,
        idempotencyKey: `mvp02-sale-${name}-${runSuffix}`,
        items: [{ itemId, expectedVersion, grossAmountCents: cents(10000) }],
        initialReceipt: received ? { grossAmountCents: cents(received), effectiveDate: today, paymentMethod: 'pix' } : null,
        installments: adjusted ? [
          { dueDate: next, expectedAmountCents: cents(4000) },
          { dueDate: later, expectedAmountCents: cents(6000) },
        ] : [],
      })
      if (!sale.ok) throw new Error(sale.message)
      if (!adjusted && !returned) continue
      const { saleId } = sale.data
      const detail = await sales.getSaleDetail(companyAId, saleId)
      if (!detail.ok) throw new Error(detail.message)
      const current = await pgAdmin.query('select version from public.inventory_items where id = $1', [itemId])
      const result = await sales.recordAdjustment!({
        companyId: companyAId, saleId, expectedVersion: 1, effectiveDate: today,
        idempotencyKey: `mvp02-adjust-${name}-${runSuffix}`,
        adjustmentKind: returned ? 'physical_return' : 'post_sale_discount',
        reason: 'Ajuste da venda de teste',
        lines: [{
          saleLineId: detail.data.lines[0]!.id, physicalReturn: returned,
          ...(returned ? { expectedItemVersion: current.rows[0].version } : {}),
          revenueAdjustmentCents: cents(returned ? 10000 : 4000),
        }],
      })
      if (!result.ok) throw new Error(result.message)
      if (returned) await repair(itemId, result.data.returnedItems[0]!.itemVersionAfterReturn, 2000)
    }

    const exported = await createSupabaseFinanceService(clientA).exportEntries!(companyAId, 'receivables')
    if (!exported.ok) throw new Error(exported.message)
    const csv = buildFinanceCsv(exported.data, 'receivables')
    if (!csv.ok) throw new Error(csv.reason)
    const lines = csv.file.content.split('\r\n').slice(1)
    expect(lines.sort()).toEqual([
      `${today};Parcial;Peça sintética;100,00;40,00;60,00;;Parcialmente recebida`,
      `${today};Quitada;Peça sintética;100,00;100,00;0,00;;Recebida integralmente`,
      `${today};Ajustada;Peça sintética;100,00;0,00;60,00;${later};A receber`,
      `${today};Devolvida;Peça sintética;100,00;0,00;0,00;;Saldo cancelado`,
    ].sort())
    const position = await clientA.rpc('query_bi04_position_components', {
      p_company_id: companyAId, p_position_date: exported.data.businessDate,
    })
    expect(position.error).toBeNull()
    const total = lines.reduce((sum, line) => sum + BigInt(line.split(';')[5]!.replace(',', '')), 0n)
    expect(position.data.operationalReceivables).toMatchObject({ remainingCents: String(total), openCount: 2 })
    const cash = await exportRpc(clientA, companyAId, 'cash', { p_origin: 'sale_receipt' })
    expect(cash.data!.items.map((row) => Number(row.amount_cents)).sort((a, b) => a - b)).toEqual([4000, 10000])
    const outside = await exportRpc(clientA, companyAId, 'receivables', { p_date_from: next })
    expect(outside.data!.items).toEqual([])
    const filtered = await exportRpc(clientA, companyAId, 'receivables', {
      p_date_from: today, p_date_to: today, p_origin: 'general_expense', p_obligation_status: 'paid',
    })
    expect(filtered.data!.total).toBe(4)
    expect((await exportRpc(clientB, companyBId, 'receivables')).data!.items).toEqual([])

    const stock = await inventory.exportInventory!(companyAId, { ...DEFAULT_INVENTORY_QUERY, search: 'EXP-Devolvida' })
    if (!stock.ok) throw new Error(stock.message)
    expect(stock.data.items).toHaveLength(1)
    expect(stock.data.items[0]).toMatchObject({
      cycleNumber: 2, cycleBaseCostCents: 65000, directCostCents: 2000, totalCostCents: 67000,
    })
    const file = buildInventoryCsv(stock.data)
    if (!file.ok) throw new Error(file.reason)
    expect(file.file.content).toContain(';650,00;conhecido;20,00;670,00;')
  }, 60000)

  it('é somente leitura: função stable, security invoker e nenhuma tabela financeira alterada', async () => {
    const meta = await pgAdmin.query<{ provolatile: string; prosecdef: boolean }>(
      `select provolatile, prosecdef from pg_proc f join pg_namespace n on n.oid = f.pronamespace
       where n.nspname = 'public' and f.proname = 'export_company_financial_entries'`,
    )
    expect(meta.rows).toEqual([{ provolatile: 's', prosecdef: false }])
    const digest = () =>
      pgAdmin.query<{ d: string }>(
        `select md5(
           coalesce((select string_agg(t::text, '|' order by t.id) from public.cash_entries t where company_id = $1), '') ||
           coalesce((select string_agg(t::text, '|' order by t.id) from public.financial_obligations t where company_id = $1), '') ||
           coalesce((select string_agg(t::text, '|' order by t.id) from public.financial_settlements t where company_id = $1), '') ||
           coalesce((select string_agg(t::text, '|' order by t.id) from internal.command_executions t where company_id = $1), '')
         ) as d`,
        [companyAId],
      )
    const before = (await digest()).rows[0]!.d
    await exportRpc(clientA, companyAId, 'cash')
    await exportRpc(clientA, companyAId, 'obligations', { p_obligation_status: 'open_or_partial' })
    await exportRpc(clientA, companyAId, 'receivables')
    expect((await digest()).rows[0]!.d).toBe(before)
  })
})
