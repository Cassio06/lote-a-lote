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

const ALT01_MIGRATION = '20261212040000_alt01_stock_aging_alerts.sql'

const ALT01_TABLES = [
  'stock_aging_category_policies',
  'stock_alert_evaluations',
  'stock_alert_events',
  'stock_alerts',
] as const

const ALT01_PUBLIC_FUNCTIONS = [
  'delete_stock_aging_category_policy',
  'evaluate_stock_aging_alerts',
  'list_stock_aging_alerts',
  'list_stock_aging_category_policies',
  'mark_stock_alert_read',
  'query_stock_aging_report',
  'resolve_stock_alert',
  'snooze_stock_alert',
  'upsert_stock_aging_category_policy',
] as const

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

describe('ALT-01 · Upgrade aditivo sobre todas as migrations anteriores, grants, RLS e execução sobre dados existentes', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  it('aplica a ALT-01 sem alterar tabelas existentes, preserva dados e expõe somente RPCs autorizadas', async () => {
    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort()
    const preFiles = files.filter((name) => name < ALT01_MIGRATION)
    expect(preFiles.length).toBeGreaterThan(20)
    expect(files).toContain(ALT01_MIGRATION)
    const preSqls = await Promise.all(preFiles.map((f) => readFile(resolve(migrationsDir, f), 'utf8')))
    const alt01Sql = await readFile(resolve(migrationsDir, ALT01_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'alt01_upg', async (conn) => {
      for (const sql of preSqls) {
        await conn.query(sql)
      }

      const ownerId = '11111111-1111-4111-8111-111111111111'
      const companyId = '22222222-2222-4222-8222-222222222222'
      await conn.query(`insert into auth.users (id) values ($1)`, [ownerId])
      await conn.query(`insert into public.companies (id, name, timezone) values ($1, 'Empresa Upgrade ALT01', 'America/Sao_Paulo')`, [
        companyId,
      ])
      await conn.query(
        `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
        [companyId, ownerId],
      )
      await conn.query(
        `
          insert into public.inventory_items (
            company_id, sku, category, title, condition, operational_status, entry_date,
            allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
          )
          values
            ($1, 'UPG-1', 'GPU', 'Peça antiga', 'used', 'available', (now() at time zone 'America/Sao_Paulo')::date - 40, 1000, 2000, 'user', $2),
            ($1, 'UPG-2', 'GPU', 'Peça reservada', 'used', 'reserved', (now() at time zone 'America/Sao_Paulo')::date - 50, null, null, 'user', $2),
            ($1, 'UPG-3', 'SSD', 'Peça sem data', 'used', 'available', null, 0, 0, 'user', $2)
        `,
        [companyId, ownerId],
      )

      const preCounts = await conn.query<{ items: string; events: string }>(
        `select (select count(*) from public.inventory_items)::text as items,
                (select count(*) from public.inventory_item_events)::text as events`,
      )
      const preColumns = await conn.query<{ table_name: string; column_name: string }>(
        `select table_name, column_name
           from information_schema.columns
          where table_schema = 'public'
          order by table_name, ordinal_position`,
      )

      await conn.query(alt01Sql)

      // Nenhuma tabela ou coluna existente foi alterada; só as quatro tabelas da ALT-01 surgiram.
      const postColumns = await conn.query<{ table_name: string; column_name: string }>(
        `select table_name, column_name
           from information_schema.columns
          where table_schema = 'public'
          order by table_name, ordinal_position`,
      )
      const preKeys = new Set(preColumns.rows.map((row) => `${row.table_name}.${row.column_name}`))
      const added = postColumns.rows.filter((row) => !preKeys.has(`${row.table_name}.${row.column_name}`))
      expect([...new Set(added.map((row) => row.table_name))].sort()).toEqual([...ALT01_TABLES].sort())
      expect(postColumns.rows.filter((row) => preKeys.has(`${row.table_name}.${row.column_name}`))).toEqual(
        preColumns.rows,
      )
      const postCounts = await conn.query<{ items: string; events: string }>(
        `select (select count(*) from public.inventory_items)::text as items,
                (select count(*) from public.inventory_item_events)::text as events`,
      )
      expect(postCounts.rows[0]).toEqual(preCounts.rows[0])

      // RLS habilitado e forçado, sem escrita direta para authenticated, sem acesso para anon.
      const rls = await conn.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `select c.relname, c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = any ($1)
          order by c.relname`,
        [[...ALT01_TABLES]],
      )
      expect(rls.rows).toHaveLength(ALT01_TABLES.length)
      for (const row of rls.rows) {
        expect(row.relrowsecurity, row.relname).toBe(true)
        expect(row.relforcerowsecurity, row.relname).toBe(true)
      }
      const tableGrants = await conn.query<{ table_name: string; grantee: string; privilege_type: string }>(
        `select table_name, grantee, privilege_type
           from information_schema.role_table_grants
          where table_schema = 'public' and table_name = any ($1)
            and grantee in ('PUBLIC', 'anon', 'authenticated')
          order by table_name, grantee, privilege_type`,
        [[...ALT01_TABLES]],
      )
      expect(tableGrants.rows.every((row) => row.grantee === 'authenticated' && row.privilege_type === 'SELECT')).toBe(
        true,
      )
      expect(new Set(tableGrants.rows.map((row) => row.table_name))).toEqual(new Set(ALT01_TABLES))

      // RPCs públicas: SECURITY DEFINER com search_path fixo, executáveis só por authenticated.
      const fns = await conn.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
        `select p.proname, p.prosecdef, p.proconfig
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = any ($1)
          order by p.proname`,
        [[...ALT01_PUBLIC_FUNCTIONS]],
      )
      expect(fns.rows.map((row) => row.proname)).toEqual([...ALT01_PUBLIC_FUNCTIONS])
      for (const row of fns.rows) {
        expect(row.prosecdef, row.proname).toBe(true)
        expect(row.proconfig, row.proname).toContain('search_path=pg_catalog')
      }
      const fnGrants = await conn.query<{ routine_name: string; grantee: string }>(
        `select routine_name, grantee
           from information_schema.role_routine_grants
          where routine_schema = 'public' and routine_name = any ($1)
            and grantee in ('PUBLIC', 'anon', 'authenticated')`,
        [[...ALT01_PUBLIC_FUNCTIONS]],
      )
      expect(fnGrants.rows.every((row) => row.grantee === 'authenticated')).toBe(true)
      expect(new Set(fnGrants.rows.map((row) => row.routine_name))).toEqual(new Set(ALT01_PUBLIC_FUNCTIONS))
      const internalGrants = await conn.query(
        `select 1 from information_schema.role_routine_grants
          where routine_schema = 'internal'
            and routine_name in ('stock_aging_units', 'run_stock_aging_evaluation', 'resolve_stock_alerts', 'stock_alert_json')
            and grantee in ('PUBLIC', 'anon', 'authenticated')`,
      )
      expect(internalGrants.rows).toHaveLength(0)

      // Execução real como authenticated sobre os dados pré-existentes.
      await conn.query('begin')
      try {
        await conn.query(`set local role authenticated`)
        await conn.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerId])
        const evaluation = await conn.query<{ result: { created_count: number; suspended_count: number; actionable_count: number } }>(
          `select public.evaluate_stock_aging_alerts($1::uuid, 'app_open') as result`,
          [companyId],
        )
        expect(evaluation.rows[0]!.result).toMatchObject({ created_count: 1, actionable_count: 1, suspended_count: 0 })
        const repeated = await conn.query<{ result: { created_count: number } }>(
          `select public.evaluate_stock_aging_alerts($1::uuid, 'manual_refresh') as result`,
          [companyId],
        )
        expect(repeated.rows[0]!.result.created_count).toBe(0)
        const rows = await conn.query<{ n: string }>(`select count(*)::text as n from public.stock_alerts`)
        expect(rows.rows[0]!.n).toBe('1')

        await conn.query(`select set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true)`)
        await expect(
          conn.query(`select public.evaluate_stock_aging_alerts($1::uuid, 'app_open')`, [companyId]),
        ).rejects.toThrow(/membership required/i)
      } finally {
        await conn.query('rollback')
      }
    })
  })
})
