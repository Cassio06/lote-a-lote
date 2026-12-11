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

describe('NEG-02 · Upgrade aditivo desde NEG-01 preservando FIN-01, reservas ativas e caixa', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica 000100..001300, cria compra FIN-01 e reserva NEG-01 com sinal, aplica 001400 e converte preservando caixa original', async () => {
    const tempDbName = `neg02_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preNeg02Files = [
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
    ]

    const preSqls = await Promise.all(
      preNeg02Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const neg02Sql = await readFile(
      resolve(migrationsDir, '20261211001400_neg02_sales_conversions_and_receivables.sql'),
      'utf8',
    )
    const neg02HardeningSql = await readFile(
      resolve(migrationsDir, '20261211001500_neg02_review_hardening.sql'),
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

        const userId = '77777777-7777-4777-8777-777777777777'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente NEG-01') returning id`,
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

        // 1. Cria aquisição paga de R$ 1.000 (FIN-01) e libera unidade
        const acqRes = await upgradeConn.query<{
          response_payload: { acquisition_id: string; items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1::uuid, 'upg-neg02-acq'::text, 'single_item'::text, 'GPU Pré-NEG-02'::text, $2::date,
              100000::bigint, 'manual'::text,
              '[{"category":"GPU","title":"RTX Pré-NEG-02","condition":"used","allocated_cost_cents":100000}]'::jsonb,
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
        const verBeforeRes = await upgradeConn.query<{ version: number }>(
          `select version from public.inventory_items where id = $1`,
          [itemId],
        )

        // 2. Cria reserva vigente (NEG-01) de R$ 1.500 com sinal inicial de R$ 500
        const resCreated = await upgradeConn.query<{
          response_payload: { reservation_id: string; version: number; initial_cash_entry_id: string }
        }>(
          `
            select response_payload
            from public.create_reservation(
              $1::uuid,
              'upg-neg02-res-1'::text,
              jsonb_build_array(jsonb_build_object('item_id', $2::uuid, 'expected_version', $3::int)),
              150000::bigint,
              ($4::date + 7),
              'Cliente Reserva Upgrade'::text,
              null::text,
              null::text,
              null::jsonb,
              jsonb_build_object('amount_cents', 50000, 'effective_date', $4, 'payment_method', 'pix')
            )
          `,
          [companyId, itemId, verBeforeRes.rows[0]!.version, today],
        )
        const reservationId = resCreated.rows[0]!.response_payload.reservation_id
        const originalDepositCashId = resCreated.rows[0]!.response_payload.initial_cash_entry_id

        // 3. Aplica migration aditiva 001400 da NEG-02
        await upgradeConn.query(neg02Sql)

        // 4. Converte a reserva preexistente em venda (R$ 1.500) e recebe o restante (R$ 1.000)
        const verAfterRes = await upgradeConn.query<{ version: number }>(
          `select version from public.inventory_items where id = $1`,
          [itemId],
        )
        const convRes = await upgradeConn.query<{
          response_payload: { sale_id: string; receivable_remaining_cents: number; carried_reservation_deposit_cents: number }
        }>(
          `
            select response_payload
            from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-neg02-conv-1'::text,
              p_origin_kind => 'reservation_conversion'::text,
              p_delivery_date => $2::date,
              p_items => jsonb_build_array(
                jsonb_build_object('item_id', $3::uuid, 'expected_version', $4::int, 'gross_amount_cents', 150000)
              ),
              p_reservation_id => $5::uuid,
              p_expected_reservation_version => 1,
              p_expected_net_deposit_cents => 50000
            )
          `,
          [companyId, today, itemId, verAfterRes.rows[0]!.version, reservationId],
        )
        const saleId = convRes.rows[0]!.response_payload.sale_id
        expect(convRes.rows[0]!.response_payload.carried_reservation_deposit_cents).toBe(50000)
        expect(convRes.rows[0]!.response_payload.receivable_remaining_cents).toBe(100000)

        // Recebe os R$ 1.000 restantes
        await upgradeConn.query(
          `
            select * from public.record_sale_receipt(
              $1::uuid, 'upg-neg02-rec-1'::text, $2::uuid, 1, 100000::bigint, $3::date,
              0::bigint, 0::bigint, 'pix'::text, null::uuid, null::text
            )
          `,
          [companyId, saleId, today],
        )

        // 5. Confere coexistência total no Financeiro (FIN-01 -1.000, NEG-01 +500 preservado, NEG-02 +1.000 -> líquido +500)
        const finRes = await upgradeConn.query<{
          overview: {
            cash_company: {
              entry_count: number
              total_inflows_cents: string
              total_outflows_cents: string
              net_registered_movements_cents: string
            }
            cash_filtered: {
              by_origin: Record<string, string>
            }
          }
        }>(`select public.query_company_financial_overview($1::uuid) as overview`, [companyId])

        const overview = finRes.rows[0]!.overview
        expect(Number(overview.cash_company.entry_count)).toBe(3)
        expect(overview.cash_company.total_inflows_cents).toBe('150000')
        expect(overview.cash_company.total_outflows_cents).toBe('100000')
        expect(overview.cash_company.net_registered_movements_cents).toBe('50000')
        expect(overview.cash_filtered.by_origin.acquisition_supplier).toBe('100000')
        expect(overview.cash_filtered.by_origin.reservation_receipt).toBe('50000')
        expect(overview.cash_filtered.by_origin.sale_receipt).toBe('100000')

        // 6. Confere detalhe da reserva convertida e vínculo ao cash_entry original
        const resDetailQ = await upgradeConn.query<{
          detail: {
            reservation: {
              status: string
              display_state: string
              deposit_handling_status: string
              converted_sale_id: string
            }
          }
        }>(`select public.get_reservation_detail($1::uuid, $2::uuid) as detail`, [
          companyId,
          reservationId,
        ])
        expect(resDetailQ.rows[0]!.detail.reservation.status).toBe('converted')
        expect(resDetailQ.rows[0]!.detail.reservation.display_state).toBe('converted')
        expect(resDetailQ.rows[0]!.detail.reservation.deposit_handling_status).toBe('applied_to_sale')
        expect(resDetailQ.rows[0]!.detail.reservation.converted_sale_id).toBe(saleId)

        const saleDetailQ = await upgradeConn.query<{
          detail: {
            carried_reservation_payments: { cash_entry_id: string; net_applied_cents: number }[]
          }
        }>(`select public.get_sale_detail($1::uuid, $2::uuid) as detail`, [companyId, saleId])
        expect(saleDetailQ.rows[0]!.detail.carried_reservation_payments).toHaveLength(1)
        expect(saleDetailQ.rows[0]!.detail.carried_reservation_payments[0]!.cash_entry_id).toBe(
          originalDepositCashId,
        )

        // 7. Cria 2 vendas legadas sob 001400 com agenda incompatível (recibo sem vínculo sobre previsões)
        //    e valida que o upgrade para 001500 elimina falsa inadimplência e cobrança acima do saldo sem inventar vínculo histórico.
        const legAcq = await upgradeConn.query<{
          response_payload: { items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1::uuid, 'upg-neg02-leg-acq'::text, 'lot'::text, 'Lote Legado 001400'::text, ($2::date - 15),
              100000::bigint, 'manual'::text,
              '[
                {"category":"GPU","title":"Legada Quitada","condition":"used","allocated_cost_cents":50000},
                {"category":"GPU","title":"Legada Parcial","condition":"used","allocated_cost_cents":50000}
              ]'::jsonb
            )
          `,
          [companyId, today],
        )
        const legItemA = legAcq.rows[0]!.response_payload.items[0]!.id
        const legItemB = legAcq.rows[0]!.response_payload.items[1]!.id
        await upgradeConn.query(
          `update public.inventory_items set operational_status = 'available' where id = any($1::uuid[])`,
          [[legItemA, legItemB]],
        )

        // Legada A: quitada integralmente via recibo inicial sem vínculo, mas com previsão vencida (001400 marcava overdue)
        const legSaleA = await upgradeConn.query<{ response_payload: { sale_id: string } }>(
          `
            select response_payload
            from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-neg02-leg-a'::text,
              p_origin_kind => 'direct'::text,
              p_delivery_date => ($2::date - 10),
              p_items => jsonb_build_array(jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 100000)),
              p_customer_name => 'Legada Quitada 001400'::text,
              p_installments => jsonb_build_array(jsonb_build_object('due_date', ($2::date - 5), 'expected_amount_cents', 100000, 'label', 'Vencida legada')),
              p_initial_receipt => jsonb_build_object('gross_amount_cents', 100000, 'effective_date', $2, 'payment_method', 'pix')
            )
          `,
          [companyId, today, legItemA],
        )
        const legSaleAId = legSaleA.rows[0]!.response_payload.sale_id

        // Legada B: R$ 1.000 com previsões 400 (vencida) + 600 (futura) e recibo inicial sem vínculo de 500 -> saldo real = 500
        const legSaleB = await upgradeConn.query<{ response_payload: { sale_id: string } }>(
          `
            select response_payload
            from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-neg02-leg-b'::text,
              p_origin_kind => 'direct'::text,
              p_delivery_date => ($2::date - 10),
              p_items => jsonb_build_array(jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 100000)),
              p_customer_name => 'Legada Parcial 001400'::text,
              p_installments => jsonb_build_array(
                jsonb_build_object('due_date', ($2::date - 5), 'expected_amount_cents', 40000, 'label', 'P1 vencida'),
                jsonb_build_object('due_date', ($2::date + 5), 'expected_amount_cents', 60000, 'label', 'P2 futura')
              ),
              p_initial_receipt => jsonb_build_object('gross_amount_cents', 50000, 'effective_date', $2, 'payment_method', 'pix')
            )
          `,
          [companyId, today, legItemB],
        )
        const legSaleBId = legSaleB.rows[0]!.response_payload.sale_id

        // 8. Aplica migration aditiva 001500 (P1.1 + P1.2)
        await upgradeConn.query(neg02HardeningSql)

        // Filtro de vencidas NÃO pode retornar Legada A (quitada) nem Legada B (P1 coberta pelos R$ 500 genéricos)
        const overdueQuery = await upgradeConn.query<{
          result: { totals: { overdue_receivable_count: number }; items: unknown[] }
        }>(`select public.query_company_sales($1::uuid, 'overdue') as result`, [companyId])
        expect(overdueQuery.rows[0]!.result.items).toHaveLength(0)
        expect(overdueQuery.rows[0]!.result.totals.overdue_receivable_count).toBe(0)

        // Detalhe Legada A: quitada sem atraso, preservando installment_id null no recibo histórico (sem inventar vínculo)
        const detLegA = await upgradeConn.query<{
          detail: {
            sale: { receivable_status: string; overdue_installment_count: number; next_due_date: string | null }
            installments: { received_amount_cents: number; remaining_amount_cents: number; status: string; is_overdue: boolean }[]
            receipts: { installment_id: string | null }[]
          }
        }>(`select public.get_sale_detail($1::uuid, $2::uuid) as detail`, [companyId, legSaleAId])
        expect(detLegA.rows[0]!.detail.sale).toMatchObject({
          receivable_status: 'received',
          overdue_installment_count: 0,
          next_due_date: null,
        })
        expect(detLegA.rows[0]!.detail.installments[0]).toMatchObject({
          received_amount_cents: 0,
          remaining_amount_cents: 0,
          status: 'received',
          is_overdue: false,
        })
        expect(detLegA.rows[0]!.detail.receipts[0]!.installment_id).toBeNull()

        // Detalhe Legada B: P1 efetivamente coberta (0, não vencida) e P2 limitada ao saldo real da venda (500, não 600!)
        const detLegB = await upgradeConn.query<{
          detail: {
            sale: { receivable_remaining_cents: number; overdue_installment_count: number }
            installments: { id: string; remaining_amount_cents: number; status: string; is_overdue: boolean }[]
          }
        }>(`select public.get_sale_detail($1::uuid, $2::uuid) as detail`, [companyId, legSaleBId])
        expect(detLegB.rows[0]!.detail.sale).toMatchObject({
          receivable_remaining_cents: 50000,
          overdue_installment_count: 0,
        })
        expect(detLegB.rows[0]!.detail.installments[0]).toMatchObject({
          remaining_amount_cents: 0,
          status: 'received',
          is_overdue: false,
        })
        expect(detLegB.rows[0]!.detail.installments[1]).toMatchObject({
          remaining_amount_cents: 50000,
          status: 'partially_received',
          is_overdue: false,
        })

        // Em Legada B, novo recebimento sem vínculo é bloqueado e recebimento vinculado à P2 (R$ 500) quita 100%
        await expect(
          upgradeConn.query(
            `select * from public.record_sale_receipt($1::uuid, 'upg-neg02-leg-b-unlinked'::text, $2::uuid, 1, 10000::bigint, $3::date, 0::bigint, 0::bigint, 'pix'::text, null::uuid, null::text)`,
            [companyId, legSaleBId, today],
          ),
        ).rejects.toThrow(/unlinked_receipt_exceeds_unscheduled_balance/i)

        const legBInst2Id = detLegB.rows[0]!.detail.installments[1]!.id
        await upgradeConn.query(
          `select * from public.record_sale_receipt($1::uuid, 'upg-neg02-leg-b-settle'::text, $2::uuid, 1, 50000::bigint, $3::date, 0::bigint, 0::bigint, 'pix'::text, $4::uuid, null::text)`,
          [companyId, legSaleBId, today, legBInst2Id],
        )
        const detLegBAfter = await upgradeConn.query<{
          detail: { sale: { receivable_status: string; receivable_remaining_cents: number } }
        }>(`select public.get_sale_detail($1::uuid, $2::uuid) as detail`, [companyId, legSaleBId])
        expect(detLegBAfter.rows[0]!.detail.sale).toMatchObject({
          receivable_status: 'received',
          receivable_remaining_cents: 0,
        })
      } finally {
        await upgradeConn.end()
      }
    } finally {
      await adminConn.query(
        `
          select pg_terminate_backend(pid)
          from pg_stat_activity
          where datname = $1 and pid <> pg_backend_pid()
        `,
        [tempDbName],
      )
      await adminConn.query(`drop database if exists ${tempDbName}`)
      await adminConn.end()
    }
  }, 60_000)
})
