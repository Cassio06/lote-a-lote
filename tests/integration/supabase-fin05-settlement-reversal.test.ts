import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createSupabaseBi03AnalyticsService } from '../../src/analytics/supabaseBi03AnalyticsService'
import { callRpc, cents, confirmFor, createOwner, review, type Scope } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'fin05_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const migration = '20261218110000_fin05_settlement_reversal.sql'

beforeAll(async () => {
  await admin.connect()
  await admin.query('create database ' + database)
  await db.connect()
  await db.query(`create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;`)
  for (const file of (await readdir('supabase/migrations')).sort()) {
    if (!file.endsWith('.sql') || file > migration) continue
    if (file === migration) {
      for (const sig of [
        'public.get_idempotent_command_result(uuid,text,text)',
        'public.abandon_idempotent_command(uuid,text,text)',
        'public.query_company_financial_overview(uuid,date,date,text,text,uuid,integer,integer,integer,integer)',
        'public.get_financial_obligation_detail(uuid,uuid)',
        'public.export_company_financial_entries(uuid,text,date,date,text,text,uuid)',
      ]) {
        const { rows: [row] } = await db.query('select pg_get_functiondef($1::regprocedure) as ddl', [sig])
        await db.query(row.ddl.replace(/\r?\n/g, '\r\n'))
      }
      await db.query('begin')
    }
    await db.query((await readFile('supabase/migrations/' + file, 'utf8')).replaceAll('\r\n', '\n'))
    if (file === migration) await db.query('commit')
  }
}, 60000)

afterAll(async () => {
  await db.end()
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

const key = () => ({ p_idempotency_key: randomUUID() })

const asScope = (scope: Scope) => ({
  rpc: async <T = unknown>(name: string, args = {}, tableResult = false) => {
    const result = await callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args }, tableResult)
    if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
    return result.data!
  },
  raw: <T = unknown>(name: string, args = {}, tableResult = false) =>
    callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args }, tableResult),
})

interface CommandRow<T> {
  replayed: boolean
  execution_id: string
  response_payload: T
}

it('FIN-05 · desfaz baixa de despesa geral, recompõe caixa, obrigação, caixinhas, CSV, conciliação e permite nova baixa', async () => {
  await db.query('begin')
  try {
    const owner = await createOwner(db, 'FIN-05 empresa sintética')
    const outsider = await createOwner(db, 'FIN-05 outra empresa')
    const api = asScope(owner)
    const outsiderApi = asScope(outsider)

    // Abre caixa inicial em 2026-11-18 com R$ 2.000,00 para conferir FIN-04 e BI-04.
    const openingInput = review(owner.company)
    const opening = await confirmFor(
      { client: db, company: () => owner.company, owner: () => owner.user },
      {
        ...openingInput,
        balances: [
          { ...openingInput.balances[0]!, amount: { kind: 'declared', cents: cents(200000) } },
          openingInput.balances[1]!,
          openingInput.balances[2]!,
        ],
      },
    )
    expect(opening.error).toBeNull()

    const initialOverview = await api.rpc<{
      business_date: string
      cash_company: { net_registered_movements_cents: string }
    }>('query_company_financial_overview')
    const today = initialOverview.business_date
    const currentMonth = today.slice(0, 7) + '-01'
    const payDate = '2026-11-25'

    const cashBoxesBefore = await api.rpc<{ balances: { free: string } }>('query_cash_boxes', {
      p_month: currentMonth,
    })
    expect(cashBoxesBefore.balances.free).toBe('200000')

    // 1. Cria uma despesa geral (DAS) com pagamento inicial de R$ 75,00 (7500 centavos).
    const createdRows = await api.rpc<CommandRow<{
      obligation_id: string
      settlement_id: string
      cash_entry_id: string
      status: string
    }>[]>('create_categorized_expense', {
      ...key(),
      p_expense_category: 'das_mei',
      p_obligation_origin: 'general_expense',
      p_description: 'DAS MEI sintético',
      p_competence_date: '2026-11-01',
      p_original_amount_cents: 7500,
      p_due_date: '2026-12-20',
      p_initial_payment_cents: 7500,
      p_initial_payment_date: payDate,
      p_payment_method: 'pix',
    }, true)
    const expense = createdRows[0]!.response_payload
    expect(expense.status).toBe('paid')
    expect(expense.settlement_id).toBeTruthy()

    // Caixa baixou R$ 75,00.
    const afterPayOverview = await api.rpc<{
      cash_company: { net_registered_movements_cents: string }
      obligations_summary: { open_count: number; paid_count: number; total_expected_remaining_cents: string }
    }>('query_company_financial_overview')
    expect(afterPayOverview.cash_company.net_registered_movements_cents).toBe('-7500')
    expect(afterPayOverview.obligations_summary.paid_count).toBe(1)
    expect(afterPayOverview.obligations_summary.open_count).toBe(0)

    const boxesAfterPay = await api.rpc<{ balances: { free: string } }>('query_cash_boxes', {
      p_month: currentMonth,
    })
    expect(boxesAfterPay.balances.free).toBe('192500')

    // 2. Valida recusas antes do estorno.
    // Motivo curto (< 5 caracteres) recusado.
    const shortReason = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: expense.settlement_id,
      p_reason: 'erro',
    }, true)
    expect(shortReason.error?.code).toBe('22023')

    // Data anterior à da baixa recusada.
    const earlierDate = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: expense.settlement_id,
      p_reason: 'Data anterior deve falhar',
      p_reversal_date: '2026-11-24',
    }, true)
    expect(earlierDate.error?.code).toBe('22023')

    // Outra empresa não pode estornar a baixa do dono.
    const otherCompanyWrongScope = await callRpc(
      db,
      outsider.user,
      'reverse_financial_settlement',
      {
        p_company_id: owner.company,
        ...key(),
        p_settlement_id: expense.settlement_id,
        p_reason: 'Tentativa sem vínculo',
      },
      true,
    )
    expect(otherCompanyWrongScope.error?.code).toBe('42501')

    const otherCompanyOwnScope = await outsiderApi.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: expense.settlement_id,
      p_reason: 'Tentativa cruzada entre empresas',
    }, true)
    expect(otherCompanyOwnScope.error?.code).toBe('23503')

    // Versão desatualizada recusada com P0411.
    const staleVersion = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: expense.settlement_id,
      p_reason: 'Versão incorreta',
      p_expected_version: 99,
    }, true)
    expect(staleVersion.error?.code).toBe('P0411')

    // 3. Executa o estorno com idempotência.
    const reverseKey = randomUUID()
    const reverseArgs = {
      p_idempotency_key: reverseKey,
      p_settlement_id: expense.settlement_id,
      p_reason: 'Pago por engano na guia errada',
    }
    const firstReversalRows = await api.rpc<CommandRow<{
      reversal_settlement_id: string
      reversed_settlement_id: string
      cash_entry_id: string
      obligation_id: string
      amount_cents: number
      reversal_date: string
      reason: string
      paid_amount_cents: number
      remaining_amount_cents: number
      status: string
      version: number
    }>[]>('reverse_financial_settlement', reverseArgs, true)
    const first = firstReversalRows[0]!
    expect(first.replayed).toBe(false)
    expect(first.response_payload).toMatchObject({
      reversed_settlement_id: expense.settlement_id,
      obligation_id: expense.obligation_id,
      amount_cents: 7500,
      reversal_date: today,
      reason: 'Pago por engano na guia errada',
      paid_amount_cents: 0,
      remaining_amount_cents: 7500,
      status: 'open',
    })

    // Comando repetido com a mesma chave é idempotente.
    const replayRows = await api.rpc<CommandRow<typeof first.response_payload>[]>(
      'reverse_financial_settlement',
      reverseArgs,
      true,
    )
    expect(replayRows[0]).toEqual({
      ...first,
      replayed: true,
    })

    // Mesma chave com payload diferente gera conflito P0409.
    const conflict = await api.raw('reverse_financial_settlement', {
      ...reverseArgs,
      p_reason: 'Outro motivo diferente',
    }, true)
    expect(conflict.error?.code).toBe('P0409')

    // Conciliação de comandos reconhece reverse_financial_settlement.
    expect(await api.rpc('get_idempotent_command_result', {
      p_command_type: 'reverse_financial_settlement',
      p_idempotency_key: reverseKey,
    }, true)).toMatchObject([{ command_status: 'completed', execution_id: first.execution_id }])
    expect(await api.rpc('abandon_idempotent_command', {
      p_command_type: 'reverse_financial_settlement',
      p_idempotency_key: reverseKey,
    }, true)).toMatchObject([{ outcome: 'completed', execution_id: first.execution_id }])

    // 4. Duplo estorno (nova chave) e estorno de um estorno são recusados.
    const doubleReversal = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: expense.settlement_id,
      p_reason: 'Tentativa de duplo estorno',
    }, true)
    expect(doubleReversal.error?.code).toBe('22023')
    expect(doubleReversal.error?.message).toMatch(/já foi desfeito/i)

    const reverseAReversal = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: first.response_payload.reversal_settlement_id,
      p_reason: 'Tentativa de estornar estorno',
    }, true)
    expect(reverseAReversal.error?.code).toBe('22023')
    expect(reverseAReversal.error?.message).toMatch(/já é um estorno/i)

    // 5. Caixa volta ao valor anterior em todos os leitores e obrigação volta a "a pagar".
    const afterReverseOverview = await api.rpc<{
      cash_company: {
        entry_count: number
        total_inflows_cents: string
        total_outflows_cents: string
        net_registered_movements_cents: string
      }
      cash_filtered: { by_origin: Record<string, string> }
      obligations_summary: {
        open_count: number
        paid_count: number
        total_expected_remaining_cents: string
      }
      obligations: Array<{ id: string; status: string; paid_amount_cents: number; remaining_amount_cents: number; settlement_count: number }>
    }>('query_company_financial_overview')
    expect(afterReverseOverview.cash_company).toMatchObject({
      entry_count: 2,
      total_inflows_cents: '7500',
      total_outflows_cents: '7500',
      net_registered_movements_cents: '0',
    })
    expect(afterReverseOverview.cash_filtered.by_origin.general_expense).toBe('7500')
    expect(afterReverseOverview.cash_filtered.by_origin.general_expense_reversal).toBe('7500')
    expect(afterReverseOverview.obligations_summary).toMatchObject({
      open_count: 1,
      paid_count: 0,
      total_expected_remaining_cents: '7500',
    })
    expect(afterReverseOverview.obligations[0]).toMatchObject({
      id: expense.obligation_id,
      status: 'open',
      paid_amount_cents: 0,
      remaining_amount_cents: 7500,
      settlement_count: 0,
    })

    // Caixinhas FIN-04 voltam ao caixa livre de R$ 2.000,00.
    const boxesAfterReverse = await api.rpc<{ balances: { free: string } }>('query_cash_boxes', {
      p_month: currentMonth,
    })
    expect(boxesAfterReverse.balances.free).toBe('200000')

    // BI-04 posição patrimonial reflete obrigação aberta e caixa restaurado.
    const bi04 = await api.rpc<{
      cash: { proof: { postCutoffLedger: { netCents: string } } }
      payables: { openCount: number; remainingCents: string }
    }>('query_bi04_position_components', { p_position_date: today })
    expect(bi04.cash.proof.postCutoffLedger.netCents).toBe('0')
    expect(bi04.payables).toMatchObject({ openCount: 1, remainingCents: '7500' })

    // Exportação CSV aceita origem general_expense_reversal e traz categoria e situação atualizada.
    const cashExport = await api.rpc<{
      status: string
      total: number
      items: Array<{ entry_origin: string; entry_direction: string; amount_cents: number; expense_category: string | null }>
    }>('export_company_financial_entries', { p_kind: 'cash', p_origin: 'general_expense_reversal' })
    expect(cashExport.status).toBe('ok')
    expect(cashExport.total).toBe(1)
    expect(cashExport.items[0]).toMatchObject({
      entry_origin: 'general_expense_reversal',
      entry_direction: 'inflow',
      amount_cents: 7500,
      expense_category: 'das_mei',
    })

    const obExport = await api.rpc<{
      status: string
      items: Array<{ id: string; status: string; remaining_amount_cents: number }>
    }>('export_company_financial_entries', { p_kind: 'obligations', p_origin: 'general_expense' })
    expect(obExport.items[0]).toMatchObject({
      id: expense.obligation_id,
      status: 'open',
      remaining_amount_cents: 7500,
    })

    // Detalhe da obrigação expõe histórico completo com reversal_of e reason.
    const detailAfterReverse = await api.rpc<{
      obligation: { status: string; paid_amount_cents: number; remaining_amount_cents: number; settlement_count: number; version: number }
      settlements: Array<{ id: string; reversal_of: string | null; reason: string | null; settlement_date: string; amount_cents: number }>
    }>('get_financial_obligation_detail', { p_obligation_id: expense.obligation_id })
    expect(detailAfterReverse.obligation).toMatchObject({
      status: 'open',
      paid_amount_cents: 0,
      remaining_amount_cents: 7500,
      settlement_count: 0,
    })
    expect(detailAfterReverse.settlements).toHaveLength(2)
    expect(detailAfterReverse.settlements.find(s => s.reversal_of === expense.settlement_id)).toMatchObject({
      reversal_of: expense.settlement_id,
      reason: 'Pago por engano na guia errada',
      settlement_date: today,
      amount_cents: 7500,
    })

    // 6. Baixa pode ser feita de novo depois do estorno!
    const repayRows = await api.rpc<CommandRow<{
      settlement_id: string
      status: string
      paid_amount_cents: number
      remaining_amount_cents: number
    }>[]>('record_financial_settlement', {
      ...key(),
      p_obligation_id: expense.obligation_id,
      p_amount_cents: 7500,
      p_settlement_date: today,
      p_expected_version: detailAfterReverse.obligation.version,
      p_payment_method: 'boleto',
      p_notes: 'Pagamento correto da guia',
    }, true)
    expect(repayRows[0]!.response_payload).toMatchObject({
      status: 'paid',
      paid_amount_cents: 7500,
      remaining_amount_cents: 0,
    })

    const detailAfterRepay = await api.rpc<{
      obligation: { status: string; settlement_count: number }
      settlements: Array<{ id: string; reversal_of: string | null }>
    }>('get_financial_obligation_detail', { p_obligation_id: expense.obligation_id })
    expect(detailAfterRepay.obligation).toMatchObject({ status: 'paid', settlement_count: 1 })
    expect(detailAfterRepay.settlements).toHaveLength(3)

    // 7. Recusa baixa de compra (`acquisition_supplier`) e recebimento de venda (`sale_receipts`).
    const acqRows = await api.rpc<CommandRow<{
      items: Array<{ id: string }>
      obligations: Array<{ obligation_id: string; settlement_id: string }>
    }>[]>('create_acquisition_with_items', {
      ...key(),
      p_acquisition_type: 'single_item',
      p_title: 'Placa sintética',
      p_competence_date: '2026-11-20',
      p_contracted_amount_cents: 40000,
      p_allocation_mode: 'manual',
      p_items: [{ title: 'GPU sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 40000 }],
      p_payment_setup: {
        supplier: {
          mode: 'paid_now',
          paid_amount_cents: 40000,
          payment_date: '2026-11-20',
          payment_method: 'pix',
        },
      },
    }, true)
    const supplierSettlementId = acqRows[0]!.response_payload.obligations[0]!.settlement_id
    const itemId = acqRows[0]!.response_payload.items[0]!.id

    const rejectSupplier = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: supplierSettlementId,
      p_reason: 'Tentativa em pagamento de compra',
    }, true)
    expect(rejectSupplier.error?.code).toBe('22023')
    expect(rejectSupplier.error?.message).toMatch(/despesas gerais/i)

    await api.rpc('record_inventory_item_technical_event', {
      ...key(),
      p_item_id: itemId,
      p_expected_version: 1,
      p_record_kind: 'inspection',
      p_business_date: '2026-11-21',
      p_summary: 'Aprovada',
      p_target_status: 'available',
    }, true)
    const saleRows = await api.rpc<CommandRow<{ sale_id: string }>[]>('confirm_sale', {
      ...key(),
      p_origin_kind: 'direct',
      p_delivery_date: '2026-11-22',
      p_items: [{ item_id: itemId, expected_version: 2, gross_amount_cents: 60000 }],
      p_initial_receipt: { gross_amount_cents: 60000, effective_date: '2026-11-22', payment_method: 'pix' },
    }, true)
    const { rows: [saleReceipt] } = await db.query<{ id: string }>(
      'select id from public.sale_receipts where company_id = $1 and sale_id = $2',
      [owner.company, saleRows[0]!.response_payload.sale_id],
    )

    const rejectSaleReceipt = await api.raw('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: saleReceipt!.id,
      p_reason: 'Tentativa em recebimento de venda',
    }, true)
    expect(rejectSaleReceipt.error?.code).toBe('22023')
    expect(rejectSaleReceipt.error?.message).toMatch(/despesas gerais|recebimentos de venda/i)

    // 8. Guarda de imutabilidade continua bloqueando redução direta de paid_amount_cents.
    await expect(
      db.query('update public.financial_obligations set paid_amount_cents = 0, status = \'open\' where id = $1', [
        expense.obligation_id,
      ]),
    ).rejects.toThrow(/cannot decrease/i)
  } finally {
    await db.query('rollback')
  }
})

it('FIN-05 · suporta baixas parciais, custo de garantia (GAR-02) e mantém BI-01/BI-03 sem lacunas', async () => {
  await db.query('begin')
  try {
    const owner = await createOwner(db, 'FIN-05 parcial e garantia')
    const api = asScope(owner)

    // Despesa geral de R$ 100,00 paga em duas parcelas de R$ 40,00 e R$ 60,00.
    const created = await api.rpc<CommandRow<{ obligation_id: string }>[]>('create_categorized_expense', {
      ...key(),
      p_expense_category: 'software_internet',
      p_obligation_origin: 'general_expense',
      p_description: 'Internet mensal',
      p_competence_date: '2026-11-01',
      p_original_amount_cents: 10000,
      p_due_date: '2026-11-15',
    }, true)
    const obligationId = created[0]!.response_payload.obligation_id

    const pay1 = await api.rpc<CommandRow<{ settlement_id: string }>[]>('record_financial_settlement', {
      ...key(),
      p_obligation_id: obligationId,
      p_amount_cents: 4000,
      p_settlement_date: '2026-11-10',
      p_payment_method: 'pix',
    }, true)
    const pay2 = await api.rpc<CommandRow<{ settlement_id: string }>[]>('record_financial_settlement', {
      ...key(),
      p_obligation_id: obligationId,
      p_amount_cents: 6000,
      p_settlement_date: '2026-11-12',
      p_payment_method: 'pix',
    }, true)

    // Estorna somente a segunda parcela na mesma data da baixa (permitido: nunca anterior).
    const rev2 = await api.rpc<CommandRow<{
      paid_amount_cents: number
      remaining_amount_cents: number
      status: string
    }>[]>('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: pay2[0]!.response_payload.settlement_id,
      p_reason: 'Segunda parcela lançada duplicada',
      p_reversal_date: '2026-11-12',
    }, true)
    expect(rev2[0]!.response_payload).toMatchObject({
      paid_amount_cents: 4000,
      remaining_amount_cents: 6000,
      status: 'partially_paid',
    })

    // Estorna a primeira parcela -> volta a open com saldo integral.
    const rev1 = await api.rpc<CommandRow<{
      paid_amount_cents: number
      remaining_amount_cents: number
      status: string
    }>[]>('reverse_financial_settlement', {
      ...key(),
      p_settlement_id: pay1[0]!.response_payload.settlement_id,
      p_reason: 'Primeira parcela também incorreta',
    }, true)
    expect(rev1[0]!.response_payload).toMatchObject({
      paid_amount_cents: 0,
      remaining_amount_cents: 10000,
      status: 'open',
    })

    // GAR-02: custo de garantia pago agora -> estorno libera cancelamento do custo.
    const acq = await api.rpc<CommandRow<{ items: Array<{ id: string }> }>[]>('create_acquisition_with_items', {
      ...key(),
      p_acquisition_type: 'single_item',
      p_title: 'Lote garantia',
      p_competence_date: '2026-11-01',
      p_contracted_amount_cents: 30000,
      p_allocation_mode: 'manual',
      p_items: [{ title: 'Fonte sintética', category: 'PSU', condition: 'used', allocated_cost_cents: 30000 }],
    }, true)
    const itemId = acq[0]!.response_payload.items[0]!.id
    await api.rpc('record_inventory_item_technical_event', {
      ...key(),
      p_item_id: itemId,
      p_expected_version: 1,
      p_record_kind: 'inspection',
      p_business_date: '2026-11-02',
      p_summary: 'OK',
      p_target_status: 'available',
    }, true)
    const sale = await api.rpc<CommandRow<{ sale_id: string }>[]>('confirm_sale', {
      ...key(),
      p_origin_kind: 'direct',
      p_delivery_date: '2026-11-05',
      p_items: [{ item_id: itemId, expected_version: 2, gross_amount_cents: 50000 }],
      p_initial_receipt: { gross_amount_cents: 50000, effective_date: '2026-11-05', payment_method: 'pix' },
    }, true)
    const saleId = sale[0]!.response_payload.sale_id
    const { rows: [line] } = await db.query<{ id: string }>(
      'select id from public.sale_lines where company_id = $1 and sale_id = $2',
      [owner.company, saleId],
    )
    await api.rpc('record_sale_warranty', {
      ...key(), p_sale_id: saleId, p_sale_version: 1, p_expected_revision: 0,
      p_event: { action: 'set', coverage: 'covered', duration: 30, unit: 'days' },
    }, true)
    const wCase = await api.rpc<CommandRow<{ case_id: string }>[]>('record_sale_warranty', {
      ...key(), p_sale_id: saleId, p_sale_version: 1, p_expected_revision: 1,
      p_event: { action: 'open', date: '2026-11-08', lineId: line!.id, problem: 'Ruído no cooler' },
    }, true)
    const caseId = wCase[0]!.response_payload.case_id

    const wCost = await api.rpc<{ id: string }>('manage_warranty_cost', {
      ...key(),
      p_sale_id: saleId,
      p_case_id: caseId,
      p_event: {
        action: 'add',
        type: 'parts',
        date: '2026-11-09',
        description: 'Cooler substituto',
        amountCents: 2500,
        method: 'pix',
      },
    })
    const wDetail = await api.rpc<{
      obligation: { version: number }
      settlements: Array<{ id: string }>
    }>('get_financial_obligation_detail', { p_obligation_id: wCost.id })
    const wRev = await api.rpc<CommandRow<{ version: number; status: string }>[]>(
      'reverse_financial_settlement',
      {
        ...key(),
        p_settlement_id: wDetail.settlements[0]!.id,
        p_reason: 'Lançado no atendimento errado',
      },
      true,
    )
    expect(wRev[0]!.response_payload.status).toBe('open')

    // Agora o cancelamento do custo de garantia funciona normalmente.
    await api.rpc('manage_warranty_cost', {
      ...key(),
      p_sale_id: saleId,
      p_case_id: caseId,
      p_event: {
        action: 'cancel',
        id: wCost.id,
        version: wRev[0]!.response_payload.version,
        reason: 'Atendimento incorreto',
      },
    })

    // BI-03 classifica general_expense_reversal sem gerar lacunas de integridade.
    const performance = createSupabaseBi03AnalyticsService({
      rpc: (name: string, args: Record<string, unknown>) => callRpc(db, owner.user, name, args),
    } as unknown as SupabaseClient)
    const bi03 = await performance.queryPerformance(owner.company)
    expect(bi03.ok).toBe(true)
    if (!bi03.ok) return
    const reversalCashEntries = bi03.data.cashEntries.filter(e => e.origin === 'general_expense_reversal')
    expect(reversalCashEntries.length).toBeGreaterThanOrEqual(3)
    expect(
      reversalCashEntries.every(e => e.status === 'excluded' && e.reason === 'general_expense_not_attributable'),
    ).toBe(true)
    expect(bi03.data.cashEntries.filter(e => e.reason === 'unexpected_cash_direction')).toHaveLength(0)
  } finally {
    await db.query('rollback')
  }
})
