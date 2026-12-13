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

describe('NEG-01 · Upgrade aditivo desde FIN-01 preservando caixa, obrigações e unidades legadas', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica 000100..001200, cria dados reais FIN-01 e item reservado legado sem data, aplica 001300 e valida coexistência total', async () => {
    const tempDbName = `neg01_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preNeg01Files = [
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
    ]

    const preSqls = await Promise.all(
      preNeg01Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const neg01Sql = await readFile(
      resolve(migrationsDir, '20261211001300_neg01_reservations_deposits_and_cash.sql'),
      'utf8',
    )

    const adminConn = new PgClient({ connectionString: databaseUrl })
    await adminConn.connect()

    try {
      await adminConn.query(`create database ${tempDbName}`)
      const upgradeConn = new PgClient({
        connectionString: replaceDatabaseName(databaseUrl, tempDbName),
      })
      await upgradeConn.connect()

      try {
        await upgradeConn.query(`
          create schema if not exists auth;
          create table auth.users (id uuid primary key);
          create or replace function auth.uid()
          returns uuid
          language sql
          stable
          as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        `)

        for (const sql of preSqls) {
          await upgradeConn.query(sql)
        }

        const userId = '66666666-6666-4666-8666-666666666666'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente FIN-01') returning id`,
        )
        const companyId = compRes.rows[0]!.id
        await upgradeConn.query(
          `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
          [companyId, userId],
        )
        await upgradeConn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])

        const dateRes = await upgradeConn.query<{ today: string }>(
          `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
        )
        const today = dateRes.rows[0]!.today

        // 1. Cria aquisição + saída FIN-01 de R$ 1.000 no caixa antes da NEG-01
        const acqRes = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1::uuid, 'upg-neg01-acq'::text, 'single_item'::text, 'Compra Pré-NEG-01'::text, $2::date,
              100000::bigint, 'manual'::text,
              '[{"category":"GPU","title":"RTX Pré-NEG-01","condition":"used","allocated_cost_cents":100000}]'::jsonb,
              null::text, null::bigint, 'not_declared'::text,
              jsonb_build_object(
                'supplier', jsonb_build_object(
                  'mode', 'paid_now',
                  'amount_cents', 100000,
                  'payment_date', $2,
                  'payment_method', 'pix'
                )
              )
            )
          `,
          [companyId, today],
        )
        const itemId = acqRes.rows[0]!.response_payload.items[0]!.id
        await upgradeConn.query(
          `update public.inventory_items set operational_status = 'available' where id = $1`,
          [itemId],
        )

        // Insere unidade legada reservada sem origem e com entry_date NULL antes do upgrade
        await upgradeConn.query(
          `
            insert into public.inventory_items (
              company_id, sku, category, title, condition, operational_status,
              entry_date, recorded_by_source, created_by
            )
            values ($1, 'LEG-UPG-01', 'CPU', 'CPU Legada Reservada', 'used', 'reserved', null, 'migration', null)
          `,
          [companyId],
        )

        // 2. Aplica migration aditiva 20261211001300_neg01_reservations_deposits_and_cash.sql
        await upgradeConn.query(neg01Sql)

        // 3. Cria reserva com sinal de R$ 400 na unidade disponível pós-upgrade
        const verRes = await upgradeConn.query<{ version: number }>(
          `select version from public.inventory_items where id = $1`,
          [itemId],
        )
        const resCreated = await upgradeConn.query<{
          response_payload: { reservation_id: string; initial_payment_id: string }
        }>(
          `
            select response_payload
            from public.create_reservation(
              $1::uuid,
              'upg-neg01-res-1'::text,
              jsonb_build_array(jsonb_build_object('item_id', $2::uuid, 'expected_version', $3::int)),
              150000::bigint,
              $4::date,
              'Cliente Upgrade'::text,
              null::text,
              null::text,
              null::jsonb,
              jsonb_build_object('amount_cents', 40000, 'effective_date', $4, 'payment_method', 'pix')
            )
          `,
          [companyId, itemId, verRes.rows[0]!.version, today],
        )
        expect(resCreated.rows[0]!.response_payload.reservation_id).toBeTruthy()

        // 4. Overview FIN-01 preserva saída anterior (-100000) + nova entrada de reserva (+40000) = líquido -60000
        const ovRes = await upgradeConn.query<{
          ov: {
            cash_company: {
              total_inflows_cents: string
              total_outflows_cents: string
              net_registered_movements_cents: string
            }
            cash_filtered: {
              by_origin: {
                acquisition_supplier: string
                reservation_receipt: string
              }
            }
            obligations_summary: { total_count: number }
          }
        }>(`select public.query_company_financial_overview($1::uuid) as ov`, [companyId])

        const ov = ovRes.rows[0]!.ov
        expect(ov.cash_company.total_inflows_cents).toBe('40000')
        expect(ov.cash_company.total_outflows_cents).toBe('100000')
        expect(ov.cash_company.net_registered_movements_cents).toBe('-60000')
        expect(ov.cash_filtered.by_origin.acquisition_supplier).toBe('100000')
        expect(ov.cash_filtered.by_origin.reservation_receipt).toBe('40000')
        expect(ov.obligations_summary.total_count).toBe(1)

        // 5. Consulta de reservas sinaliza unidade legada com entry_date null sem presumir reserva
        const listRes = await upgradeConn.query<{
          data: {
            totals: { total_count: number; unlinked_legacy_reserved_item_count: number }
            legacy_reserved_items: { sku: string; entry_date: string | null }[]
          }
        }>(`select public.query_company_reservations($1::uuid) as data`, [companyId])

        expect(listRes.rows[0]!.data.totals.total_count).toBe(1)
        expect(listRes.rows[0]!.data.totals.unlinked_legacy_reserved_item_count).toBe(1)
        expect(listRes.rows[0]!.data.legacy_reserved_items[0]).toMatchObject({
          sku: 'LEG-UPG-01',
          entry_date: null,
        })

        // 6. Consulta pontual por IDs ignora item já reservado e devolve em unavailable_item_ids
        const byIdsRes = await upgradeConn.query<{
          data: { items: unknown[]; unavailable_item_ids: string[] }
        }>(`select public.query_eligible_reservation_items_by_ids($1::uuid, array[$2::uuid]) as data`, [
          companyId,
          itemId,
        ])
        expect(byIdsRes.rows[0]!.data.items).toHaveLength(0)
        expect(byIdsRes.rows[0]!.data.unavailable_item_ids).toEqual([itemId])
      } finally {
        await upgradeConn.end().catch(() => undefined)
      }
    } finally {
      await adminConn
        .query(
          `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
          [tempDbName],
        )
        .catch(() => undefined)
      await adminConn.query(`drop database if exists ${tempDbName}`).catch(() => undefined)
      await adminConn.end().catch(() => undefined)
    }
  }, 60000)
})
