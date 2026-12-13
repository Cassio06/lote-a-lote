import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Client as PgClient } from 'pg'
import { describe, expect, it } from 'vitest'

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

const PRE_BI01_MIGRATIONS = [
  '20261211000100_fnd02_companies_and_memberships.sql',
  '20261211000200_fnd03_acquisitions_inventory_and_events.sql',
  '20261211000300_fnd03_internal_command_idempotency.sql',
  '20261211000400_est01_acquisitions_and_cost_allocation.sql',
  '20261211000500_est01_review_hardening.sql',
  '20261211000600_est01_reconciliation_tombstone.sql',
  '20261211000700_est02_inventory_query_and_price_change.sql',
  '20261211000800_est02_review_hardening.sql',
  '20261211000900_est03_inspection_maintenance_and_direct_costs.sql',
  '20261211001000_est03_review_hardening.sql',
  '20261211001100_fin01_payables_expenses_and_cash.sql',
  '20261211001200_fin01_review_hardening.sql',
  '20261211001300_neg01_reservations_deposits_and_cash.sql',
  '20261211001400_neg02_sales_conversions_and_receivables.sql',
  '20261211001500_neg02_review_hardening.sql',
  '20261211001600_neg03_exchanges_and_lineage.sql',
  '20261211001700_mig02_legacy_history_confirmation.sql',
  '20261211001800_mig02_p1_consistency_hardening.sql',
  '20261211001900_neg04_inventory_cycles_and_disposals.sql',
  '20261211002000_neg04_sale_adjustments_and_refunds.sql',
]

const BI01_MIGRATION = '20261212013000_bi01_monthly_analytics_readers.sql'
const BI01_CLOSING_MIGRATION = '20261212020000_bi01_period_closings_and_general_expenses.sql'

async function withTempUpgradeDb(
  databaseUrl: string,
  prefix: string,
  fn: (conn: PgClient) => Promise<void>,
): Promise<void> {
  const tempDbName = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`
  const adminConn = new PgClient({ connectionString: databaseUrl })
  await adminConn.connect()

  try {
    await adminConn.query(`create database ${tempDbName}`)
    const conn = new PgClient({
      connectionString: replaceDatabaseName(databaseUrl, tempDbName),
    })
    await conn.connect()

    try {
      await conn.query(`
        create schema if not exists auth;
        create table auth.users (id uuid primary key);
        create or replace function auth.uid()
        returns uuid
        language sql
        stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      `)
      await fn(conn)
    } finally {
      await conn.end()
    }
  } finally {
    await adminConn.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [tempDbName],
    )
    await adminConn.query(`drop database if exists ${tempDbName}`)
    await adminConn.end()
  }
}

describe('BI-01 · Upgrade aditivo 002000 -> 002100, SECURITY INVOKER e auditoria de grants', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  it('aplica 000100..002000, aplica 002100 aditivamente, valida grants/SECURITY INVOKER e executa leitores', async () => {
    const preSqls = await Promise.all(
      PRE_BI01_MIGRATIONS.map((f) => readFile(resolve(migrationsDir, f), 'utf8')),
    )
    const sql002100 = await readFile(resolve(migrationsDir, BI01_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'bi01_upg', async (conn) => {
      for (const sql of preSqls) {
        await conn.query(sql)
      }

      const preTables = await conn.query<{ table_name: string }>(
        `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
      )

      // Aplica migration aditiva 002100 (somente leitura)
      await conn.query(sql002100)

      // Confirma que nenhuma tabela de escrita ou fechamento mensal foi criada
      const postTables = await conn.query<{ table_name: string }>(
        `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
      )
      expect(postTables.rows).toEqual(preTables.rows)

      // Confirma SECURITY INVOKER (prosecdef = false) e search_path = pg_catalog nas duas RPCs
      const fnMeta = await conn.query<{
        proname: string
        prosecdef: boolean
        proconfig: string[] | null
      }>(
        `select p.proname, p.prosecdef, p.proconfig
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in ('query_bi01_operational_dataset', 'query_bi01_legacy_dataset')
          order by p.proname`,
      )
      expect(fnMeta.rows).toHaveLength(2)
      for (const row of fnMeta.rows) {
        expect(row.prosecdef).toBe(false)
        expect(row.proconfig).toContain('search_path=pg_catalog')
      }

      // Confirma grants estritos: apenas `authenticated` (nunca `PUBLIC` nem `anon`)
      const grants = await conn.query<{ routine_name: string; grantee: string; privilege_type: string }>(
        `select routine_name, grantee, privilege_type
           from information_schema.role_routine_grants
          where routine_schema = 'public'
            and routine_name in ('query_bi01_operational_dataset', 'query_bi01_legacy_dataset')
            and grantee in ('PUBLIC', 'anon', 'authenticated')
          order by routine_name, grantee`,
      )
      expect(grants.rows).toEqual([
        {
          routine_name: 'query_bi01_legacy_dataset',
          grantee: 'authenticated',
          privilege_type: 'EXECUTE',
        },
        {
          routine_name: 'query_bi01_operational_dataset',
          grantee: 'authenticated',
          privilege_type: 'EXECUTE',
        },
      ])

      // Valida execução autenticada no banco atualizado e bloqueio sem sessão
      const userId = '88888888-8888-4888-8888-888888888888'
      await conn.query(`insert into auth.users (id) values ($1)`, [userId])
      const compRes = await conn.query<{ id: string }>(
        `insert into public.companies (name) values ('Empresa Upgrade BI-01') returning id`,
      )
      const companyId = compRes.rows[0]!.id
      await conn.query(
        `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
        [companyId, userId],
      )

      await expect(
        conn.query(`select public.query_bi01_operational_dataset($1, '2026-01', '2026-03')`, [
          companyId,
        ]),
      ).rejects.toThrow(/authenticated session required/)

      await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])

      const opRes = await conn.query<{
        payload: {
          company_id: string
          sale_units: unknown[]
          period_closings: unknown[]
        }
      }>(
        `select public.query_bi01_operational_dataset($1, '2026-01', '2026-03') as payload`,
        [companyId],
      )
      expect(opRes.rows[0]!.payload.company_id).toBe(companyId)
      expect(opRes.rows[0]!.payload.sale_units).toEqual([])
      expect(opRes.rows[0]!.payload.period_closings).toEqual([])

      const legRes = await conn.query<{
        payload: {
          company_id: string
          sales: unknown[]
          expenses: unknown[]
          period_closings: unknown[]
        }
      }>(
        `select public.query_bi01_legacy_dataset($1, '2026-01', '2026-03') as payload`,
        [companyId],
      )
      expect(legRes.rows[0]!.payload.company_id).toBe(companyId)
      expect(legRes.rows[0]!.payload.sales).toEqual([])
      expect(legRes.rows[0]!.payload.expenses).toEqual([])
      expect(legRes.rows[0]!.payload.period_closings).toEqual([])
    })
  })

  it('aplica 20261212020000 aditivamente sobre 20261212013000 sem depender da MIG-03, valida RLS/FORCE RLS, grants e leitores', async () => {
    const preSqls = await Promise.all(
      [...PRE_BI01_MIGRATIONS, BI01_MIGRATION].map((f) => readFile(resolve(migrationsDir, f), 'utf8')),
    )
    const sql020000 = await readFile(resolve(migrationsDir, BI01_CLOSING_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'bi01_cl_upg', async (conn) => {
      for (const sql of preSqls) {
        await conn.query(sql)
      }

      await conn.query(sql020000)

      // Confirma RLS + FORCE RLS em public.monthly_period_closings
      const rlsRes = await conn.query<{
        relname: string
        relrowsecurity: boolean
        relforcerowsecurity: boolean
      }>(`
        select c.relname, c.relrowsecurity, c.relforcerowsecurity
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public'
           and c.relname = 'monthly_period_closings'
      `)
      expect(rlsRes.rows).toEqual([
        {
          relname: 'monthly_period_closings',
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
      ])

      // Confirma grants de tabela: apenas SELECT para authenticated (sem INSERT/UPDATE/DELETE)
      const tblGrants = await conn.query<{ grantee: string; privilege_type: string }>(`
        select grantee, privilege_type
          from information_schema.role_table_grants
         where table_schema = 'public'
           and table_name = 'monthly_period_closings'
           and grantee in ('PUBLIC', 'anon', 'authenticated')
         order by grantee, privilege_type
      `)
      expect(tblGrants.rows).toEqual([
        { grantee: 'authenticated', privilege_type: 'SELECT' },
      ])

      // Confirma SECURITY INVOKER nos leitores e search_path=pg_catalog em todas as RPCs da BI-01
      const fnMeta = await conn.query<{
        proname: string
        prosecdef: boolean
        proconfig: string[] | null
      }>(`
        select p.proname, p.prosecdef, p.proconfig
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in (
             'query_bi01_operational_dataset',
             'query_bi01_legacy_dataset',
             'review_bi01_period_closing',
             'confirm_bi01_period_closing',
             'list_bi01_period_closings'
           )
         order by p.proname
      `)
      expect(fnMeta.rows).toHaveLength(5)
      for (const row of fnMeta.rows) {
        expect(row.proconfig).toContain('search_path=pg_catalog')
        if (
          row.proname === 'query_bi01_operational_dataset' ||
          row.proname === 'query_bi01_legacy_dataset'
        ) {
          expect(row.prosecdef).toBe(false)
        } else {
          expect(row.prosecdef).toBe(true)
        }
      }

      // Confirma grants estritos nas 5 RPCs públicas e nenhum grant em internal.*
      const fnGrants = await conn.query<{
        routine_schema: string
        routine_name: string
        grantee: string
        privilege_type: string
      }>(`
        select routine_schema, routine_name, grantee, privilege_type
          from information_schema.role_routine_grants
         where (
           (routine_schema = 'public' and routine_name in (
             'query_bi01_operational_dataset',
             'query_bi01_legacy_dataset',
             'review_bi01_period_closing',
             'confirm_bi01_period_closing',
             'list_bi01_period_closings'
           ))
           or (routine_schema = 'internal' and routine_name in (
             'resolve_company_business_date',
             'is_competence_past_in_timezone',
             'compute_bi01_period_evidence',
             'resolve_bi01_period_closing_state'
           ))
         )
           and grantee in ('PUBLIC', 'anon', 'authenticated')
         order by routine_schema, routine_name, grantee
      `)
      expect(fnGrants.rows).toEqual([
        { routine_schema: 'public', routine_name: 'confirm_bi01_period_closing', grantee: 'authenticated', privilege_type: 'EXECUTE' },
        { routine_schema: 'public', routine_name: 'list_bi01_period_closings', grantee: 'authenticated', privilege_type: 'EXECUTE' },
        { routine_schema: 'public', routine_name: 'query_bi01_legacy_dataset', grantee: 'authenticated', privilege_type: 'EXECUTE' },
        { routine_schema: 'public', routine_name: 'query_bi01_operational_dataset', grantee: 'authenticated', privilege_type: 'EXECUTE' },
        { routine_schema: 'public', routine_name: 'review_bi01_period_closing', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      ])

      // Exercita fluxo mínimo autenticado (conferir -> fechar zero -> ler dataset) no banco migrado sem MIG-03
      const userId = '99999999-9999-4999-8999-999999999999'
      await conn.query(`insert into auth.users (id) values ($1)`, [userId])
      const compRes = await conn.query<{ id: string }>(
        `insert into public.companies (name) values ('Empresa Upgrade BI-01 Fechamento') returning id`,
      )
      const companyId = compRes.rows[0]!.id
      await conn.query(
        `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
        [companyId, userId],
      )
      await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])

      const rev = await conn.query<{
        payload: { can_close: boolean; evidence: { evidence_fingerprint: string } }
      }>(`select public.review_bi01_period_closing($1, 'operational', 2025, 10) as payload`, [
        companyId,
      ])
      expect(rev.rows[0]!.payload.can_close).toBe(true)

      const conf = await conn.query<{ payload: { closing_sequence: number } }>(
        `select public.confirm_bi01_period_closing($1, 'upg-key-1', 'operational', 2025, 10, $2, true, true, 'Upgrade ok') as payload`,
        [companyId, rev.rows[0]!.payload.evidence.evidence_fingerprint],
      )
      expect(conf.rows[0]!.payload.closing_sequence).toBe(1)

      const opRead = await conn.query<{
        payload: { period_closings: { validation_status: string; zero_activity_verified: boolean }[] }
      }>(`select public.query_bi01_operational_dataset($1, '2025-10', '2025-10') as payload`, [
        companyId,
      ])
      expect(opRead.rows[0]!.payload.period_closings).toHaveLength(1)
      expect(opRead.rows[0]!.payload.period_closings[0]).toMatchObject({
        validation_status: 'valid',
        zero_activity_verified: true,
      })
    })
  })
})
