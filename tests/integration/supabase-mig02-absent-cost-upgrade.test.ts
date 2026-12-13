import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Client as PgClient } from 'pg'
import { describe, expect, it } from 'vitest'

/**
 * MIG-02 · custo ausente (D-11): upgrade sobre dados anteriores à migration 20261213040000.
 * Aplica todas as migrations anteriores num banco temporário, grava um lote antigo pelo comando real,
 * aplica a migration nova e prova que: as linhas antigas não mudam; o recibo antigo continua recuperável
 * (mesma chave, mesmo pedido, mesma resposta, versão v1); o mesmo pedido antigo mantém o mesmo hash de
 * revisão; e um lote novo já aceita custo ausente declarado.
 */

const NEW_MIGRATION = '20261213040000_mig02_absent_legacy_cost.sql'
/** Correções da revisão independente (par da abertura, total informado e reimportação). */
const FIX_MIGRATION = '20261213060000_mig02_absent_cost_review_fixes.sql'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de upgrade: ${name}`)
  }
  return value
}

function replaceDatabaseName(connectionString: string, dbName: string): string {
  const url = new URL(connectionString)
  url.pathname = `/${dbName}`
  return url.toString()
}

async function rpc<T>(
  conn: PgClient,
  userId: string,
  name: string,
  args: Record<string, unknown>,
  table = false,
): Promise<{ data: T | null; error: { code?: string; message: string } | null }> {
  await conn.query('begin')
  try {
    await conn.query('set local role authenticated')
    await conn.query("select set_config('request.jwt.claim.sub', $1, true)", [userId])
    const keys = Object.keys(args)
    const values = Object.values(args).map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v))
    const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
    const result = await conn.query<{ data: T }>(
      table
        ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as data from ${call} as t`
        : `select ${call} as data`,
      values,
    )
    await conn.query('reset role')
    await conn.query('commit')
    return { data: result.rows[0]!.data, error: null }
  } catch (error) {
    await conn.query('rollback')
    const { code, message } = error as { code?: string; message: string }
    return { data: null, error: { code, message } }
  }
}

const provenance = (n: number) => ({
  fileName: 'antigo.xlsx',
  contentSha256: (n.toString(16) + 'd'.repeat(64)).slice(0, 64),
  sheetName: 'Vendas',
  sheetIndex: 0,
  rowNumber: n,
  mappingVersion: 'mig-01.v1',
  preparedAt: '2026-12-11T18:00:00.000Z',
})

function oldRow(n: number, product: string, cost: number, zero: boolean) {
  return {
    rowId: `linha-${n}`,
    selected: true,
    disposition: 'confirm_legacy_sale',
    provenance: provenance(n),
    original: {
      rawProductName: product,
      normalizedProductName: product,
      isNumericProductName: false,
      rawQuantity: '1',
      quantity: 1,
      rawUnitCost: 'x',
      unitCostCents: cost,
      isExplicitZeroCost: zero,
      rawUnitSalePrice: 'y',
      unitSalePriceCents: 80_000,
      isExplicitZeroSalePrice: false,
      informedTotalCostCents: null,
      informedTotalCostSource: 'absent',
      informedTotalRevenueCents: null,
      informedTotalRevenueSource: 'absent',
      suggestedCompetence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 3 },
      originalIssues: [],
    },
    revised: {
      productName: product,
      numericProductNameConfirmed: false,
      quantity: 1,
      unitCostCents: cost,
      unitSalePriceCents: 80_000,
      zeroConfirmations: { unitCostZeroConfirmed: zero, unitSalePriceZeroConfirmed: false },
      subtotalDivergenceConfirmed: false,
      competence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 3 },
      notes: null,
    },
    conflictResolution: null,
    ongoingAcquisitionRef: null,
  }
}

describe('MIG-02 · custo ausente · upgrade sobre dados anteriores à migration', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  it('preserva linhas e recibos antigos, mantém o hash do pedido antigo e passa a aceitar custo ausente', async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
    expect(files).toContain(NEW_MIGRATION)
    expect(files).toContain(FIX_MIGRATION)
    const preSqls = await Promise.all(files.filter((f) => f < NEW_MIGRATION).map((f) => readFile(resolve(migrationsDir, f), 'utf8')))
    const newSql = await readFile(resolve(migrationsDir, NEW_MIGRATION), 'utf8')
    const fixSql = await readFile(resolve(migrationsDir, FIX_MIGRATION), 'utf8')

    const tempDb = `mig02_absent_upg_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const admin = new PgClient({ connectionString: databaseUrl })
    await admin.connect()
    try {
      await admin.query(`create database ${tempDb}`)
      const conn = new PgClient({ connectionString: replaceDatabaseName(databaseUrl, tempDb) })
      await conn.connect()
      try {
        await conn.query(`
          create schema if not exists auth;
          create table auth.users (id uuid primary key);
          create or replace function auth.uid()
          returns uuid language sql stable
          as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        `)
        for (const sql of preSqls) await conn.query(sql)

        const userId = randomUUID()
        await conn.query('insert into auth.users (id) values ($1)', [userId])
        const company = (
          await conn.query<{ id: string }>("insert into public.companies (name) values ('Empresa antiga') returning id")
        ).rows[0]!.id
        await conn.query(
          "insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')",
          [company, userId],
        )

        // Estado anterior: lote confirmado pelo comando antigo, com custo conhecido e zero confirmado.
        const rows = [oldRow(1, 'GPU antiga', 50_000, false), oldRow(2, 'Brinde antigo', 0, true)]
        const auditFiles = [
          {
            fileName: 'antigo.xlsx',
            contentSha256: provenance(1).contentSha256,
            sheetName: 'Vendas',
            sheetIndex: 0,
            mappingVersion: 'mig-01.v1',
            preparedAt: '2026-12-11T18:00:00.000Z',
          },
          {
            fileName: 'antigo.xlsx',
            contentSha256: provenance(2).contentSha256,
            sheetName: 'Vendas',
            sheetIndex: 0,
            mappingVersion: 'mig-01.v1',
            preparedAt: '2026-12-11T18:00:00.000Z',
          },
        ]
        const reviewArgs = {
          p_company_id: company,
          p_audit_files: auditFiles,
          p_sales_rows: rows,
          p_expense_rows: [],
          p_unselected_candidate_rows_count: 0,
        }
        const reviewBefore = await rpc<{ reviewVersion: string; contractVersion: string; canConfirm: boolean }>(
          conn,
          userId,
          'review_migration_batch',
          reviewArgs,
        )
        expect(reviewBefore.error).toBeNull()
        expect(reviewBefore.data).toMatchObject({ canConfirm: true, contractVersion: 'mig-02-contract.v1' })
        // Pedido antigo ainda não confirmado: serve para provar que o hash de revisão não muda com a migration.
        const pendingRow = oldRow(4, 'Pedido antigo pendente', 70_000, false)
        const pendingArgs = {
          ...reviewArgs,
          p_audit_files: [{ ...auditFiles[0]!, contentSha256: provenance(4).contentSha256 }],
          p_sales_rows: [pendingRow],
        }
        const pendingBefore = await rpc<{ reviewVersion: string }>(conn, userId, 'review_migration_batch', pendingArgs)
        expect(pendingBefore.error).toBeNull()
        const confirmArgs = {
          p_company_id: company,
          p_idempotency_key: 'recibo-antigo',
          p_expected_review_version: reviewBefore.data!.reviewVersion,
          p_user_confirmed_effect: true,
          p_audit_files: auditFiles,
          p_sales_rows: rows,
          p_expense_rows: [],
          p_unselected_candidate_rows_count: 0,
        }
        const oldConfirm = await rpc<{ replayed: boolean; execution_id: string; response_payload: Record<string, unknown> }[]>(
          conn,
          userId,
          'confirm_migration_batch',
          confirmArgs,
          true,
        )
        expect(oldConfirm.error).toBeNull()
        expect(oldConfirm.data![0]!.response_payload.contractVersion).toBe('mig-02-contract.v1')

        const fingerprint = async () => {
          const result = await conn.query<{ digest: string; n: string }>(
            `select md5(string_agg(to_jsonb(l)::text, '|' order by l.row_number)) as digest, count(*) as n
             from (select id, canonical_origin_key, row_number, product_name, quantity, unit_cost_cents, total_cost_cents,
                     unit_sale_price_cents, total_revenue_cents, unit_cost_zero_confirmed from public.legacy_sales_records
                   where company_id = $1 and product_name in ('GPU antiga', 'Brinde antigo')) l`,
            [company],
          )
          return result.rows[0]!
        }
        const before = await fingerprint()
        expect(before.n).toBe('2')

        // Primeiro a migration publicada, depois a correção: o estado antigo atravessa as duas.
        await conn.query(newSql)

        // Recibo emitido pela migration publicada (040000): custo ausente numa linha com total informado,
        // aceita naquela época sem ciência. A correção (060000) não pode torná-lo irrecuperável.
        const informed = oldRow(5, 'Fonte com total informado', 0, false)
        const publishedRow = {
          ...informed,
          original: {
            ...informed.original,
            rawUnitCost: null,
            unitCostCents: null,
            informedTotalCostCents: 45_000,
            informedTotalCostSource: 'formula_cache',
          },
          revised: {
            ...informed.revised,
            unitCostCents: null,
            zeroConfirmations: { unitCostZeroConfirmed: false, unitSalePriceZeroConfirmed: false, unitCostAbsentConfirmed: true },
          },
        }
        const publishedAudit = [{ ...auditFiles[0]!, contentSha256: provenance(5).contentSha256 }]
        const publishedArgs = { ...reviewArgs, p_audit_files: publishedAudit, p_sales_rows: [publishedRow] }
        const publishedReview = await rpc<{ reviewVersion: string; canConfirm: boolean }>(conn, userId, 'review_migration_batch', publishedArgs)
        expect(publishedReview.data).toMatchObject({ canConfirm: true })
        const publishedConfirmArgs = {
          ...confirmArgs,
          p_idempotency_key: 'recibo-040000',
          p_expected_review_version: publishedReview.data!.reviewVersion,
          p_audit_files: publishedAudit,
          p_sales_rows: [publishedRow],
        }
        const publishedConfirm = await rpc<{ replayed: boolean; execution_id: string }[]>(
          conn,
          userId,
          'confirm_migration_batch',
          publishedConfirmArgs,
          true,
        )
        expect(publishedConfirm.error).toBeNull()

        await conn.query(fixSql)

        const publishedReplay = await rpc<{ replayed: boolean; execution_id: string }[]>(
          conn,
          userId,
          'confirm_migration_batch',
          publishedConfirmArgs,
          true,
        )
        expect(publishedReplay.error).toBeNull()
        expect(publishedReplay.data![0]).toMatchObject({ replayed: true, execution_id: publishedConfirm.data![0]!.execution_id })
        // Pedido novo com o mesmo conteúdo passa a exigir a ciência; com ela, o hash do conteúdo muda só pela marca.
        const reviewedAgain = await rpc<{ canConfirm: boolean; salesRows: { fieldErrors: { code: string }[] }[] }>(
          conn,
          userId,
          'review_migration_batch',
          { ...publishedArgs, p_audit_files: [{ ...publishedAudit[0]!, contentSha256: provenance(6).contentSha256 }], p_sales_rows: [{
              ...publishedRow,
              provenance: provenance(6),
              original: { ...publishedRow.original, rawProductName: 'Outra fonte', normalizedProductName: 'Outra fonte' },
              revised: { ...publishedRow.revised, productName: 'Outra fonte' },
            }],
          },
        )
        expect(reviewedAgain.data!.canConfirm).toBe(false)
        expect(reviewedAgain.data!.salesRows[0]!.fieldErrors.map((e) => e.code)).toEqual(['absent_cost_ignores_informed_total'])
        const after = await fingerprint()
        expect(after).toEqual(before)

        const newColumns = await conn.query<{ column_name: string; is_nullable: string }>(
          `select column_name, is_nullable from information_schema.columns
           where table_schema = 'public' and table_name = 'legacy_sales_records'
             and column_name in ('unit_cost_cents', 'total_cost_cents', 'unit_cost_absent_confirmed') order by column_name`,
        )
        expect(newColumns.rows).toEqual([
          { column_name: 'total_cost_cents', is_nullable: 'YES' },
          { column_name: 'unit_cost_absent_confirmed', is_nullable: 'NO' },
          { column_name: 'unit_cost_cents', is_nullable: 'YES' },
        ])
        const flags = await conn.query<{ n: string }>(
          "select count(*) as n from public.legacy_sales_records where (unit_cost_absent_confirmed or unit_cost_cents is null) and product_name in ('GPU antiga', 'Brinde antigo')",
        )
        expect(flags.rows[0]!.n).toBe('0')
        const oldBatch = await conn.query<{ contract_version: string }>(
          'select contract_version from public.import_batches where company_id = $1 and id = $2',
          [company, oldConfirm.data![0]!.response_payload.batchId],
        )
        expect(oldBatch.rows).toEqual([{ contract_version: 'mig-02-contract.v1' }])

        // O mesmo pedido antigo mantém o mesmo hash de revisão (conteúdo e contexto).
        const reviewAfter = await rpc<{ reviewVersion: string; contractVersion: string }>(
          conn,
          userId,
          'review_migration_batch',
          reviewArgs,
        )
        expect(reviewAfter.error).toBeNull()
        expect(reviewAfter.data!.reviewVersion.split('.')[0]).toBe(reviewBefore.data!.reviewVersion.split('.')[0])
        expect(reviewAfter.data!.contractVersion).toBe('mig-02-contract.v2')
        const pendingAfter = await rpc<{ reviewVersion: string }>(conn, userId, 'review_migration_batch', pendingArgs)
        expect(pendingAfter.data!.reviewVersion).toBe(pendingBefore.data!.reviewVersion)

        // O recibo antigo continua recuperável: reenvio devolve a resposta gravada, sem segunda gravação.
        const replay = await rpc<{ replayed: boolean; execution_id: string; response_payload: Record<string, unknown> }[]>(
          conn,
          userId,
          'confirm_migration_batch',
          confirmArgs,
          true,
        )
        expect(replay.error).toBeNull()
        expect(replay.data![0]).toMatchObject({ replayed: true, execution_id: oldConfirm.data![0]!.execution_id })
        expect(replay.data![0]!.response_payload.contractVersion).toBe('mig-02-contract.v1')
        expect(replay.data![0]!.response_payload.batchId).toBe(oldConfirm.data![0]!.response_payload.batchId)
        const receipt = await rpc<{ replayed: boolean; execution_id: string; response_payload: Record<string, unknown> }[]>(
          conn,
          userId,
          'get_idempotent_command_result',
          { p_company_id: company, p_command_type: 'confirm_migration_batch', p_idempotency_key: 'recibo-antigo' },
          true,
        )
        expect(receipt.error).toBeNull()
        expect(JSON.stringify(receipt.data)).toContain(oldConfirm.data![0]!.execution_id)
        expect((await fingerprint()).digest).toBe(before.digest)

        // Lote novo, depois da migration: custo ausente declarado é gravado e o antigo segue igual.
        const absentRow = oldRow(3, 'Fonte sem custo', 0, false)
        const newRow = {
          ...absentRow,
          original: { ...absentRow.original, rawUnitCost: null, unitCostCents: null, isExplicitZeroCost: false },
          revised: {
            ...absentRow.revised,
            unitCostCents: null,
            zeroConfirmations: {
              unitCostZeroConfirmed: false,
              unitSalePriceZeroConfirmed: false,
              unitCostAbsentConfirmed: true,
            },
          },
        }
        const newAudit = [{ ...auditFiles[0]!, contentSha256: provenance(3).contentSha256 }]
        const newReview = await rpc<{ reviewVersion: string; canConfirm: boolean }>(conn, userId, 'review_migration_batch', {
          ...reviewArgs,
          p_audit_files: newAudit,
          p_sales_rows: [newRow],
        })
        expect(newReview.data).toMatchObject({ canConfirm: true })
        const created = await rpc<{ replayed: boolean }[]>(
          conn,
          userId,
          'confirm_migration_batch',
          {
            ...confirmArgs,
            p_idempotency_key: 'recibo-novo',
            p_expected_review_version: newReview.data!.reviewVersion,
            p_audit_files: newAudit,
            p_sales_rows: [newRow],
          },
          true,
        )
        expect(created.error).toBeNull()
        const absent = await conn.query(
          `select unit_cost_cents, total_cost_cents, unit_cost_absent_confirmed, unit_cost_zero_confirmed
           from public.legacy_sales_records where company_id = $1 and product_name = 'Fonte sem custo'`,
          [company],
        )
        expect(absent.rows).toEqual([
          { unit_cost_cents: null, total_cost_cents: null, unit_cost_absent_confirmed: true, unit_cost_zero_confirmed: false },
        ])
      } finally {
        await conn.end()
      }
    } finally {
      await admin.query(
        'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
        [tempDb],
      )
      await admin.query(`drop database if exists ${tempDb}`)
      await admin.end()
    }
  }, 180_000)
})
