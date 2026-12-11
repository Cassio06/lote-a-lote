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

describe('FIN-01 · Upgrade aditivo desde EST-03 preservando dados legados e regressões EST-01..EST-03', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica 000100..001000, cria dados reais EST-01..EST-03, aplica 001100 e valida leitura legada, liquidações, frete e regressões', async () => {
    const tempDbName = `fin01_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preFin01Files = [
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
    ]

    const preSqls = await Promise.all(
      preFin01Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const fin01Sql = await readFile(
      resolve(migrationsDir, '20261211001100_fin01_payables_expenses_and_cash.sql'),
      'utf8',
    )
    const fin01HardeningSql = await readFile(
      resolve(migrationsDir, '20261211001200_fin01_review_hardening.sql'),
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

        const userId = '55555555-5555-4555-8555-555555555555'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente EST-03') returning id`,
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

        // Cria aquisição legada (9 argumentos EST-01) + preço (EST-02) + custo direto pré-venda R$ 50 (EST-03)
        const legacyAcq = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1, 'fin01-upg-legacy-acq', 'single_item', 'Compra Legada Pre-FIN01', $2::date, 60000, 'manual',
              $3::jsonb, null
            )
          `,
          [
            companyId,
            today,
            JSON.stringify([
              {
                title: 'GPU Preexistente EST03',
                category: 'GPU',
                condition: 'used',
                allocated_cost_cents: 60000,
                listed_price_cents: 90000,
              },
            ]),
          ],
        )
        const legacyAcqId = legacyAcq.rows[0]!.response_payload.acquisition_id
        const legacyItemId = legacyAcq.rows[0]!.response_payload.items[0]!.id

        await upgradeConn.query(
          `select * from public.change_inventory_item_listed_price($1, 'fin01-upg-price', $2, 1, 95000)`,
          [companyId, legacyItemId],
        )

        const preDirectCost = await upgradeConn.query<{
          response_payload: { cost_entry_id: string; total_cost_cents: number }
        }>(
          `
            select response_payload
            from public.record_inventory_item_technical_event(
              $1, 'fin01-upg-tech', $2, 2, 'maintenance_complete', $3::date,
              'Limpeza pré-FIN01', 'available', 'like_new', null, 5000, 'Pasta térmica', '{}'::jsonb
            )
          `,
          [companyId, legacyItemId, today],
        )
        const legacyCostEntryId = preDirectCost.rows[0]!.response_payload.cost_entry_id
        expect(preDirectCost.rows[0]!.response_payload.total_cost_cents).toBe(65000)

        // Aplica migration aditiva FIN-01 (001100)
        await upgradeConn.query(fin01Sql)

        // 1. Leitura da compra legada preserva freight_mode='not_declared', direct_freight_cents=null e base=60000
        const summaryRes = await upgradeConn.query<{
          id: string
          contracted_amount_cents: string
          direct_freight_cents: string | null
          freight_mode: string
          distributable_base_cents: string
        }>(`select * from public.list_company_acquisitions_summary($1)`, [companyId])
        expect(summaryRes.rows[0]).toMatchObject({
          id: legacyAcqId,
          contracted_amount_cents: '60000',
          direct_freight_cents: null,
          freight_mode: 'not_declared',
          distributable_base_cents: '60000',
        })

        // 2. Abre obrigação sobre a compra legada preservando dados ausentes e sem alterar custos
        const obLegacy = await upgradeConn.query<{
          response_payload: { obligation_id: string; status: string; remaining_amount_cents: number }
        }>(
          `
            select response_payload
            from public.create_financial_obligation(
              $1, 'fin01-upg-ob-legacy', 'acquisition_supplier', 'Compra legada', $2::date, 60000,
              null, $3, null, null, null, null, null, null
            )
          `,
          [companyId, today, legacyAcqId],
        )
        expect(obLegacy.rows[0]!.response_payload).toMatchObject({
          status: 'open',
          remaining_amount_cents: 60000,
        })

        // 3. Liquida o gasto direto pré-existente (EST-03) uma única vez e bloqueia segunda tentativa com 23505
        const settleDirect = await upgradeConn.query<{
          response_payload: { status: string; cash_entry_id: string }
        }>(
          `
            select response_payload
            from public.create_financial_obligation(
              $1, 'fin01-upg-direct-1', 'direct_item_cost', 'Liquidação pasta térmica', $2::date, 5000,
              null, null, $3, null, null, 5000, $2::date, 'pix'
            )
          `,
          [companyId, today, legacyCostEntryId],
        )
        expect(settleDirect.rows[0]!.response_payload.status).toBe('paid')
        expect(settleDirect.rows[0]!.response_payload.cash_entry_id).toBeTruthy()

        await expect(
          upgradeConn.query(
            `
              select *
              from public.create_financial_obligation(
                $1, 'fin01-upg-direct-dup', 'direct_item_cost', 'Duplicado', $2::date, 5000,
                null, null, $3, null, null, null, null, null
              )
            `,
            [companyId, today, legacyCostEntryId],
          ),
        ).rejects.toMatchObject({ code: '23505' })

        // 4. Regressão EST-01..EST-03: chamada 9-args funciona e replay idêntico pré-upgrade mantém hash canônico
        const replayPreAcq = await upgradeConn.query<{ replayed: boolean }>(
          `
            select replayed
            from public.create_acquisition_with_items(
              $1, 'fin01-upg-legacy-acq', 'single_item', 'Compra Legada Pre-FIN01', $2::date, 60000, 'manual',
              $3::jsonb, null
            )
          `,
          [
            companyId,
            today,
            JSON.stringify([
              {
                title: 'GPU Preexistente EST03',
                category: 'GPU',
                condition: 'used',
                allocated_cost_cents: 60000,
                listed_price_cents: 90000,
              },
            ]),
          ],
        )
        expect(replayPreAcq.rows[0]?.replayed).toBe(true)

        // Custo total da peça no estoque segue R$ 650 (600 + 50, sem duplicar gasto direto)
        const invAfter = await upgradeConn.query<{
          payload: { items: { allocated_cost_cents: number; direct_cost_cents: number; total_cost_cents: number }[] }
        }>(`select public.query_company_inventory($1, p_item_id => $2) as payload`, [
          companyId,
          legacyItemId,
        ])
        expect(invAfter.rows[0]?.payload.items[0]).toMatchObject({
          allocated_cost_cents: 60000,
          direct_cost_cents: 5000,
          total_cost_cents: 65000,
        })

        // Reconciliação funciona para comandos EST-01..EST-03 e FIN-01
        const reconFin = await upgradeConn.query<{ command_status: string }>(
          `select command_status from public.get_idempotent_command_result($1, 'create_financial_obligation', 'fin01-upg-direct-1')`,
          [companyId],
        )
        expect(reconFin.rows[0]?.command_status).toBe('completed')

        // 5. Aplica migration aditiva 001200 (P1.2 paginação/busca de custos diretos) sobre 001100
        await upgradeConn.query(fin01HardeningSql)

        // Cria um segundo custo direto pré-venda não vinculado e verifica paginação/busca pós-upgrade
        const secondCost = await upgradeConn.query<{
          response_payload: { cost_entry_id: string }
        }>(
          `
            select response_payload
            from public.record_inventory_item_technical_event(
              $1, 'fin01-upg-tech-2', $2, 3, 'maintenance_complete', $3::date,
              'Troca de ventoinha pós-upgrade', 'available', 'like_new', null, 3000, 'Cooler reposição', '{}'::jsonb
            )
          `,
          [companyId, legacyItemId, today],
        )
        const secondCostId = secondCost.rows[0]!.response_payload.cost_entry_id

        const unlinkedPage = await upgradeConn.query<{
          payload: {
            total_unlinked_count: number
            filtered_total_count: number
            items: { cost_entry_id: string }[]
          }
        }>(
          `select public.query_unlinked_direct_costs($1, 'Cooler reposição', 25, 0) as payload`,
          [companyId],
        )
        expect(unlinkedPage.rows[0]?.payload).toMatchObject({
          total_unlinked_count: 1,
          filtered_total_count: 1,
          items: [{ cost_entry_id: secondCostId }],
        })

        const ovAfter0012 = await upgradeConn.query<{
          payload: { unlinked_direct_costs_total: number }
        }>(`select public.query_company_financial_overview($1) as payload`, [companyId])
        expect(ovAfter0012.rows[0]?.payload.unlinked_direct_costs_total).toBe(1)
      } finally {
        await upgradeConn.end()
      }
    } finally {
      await adminConn.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
        [tempDbName],
      )
      await adminConn.query(`drop database if exists ${tempDbName}`)
      await adminConn.end()
    }
  })
})
