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

const PRE_NEG04_MIGRATIONS = [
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
]

const NEG04_INVENTORY_MIGRATION = '20261211001900_neg04_inventory_cycles_and_disposals.sql'
const NEG04_SALES_MIGRATION = '20261211002000_neg04_sale_adjustments_and_refunds.sql'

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

describe('NEG-04 · Upgrade aditivo 001800 -> 001900 -> 002000, RLS/grants e rollback atômico', () => {
  const databaseUrl = requireEnv('DATABASE_URL')
  const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

  it('aplica 000100..001800, popula histórico pré-NEG-04, aplica 001900+002000, audita RLS/grants e devolve+revende venda legada', async () => {
    const preSqls = await Promise.all(
      PRE_NEG04_MIGRATIONS.map((f) => readFile(resolve(migrationsDir, f), 'utf8')),
    )
    const sql001900 = await readFile(resolve(migrationsDir, NEG04_INVENTORY_MIGRATION), 'utf8')
    const sql002000 = await readFile(resolve(migrationsDir, NEG04_SALES_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'neg04_full_upg', async (conn) => {
      for (const sql of preSqls) {
        await conn.query(sql)
      }

      const userId = '77777777-7777-4777-8777-777777777777'
      await conn.query(`insert into auth.users (id) values ($1)`, [userId])
      const compRes = await conn.query<{ id: string }>(
        `insert into public.companies (name) values ('Empresa Upgrade NEG-04') returning id`,
      )
      const companyId = compRes.rows[0]!.id
      await conn.query(
        `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
        [companyId, userId],
      )
      await conn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])

      const dateRes = await conn.query<{ today: string }>(
        `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
      )
      const today = dateRes.rows[0]!.today

      // Popula compra + venda legada pré-NEG-04
      const acqRes = await conn.query<{
        response_payload: { items: { id: string }[] }
      }>(
        `select response_payload from public.create_acquisition_with_items(
          $1::uuid, 'upg-neg04-acq-1'::text, 'single_item'::text, 'Compra Legada NEG-04'::text, ($2::date - 25),
          60000::bigint, 'manual'::text,
          '[{"category":"GPU","title":"GPU Legada Upgrade","condition":"used","allocated_cost_cents":60000}]'::jsonb,
          null::text, null::bigint, 'not_declared'::text,
          jsonb_build_object('supplier', jsonb_build_object(
            'mode', 'paid_now', 'amount_cents', 60000, 'payment_date', ($2::date - 25), 'payment_method', 'pix'
          ))
        )`,
        [companyId, today],
      )
      const itemId = acqRes.rows[0]!.response_payload.items[0]!.id
      await conn.query(`update public.inventory_items set operational_status = 'available' where id = $1`, [itemId])

      const saleRes = await conn.query<{
        response_payload: { sale_id: string; initial_receipt_id: string }
      }>(
        `select response_payload from public.confirm_sale(
          p_company_id => $1::uuid,
          p_idempotency_key => 'upg-neg04-sale-1'::text,
          p_origin_kind => 'direct'::text,
          p_delivery_date => ($2::date - 15),
          p_items => jsonb_build_array(
            jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 100000)
          ),
          p_initial_receipt => jsonb_build_object(
            'gross_amount_cents', 100000, 'effective_date', ($2::date - 15), 'payment_method', 'pix'
          )
        )`,
        [companyId, today, itemId],
      )
      const legacySaleId = saleRes.rows[0]!.response_payload.sale_id
      const legacyReceiptId = saleRes.rows[0]!.response_payload.initial_receipt_id
      const legacyLineRes = await conn.query<{ id: string }>(
        `select id from public.sale_lines where company_id = $1 and sale_id = $2`,
        [companyId, legacySaleId],
      )
      const legacyLineId = legacyLineRes.rows[0]!.id

      // Aplica 001900 + 002000 sobre dados existentes
      await conn.query(sql001900)
      await conn.query(sql002000)

      // 1. Confirma preservação de sale_lines_company_sale_item_key e defaults aditivos
      const constraintCheck = await conn.query<{ conname: string }>(
        `select conname from pg_constraint
         where conrelid = 'public.sale_lines'::regclass
           and conname in ('sale_lines_company_sale_item_key', 'sale_lines_company_item_cycle_unique_sale_key')
         order by conname`,
      )
      expect(constraintCheck.rows.map((r) => r.conname)).toEqual([
        'sale_lines_company_item_cycle_unique_sale_key',
        'sale_lines_company_sale_item_key',
      ])

      const legacyLineAfter = await conn.query<{ item_cycle_number: number }>(
        `select item_cycle_number from public.sale_lines where id = $1`,
        [legacyLineId],
      )
      expect(legacyLineAfter.rows[0]!.item_cycle_number).toBe(1)

      const legacySaleAfter = await conn.query<{
        adjusted_revenue_total_cents: string
        cancelled_receivable_cents: string
        refunded_amount_total_cents: string
        charge_recovered_total_cents: string
      }>(
        `select adjusted_revenue_total_cents::text, cancelled_receivable_cents::text,
                refunded_amount_total_cents::text, charge_recovered_total_cents::text
         from public.sales where id = $1`,
        [legacySaleId],
      )
      expect(legacySaleAfter.rows[0]).toEqual({
        adjusted_revenue_total_cents: '0',
        cancelled_receivable_cents: '0',
        refunded_amount_total_cents: '0',
        charge_recovered_total_cents: '0',
      })

      // 2. Audita RLS + FORCE RLS em todas as 6 tabelas novas da NEG-04
      const newTables = [
        'inventory_item_cycles',
        'inventory_item_disposals',
        'sale_adjustments',
        'sale_adjustment_lines',
        'sale_refunds',
        'sale_charge_recoveries',
      ]
      const rlsRes = await conn.query<{
        relname: string
        rls: boolean
        force_rls: boolean
      }>(
        `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as force_rls
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = any($1::text[])
         order by c.relname`,
        [newTables],
      )
      expect(rlsRes.rows).toHaveLength(6)
      for (const row of rlsRes.rows) {
        expect(row.rls).toBe(true)
        expect(row.force_rls).toBe(true)
      }

      // 3. Audita grants de tabela: somente SELECT para authenticated; nada para PUBLIC/anon
      const tableGrants = await conn.query<{
        table_name: string
        grantee: string
        privilege_type: string
      }>(
        `select table_name, grantee, privilege_type
         from information_schema.role_table_grants
         where table_schema = 'public'
           and table_name = any($1::text[])
           and grantee in ('PUBLIC', 'anon', 'authenticated')
         order by table_name, grantee, privilege_type`,
        [newTables],
      )
      expect(tableGrants.rows).toEqual(
        newTables.sort().map((table_name) => ({
          table_name,
          grantee: 'authenticated',
          privilege_type: 'SELECT',
        })),
      )

      // 4. Audita grants de rotina: internal.* revogado; novas RPCs públicas apenas para authenticated
      const internalGrants = await conn.query<{ routine_name: string; grantee: string }>(
        `select routine_name, grantee
         from information_schema.role_routine_grants
         where routine_schema = 'internal'
           and grantee in ('PUBLIC', 'anon', 'authenticated')`,
      )
      expect(internalGrants.rows).toEqual([])

      const newPublicRpcs = [
        'query_company_managerial_result',
        'record_inventory_disposal',
        'record_sale_adjustment',
        'record_sale_charge_recovery',
        'record_sale_refund',
      ]
      const rpcGrants = await conn.query<{
        routine_name: string
        grantee: string
        privilege_type: string
      }>(
        `select routine_name, grantee, privilege_type
         from information_schema.role_routine_grants
         where routine_schema = 'public'
           and routine_name = any($1::text[])
           and grantee in ('PUBLIC', 'anon', 'authenticated')
         order by routine_name, grantee, privilege_type`,
        [newPublicRpcs],
      )
      expect(rpcGrants.rows).toEqual(
        newPublicRpcs.map((routine_name) => ({
          routine_name,
          grantee: 'authenticated',
          privilege_type: 'EXECUTE',
        })),
      )

      // 5. Smoke pós-upgrade: devolve venda legada -> ciclo 2 -> aprova -> revende -> reembolsa recibo legado
      const adjRes = await conn.query<{ response_payload: { version: number; adjustment_id: string } }>(
        `select response_payload from public.record_sale_adjustment(
          p_company_id => $1::uuid,
          p_idempotency_key => 'upg-neg04-adj-1'::text,
          p_sale_id => $2::uuid,
          p_expected_version => 1,
          p_adjustment_kind => 'physical_return'::text,
          p_effective_date => ($3::date - 10),
          p_reason => 'Devolução sobre venda legada pré-NEG-04'::text,
          p_lines => jsonb_build_array(
            jsonb_build_object(
              'sale_line_id', $4::uuid,
              'revenue_adjustment_cents', 100000,
              'physical_return', true,
              'expected_item_version', 2
            )
          )
        )`,
        [companyId, legacySaleId, today, legacyLineId],
      )
      expect(adjRes.rows[0]!.response_payload.version).toBe(2)

      const refRes = await conn.query<{ response_payload: { version: number } }>(
        `select response_payload from public.record_sale_refund(
          p_company_id => $1::uuid,
          p_idempotency_key => 'upg-neg04-ref-1'::text,
          p_sale_id => $2::uuid,
          p_expected_version => 2,
          p_source_kind => 'sale_receipt'::text,
          p_sale_receipt_id => $3::uuid,
          p_sale_adjustment_id => $4::uuid,
          p_amount_cents => 100000,
          p_effective_date => ($5::date - 9),
          p_reason => 'Reembolso de venda legada'::text,
          p_payment_method => 'pix'::text
        )`,
        [companyId, legacySaleId, legacyReceiptId, adjRes.rows[0]!.response_payload.adjustment_id, today],
      )
      expect(refRes.rows[0]!.response_payload.version).toBe(3)

      // Aprova item no ciclo 2 e revende
      await conn.query(
        `select * from public.record_inventory_item_technical_event(
          $1::uuid, 'upg-neg04-insp-c2'::text, $2::uuid, 3, 'inspection'::text, ($3::date - 8),
          'Avaliação pós-devolução'::text, 'available'::text, null::text, null::uuid, 5000::bigint, 'Limpeza ciclo 2'::text,
          '{"inspection_result":"approved"}'::jsonb
        )`,
        [companyId, itemId, today],
      )

      const resaleRes = await conn.query<{
        response_payload: { sale_id: string; total_cost_cents: number; profit_cents: number }
      }>(
        `select response_payload from public.confirm_sale(
          p_company_id => $1::uuid,
          p_idempotency_key => 'upg-neg04-resale-c2'::text,
          p_origin_kind => 'direct'::text,
          p_delivery_date => ($2::date - 5),
          p_items => jsonb_build_array(
            jsonb_build_object('item_id', $3::uuid, 'expected_version', 4, 'gross_amount_cents', 110000)
          ),
          p_initial_receipt => jsonb_build_object(
            'gross_amount_cents', 110000, 'effective_date', ($2::date - 5), 'payment_method', 'pix'
          )
        )`,
        [companyId, today, itemId],
      )
      expect(resaleRes.rows[0]!.response_payload.total_cost_cents).toBe(65000)
      expect(resaleRes.rows[0]!.response_payload.profit_cents).toBe(45000)
    })
  }, 120000)

  it('falha no meio da 002000 executa rollback atômico e permite reaplicar limpa sobre 001900', async () => {
    const preSqls = await Promise.all(
      PRE_NEG04_MIGRATIONS.map((f) => readFile(resolve(migrationsDir, f), 'utf8')),
    )
    const sql001900 = await readFile(resolve(migrationsDir, NEG04_INVENTORY_MIGRATION), 'utf8')
    const sql002000 = await readFile(resolve(migrationsDir, NEG04_SALES_MIGRATION), 'utf8')

    await withTempUpgradeDb(databaseUrl, 'neg04_002000_rb', async (conn) => {
      for (const sql of preSqls) {
        await conn.query(sql)
      }
      await conn.query(sql001900)

      await expect(conn.query(`${sql002000}\nselect 1 / 0;`)).rejects.toThrow()

      const leftovers = await conn.query<{ n: string }>(`
        select (
          (select count(*) from pg_class
           where relname in ('sale_adjustments', 'sale_adjustment_lines', 'sale_refunds', 'sale_charge_recoveries'))
          + (select count(*) from information_schema.columns
             where table_schema = 'public'
               and table_name = 'sale_lines'
               and column_name = 'item_cycle_number')
          + (select count(*) from pg_proc
             where proname in ('record_sale_adjustment', 'record_sale_refund', 'record_sale_charge_recovery', 'query_company_managerial_result'))
        )::text as n
      `)
      expect(leftovers.rows[0]!.n).toBe('0')

      // Reaplicar 002000 depois do rollback funciona sem erro
      await conn.query(sql002000)
      const present = await conn.query<{ n: string }>(`
        select count(*)::text as n from pg_class
        where relname in ('sale_adjustments', 'sale_adjustment_lines', 'sale_refunds', 'sale_charge_recoveries')
      `)
      expect(present.rows[0]!.n).toBe('4')
    })
  }, 120000)
})
