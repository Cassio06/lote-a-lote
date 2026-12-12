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

describe('MIG-02 · Upgrade aditivo desde NEG-03 preservando dados operacionais intactos', () => {
  const databaseUrl = requireEnv('DATABASE_URL')

  it('aplica 000100..001600, popula aquisição/venda/caixa pré-MIG-02, aplica 001700 e confirma histórico legado sem alterar dados operacionais', async () => {
    const tempDbName = `mig02_upgrade_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    const migrationsDir = resolve(process.cwd(), 'supabase', 'migrations')

    const preMig02Files = [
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
    ]

    const preSqls = await Promise.all(
      preMig02Files.map((file) => readFile(resolve(migrationsDir, file), 'utf8')),
    )
    const mig02Sql = await readFile(
      resolve(migrationsDir, '20261211001700_mig02_legacy_history_confirmation.sql'),
      'utf8',
    )
    const mig02P1Sql = await readFile(
      resolve(migrationsDir, '20261211001800_mig02_p1_consistency_hardening.sql'),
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

        const userId = '99999999-9999-4999-8999-999999999999'
        await upgradeConn.query(`insert into auth.users (id) values ($1)`, [userId])
        const compRes = await upgradeConn.query<{ id: string }>(
          `insert into public.companies (name) values ('Empresa Preexistente NEG-03') returning id`,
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

        // 1. Semeia aquisição + venda pré-MIG-02
        const acqRes = await upgradeConn.query<{
          response_payload: { items: { id: string }[] }
        }>(
          `
            select response_payload
            from public.create_acquisition_with_items(
              $1::uuid, 'upg-mig02-acq'::text, 'single_item'::text, 'Compra Pré-MIG-02'::text, ($2::date - 15),
              100000::bigint, 'manual'::text,
              '[{"category":"GPU","title":"GPU Operacional Pré-MIG-02","condition":"used","allocated_cost_cents":100000}]'::jsonb,
              null::text, null::bigint, 'not_declared'::text,
              jsonb_build_object(
                'supplier', jsonb_build_object(
                  'mode', 'paid_now',
                  'amount_cents', 100000,
                  'payment_date', ($2::date - 15),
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

        await upgradeConn.query(
          `
            select * from public.confirm_sale(
              p_company_id => $1::uuid,
              p_idempotency_key => 'upg-mig02-sale'::text,
              p_origin_kind => 'direct'::text,
              p_delivery_date => ($2::date - 5),
              p_items => jsonb_build_array(
                jsonb_build_object('item_id', $3::uuid, 'expected_version', 1, 'gross_amount_cents', 140000)
              ),
              p_initial_receipt => jsonb_build_object('gross_amount_cents', 140000, 'effective_date', ($2::date - 5), 'payment_method', 'pix')
            )
          `,
          [companyId, today, itemId],
        )

        // 2. Aplica migration aditiva 001700 da MIG-02
        await upgradeConn.query(mig02Sql)

        // 3. Executa pré-voo e confirmação de 1 venda legada + 1 despesa legada
        const hash = 'a'.repeat(64)
        const auditFiles = [
          {
            fileName: 'upgrade_marco_2026.xlsx',
            contentSha256: hash,
            sheetName: 'Planilha de Lucro por Venda',
            sheetIndex: 0,
            mappingVersion: 'mig-01.v1',
            preparedAt: '2026-12-11T18:00:00.000Z',
          },
        ]
        const salesRows = [
          {
            rowId: 'upg-sale-1',
            selected: true,
            disposition: 'confirm_legacy_sale',
            provenance: { ...auditFiles[0], rowNumber: 8 },
            original: {
              rawProductName: 'Placa Histórica Upgrade',
              normalizedProductName: 'Placa Histórica Upgrade',
              isNumericProductName: false,
              rawQuantity: '1',
              quantity: 1,
              rawUnitCost: 'R$ 500,00',
              unitCostCents: 50000,
              isExplicitZeroCost: false,
              rawUnitSalePrice: 'R$ 750,00',
              unitSalePriceCents: 75000,
              isExplicitZeroSalePrice: false,
              informedTotalCostCents: 50000,
              informedTotalCostSource: 'formula_cache',
              informedTotalRevenueCents: 75000,
              informedTotalRevenueSource: 'formula_cache',
              suggestedCompetence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 3,
              },
              originalIssues: [],
            },
            revised: {
              productName: 'Placa Histórica Upgrade',
              numericProductNameConfirmed: false,
              quantity: 1,
              unitCostCents: 50000,
              unitSalePriceCents: 75000,
              zeroConfirmations: { unitCostZeroConfirmed: false, unitSalePriceZeroConfirmed: false },
              subtotalDivergenceConfirmed: false,
              competence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 3,
              },
              notes: null,
            },
            conflictResolution: null,
            ongoingAcquisitionRef: null,
          },
        ]
        const expenseRows = [
          {
            rowId: 'upg-exp-1',
            selected: true,
            disposition: 'confirm_legacy_expense',
            provenance: { ...auditFiles[0], rowNumber: 20 },
            original: {
              label: 'Comissão Upgrade',
              sourceRowKind: 'expense_conference',
              percentBasisPoints: null,
              rawPercentText: null,
              baseCents: null,
              calculatedAmountCents: null,
              informedAmountCents: 7500,
              informedAmountSource: 'direct_value',
              divergenceCents: null,
              hasFormula: false,
              originalIssues: [],
            },
            revised: {
              label: 'Comissão Upgrade',
              inputMode: 'fixed_amount',
              percentBasisPoints: null,
              baseKind: null,
              baseCents: null,
              fixedAmountCents: 7500,
              zeroConfirmations: { fixedAmountZeroConfirmed: false, percentZeroConfirmed: false },
              divergenceConfirmed: false,
              acceptedByUser: true,
              competence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 3,
              },
              scopeRequest: 'legacy_period_history',
              notes: null,
            },
            conflictResolution: null,
          },
        ]

        const revRes = await upgradeConn.query<{ review: { canConfirm: boolean; reviewVersion: string } }>(
          `select public.review_migration_batch($1::uuid, $2::jsonb, $3::jsonb, $4::jsonb, 0) as review`,
          [companyId, JSON.stringify(auditFiles), JSON.stringify(salesRows), JSON.stringify(expenseRows)],
        )
        expect(revRes.rows[0]!.review.canConfirm).toBe(true)

        const confirmRes = await upgradeConn.query<{
          replayed: boolean
          response_payload: { batchId: string }
        }>(
          `select replayed, response_payload from public.confirm_migration_batch($1::uuid, 'upg-mig02-confirm'::text, $2::text, true, $3::jsonb, $4::jsonb, $5::jsonb, 0)`,
          [
            companyId,
            revRes.rows[0]!.review.reviewVersion,
            JSON.stringify(auditFiles),
            JSON.stringify(salesRows),
            JSON.stringify(expenseRows),
          ],
        )
        expect(confirmRes.rows[0]!.replayed).toBe(false)
        expect(confirmRes.rows[0]!.response_payload.batchId).toBeTruthy()

        // 4. Dados operacionais pré-MIG-02 e caixa (2 lançamentos: -1000 compra, +1400 venda -> +400) intactos!
        const finRes = await upgradeConn.query<{
          overview: {
            cash_company: {
              entry_count: number
              total_inflows_cents: string
              total_outflows_cents: string
              net_registered_movements_cents: string
            }
          }
        }>(`select public.query_company_financial_overview($1::uuid) as overview`, [companyId])

        expect(Number(finRes.rows[0]!.overview.cash_company.entry_count)).toBe(2)
        expect(finRes.rows[0]!.overview.cash_company.total_inflows_cents).toBe('140000')
        expect(finRes.rows[0]!.overview.cash_company.total_outflows_cents).toBe('100000')
        expect(finRes.rows[0]!.overview.cash_company.net_registered_movements_cents).toBe('40000')

        // Reconciliação de comando pré-existente (confirm_sale) continua funcionando após 001700!
        const recSale = await upgradeConn.query<{ command_status: string }>(
          `select command_status from public.get_idempotent_command_result($1::uuid, 'confirm_sale', 'upg-mig02-sale')`,
          [companyId],
        )
        expect(recSale.rows[0]!.command_status).toBe('completed')

        // 5. Aplica migration aditiva 001800 sobre base já populada sob 001700 e prova backfill + exclusividade cross-type!
        await upgradeConn.query(mig02P1Sql)

        const originsRes = await upgradeConn.query<{ record_kind: string; row_number: number }>(
          `select record_kind, row_number from public.legacy_confirmed_origins where company_id = $1 order by row_number asc`,
          [companyId],
        )
        expect(originsRes.rows).toEqual([
          { record_kind: 'legacy_sale', row_number: 8 },
          { record_kind: 'legacy_expense', row_number: 20 },
        ])

        // Tentar reimportar a linha 8 (venda pré-001800) como despesa após 001800 -> detecta origem cruzada sem segunda gravação
        const crossExpRow = {
          ...expenseRows[0]!,
          rowId: 'upg-cross-exp',
          provenance: { ...auditFiles[0], rowNumber: 8 },
        }
        const crossExpRev = await upgradeConn.query<{
          review: {
            canConfirm: boolean
            expenseRows: { reviewState: string; conflict: { kind: string; existingRecord: { recordKind: string } } }[]
          }
        }>(
          `select public.review_migration_batch($1::uuid, $2::jsonb, '[]'::jsonb, $3::jsonb, 0) as review`,
          [companyId, JSON.stringify(auditFiles), JSON.stringify([crossExpRow])],
        )
        expect(crossExpRev.rows[0]!.review.canConfirm).toBe(false)
        expect(crossExpRev.rows[0]!.review.expenseRows[0]!.reviewState).toBe('pending_decision_blocked')
        expect(crossExpRev.rows[0]!.review.expenseRows[0]!.conflict.kind).toBe('exact_origin_already_confirmed')
        expect(crossExpRev.rows[0]!.review.expenseRows[0]!.conflict.existingRecord.recordKind).toBe('legacy_sale')

        // Tentar reimportar a linha 20 (despesa pré-001800) como venda após 001800 -> detecta origem cruzada sem segunda gravação
        const crossSaleRow = {
          ...salesRows[0]!,
          rowId: 'upg-cross-sale',
          provenance: { ...auditFiles[0], rowNumber: 20 },
        }
        const crossSaleRev = await upgradeConn.query<{
          review: {
            canConfirm: boolean
            salesRows: { reviewState: string; conflict: { kind: string; existingRecord: { recordKind: string } } }[]
          }
        }>(
          `select public.review_migration_batch($1::uuid, $2::jsonb, $3::jsonb, '[]'::jsonb, 0) as review`,
          [companyId, JSON.stringify(auditFiles), JSON.stringify([crossSaleRow])],
        )
        expect(crossSaleRev.rows[0]!.review.canConfirm).toBe(false)
        expect(crossSaleRev.rows[0]!.review.salesRows[0]!.reviewState).toBe('pending_decision_blocked')
        expect(crossSaleRev.rows[0]!.review.salesRows[0]!.conflict.kind).toBe('exact_origin_already_confirmed')
        expect(crossSaleRev.rows[0]!.review.salesRows[0]!.conflict.existingRecord.recordKind).toBe('legacy_expense')

        // Dados operacionais continuam 100% intactos após 001800
        const finAfterRes = await upgradeConn.query<{
          overview: { cash_company: { entry_count: number; net_registered_movements_cents: string } }
        }>(`select public.query_company_financial_overview($1::uuid) as overview`, [companyId])
        expect(Number(finAfterRes.rows[0]!.overview.cash_company.entry_count)).toBe(2)
        expect(finAfterRes.rows[0]!.overview.cash_company.net_registered_movements_cents).toBe('40000')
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
