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

describe('FND-03.1 · Upgrade aditivo desde a fundação FND-02 preservando empresa e vínculo existentes', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica FND-02, cria empresa e vínculo existentes, aplica migrations FND-03 em ordem e preserva os dados', async () => {
    const tempDbName = `fnd03_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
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

    const adminConn = new PgClient({ connectionString: databaseUrl })
    await adminConn.connect()

    try {
      await adminConn.query(`create database ${tempDbName}`)

      const upgradeConn = new PgClient({
        connectionString: replaceDatabaseName(databaseUrl, tempDbName),
      })
      await upgradeConn.connect()

      try {
        // Prepara stubs mínimos de auth.users e auth.uid() equivalentes ao ambiente Supabase Auth
        await upgradeConn.query(`
          create schema if not exists auth;
          create table auth.users (
            id uuid primary key
          );
          create or replace function auth.uid()
          returns uuid
          language sql
          stable
          as $$ select null::uuid $$;
        `)

        // 1. Aplica somente a migration da FND-02
        await upgradeConn.query(fnd02Sql)

        // 2. Cria usuário, empresa e vínculo preexistentes (estado anterior ao upgrade)
        const existingUserId = '11111111-1111-4111-8111-111111111111'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [existingUserId])

        const companyRes = await upgradeConn.query<{ id: string; name: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente FND-02') returning id, name`,
        )
        const existingCompanyId = companyRes.rows[0]!.id

        const membershipRes = await upgradeConn.query<{ id: string }>(
          `
            insert into public.company_memberships (company_id, user_id, role, status)
            values ($1, $2, 'owner', 'active')
            returning id
          `,
          [existingCompanyId, existingUserId],
        )
        const existingMembershipId = membershipRes.rows[0]!.id

        // 3. Aplica migrations aditivas da FND-03 na ordem exata
        await upgradeConn.query(fnd03Part1Sql)
        await upgradeConn.query(fnd03Part2Sql)

        // 4. Confirma que empresa e vínculo preexistentes permaneceram intactos
        const preservedCompany = await upgradeConn.query<{ id: string; name: string; timezone: string }>(
          `select id, name, timezone from public.companies where id = $1`,
          [existingCompanyId],
        )
        expect(preservedCompany.rows).toEqual([
          {
            id: existingCompanyId,
            name: 'Empresa Preexistente FND-02',
            timezone: 'America/Sao_Paulo',
          },
        ])

        const preservedMembership = await upgradeConn.query<{
          id: string
          company_id: string
          user_id: string
          role: string
          status: string
        }>(
          `select id, company_id, user_id, role, status from public.company_memberships where id = $1`,
          [existingMembershipId],
        )
        expect(preservedMembership.rows).toEqual([
          {
            id: existingMembershipId,
            company_id: existingCompanyId,
            user_id: existingUserId,
            role: 'owner',
            status: 'active',
          },
        ])

        // 5. Confirma que a empresa preexistente já opera com as novas tabelas e comando idempotente
        const acqRes = await upgradeConn.query<{ id: string }>(
          `
            insert into public.acquisitions (
              company_id, acquisition_type, title, competence_date, contracted_amount_cents,
              recorded_by_source, created_by
            )
            values ($1, 'pc', 'PC Pós-Upgrade', '2026-12-01', 250000, 'user', $2)
            returning id
          `,
          [existingCompanyId, existingUserId],
        )
        const acqId = acqRes.rows[0]!.id

        const itemRes = await upgradeConn.query<{ id: string }>(
          `
            insert into public.inventory_items (
              company_id, origin_acquisition_id, sku, category, title,
              allocated_cost_cents, recorded_by_source, created_by
            )
            values ($1, $2, 'UPG-CPU-01', 'cpu', 'Processador Fictício Pós-Upgrade', 95000, 'user', $3)
            returning id
          `,
          [existingCompanyId, acqId, existingUserId],
        )
        const itemId = itemRes.rows[0]!.id

        const cmdRes = await upgradeConn.query<{ replayed: boolean; execution_id: string }>(
          `
            select replayed, execution_id
            from internal.record_inventory_item_event(
              $1, 'upg-evt-1', $2, 'acquired', '2026-12-01', 'Entrada registrada pós-upgrade',
              $3, null, 'pending_inspection', '{}'::jsonb, $4, 'user'
            )
          `,
          [existingCompanyId, itemId, acqId, existingUserId],
        )
        expect(cmdRes.rows[0]?.replayed).toBe(false)
        expect(cmdRes.rows[0]?.execution_id).toBeTruthy()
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
