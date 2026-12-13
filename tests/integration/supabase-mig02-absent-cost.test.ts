import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate, parseMoneyCents, type LegacyBusinessDate } from '../../src/domain/contracts'
import { buildCanonicalRowOriginKey, evaluateMigrationBatchReview } from '../../src/migration/confirmationDomain'
import type {
  ExistingLegacyRecordSummary,
  MigrationAuditFileEntry,
  MigrationSalesRowSubmissionInput,
  ReviewMigrationBatchInput,
} from '../../src/migration/confirmationTypes'
import { MIGRATION_MAPPING_VERSION } from '../../src/migration/limits'
import type { PreparedProvenance } from '../../src/migration/types'
import { confirmFor, createOwner, review, type Scope } from './mig03-opening-fixtures'

/**
 * MIG-02 · custo ausente declarado (D-11), migration 20261213040000. Dados 100% sintéticos, dentro de uma
 * transação desfeita ao fim de cada teste. Cobre: escolha explícita, em branco sem escolha, zero confirmado,
 * lote misto, reenvio idempotente, duplicidade, isolamento entre empresas, constraints e o leitor mensal
 * `query_bi04_reconciled_months`.
 */

const cents = parseMoneyCents
const MARCH_2026: LegacyBusinessDate = parseLegacyBusinessDate({
  precision: 'month_only',
  competenceYear: 2026,
  competenceMonth: 3,
})
const UNKNOWN_DATE: LegacyBusinessDate = parseLegacyBusinessDate({ precision: 'unknown' })

const connectionString = process.env.DATABASE_URL?.trim() ?? ''
let client: Client
let a: Scope
let b: Scope

beforeAll(async () => {
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para a prova de custo ausente.')
  }
  client = new Client({ connectionString })
  await client.connect()
})

afterAll(async () => {
  await client.end()
})

beforeEach(async () => {
  await client.query('begin')
  a = await createOwner(client, 'Custo ausente A')
  b = await createOwner(client, 'Custo ausente B')
})

afterEach(() => client.query('rollback').catch(() => undefined))

interface RpcResult<T = unknown> {
  readonly data: T | null
  readonly error: { readonly code?: string; readonly message: string; readonly hint?: string } | null
}

/** Chama a RPC como `authenticated` com a identidade informada, dentro de um savepoint. */
async function rpc<T = unknown>(
  userId: string | null,
  name: string,
  args: Record<string, unknown>,
  table = false,
): Promise<RpcResult<T>> {
  await client.query('savepoint rpc_call')
  try {
    await client.query('set local role authenticated')
    await client.query(
      "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
      [userId ?? '', userId ? JSON.stringify({ sub: userId, role: 'authenticated' }) : ''],
    )
    const keys = Object.keys(args)
    const values = Object.values(args).map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v))
    const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
    const result = await client.query<{ data: T }>(
      table
        ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as data from ${call} as t`
        : `select ${call} as data`,
      values,
    )
    await client.query('reset role')
    await client.query('release savepoint rpc_call')
    return { data: result.rows[0]!.data, error: null }
  } catch (error) {
    await client.query('rollback to savepoint rpc_call')
    await client.query('reset role')
    const { code, message, hint } = error as { code?: string; message: string; hint?: string }
    return { data: null, error: { code, message, hint } }
  }
}

let seq = 0

function provenance(overrides: Partial<PreparedProvenance> = {}): PreparedProvenance {
  seq += 1
  return {
    fileName: 'marco_2026_sintetico.xlsx',
    contentSha256: (seq.toString(16).padStart(2, '0') + 'a'.repeat(64)).slice(0, 64),
    sheetName: 'Planilha de Lucro por Venda',
    sheetIndex: 0,
    rowNumber: 8 + seq,
    mappingVersion: MIGRATION_MAPPING_VERSION,
    preparedAt: '2026-12-11T18:00:00.000Z',
    ...overrides,
  }
}

interface RowOptions {
  readonly rowId: string
  readonly product?: string
  readonly quantity?: number
  readonly cost?: number | null
  readonly price?: number | null
  readonly zero?: boolean
  readonly absent?: boolean
  /** Custo total que a planilha informa para a linha (centavos). */
  readonly informedTotal?: number
  /** Ciência explícita (subtotalDivergenceConfirmed). */
  readonly aware?: boolean
  readonly competence?: LegacyBusinessDate
  readonly disposition?: MigrationSalesRowSubmissionInput['disposition']
  readonly sameFile?: PreparedProvenance
  readonly sha?: string
}

function sale(options: RowOptions): MigrationSalesRowSubmissionInput {
  const product = options.product ?? 'Placa Sintética RX 6600'
  const quantity = options.quantity ?? 1
  const cost = options.cost === undefined ? null : options.cost
  const price = options.price === undefined ? 50_000 : options.price
  const prov = options.sameFile ?? provenance(options.sha ? { contentSha256: options.sha } : {})
  return {
    rowId: options.rowId,
    selected: true,
    provenance: prov,
    original: {
      rawProductName: product,
      normalizedProductName: product,
      isNumericProductName: false,
      rawQuantity: String(quantity),
      quantity,
      rawUnitCost: cost === null ? null : 'valor',
      unitCostCents: cost === null ? null : cents(cost),
      isExplicitZeroCost: cost === 0,
      rawUnitSalePrice: price === null ? null : 'valor',
      unitSalePriceCents: price === null ? null : cents(price),
      isExplicitZeroSalePrice: price === 0,
      informedTotalCostCents: options.informedTotal === undefined ? null : cents(options.informedTotal),
      informedTotalCostSource: options.informedTotal === undefined ? 'absent' : 'formula_cache',
      informedTotalRevenueCents: null,
      informedTotalRevenueSource: 'absent',
      suggestedCompetence: options.competence ?? MARCH_2026,
      originalIssues: [],
    },
    revised: {
      productName: product,
      numericProductNameConfirmed: false,
      quantity,
      unitCostCents: cost === null ? null : cents(cost),
      unitSalePriceCents: price === null ? null : cents(price),
      zeroConfirmations: {
        unitCostZeroConfirmed: options.zero === true,
        unitSalePriceZeroConfirmed: false,
        ...(options.absent === undefined ? {} : { unitCostAbsentConfirmed: options.absent }),
      },
      subtotalDivergenceConfirmed: options.aware === true,
      competence: options.competence ?? MARCH_2026,
      notes: null,
    },
    disposition: options.disposition ?? 'confirm_legacy_sale',
    conflictResolution: null,
    ongoingAcquisitionRef: null,
  }
}

function audit(rows: readonly MigrationSalesRowSubmissionInput[]): MigrationAuditFileEntry[] {
  const seen = new Map<string, MigrationAuditFileEntry>()
  for (const { provenance: p } of rows) {
    seen.set(`${p.contentSha256}:${p.sheetIndex}`, {
      fileName: p.fileName,
      contentSha256: p.contentSha256,
      sheetName: p.sheetName,
      sheetIndex: p.sheetIndex,
      mappingVersion: p.mappingVersion,
      preparedAt: p.preparedAt,
    })
  }
  return [...seen.values()]
}

function batch(scope: Scope, rows: readonly MigrationSalesRowSubmissionInput[]): ReviewMigrationBatchInput {
  return { companyId: scope.company, auditFiles: audit(rows), salesRows: rows, expenseRows: [] }
}

interface ServerRow {
  readonly rowId: string
  readonly reviewState: string
  readonly hasConfirmedAbsentCost: boolean
  readonly hasConfirmedZeroCost: boolean
  readonly calculatedTotalCostCents: string | number | null
  readonly calculatedTotalRevenueCents: string | number | null
  readonly conflict: {
    readonly kind: string
    readonly fieldComparisons: readonly { readonly field: string; readonly comparison: string; readonly incomingDisplay: string; readonly existingDisplay: string }[]
  } | null
  readonly fieldErrors: readonly { readonly code: string }[]
}

interface ServerReview {
  readonly contractVersion: string
  readonly contentHash: string
  readonly reviewVersion: string
  readonly canConfirm: boolean
  readonly salesRows: readonly ServerRow[]
  readonly fieldErrors: readonly { readonly rowId: string; readonly code: string }[]
  readonly effectSummary: {
    readonly salesReadyToConfirmCount: number
    readonly confirmedZeroFieldsCount: number
    readonly confirmedAbsentCostCount: number
    readonly totalSalesCostAggregateCents: string
    readonly totalSalesRevenueAggregateCents: string
    readonly byCompetence: readonly Record<string, unknown>[]
  }
}

async function serverReview(scope: Scope, input: ReviewMigrationBatchInput): Promise<ServerReview> {
  const result = await rpc<ServerReview>(scope.user, 'review_migration_batch', {
    p_company_id: input.companyId,
    p_audit_files: input.auditFiles,
    p_sales_rows: input.salesRows,
    p_expense_rows: input.expenseRows,
    p_unselected_candidate_rows_count: 0,
  })
  expect(result.error).toBeNull()
  return result.data!
}

interface ConfirmRow {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: {
    readonly contractVersion: string
    readonly replayed: boolean
    readonly batchId: string
    readonly summary: ServerReview['effectSummary']
    readonly rowOutcomes: readonly { readonly rowId: string; readonly outcomeStatus: string; readonly createdLegacySaleId?: string }[]
  }
}

async function confirmBatch(
  scope: Scope,
  input: ReviewMigrationBatchInput,
  key: string,
  version?: string,
): Promise<RpcResult<ConfirmRow[]>> {
  const expected = version ?? (await serverReview(scope, input)).reviewVersion
  return rpc<ConfirmRow[]>(
    scope.user,
    'confirm_migration_batch',
    {
      p_company_id: scope.company,
      p_idempotency_key: key,
      p_expected_review_version: expected,
      p_user_confirmed_effect: true,
      p_audit_files: input.auditFiles,
      p_sales_rows: input.salesRows,
      p_expense_rows: input.expenseRows,
      p_unselected_candidate_rows_count: 0,
    },
    true,
  )
}

interface LegacyDb {
  readonly origin: string
  readonly unit_cost_cents: string | null
  readonly total_cost_cents: string | null
  readonly unit_sale_price_cents: string
  readonly total_revenue_cents: string
  readonly unit_cost_zero_confirmed: boolean
  readonly unit_cost_absent_confirmed: boolean
}

async function legacyRows(scope: Scope): Promise<LegacyDb[]> {
  const result = await client.query<LegacyDb>(
    `select canonical_origin_key as origin, unit_cost_cents, total_cost_cents, unit_sale_price_cents,
       total_revenue_cents, unit_cost_zero_confirmed, unit_cost_absent_confirmed
     from public.legacy_sales_records where company_id = $1 order by row_number`,
    [scope.company],
  )
  return result.rows
}

describe('MIG-02 · custo ausente declarado (D-11)', () => {
  it('em branco sem escolha continua pendente, zero exige confirmação própria e a escolha excludente é validada, com paridade TS/SQL', async () => {
    const blank = sale({ rowId: 'blank', product: 'Peça em branco' })
    const zeroUnconfirmed = sale({ rowId: 'zero-sem-confirmar', product: 'Peça zero sem confirmar', cost: 0 })
    const zeroConfirmed = sale({ rowId: 'zero-confirmado', product: 'Peça zero confirmado', cost: 0, zero: true })
    const absent = sale({ rowId: 'ausente', product: 'Peça ausente', absent: true })
    const both = sale({ rowId: 'ambos', product: 'Peça ambos', absent: true, zero: true })
    const absentWithValue = sale({ rowId: 'ausente-com-valor', product: 'Peça com valor', cost: 12_345, absent: true })
    const absentWithoutRevenue = sale({ rowId: 'ausente-sem-receita', product: 'Peça sem receita', absent: true, price: null })
    const input = batch(a, [blank, zeroUnconfirmed, zeroConfirmed, absent, both, absentWithValue, absentWithoutRevenue])

    const server = await serverReview(a, input)
    const byId = new Map(server.salesRows.map((row) => [row.rowId, row]))
    const codes = (id: string) => byId.get(id)!.fieldErrors.map((e) => e.code)

    expect(server.canConfirm).toBe(false)
    expect(server.contractVersion).toBe('mig-02-contract.v2')
    expect(codes('blank')).toEqual(['missing_unit_cost_blocks_confirmation'])
    expect(byId.get('blank')!.reviewState).toBe('validation_error')
    expect(codes('zero-sem-confirmar')).toEqual(['explicit_zero_cost_requires_confirmation'])
    expect(byId.get('zero-sem-confirmar')!.reviewState).toBe('zero_confirmation_required')
    expect(codes('zero-confirmado')).toEqual([])
    expect(byId.get('zero-confirmado')).toMatchObject({ hasConfirmedZeroCost: true, hasConfirmedAbsentCost: false })
    expect(codes('ausente')).toEqual([])
    expect(byId.get('ausente')).toMatchObject({ hasConfirmedZeroCost: false, hasConfirmedAbsentCost: true })
    expect(byId.get('ausente')!.calculatedTotalCostCents).toBeNull()
    expect(Number(byId.get('ausente')!.calculatedTotalRevenueCents)).toBe(50_000)
    expect(codes('ambos')).toEqual(['cost_absent_and_zero_confirmed_exclusive'])
    expect(codes('ausente-com-valor')).toEqual(['cost_absent_conflicts_with_value'])
    // Receita, data e produto continuam obrigatórios.
    expect(codes('ausente-sem-receita')).toEqual(['missing_unit_sale_price_blocks_confirmation'])

    // A confirmação recusa o lote com pendências e nada é gravado.
    const refused = await confirmBatch(a, input, 'ausente-recusa', server.reviewVersion)
    expect(refused.error?.code).toBe('P0422')
    expect(await legacyRows(a)).toHaveLength(0)

    // Paridade com o domínio TypeScript: mesmo hash, mesmo estado e mesmos códigos de erro por linha.
    const local = await evaluateMigrationBatchReview(input)
    expect(local.contentHash).toBe(server.contentHash)
    expect(local.canConfirm).toBe(server.canConfirm)
    for (const row of local.salesRows) {
      const remote = byId.get(row.rowId)!
      expect([row.rowId, row.reviewState]).toEqual([row.rowId, remote.reviewState])
      expect(row.fieldErrors.map((e) => e.code).sort()).toEqual(remote.fieldErrors.map((e) => e.code).sort())
      expect(row.hasConfirmedAbsentCost).toBe(remote.hasConfirmedAbsentCost)
    }
  })

  it('lote misto grava custo conhecido, zero confirmado e ausente como coisas distintas; reenvio é idempotente', async () => {
    const known = sale({ rowId: 'conhecido', product: 'GPU conhecida', quantity: 2, cost: 90_000, price: 125_000 })
    const zero = sale({ rowId: 'zero', product: 'Brinde', cost: 0, zero: true, price: 20_000 })
    const absent = sale({ rowId: 'ausente', product: 'Fonte sem custo', absent: true, quantity: 3, price: 50_000 })
    const pending = sale({ rowId: 'pendente', product: 'Cabo pendente', disposition: 'keep_in_review' })
    const input = batch(a, [known, zero, absent, pending])
    const server = await serverReview(a, input)
    expect(server.canConfirm).toBe(true)
    expect(server.effectSummary).toMatchObject({
      salesReadyToConfirmCount: 3,
      confirmedZeroFieldsCount: 1,
      confirmedAbsentCostCount: 1,
      totalSalesCostAggregateCents: '180000',
      totalSalesRevenueAggregateCents: String(250_000 + 20_000 + 150_000),
    })
    expect(server.effectSummary.byCompetence[0]).toMatchObject({
      salesConfirmedCount: 3,
      salesConfirmedZeroCostCount: 1,
      salesConfirmedAbsentCostCount: 1,
    })

    const first = await confirmBatch(a, input, 'misto-1', server.reviewVersion)
    expect(first.error).toBeNull()
    const firstRow = first.data![0]!
    expect(firstRow.replayed).toBe(false)
    expect(firstRow.response_payload.contractVersion).toBe('mig-02-contract.v2')
    expect(firstRow.response_payload.summary.confirmedAbsentCostCount).toBe(1)

    const rows = await legacyRows(a)
    expect(rows).toHaveLength(3)
    const byProduct = new Map(
      (await client.query<{ product_name: string; id: string }>(
        'select product_name, id from public.legacy_sales_records where company_id = $1',
        [a.company],
      )).rows.map((r) => [r.product_name, r.id]),
    )
    const get = async (name: string) =>
      (await client.query<LegacyDb>('select * from public.legacy_sales_records where id = $1', [byProduct.get(name)])).rows[0]!
    expect(await get('GPU conhecida')).toMatchObject({
      unit_cost_cents: '90000',
      total_cost_cents: '180000',
      unit_cost_zero_confirmed: false,
      unit_cost_absent_confirmed: false,
    })
    expect(await get('Brinde')).toMatchObject({
      unit_cost_cents: '0',
      total_cost_cents: '0',
      unit_cost_zero_confirmed: true,
      unit_cost_absent_confirmed: false,
    })
    expect(await get('Fonte sem custo')).toMatchObject({
      unit_cost_cents: null,
      total_cost_cents: null,
      unit_sale_price_cents: '50000',
      total_revenue_cents: '150000',
      unit_cost_zero_confirmed: false,
      unit_cost_absent_confirmed: true,
    })

    // Reenvio com a mesma chave devolve o recibo, sem segundo lote nem segunda gravação.
    const replay = await confirmBatch(a, input, 'misto-1', server.reviewVersion)
    expect(replay.error).toBeNull()
    expect(replay.data![0]).toMatchObject({ replayed: true, execution_id: firstRow.execution_id })
    expect(replay.data![0]!.response_payload.batchId).toBe(firstRow.response_payload.batchId)
    expect(await legacyRows(a)).toHaveLength(3)
    const batches = await client.query('select 1 from public.import_batches where company_id = $1', [a.company])
    expect(batches.rowCount).toBe(1)
    const stored = await client.query<{ contract_version: string }>(
      'select contract_version from public.import_batches where company_id = $1',
      [a.company],
    )
    expect(stored.rows[0]!.contract_version).toBe('mig-02-contract.v2')

    // Mesma origem em novo envio (outra chave): nada duplica.
    const again = await confirmBatch(a, input, 'misto-2')
    expect(again.error).toBeNull()
    expect(await legacyRows(a)).toHaveLength(3)
  })

  it('duplicidade: ausente não é igual a zero nem a outro ausente sem os demais sinais, e é igual a ausente com todos eles', async () => {
    // Registros já confirmados, com competência conhecida.
    const existing = batch(a, [
      sale({ rowId: 'e-ausente', product: 'Placa Dupla', absent: true, quantity: 2, price: 70_000 }),
      sale({ rowId: 'e-zero', product: 'Placa Zero', cost: 0, zero: true, quantity: 2, price: 70_000 }),
      sale({ rowId: 'e-conhecido', product: 'Placa Conhecida', cost: 30_000, quantity: 2, price: 70_000 }),
    ])
    expect((await confirmBatch(a, existing, 'dup-base')).error).toBeNull()

    // Entrada sem competência: só os sinais produto, quantidade, preço e custo decidem.
    const candidate = (rowId: string, product: string, overrides: Partial<RowOptions>) =>
      sale({ rowId, product, competence: UNKNOWN_DATE, quantity: 2, price: 70_000, ...overrides })
    const input = batch(a, [
      candidate('i-ausente-igual', 'Placa Dupla', { absent: true }),
      candidate('i-ausente-preco-outro', 'Placa Dupla', { absent: true, price: 70_001 }),
      candidate('i-zero-vs-ausente', 'Placa Dupla', { cost: 0, zero: true }),
      candidate('i-ausente-vs-zero', 'Placa Zero', { absent: true }),
      candidate('i-ausente-vs-conhecido', 'Placa Conhecida', { absent: true }),
      candidate('i-zero-igual', 'Placa Zero', { cost: 0, zero: true }),
    ])
    const server = await serverReview(a, input)
    const conflict = new Map(server.salesRows.map((r) => [r.rowId, r.conflict?.kind ?? null]))
    expect(conflict.get('i-ausente-igual')).toBe('similar_cross_file_record')
    expect(conflict.get('i-ausente-preco-outro')).toBeNull()
    expect(conflict.get('i-zero-vs-ausente')).toBeNull()
    expect(conflict.get('i-ausente-vs-zero')).toBeNull()
    expect(conflict.get('i-ausente-vs-conhecido')).toBeNull()
    expect(conflict.get('i-zero-igual')).toBe('similar_cross_file_record')

    // Mesma regra dentro do lote, entre arquivos diferentes.
    const intra = batch(a, [
      candidate('a1', 'Fonte X', { absent: true, sha: 'c1'.padEnd(64, 'c') }),
      candidate('a2', 'Fonte X', { absent: true, sha: 'c2'.padEnd(64, 'c') }),
      candidate('z1', 'Fonte Y', { cost: 0, zero: true, sha: 'c3'.padEnd(64, 'c') }),
      candidate('a3', 'Fonte Y', { absent: true, sha: 'c4'.padEnd(64, 'c') }),
    ])
    const intraServer = await serverReview(a, intra)
    const intraConflict = new Map(intraServer.salesRows.map((r) => [r.rowId, r.conflict?.kind ?? null]))
    expect(intraConflict.get('a1')).toBe('similar_cross_file_record')
    expect(intraConflict.get('a2')).toBe('similar_cross_file_record')
    expect(intraConflict.get('z1')).toBeNull()
    expect(intraConflict.get('a3')).toBeNull()

    // O domínio TypeScript decide igual ao servidor nos mesmos casos.
    const local = await evaluateMigrationBatchReview(intra)
    for (const row of local.salesRows) {
      expect([row.rowId, row.conflict?.kind ?? null]).toEqual([row.rowId, intraConflict.get(row.rowId)])
    }
  })

  it('custo total informado na planilha: declarar custo ausente exige ciência no servidor, com paridade TS/SQL; total zero ou ausente não exige', async () => {
    const withoutAwareness = sale({ rowId: 'sem-ciencia', product: 'Fonte com total A', absent: true, informedTotal: 45_000 })
    const aware = sale({ rowId: 'com-ciencia', product: 'Fonte com total B', absent: true, informedTotal: 45_000, aware: true })
    const zeroTotal = sale({ rowId: 'total-zero', product: 'Fonte total zero', absent: true, informedTotal: 0 })
    const noTotal = sale({ rowId: 'total-ausente', product: 'Fonte sem total', absent: true })
    const blankWithTotal = sale({ rowId: 'branco-com-total', product: 'Fonte em branco', informedTotal: 45_000 })
    const known = sale({ rowId: 'conhecido', product: 'Fonte conhecida', cost: 45_000, informedTotal: 45_000 })
    const input = batch(a, [withoutAwareness, aware, zeroTotal, noTotal, blankWithTotal, known])

    const server = await serverReview(a, input)
    const byId = new Map(server.salesRows.map((row) => [row.rowId, row]))
    const codes = (id: string) => byId.get(id)!.fieldErrors.map((e) => e.code)
    expect(codes('sem-ciencia')).toEqual(['absent_cost_ignores_informed_total'])
    expect(byId.get('sem-ciencia')!.reviewState).toBe('validation_error')
    expect(codes('com-ciencia')).toEqual([])
    expect(byId.get('com-ciencia')!.hasConfirmedAbsentCost).toBe(true)
    expect(codes('total-zero')).toEqual([])
    expect(codes('total-ausente')).toEqual([])
    expect(codes('branco-com-total')).toEqual(['missing_unit_cost_blocks_confirmation'])
    expect(codes('conhecido')).toEqual([])
    expect(server.canConfirm).toBe(false)

    // Paridade com o TypeScript: mesmo hash, mesmo estado e mesmos códigos.
    const local = await evaluateMigrationBatchReview(input)
    expect(local.contentHash).toBe(server.contentHash)
    for (const row of local.salesRows) {
      const remote = byId.get(row.rowId)!
      expect([row.rowId, row.reviewState]).toEqual([row.rowId, remote.reviewState])
      expect(row.fieldErrors.map((e) => e.code).sort()).toEqual(remote.fieldErrors.map((e) => e.code).sort())
    }

    // A confirmação recusa o lote com a linha sem ciência e nada é gravado.
    const refused = await confirmBatch(a, input, 'total-recusa', server.reviewVersion)
    expect(refused.error?.code).toBe('P0422')
    expect(await legacyRows(a)).toHaveLength(0)

    // Com ciência (e sem as linhas inválidas), o lote confirma e o total informado não vira custo.
    const ok = batch(a, [aware, zeroTotal, noTotal, known])
    const confirmed = await confirmBatch(a, ok, 'total-ok')
    expect(confirmed.error).toBeNull()
    const stored = await legacyRows(a)
    expect(stored).toHaveLength(4)
    expect(stored.filter((row) => row.unit_cost_cents === null)).toHaveLength(3)
    expect(stored.filter((row) => row.unit_cost_absent_confirmed)).toHaveLength(3)
    expect(stored.every((row) => row.unit_cost_cents === null || row.total_cost_cents === row.unit_cost_cents)).toBe(true)
  })

  it('reimportação da mesma origem: custo ausente dos dois lados compara como igual; ausente contra zero ou conhecido segue diferente, com paridade TS/SQL', async () => {
    const original = sale({ rowId: 'origem-ausente', product: 'Fonte reimportada', absent: true, price: 60_000 })
    expect((await confirmBatch(a, batch(a, [original]), 'reimport-base')).error).toBeNull()
    const record = (
      await client.query<{ id: string; imported_at: string }>(
        'select id, imported_at::text from public.legacy_sales_records where company_id = $1',
        [a.company],
      )
    ).rows[0]!
    const prov = original.provenance
    const existing: ExistingLegacyRecordSummary = {
      recordId: record.id,
      recordKind: 'legacy_sale',
      companyId: a.company,
      canonicalOriginKey: buildCanonicalRowOriginKey({
        companyId: a.company,
        contentSha256: prov.contentSha256,
        sheetIndex: prov.sheetIndex,
        rowNumber: prov.rowNumber,
      }),
      provenance: {
        ...prov,
        importedByUserId: a.user,
        importedAt: new Date(record.imported_at).toISOString(),
      },
      productOrLabel: 'Fonte reimportada',
      competence: MARCH_2026,
      quantity: 1,
      unitCostCents: null,
      unitSalePriceCents: cents(60_000),
      totalCostCents: null,
      totalRevenueCents: cents(60_000),
      expenseAmountCents: null,
      expensePercentBasisPoints: null,
    }

    const costOf = (row: ServerRow | undefined) =>
      row?.conflict?.fieldComparisons.find((entry) => entry.field === 'unitCostCents')
    const variants = [
      sale({ rowId: 'igual', product: 'Fonte reimportada', absent: true, price: 60_000, sameFile: prov }),
      sale({ rowId: 'zero', product: 'Fonte reimportada', cost: 0, zero: true, price: 60_000, sameFile: prov }),
      sale({ rowId: 'conhecido', product: 'Fonte reimportada', cost: 1_000, price: 60_000, sameFile: prov }),
    ]
    for (const variant of variants) {
      const input = batch(a, [variant])
      const server = await serverReview(a, input)
      const remote = server.salesRows[0]!
      expect(remote.conflict?.kind, variant.rowId).toBe('exact_origin_already_confirmed')
      const local = (await evaluateMigrationBatchReview(input, { existingRecords: [existing] })).salesRows[0]!
      const localCost = local.conflict?.fieldComparisons.find((entry) => entry.field === 'unitCostCents')
      expect(localCost?.comparison, variant.rowId).toBe(costOf(remote)?.comparison)
      expect(costOf(remote)?.comparison, variant.rowId).toBe(variant.rowId === 'igual' ? 'equal' : 'different')
    }
    const same = costOf((await serverReview(a, batch(a, [variants[0]!]))).salesRows[0])
    expect(same).toMatchObject({ incomingDisplay: 'Ausente', existingDisplay: 'Ausente' })
  })

  it('isola as empresas: B não confirma na empresa A, não enxerga os registros e a mesma origem existe nas duas', async () => {
    const rows = [sale({ rowId: 'iso', product: 'Peça isolada', absent: true, price: 40_000 })]
    expect((await confirmBatch(a, batch(a, rows), 'iso-a')).error).toBeNull()

    // B tentando operar na empresa A é recusado.
    const foreign = await rpc(b.user, 'review_migration_batch', {
      p_company_id: a.company,
      p_audit_files: audit(rows),
      p_sales_rows: rows,
      p_expense_rows: [],
      p_unselected_candidate_rows_count: 0,
    })
    expect(foreign.error?.code).toBe('42501')

    // A mesma planilha na empresa B vira registro próprio, sem conflito de origem.
    const rowsB = rows.map((row) => ({ ...row, rowId: 'iso-b' }))
    expect((await confirmBatch(b, batch(b, rowsB), 'iso-b')).error).toBeNull()
    expect(await legacyRows(a)).toHaveLength(1)
    expect(await legacyRows(b)).toHaveLength(1)

    // RLS: cada dono só lê os próprios registros, inclusive os de custo ausente.
    await client.query('savepoint rls')
    await client.query('set local role authenticated')
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [b.user])
    const seenByB = await client.query<{ company_id: string; unit_cost_absent_confirmed: boolean }>(
      'select company_id, unit_cost_absent_confirmed from public.legacy_sales_records',
    )
    await client.query('reset role')
    await client.query('rollback to savepoint rls')
    expect(seenByB.rows).toEqual([{ company_id: b.company, unit_cost_absent_confirmed: true }])
  })

  it('VEN-HIST isola empresas, pagina por cursor e totaliza o filtro inteiro sem imputar custo', async () => {
    const rows = [
      sale({ rowId: '1', product: 'GPU conhecida', quantity: 2, cost: 90001, price: 90000 }),
      sale({ rowId: '2', product: 'GPU sem custo', absent: true, price: 199 }),
      sale({ rowId: '3', product: 'Brinde', cost: 0, zero: true, price: 100 }),
    ]
    expect((await confirmBatch(a, batch(a, rows), 'ven-hist-a')).error).toBeNull()
    expect((await confirmBatch(b, batch(b, rows), 'ven-hist-b')).error).toBeNull()
    const args = { p_company_id: a.company, p_month: '2026-03', p_search: 'gpu', p_limit: 1 }
    const name = 'query_legacy_sales'
    expect((await rpc(b.user, name, args)).error?.code).toBe('42501')
    expect((await rpc(null, name, args)).error?.code).toBe('42501')
    const read = (extra = {}) => rpc<{ items: { id: string }[]; nextAfter: string | null }>(
      a.user, name, { ...args, ...extra },
    )
    const totals = { sales: 2, missingCost: 1, revenueCents: '180199', costCents: '180002', profitCents: '-2' }
    const first = await read()
    expect(first.error).toBeNull()
    expect(first.data).toMatchObject({ totals, nextAfter: first.data!.items[0]!.id })
    const second = await read({ p_after: first.data!.nextAfter })
    expect(second.data).toMatchObject({ totals, nextAfter: null })
    expect(second.data!.items[0]!.id).not.toBe(first.data!.items[0]!.id)
    expect((await read({ p_month: '2026-04' })).data).toMatchObject({ items: [], totals: { sales: 0 } })
    expect((await read({ p_search: 'sem custo' })).data).toMatchObject({
      totals: { costCents: null, profitCents: null, missingCost: 1 },
      items: [{ costCents: null, month: 3, year: 2026, batchId: expect.any(String) }],
    })
    expect((await read({ p_search: 'Brinde' })).data).toMatchObject({
      totals: { costCents: '0', profitCents: '100', missingCost: 0 },
    })
  })

  it('as constraints exigem marca junto do custo nulo, total nulo com unitário nulo e excluem zero confirmado com ausência', async () => {
    const batchId = await client
      .query<{ id: string }>(
        `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
           review_context_hash, review_version, confirmed_by, audit_files, summary)
         values ($1, gen_random_uuid(), $2, repeat('b', 64), repeat('b', 64), repeat('b', 64) || '.' || repeat('b', 64),
           $3, '[]', '{}') returning id`,
        [a.company, randomUUID(), a.user],
      )
      .then((r) => r.rows[0]!.id)
    let n = 100
    async function insert(values: { unit: number | null; total: number | null; zero: boolean; absent: boolean }) {
      n += 1
      const id = randomUUID()
      await client.query('savepoint c')
      try {
        await client.query(
          `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
             row_number, record_kind, record_id, batch_id, command_execution_id)
           values ($1, $2, repeat('a', 64), 0, $3, 'legacy_sale', $4, $5, gen_random_uuid())`,
          [a.company, `constraint-${n}`, n, id, batchId],
        )
        await client.query(
          `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
             content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
             product_name, normalized_product_name, date_precision, competence_year, competence_month, quantity,
             unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
             unit_cost_zero_confirmed, unit_cost_absent_confirmed, original_snapshot)
           values ($1, $2, $3, gen_random_uuid(), $4, repeat('a', 64), 0, $5, 'x.csv', 'S', 'm.v1', now(), $6,
             'Peça', 'peca', 'month_only', 2026, 3, 1, $7, 1000, $8, 1000, $9, $10, '{}')`,
          [id, a.company, batchId, `constraint-${n}`, n, a.user, values.unit, values.total, values.zero, values.absent],
        )
        await client.query('release savepoint c')
        return null
      } catch (error) {
        await client.query('rollback to savepoint c')
        return (error as { code?: string; constraint?: string }).constraint ?? (error as { code?: string }).code ?? 'erro'
      }
    }

    expect(await insert({ unit: null, total: null, zero: false, absent: true })).toBeNull()
    expect(await insert({ unit: 500, total: 500, zero: false, absent: false })).toBeNull()
    expect(await insert({ unit: 0, total: 0, zero: true, absent: false })).toBeNull()
    expect(await insert({ unit: null, total: null, zero: false, absent: false })).toBe(
      'legacy_sales_records_cost_absence_marker_check',
    )
    expect(await insert({ unit: 500, total: 500, zero: false, absent: true })).toBe(
      'legacy_sales_records_cost_absence_marker_check',
    )
    expect(await insert({ unit: null, total: 0, zero: false, absent: true })).toBe(
      'legacy_sales_records_total_cost_null_check',
    )
    expect(await insert({ unit: 500, total: null, zero: false, absent: false })).toBe(
      'legacy_sales_records_total_cost_null_check',
    )
    expect(await insert({ unit: null, total: null, zero: true, absent: true })).toBe(
      'legacy_sales_records_zero_absent_exclusive_check',
    )
    // Zero sem confirmação continua recusado pela constraint original.
    expect(await insert({ unit: 0, total: 0, zero: false, absent: false })).toBe(
      'legacy_sales_records_zero_cost_confirm_check',
    )
  })

  it('o leitor mensal da passagem única trata custo ausente como ausente: receita entra, lucro fica de fora e a linha é contada', async () => {
    const opened = await confirmFor(
      { client, owner: () => a.user, company: () => a.company },
      review(a.company, {
        cutoff: { referenceDate: '2026-11-15', sourceKind: 'spreadsheet_conference', sourceDescription: 'Conferência sintética' },
      }),
    )
    expect(opened.error).toBeNull()

    // Histórico de outubro confirmado pelo comando real, depois da abertura, é bloqueado pela guarda;
    // por isso semeamos com gatilhos desligados, como as demais provas do BI-04.
    const batchId = await client
      .query<{ id: string }>(
        `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
           review_context_hash, review_version, confirmed_by, audit_files, summary)
         values ($1, gen_random_uuid(), $2, repeat('b', 64), repeat('b', 64), repeat('b', 64) || '.' || repeat('b', 64),
           $3, '[]', '{}') returning id`,
        [a.company, randomUUID(), a.user],
      )
      .then((r) => r.rows[0]!.id)
    await client.query('set local session_replication_role = replica')
    const seed = [
      { n: 901, label: 'Com custo', revenue: 90_000, cost: 60_000, zero: false, absent: false },
      { n: 902, label: 'Custo zero', revenue: 12_000, cost: 0, zero: true, absent: false },
      { n: 903, label: 'Sem custo', revenue: 40_000, cost: null, zero: false, absent: true },
    ]
    for (const item of seed) {
      const id = randomUUID()
      await client.query(
        `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
           row_number, record_kind, record_id, batch_id, command_execution_id)
         values ($1, $2, repeat('a', 64), 0, $3, 'legacy_sale', $4, $5, gen_random_uuid())`,
        [a.company, `leitor-${item.n}`, item.n, id, batchId],
      )
      await client.query(
        `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
           content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
           product_name, normalized_product_name, date_precision, competence_year, competence_month, quantity,
           unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
           unit_cost_zero_confirmed, unit_cost_absent_confirmed, original_snapshot)
         values ($1, $2, $3, gen_random_uuid(), $4, repeat('a', 64), 0, $5, 'x.csv', 'S', 'm.v1', now(), $6,
           $7, internal.normalize_migration_text_token($7), 'month_only', 2026, 10, 1, $8, $9, $8, $9, $10, $11, '{}')`,
        [id, a.company, batchId, `leitor-${item.n}`, item.n, a.user, item.label, item.cost, item.revenue, item.zero, item.absent],
      )
    }
    await client.query('set local session_replication_role = origin')

    const result = await rpc<{ months: { month: string; history: Record<string, string | number> | null }[] }>(
      a.user,
      'query_bi04_reconciled_months',
      { p_company_id: a.company, p_from_month: '2026-10-01', p_to_month: '2026-10-01' },
    )
    expect(result.error).toBeNull()
    const october = result.data!.months.find((m) => m.month === '2026-10')!
    // 3 receitas conhecidas; só 2 têm lucro (o zero confirmado conta, o ausente não).
    expect(october.history).toMatchObject({
      count: 3,
      missing: 1,
      revenue: '142000',
      cost: '60000',
      profit: String(30_000 + 12_000),
    })
  })
})
