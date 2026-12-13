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

describe('EST-02 · Upgrade aditivo desde EST-01 preservando dados anteriores e contratos EST-01', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica FND-02 + FND-03 + EST-01, popula dados reais, aplica EST-02 e valida leitura, edição de preço e regressão EST-01', async () => {
    const tempDbName = `est02_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const migrationFiles = [
      '20261211000100_fnd02_companies_and_memberships.sql',
      '20261211000200_fnd03_acquisitions_inventory_and_events.sql',
      '20261211000300_fnd03_internal_command_idempotency.sql',
      '20261211000400_est01_acquisitions_and_cost_allocation.sql',
      '20261211000500_est01_review_hardening.sql',
      '20261211000600_est01_reconciliation_tombstone.sql',
    ]

    const preEst02Sqls = await Promise.all(
      migrationFiles.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const est02Sql = await readFile(
      resolve(migrationsDir, '20261211000700_est02_inventory_query_and_price_change.sql'),
      'utf8',
    )
    const est02HardeningSql = await readFile(
      resolve(migrationsDir, '20261211000800_est02_review_hardening.sql'),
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

        for (const sql of preEst02Sqls) {
          await upgradeConn.query(sql)
        }

        const userId = '33333333-3333-4333-8333-333333333333'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente EST-01') returning id`,
        )
        const companyId = compRes.rows[0]!.id
        await upgradeConn.query(
          `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
          [companyId, userId],
        )

        await upgradeConn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])

        // Cria aquisição via RPC da EST-01 antes da migration EST-02
        const createdPre = await upgradeConn.query<{
          response_payload: {
            acquisition_id: string
            items: { id: string; sku: string }[]
          }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1, 'est01-pre-upgrade', 'lot', 'Lote Pre-EST02', '2026-12-01', 100000, 'pending',
              $2::jsonb, null
            )
          `,
          [
            companyId,
            JSON.stringify([
              {
                title: 'Placa Preexistente',
                category: 'GPU',
                brand: 'EVGA',
                model: 'RTX 3080',
                condition: 'used',
                listed_price_cents: 220000,
              },
            ]),
          ],
        )
        const acqId = createdPre.rows[0]!.response_payload.acquisition_id
        const itemId = createdPre.rows[0]!.response_payload.items[0]!.id

        // Aplica migrations aditivas da EST-02 em ordem
        await upgradeConn.query(est02Sql)
        await upgradeConn.query(est02HardeningSql)

        // 1. Consulta item preexistente via EST-02
        const queryRes = await upgradeConn.query<{
          payload: {
            company: { total: number; physical: number; available: number }
            items: { id: string; cost_state: string; listed_price_cents: number }[]
          }
        }>(`select public.query_company_inventory($1) as payload`, [companyId])
        expect(queryRes.rows[0]!.payload.company).toMatchObject({
          total: 1,
          physical: 1,
          available: 0,
        })
        expect(queryRes.rows[0]!.payload.items[0]).toMatchObject({
          id: itemId,
          cost_state: 'pending',
          listed_price_cents: 220000,
        })

        // 2. Edita preço anunciado no registro preexistente
        const priceRes = await upgradeConn.query<{
          replayed: boolean
          response_payload: {
            previous_listed_price_cents: number | null
            listed_price_cents: number
            version: number
          }
        }>(
          `
            select replayed, response_payload
            from public.change_inventory_item_listed_price($1, 'est02-upg-price', $2, 1, 205000)
          `,
          [companyId, itemId],
        )
        expect(priceRes.rows[0]?.replayed).toBe(false)
        expect(priceRes.rows[0]?.response_payload).toMatchObject({
          previous_listed_price_cents: 220000,
          listed_price_cents: 205000,
          version: 2,
        })

        // 3. Regressão EST-01: concluir alocação pendente + reconciliar comando da EST-01 e EST-02
        const allocRes = await upgradeConn.query<{ replayed: boolean }>(
          `
            select replayed
            from public.complete_acquisition_cost_allocation(
              $1, 'est01-post-upg-alloc', $2, 'manual', $3::jsonb
            )
          `,
          [companyId, acqId, JSON.stringify([{ item_id: itemId, allocated_cost_cents: 100000 }])],
        )
        expect(allocRes.rows[0]?.replayed).toBe(false)

        const reconcileEst01 = await upgradeConn.query<{ command_status: string }>(
          `
            select command_status
            from public.get_idempotent_command_result($1, 'create_acquisition_with_items', 'est01-pre-upgrade')
          `,
          [companyId],
        )
        expect(reconcileEst01.rows[0]?.command_status).toBe('completed')

        const reconcileEst02 = await upgradeConn.query<{ command_status: string }>(
          `
            select command_status
            from public.get_idempotent_command_result($1, 'change_inventory_item_listed_price', 'est02-upg-price')
          `,
          [companyId],
        )
        expect(reconcileEst02.rows[0]?.command_status).toBe('completed')

        const summaryRes = await upgradeConn.query<{ item_count: string; allocated_sum_cents: string }>(
          `select item_count, allocated_sum_cents from public.list_company_acquisitions_summary($1, 20, 0)`,
          [companyId],
        )
        expect(Number(summaryRes.rows[0]?.item_count)).toBe(1)
        expect(Number(summaryRes.rows[0]?.allocated_sum_cents)).toBe(100000)

        // 4. Regressão CA-14 pós-upgrade (000800): saída futura fica indisponível
        const futItem = await upgradeConn.query<{ id: string }>(
          `
            insert into public.inventory_items (
              company_id, origin_acquisition_id, sku, category, title,
              condition, operational_status, entry_date, recorded_by_source, created_by
            )
            values (
              $1, $2, 'UPG-FUT-1', 'GPU', 'Saida Futura Upgrade',
              'used', 'sold', ((now() at time zone 'America/Sao_Paulo')::date - 5), 'user', $3
            )
            returning id
          `,
          [companyId, acqId, userId],
        )
        await upgradeConn.query(
          `
            insert into public.inventory_item_events (
              company_id, item_id, acquisition_id, event_type, previous_status, new_status,
              business_date, actor_user_id, actor_source, summary, details
            )
            values (
              $1, $2, $3, 'sold', 'available', 'sold',
              ((now() at time zone 'America/Sao_Paulo')::date + 30), $4, 'user', 'Saida futura', '{}'::jsonb
            )
          `,
          [companyId, futItem.rows[0]!.id, acqId, userId],
        )
        const futQuery = await upgradeConn.query<{
          payload: { items: { age_state: string; age_days: number | null }[] }
        }>(
          `select public.query_company_inventory($1, p_item_id => $2) as payload`,
          [companyId, futItem.rows[0]!.id],
        )
        expect(futQuery.rows[0]?.payload.items[0]).toEqual(
          expect.objectContaining({ age_state: 'future_exit_date', age_days: null }),
        )
      } finally {
        await upgradeConn.end()
      }
    } finally {
      await adminConn
        .query(
          `
            select pg_terminate_backend(pid)
            from pg_stat_activity
            where datname = $1 and pid <> pg_backend_pid()
          `,
          [tempDbName],
        )
        .catch(() => undefined)
      await adminConn.query(`drop database if exists ${tempDbName}`)
      await adminConn.end()
    }
  })
})
