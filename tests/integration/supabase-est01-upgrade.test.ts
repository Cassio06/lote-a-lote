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

describe('EST-01 · Upgrade aditivo desde FND-03 preservando aquisições, unidades e eventos preexistentes', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica FND-02 + FND-03, cria registros existentes, aplica EST-01 e opera com segurança sobre dados anteriores', async () => {
    const tempDbName = `est01_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const fnd02Sql = await readFile(
      resolve(migrationsDir, '20261211000100_fnd02_companies_and_memberships.sql'),
      'utf8',
    )
    const fnd03Part1Sql = await readFile(
      resolve(migrationsDir, '20261211000200_fnd03_acquisitions_inventory_and_events.sql'),
      'utf8',
    )
    const fnd03Part2Sql = await readFile(
      resolve(migrationsDir, '20261211000300_fnd03_internal_command_idempotency.sql'),
      'utf8',
    )
    const est01Sql = await readFile(
      resolve(migrationsDir, '20261211000400_est01_acquisitions_and_cost_allocation.sql'),
      'utf8',
    )
    const est01HardeningSql = await readFile(
      resolve(migrationsDir, '20261211000500_est01_review_hardening.sql'),
      'utf8',
    )
    const est01TombstoneSql = await readFile(
      resolve(migrationsDir, '20261211000600_est01_reconciliation_tombstone.sql'),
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
        // Prepara stubs de auth.users e auth.uid() lendo configuração da sessão
        await upgradeConn.query(`
          create schema if not exists auth;
          create table auth.users (
            id uuid primary key
          );
          create or replace function auth.uid()
          returns uuid
          language sql
          stable
          as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        `)

        // 1. Aplica FND-02 e FND-03
        await upgradeConn.query(fnd02Sql)
        await upgradeConn.query(fnd03Part1Sql)
        await upgradeConn.query(fnd03Part2Sql)

        // 2. Cria dados preexistentes de FND-03 (um lote já alocado e um lote pendente)
        const existingUserId = '22222222-2222-4222-8222-222222222222'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [existingUserId])

        const companyRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente FND-03') returning id`,
        )
        const existingCompanyId = companyRes.rows[0]!.id

        await upgradeConn.query(
          `
            insert into public.company_memberships (company_id, user_id, role, status)
            values ($1, $2, 'owner', 'active')
          `,
          [existingCompanyId, existingUserId],
        )

        const legacyAllocatedAcq = await upgradeConn.query<{ id: string }>(
          `
            insert into public.acquisitions (
              company_id, acquisition_type, title, competence_date, contracted_amount_cents,
              recorded_by_source, created_by
            )
            values ($1, 'pc', 'PC Preexistente FND-03 Alocado', '2026-12-01', 120000, 'user', $2)
            returning id
          `,
          [existingCompanyId, existingUserId],
        )
        const legacyAllocatedAcqId = legacyAllocatedAcq.rows[0]!.id

        const legacyAllocatedItem = await upgradeConn.query<{ id: string }>(
          `
            insert into public.inventory_items (
              company_id, origin_acquisition_id, sku, category, title,
              allocated_cost_cents, recorded_by_source, created_by
            )
            values ($1, $2, 'FND03-GPU-01', 'GPU', 'GPU Preexistente', 120000, 'user', $3)
            returning id
          `,
          [existingCompanyId, legacyAllocatedAcqId, existingUserId],
        )
        const legacyAllocatedItemId = legacyAllocatedItem.rows[0]!.id

        const legacyPendingAcq = await upgradeConn.query<{ id: string }>(
          `
            insert into public.acquisitions (
              company_id, acquisition_type, title, competence_date, contracted_amount_cents,
              recorded_by_source, created_by
            )
            values ($1, 'kit', 'Kit Preexistente FND-03 Pendente', '2026-12-02', 100, 'user', $2)
            returning id
          `,
          [existingCompanyId, existingUserId],
        )
        const legacyPendingAcqId = legacyPendingAcq.rows[0]!.id

        const pendingItemsRes = await upgradeConn.query<{ id: string }>(
          `
            insert into public.inventory_items (
              company_id, origin_acquisition_id, sku, category, title,
              allocated_cost_cents, recorded_by_source, created_by
            )
            values
              ($1, $2, 'FND03-P-01', 'RAM', 'Pente 1', null, 'user', $3),
              ($1, $2, 'FND03-P-02', 'RAM', 'Pente 2', null, 'user', $3),
              ($1, $2, 'FND03-P-03', 'RAM', 'Pente 3', null, 'user', $3)
            returning id
          `,
          [existingCompanyId, legacyPendingAcqId, existingUserId],
        )
        const pendingItemIds = pendingItemsRes.rows.map((r) => r.id)

        // 3. Aplica as migrations aditivas da EST-01 em ordem
        await upgradeConn.query(est01Sql)
        await upgradeConn.query(est01HardeningSql)
        await upgradeConn.query(est01TombstoneSql)

        // 4. Confirma preservação integral dos registros FND-03
        const preserved = await upgradeConn.query<{
          id: string
          title: string
          cost_allocation_method: string | null
          cost_allocated_at: string | null
        }>(
          `
            select id, title, cost_allocation_method, cost_allocated_at
            from public.acquisitions
            where company_id = $1
            order by competence_date asc
          `,
          [existingCompanyId],
        )
        expect(preserved.rows).toHaveLength(2)
        expect(preserved.rows[0]!.id).toBe(legacyAllocatedAcqId)
        expect(preserved.rows[1]!.id).toBe(legacyPendingAcqId)

        // Simula usuário autenticado na sessão para exercitar RPCs pós-upgrade
        await upgradeConn.query(`select set_config('request.jwt.claim.sub', $1, false)`, [
          existingUserId,
        ])

        // 5. Lote preexistente já alocado continua protegido contra realocação
        await expect(
          upgradeConn.query(
            `
              select * from public.complete_acquisition_cost_allocation(
                $1, 'upg-deny-realloc', $2, 'manual', $3::jsonb
              )
            `,
            [
              existingCompanyId,
              legacyAllocatedAcqId,
              JSON.stringify([{ item_id: legacyAllocatedItemId, allocated_cost_cents: 120000 }]),
            ],
          ),
        ).rejects.toMatchObject({ code: '42501' })

        // 6. Lote preexistente pendente pode concluir a primeira alocação pós-upgrade (34/33/33)
        const allocUpgradeRes = await upgradeConn.query<{
          replayed: boolean
          response_payload: {
            items: { allocated_cost_cents: number }[]
          }
        }>(
          `
            select replayed, response_payload
            from public.complete_acquisition_cost_allocation(
              $1, 'upg-complete-pending', $2, 'proportional', $3::jsonb
            )
          `,
          [
            existingCompanyId,
            legacyPendingAcqId,
            JSON.stringify(pendingItemIds.map((id) => ({ item_id: id, allocation_weight: 1 }))),
          ],
        )
        expect(allocUpgradeRes.rows[0]?.replayed).toBe(false)
        expect(
          allocUpgradeRes.rows[0]?.response_payload.items.map((i) => i.allocated_cost_cents),
        ).toEqual([34, 33, 33])

        // 7. Confirma reconciliação, abandono seguro e consulta agregada pós-upgrade
        const reconcileRes = await upgradeConn.query<{ found: boolean; command_status: string }>(
          `
            select found, command_status
            from public.get_idempotent_command_result(
              $1, 'complete_acquisition_cost_allocation', 'upg-complete-pending'
            )
          `,
          [existingCompanyId],
        )
        expect(reconcileRes.rows[0]?.found).toBe(true)
        expect(reconcileRes.rows[0]?.command_status).toBe('completed')

        const abandonRes = await upgradeConn.query<{ outcome: string }>(
          `
            select outcome
            from public.abandon_idempotent_command(
              $1, 'create_acquisition_with_items', 'upg-abandoned-key'
            )
          `,
          [existingCompanyId],
        )
        expect(abandonRes.rows[0]?.outcome).toBe('abandoned')

        const summaryRes = await upgradeConn.query<{
          id: string
          item_count: string
          allocated_sum_cents: string | null
        }>(
          `
            select id, item_count, allocated_sum_cents
            from public.list_company_acquisitions_summary($1, 50, 0)
            order by competence_date asc
          `,
          [existingCompanyId],
        )
        expect(summaryRes.rows).toHaveLength(2)
        expect(Number(summaryRes.rows[0]?.item_count)).toBe(1)
        expect(Number(summaryRes.rows[1]?.item_count)).toBe(3)
        expect(Number(summaryRes.rows[1]?.allocated_sum_cents)).toBe(100)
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
