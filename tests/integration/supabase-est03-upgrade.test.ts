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

describe('EST-03 · Upgrade aditivo desde EST-02 preservando registros e operações EST-01/EST-02', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica migrations 000100..000800, cria dados reais, aplica 000900 e valida EST-03 + regressão EST-01/EST-02', async () => {
    const tempDbName = `est03_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preEst03Files = [
      '20261211000100_fnd02_companies_and_memberships.sql',
      '20261211000200_fnd03_acquisitions_inventory_and_events.sql',
      '20261211000300_fnd03_internal_command_idempotency.sql',
      '20261211000400_est01_acquisitions_and_cost_allocation.sql',
      '20261211000500_est01_review_hardening.sql',
      '20261211000600_est01_reconciliation_tombstone.sql',
      '20261211000700_est02_inventory_query_and_price_change.sql',
      '20261211000800_est02_review_hardening.sql',
    ]

    const preSqls = await Promise.all(
      preEst03Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const est03Sql = await readFile(
      resolve(migrationsDir, '20261211000900_est03_inspection_maintenance_and_direct_costs.sql'),
      'utf8',
    )
    const est03HardeningSql = await readFile(
      resolve(migrationsDir, '20261211001000_est03_review_hardening.sql'),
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

        const userId = '44444444-4444-4444-8444-444444444444'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente EST-02') returning id`,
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

        // Cria aquisição e unidade via EST-01 + altera preço via EST-02 antes da migration 000900
        const created = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1, 'est03-upg-acq', 'single_item', 'GPU Base Pre-EST03', $2::date, 60000, 'manual',
              $3::jsonb, null
            )
          `,
          [
            companyId,
            today,
            JSON.stringify([
              {
                title: 'RTX 3060 Ti Preexistente',
                category: 'GPU',
                condition: 'used',
                allocated_cost_cents: 60000,
                listed_price_cents: 90000,
              },
            ]),
          ],
        )
        const itemId = created.rows[0]!.response_payload.items[0]!.id

        await upgradeConn.query(
          `select * from public.change_inventory_item_listed_price($1, 'est03-upg-price-pre', $2, 1, 95000)`,
          [companyId, itemId],
        )

        // Aplica migration aditiva da EST-03
        await upgradeConn.query(est03Sql)

        // 1. Registra manutenção pré-venda de R$ 50 sobre o item preexistente (base R$ 600 -> total R$ 650)
        const techRes = await upgradeConn.query<{
          replayed: boolean
          response_payload: {
            allocated_cost_cents: number
            direct_cost_total_cents: number
            total_cost_cents: number
            version: number
          }
        }>(
          `
            select replayed, response_payload
            from public.record_inventory_item_technical_event(
              $1, 'est03-upg-maint', $2, 2, 'maintenance_complete', $3::date,
              'Limpeza e pasta térmica pré-venda', 'available', 'like_new', null, 5000, 'Pasta térmica',
              '{"physical_opening":"yes"}'::jsonb
            )
          `,
          [companyId, itemId, today],
        )
        expect(techRes.rows[0]?.replayed).toBe(false)
        expect(techRes.rows[0]?.response_payload).toMatchObject({
          allocated_cost_cents: 60000,
          direct_cost_total_cents: 5000,
          total_cost_cents: 65000,
          version: 3,
        })

        // 2. Consulta EST-02 pós-upgrade reflete base 600, direto 50 e total 650
        const queryRes = await upgradeConn.query<{
          payload: {
            items: {
              allocated_cost_cents: number
              direct_cost_cents: number
              total_cost_cents: number
              listed_price_cents: number
            }[]
          }
        }>(`select public.query_company_inventory($1, p_item_id => $2) as payload`, [companyId, itemId])
        expect(queryRes.rows[0]?.payload.items[0]).toMatchObject({
          allocated_cost_cents: 60000,
          direct_cost_cents: 5000,
          total_cost_cents: 65000,
          listed_price_cents: 95000,
        })

        // 3. Regressão EST-02: nova alteração de preço anunciado funciona sobre versão 3 preservando custo total
        const pricePost = await upgradeConn.query<{ response_payload: { version: number } }>(
          `select response_payload from public.change_inventory_item_listed_price($1, 'est03-upg-price-post', $2, 3, 98000)`,
          [companyId, itemId],
        )
        expect(pricePost.rows[0]?.response_payload.version).toBe(4)

        // 4. Regressão reconciliação EST-01, EST-02 e EST-03
        const reconEst01 = await upgradeConn.query<{ command_status: string }>(
          `select command_status from public.get_idempotent_command_result($1, 'create_acquisition_with_items', 'est03-upg-acq')`,
          [companyId],
        )
        const reconEst02 = await upgradeConn.query<{ command_status: string }>(
          `select command_status from public.get_idempotent_command_result($1, 'change_inventory_item_listed_price', 'est03-upg-price-pre')`,
          [companyId],
        )
        const reconEst03 = await upgradeConn.query<{ command_status: string }>(
          `select command_status from public.get_idempotent_command_result($1, 'record_inventory_item_technical_event', 'est03-upg-maint')`,
          [companyId],
        )
        expect(reconEst01.rows[0]?.command_status).toBe('completed')
        expect(reconEst02.rows[0]?.command_status).toBe('completed')
        expect(reconEst03.rows[0]?.command_status).toBe('completed')

        // 5. Aplica migration aditiva 001000 (endurecimento de revisão EST-03) sobre banco já em 000900
        await upgradeConn.query(est03HardeningSql)

        // Registros válidos anteriores seguem íntegros e legíveis
        const queryAfter0010 = await upgradeConn.query<{
          payload: {
            items: {
              allocated_cost_cents: number
              direct_cost_cents: number
              total_cost_cents: number
              listed_price_cents: number
            }[]
          }
        }>(`select public.query_company_inventory($1, p_item_id => $2) as payload`, [companyId, itemId])
        expect(queryAfter0010.rows[0]?.payload.items[0]).toMatchObject({
          allocated_cost_cents: 60000,
          direct_cost_cents: 5000,
          total_cost_cents: 65000,
          listed_price_cents: 98000,
        })

        // P1.1 pós-upgrade: avaria sem categoria/gravidade é rejeitada (22023) sem alterar versão nem criar evento
        await expect(
          upgradeConn.query(
            `
              select *
              from public.record_inventory_item_technical_event(
                $1, 'est03-upg-defect-incomplete', $2, 4, 'defect_reported', $3::date,
                'Avaria sem categoria', null, null, null, null, null,
                '{"defect_description":"Descrição válida sem categoria"}'::jsonb
              )
            `,
            [companyId, itemId, today],
          ),
        ).rejects.toMatchObject({ code: '22023' })

        const versionStill4 = await upgradeConn.query<{ version: number }>(
          `select version from public.inventory_items where id = $1`,
          [itemId],
        )
        expect(versionStill4.rows[0]?.version).toBe(4)

        // P1.2 pós-upgrade: ordem inversa (pendente -> custo direto 1c -> alocação no teto 9007199254740991) é rejeitada (22023) com rollback
        const pendingLimit = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1, 'est03-upg-pending-limit', 'single_item', 'Limite Ordem Inversa', $2::date,
              9007199254740991, 'pending', $3::jsonb, null
            )
          `,
          [
            companyId,
            today,
            JSON.stringify([{ title: 'Peça no teto', category: 'GPU', condition: 'used' }]),
          ],
        )
        const pendingAcqId = pendingLimit.rows[0]!.response_payload.acquisition_id
        const pendingItemId = pendingLimit.rows[0]!.response_payload.items[0]!.id

        await upgradeConn.query(
          `
            select *
            from public.record_inventory_item_technical_event(
              $1, 'est03-upg-pending-direct', $2, 1, 'inspection', $3::date,
              'Teste 1 centavo antes de alocar', null, null, null, 1, 'Teste', '{}'::jsonb
            )
          `,
          [companyId, pendingItemId, today],
        )

        await expect(
          upgradeConn.query(
            `
              select *
              from public.complete_acquisition_cost_allocation(
                $1, 'est03-upg-pending-alloc-overflow', $2, 'manual', $3::jsonb
              )
            `,
            [
              companyId,
              pendingAcqId,
              JSON.stringify([{ item_id: pendingItemId, allocated_cost_cents: 9007199254740991 }]),
            ],
          ),
        ).rejects.toMatchObject({ code: '22023' })

        const pendingCheck = await upgradeConn.query<{
          cost_allocated_at: string | null
          allocated_cost_cents: string | null
        }>(
          `
            select a.cost_allocated_at, i.allocated_cost_cents::text
            from public.acquisitions a
            join public.inventory_items i on i.origin_acquisition_id = a.id
            where a.id = $1
          `,
          [pendingAcqId],
        )
        expect(pendingCheck.rows[0]).toEqual({
          cost_allocated_at: null,
          allocated_cost_cents: null,
        })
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
