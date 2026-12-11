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

describe('NEG-03 · Upgrade aditivo desde NEG-02 preservando EST-01..03, FIN-01, NEG-01 e NEG-02', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica 000100..001500, popula compras/venda/caixa pré-NEG-03, aplica 001600 e valida troca + revenda a prazo + EST-01 intacto', async () => {
    const tempDbName = `neg03_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preNeg03Files = [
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
    ]

    const preSqls = await Promise.all(
      preNeg03Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const neg03Sql = await readFile(
      resolve(migrationsDir, '20261211001600_neg03_exchanges_and_lineage.sql'),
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

        const userId = '88888888-8888-4888-8888-888888888888'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente NEG-02') returning id`,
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

        // 1. Cria lote pré-NEG-03 com 2 peças (1 vendida pré-upgrade, 1 livre para troca pós-upgrade)
        const acqRes = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1::uuid, 'upg-neg03-acq'::text, 'lot'::text, 'Lote Pré-NEG-03'::text, ($2::date - 20),
              200000::bigint, 'manual'::text,
              '[
                {"category":"GPU","title":"GPU Legada Vendida","condition":"used","allocated_cost_cents":100000},
                {"category":"GPU","title":"GPU Legada Para Troca","condition":"used","allocated_cost_cents":100000}
              ]'::jsonb,
              null::text, null::bigint, 'not_declared'::text,
              jsonb_build_object(
                'supplier', jsonb_build_object(
                  'mode', 'paid_now',
                  'amount_cents', 200000,
                  'payment_date', ($2::date - 20),
                  'payment_method', 'pix'
                )
              )
            )
          `,
          [companyId, today],
        )
        const acquisitionId = acqRes.rows[0]!.response_payload.acquisition_id
        const soldLegacyId = acqRes.rows[0]!.response_payload.items[0]!.id
        const tradeLegacyId = acqRes.rows[0]!.response_payload.items[1]!.id

        await upgradeConn.query(
          `update public.inventory_items set operational_status = 'available' where id = any($1::uuid[])`,
          [[soldLegacyId, tradeLegacyId]],
        )

        // Venda legada pré-NEG-03 (R$ 1.300 à vista -> lucro R$ 300)
        await upgradeConn.query(
          `
            select * from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-neg03-legacy-sale'::text,
              p_origin_kind => 'direct'::text,
              p_delivery_date => ($2::date - 10),
              p_items => jsonb_build_array(
                jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 130000)
              ),
              p_initial_receipt => jsonb_build_object('gross_amount_cents', 130000, 'effective_date', ($2::date - 10), 'payment_method', 'pix')
            )
          `,
          [companyId, today, soldLegacyId],
        )

        // 2. Aplica migration aditiva 001600 da NEG-03
        await upgradeConn.query(neg03Sql)

        // 3. Verifica integridade de colunas aditivas em registros pré-existentes
        const legacyItemsCheck = await upgradeConn.query<{
          origin_exchange_id: string | null
          chain_depth: number
        }>(
          `select origin_exchange_id, chain_depth from public.inventory_items where company_id = $1`,
          [companyId],
        )
        expect(legacyItemsCheck.rows).toHaveLength(2)
        for (const row of legacyItemsCheck.rows) {
          expect(row.origin_exchange_id).toBeNull()
          expect(row.chain_depth).toBe(0)
        }

        // 4. Executa troca 1:1 com volta de R$ 250 em data anterior à troca sobre a peça legada
        const exRes = await upgradeConn.query<{
          response_payload: { exchange_id: string; received_items: { item_id: string; carried_cost_basis_cents: number }[] }
        }>(
          `
            select response_payload
            from public.confirm_exchange(
              $1::uuid, 'upg-neg03-ex-1'::text, ($2::date - 3), 'proportional'::text, true,
              jsonb_build_array(jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'agreed_value_cents', 110000)),
              jsonb_build_array(jsonb_build_object(
                'sku', 'UPG-REC-1', 'category', 'GPU', 'title', 'GPU Recebida Pós-Upgrade',
                'condition', 'like_new', 'initial_operational_status', 'available', 'agreed_value_cents', 85000
              )),
              jsonb_build_object('kind', 'received_now', 'amount_cents', 25000, 'effective_date', ($2::date - 4), 'payment_method', 'pix')
            )
          `,
          [companyId, today, tradeLegacyId],
        )
        const exchangeId = exRes.rows[0]!.response_payload.exchange_id
        const recItemId = exRes.rows[0]!.response_payload.received_items[0]!.item_id
        expect(exRes.rows[0]!.response_payload.received_items[0]!.carried_cost_basis_cents).toBe(75000)

        // 5. EST-01 list_company_acquisitions_summary continua contando exatamente 2 itens originais (sem recontar a peça recebida!)
        const acqSummary = await upgradeConn.query<{ item_count: string; allocated_sum_cents: string }>(
          `select item_count::text, allocated_sum_cents::text from public.list_company_acquisitions_summary($1::uuid) where id = $2`,
          [companyId, acquisitionId],
        )
        expect(acqSummary.rows[0]!.item_count).toBe('2')
        expect(acqSummary.rows[0]!.allocated_sum_cents).toBe('200000')

        // 6. Revenda A PRAZO (sem recebimento inicial -> recebível em aberto, sem estoque)
        const creditSaleRes = await upgradeConn.query<{
          response_payload: { sale_id: string; profit_cents: number; receivable_remaining_cents: number }
        }>(
          `
            select response_payload
            from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-neg03-credit-sale'::text,
              p_origin_kind => 'direct'::text,
              p_delivery_date => $2::date,
              p_items => jsonb_build_array(
                jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 95000)
              )
            )
          `,
          [companyId, today, recItemId],
        )
        expect(creditSaleRes.rows[0]!.response_payload.profit_cents).toBe(20000)
        expect(creditSaleRes.rows[0]!.response_payload.receivable_remaining_cents).toBe(95000)

        // Confere detalhe da troca: fisicamente sem peças em estoque (is_chain_closed = true),
        // mas caixa da venda continua 0 (jamais imputa deliveryDate!) e recebível = 95000!
        const exDet = await upgradeConn.query<{
          detail: {
            lineage: {
              cash_events: { kind: string; amount_cents: number }[]
              summary: {
                is_chain_closed: boolean
                total_boot_cash_received_cents: string
                total_sale_cash_collected_cents: string
                total_cash_collected_cents: string
                accumulated_realized_profit_cents: string
              }
            }
            downstream_resales: {
              sale_cash_collected_cents: number
              sale_receivable_remaining_cents: number
              sale_cash_receipt_count: number
            }[]
          }
        }>(`select public.get_exchange_detail($1::uuid, $2::uuid) as detail`, [companyId, exchangeId])

        const det = exDet.rows[0]!.detail
        expect(det.lineage.summary.is_chain_closed).toBe(true)
        expect(det.lineage.summary.total_boot_cash_received_cents).toBe('25000')
        expect(det.lineage.summary.total_sale_cash_collected_cents).toBe('0')
        expect(det.lineage.summary.total_cash_collected_cents).toBe('25000')
        expect(det.lineage.summary.accumulated_realized_profit_cents).toBe('20000')
        expect(det.lineage.cash_events).toHaveLength(1)
        expect(det.lineage.cash_events[0]!.kind).toBe('exchange_boot_receipt')
        expect(det.downstream_resales[0]!.sale_cash_collected_cents).toBe(0)
        expect(det.downstream_resales[0]!.sale_receivable_remaining_cents).toBe(95000)
        expect(det.downstream_resales[0]!.sale_cash_receipt_count).toBe(0)

        // 7. Financeiro consolidado soma compra (-2000), venda legada (+1300) e volta de troca (+250) -> líquido -450
        const finRes = await upgradeConn.query<{
          overview: {
            cash_company: {
              entry_count: number
              total_inflows_cents: string
              total_outflows_cents: string
              net_registered_movements_cents: string
            }
            cash_filtered: { by_origin: Record<string, string> }
          }
        }>(`select public.query_company_financial_overview($1::uuid) as overview`, [companyId])

        expect(Number(finRes.rows[0]!.overview.cash_company.entry_count)).toBe(3)
        expect(finRes.rows[0]!.overview.cash_company.total_inflows_cents).toBe('155000')
        expect(finRes.rows[0]!.overview.cash_company.total_outflows_cents).toBe('200000')
        expect(finRes.rows[0]!.overview.cash_company.net_registered_movements_cents).toBe('-45000')
        expect(finRes.rows[0]!.overview.cash_filtered.by_origin.exchange_boot_receipt).toBe('25000')
      } finally {
        await upgradeConn.end()
      }
    } finally {
      await adminConn.query(
        `
          select pg_terminate_backend(pid)
          from pg_stat_activity
          where datname = $1
            and pid <> pg_backend_pid()
        `,
        [tempDbName],
      )
      await adminConn.query(`drop database if exists ${tempDbName}`)
      await adminConn.end()
    }
  })
})
