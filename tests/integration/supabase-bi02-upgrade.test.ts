import { readdir, readFile } from 'node:fs/promises'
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

const BI02_MIGRATION = '20261212050000_bi02_rankings_readers.sql'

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
    const conn = new PgClient({ connectionString: replaceDatabaseName(databaseUrl, tempDbName) })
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

describe('BI-02 · Upgrade aditivo sobre a linha integrada, funções somente leitura e grants', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  it('aplica as migrations anteriores, acrescenta apenas índices e duas funções e é reaplicável', async () => {
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
    const preFiles = files.filter((f) => f < BI02_MIGRATION)
    expect(files).toContain(BI02_MIGRATION)
    expect(preFiles.length).toBeGreaterThanOrEqual(26)
    const preSqls = await Promise.all(preFiles.map((f) => readFile(resolve(migrationsDir, f), 'utf8')))
    const bi02Sql = await readFile(resolve(migrationsDir, BI02_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'bi02_upg', async (conn) => {
      for (const sql of preSqls) await conn.query(sql)

      const snapshot = async () => {
        const tables = await conn.query(
          `select table_name, column_name, data_type from information_schema.columns where table_schema in ('public', 'internal') order by table_schema, table_name, ordinal_position`,
        )
        const indexes = await conn.query<{ indexname: string }>(
          `select indexname from pg_indexes where schemaname = 'public' order by indexname`,
        )
        return { columns: tables.rows, indexes: indexes.rows.map((r) => r.indexname) }
      }
      const before = await snapshot()

      await conn.query(bi02Sql)
      const after = await snapshot()
      // Nenhuma tabela ou coluna nova ou alterada: a migration só acrescenta índices e funções.
      expect(after.columns).toEqual(before.columns)
      expect(after.indexes.filter((name) => !before.indexes.includes(name))).toEqual([
        'idx_cash_entries_company_origin_sale',
        'idx_inventory_item_events_company_type_date',
        'idx_sale_adjustments_company_effective_date',
        'idx_sale_lines_company_delivery_date',
      ])
      expect(before.indexes.filter((name) => !after.indexes.includes(name))).toEqual([])

      // Reaplicar não falha nem muda nada.
      await conn.query(bi02Sql)
      expect(await snapshot()).toEqual(after)

      const fnMeta = await conn.query<{ proname: string; prosecdef: boolean; provolatile: string; proconfig: string[] | null }>(
        `select p.proname, p.prosecdef, p.provolatile, p.proconfig
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('query_bi02_fact_page', 'query_bi02_period_coverage')
          order by p.proname`,
      )
      expect(fnMeta.rows.map((r) => [r.proname, r.prosecdef, r.provolatile])).toEqual([
        ['query_bi02_fact_page', false, 's'],
        ['query_bi02_period_coverage', true, 's'],
      ])
      for (const row of fnMeta.rows) expect(row.proconfig).toContain('search_path=pg_catalog')

      const grants = await conn.query<{ routine_name: string; grantee: string; privilege_type: string }>(
        `select routine_name, grantee, privilege_type from information_schema.role_routine_grants
          where routine_schema = 'public'
            and routine_name in ('query_bi02_fact_page', 'query_bi02_period_coverage')
            and grantee in ('PUBLIC', 'anon', 'authenticated')
          order by routine_name, grantee`,
      )
      expect(grants.rows).toEqual([
        { routine_name: 'query_bi02_fact_page', grantee: 'authenticated', privilege_type: 'EXECUTE' },
        { routine_name: 'query_bi02_period_coverage', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      ])

      // Execução com e sem sessão, vínculo ativo e vínculo de outra empresa.
      const userId = '99999999-9999-4999-8999-999999999999'
      await conn.query(`insert into auth.users (id) values ($1)`, [userId])
      const company = await conn.query<{ id: string }>(`insert into public.companies (name) values ('Empresa Upgrade BI-02') returning id`)
      const other = await conn.query<{ id: string }>(`insert into public.companies (name) values ('Outra Empresa BI-02') returning id`)
      await conn.query(`insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`, [company.rows[0]!.id, userId])

      const call = (companyId: string) =>
        conn.query(`select public.query_bi02_fact_page($1, 'sale_facts', date '2026-01-01', date '2026-01-31', null, 10)`, [companyId])
      await expect(call(company.rows[0]!.id)).rejects.toThrow(/authenticated session required/)
      await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])
      const empty = await conn.query<{ payload: { rows: unknown[]; has_more: boolean; next_after: string | null; limit: number } }>(
        `select public.query_bi02_fact_page($1, 'sale_facts', date '2026-01-01', date '2026-01-31', null, 10) as payload`,
        [company.rows[0]!.id],
      )
      expect(empty.rows[0]!.payload).toMatchObject({ rows: [], has_more: false, next_after: null, limit: 10 })
      await expect(call(other.rows[0]!.id)).rejects.toThrow(/active company membership required/)

      const coverage = await conn.query<{ payload: { months: { competence_key: string; closing: unknown }[] } }>(
        `select public.query_bi02_period_coverage($1, 'operational', date '2026-01-15', date '2026-02-10') as payload`,
        [company.rows[0]!.id],
      )
      expect(coverage.rows[0]!.payload.months.map((m) => [m.competence_key, m.closing])).toEqual([
        ['2026-01', null],
        ['2026-02', null],
      ])
      await expect(
        conn.query(`select public.query_bi02_period_coverage($1, 'operational', date '2026-01-15', date '2026-02-10')`, [other.rows[0]!.id]),
      ).rejects.toThrow(/active company membership required/)
      await expect(
        conn.query(`select public.query_bi02_period_coverage($1, 'reconciled', date '2026-01-15', date '2026-02-10')`, [company.rows[0]!.id]),
      ).rejects.toThrow(/source must be operational or legacy/)
    })
  }, 240_000)
})
