import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import {
  buildAccountantFinanceCsv,
  buildFinanceCsv,
  CASH_CSV_HEADERS,
  OBLIGATIONS_CSV_HEADERS,
} from './financeCsv'
import type { CashExportRow, FinanceExport, ObligationExportRow } from './types'

function cashRow(overrides: Partial<CashExportRow> = {}): CashExportRow {
  return {
    id: 'cash-1',
    effectiveDate: '2026-12-10',
    entryDirection: 'outflow',
    entryOrigin: 'general_expense',
    amountCents: parseMoneyCents(123456),
    description: 'Aluguel da loja',
    paymentMethod: 'pix',
    ...overrides,
  }
}

function obRow(overrides: Partial<ObligationExportRow> = {}): ObligationExportRow {
  return {
    id: 'ob-1',
    obligationOrigin: 'acquisition_supplier',
    status: 'partially_paid',
    isOverdue: true,
    description: 'Compra lote A',
    originalAmountCents: parseMoneyCents(100000),
    remainingAmountCents: parseMoneyCents(60000),
    dueDate: '2026-12-05',
    counterpartyName: 'Fornecedor Sintético',
    ...overrides,
  }
}

function cashExport(items: readonly CashExportRow[], overrides: Partial<{ status: 'ok' | 'too_large'; total: number; businessDate: string }> = {}): FinanceExport {
  return {
    kind: 'cash',
    status: 'ok',
    companyId: 'c1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    total: items.length,
    maxRows: 5000,
    items,
    ...overrides,
  }
}

function obExport(items: readonly ObligationExportRow[], overrides: Partial<{ status: 'ok' | 'too_large'; total: number }> = {}): FinanceExport {
  return {
    kind: 'obligations',
    status: 'ok',
    companyId: 'c1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    total: items.length,
    maxRows: 5000,
    items,
    ...overrides,
  }
}

function buildCash(items: readonly CashExportRow[]) {
  const r = buildFinanceCsv(cashExport(items), 'cash')
  if (!r.ok) throw new Error('esperava sucesso')
  return { file: r.file, lines: r.file.content.slice(1).split('\r\n') }
}

function buildOb(items: readonly ObligationExportRow[]) {
  const r = buildFinanceCsv(obExport(items), 'obligations')
  if (!r.ok) throw new Error('esperava sucesso')
  return { file: r.file, lines: r.file.content.slice(1).split('\r\n') }
}

describe('buildFinanceCsv · caixa efetivo', () => {
  it('gera BOM, CRLF, cabeçalhos da tela, ; e nome com a business_date', () => {
    const { file, lines } = buildCash([cashRow()])
    expect(file.content.charCodeAt(0)).toBe(0xfeff)
    expect(file.filename).toBe('caixa-efetivo-2026-12-12.csv')
    expect(file.mimeType).toBe('text/csv;charset=utf-8')
    expect(file.kind).toBe('cash')
    expect(lines[0]).toBe('Data efetiva;Direção;Origem;Meio de pagamento;Valor (R$);Descrição;Categoria')
    expect(lines[0]).toBe(CASH_CSV_HEADERS.join(';'))
    expect(lines[1]).toBe('2026-12-10;Saída;Despesa geral da empresa;Pix;1234,56;Aluguel da loja;Sem categoria')
    expect(file.content).not.toContain('cash-1')
    expect(file.rowCount).toBe(1)
  })

  it.each([
    [0, '0,00'],
    [1, '0,01'],
    [99, '0,99'],
    [100, '1,00'],
    [123456, '1234,56'],
    [9007199254740991, '90071992547409,91'],
  ])('centavos %s viram %s, sem sinal (a direção diz entrada ou saída)', (cents, expected) => {
    const { lines } = buildCash([
      cashRow({ amountCents: parseMoneyCents(cents), entryDirection: 'inflow', entryOrigin: 'sale_receipt' }),
    ])
    const cells = lines[1]!.split(';')
    expect(cells[1]).toBe('Entrada')
    expect(cells[4]).toBe(expected)
  })

  it('meio de pagamento ausente vira célula vazia e zero continua 0,00', () => {
    const { lines } = buildCash([cashRow({ paymentMethod: null, amountCents: parseMoneyCents(0) })])
    const cells = lines[1]!.split(';')
    expect(cells[3]).toBe('')
    expect(cells[4]).toBe('0,00')
  })

  it('identifica movimentos do titular e a direção de cada estorno', () => {
    const { lines } = buildCash([
      cashRow({ entryOrigin: 'owner_withdrawal' }),
      cashRow({ entryOrigin: 'owner_contribution', entryDirection: 'inflow' }),
      cashRow({ entryOrigin: 'owner_withdrawal_reversal', entryDirection: 'inflow' }),
      cashRow({ entryOrigin: 'owner_contribution_reversal' }),
    ])
    expect(lines[1]).toContain(';Saída;Retirada do titular;')
    expect(lines[2]).toContain(';Entrada;Aporte do titular;')
    expect(lines[3]).toContain(';Entrada;Estorno de retirada;')
    expect(lines[4]).toContain(';Saída;Estorno de aporte;')
  })

  it('FIN-05 · exporta estorno de despesa geral como Entrada com categoria da despesa', () => {
    const { lines } = buildCash([
      cashRow({
        entryOrigin: 'general_expense',
        entryDirection: 'outflow',
        expenseCategory: 'das_mei',
        description: 'DAS MEI',
      }),
      cashRow({
        entryOrigin: 'general_expense_reversal',
        entryDirection: 'inflow',
        expenseCategory: 'das_mei',
        description: 'Estorno · DAS MEI',
      }),
    ])
    expect(lines[1]).toContain(';Saída;Despesa geral da empresa;')
    expect(lines[1]).toMatch(/;Imposto \(DAS do MEI\)$/)
    expect(lines[2]).toContain(';Entrada;Estorno de despesa geral;')
    expect(lines[2]).toMatch(/;Imposto \(DAS do MEI\)$/)
  })

  it('distingue baixas e estornos da abertura e preserva vencimentos imprecisos', () => {
    const { lines } = buildCash([
      cashRow({ entryOrigin: 'opening_receipt', entryDirection: 'inflow' }),
      cashRow({ entryOrigin: 'opening_payment' }),
      cashRow({ entryOrigin: 'opening_receipt_reversal' }),
      cashRow({ entryOrigin: 'opening_payment_reversal', entryDirection: 'inflow' }),
    ])
    expect(lines[1]).toContain(';Entrada;Recebimento de saldo de abertura;')
    expect(lines[2]).toContain(';Saída;Pagamento de saldo de abertura;')
    expect(lines[3]).toContain(';Saída;Estorno de recebimento de abertura;')
    expect(lines[4]).toContain(';Entrada;Estorno de pagamento de abertura;')
    const accounts = buildOb([null, '2026-12'].map(dueDate =>
      obRow({ obligationOrigin: 'opening_payable', isOverdue: null, dueDate })))
    expect(accounts.lines[1]).toContain('Saldo de abertura a pagar;Parcialmente paga;;')
    expect(accounts.lines[1]!.split(';')[6]).toBe('')
    expect(accounts.lines[2]!.split(';')[6]).toBe('2026-12')
  })

  it('identifica perdão e estorno na conta de abertura sem alterar o valor original', () => {
    const { lines } = buildOb([obRow({ obligationOrigin: 'opening_payable', forgiveness: [
      { date: '2026-12-04', amount: parseMoneyCents(312), reason: 'Acordo', reversed: false },
      { date: '2026-12-04', amount: parseMoneyCents(312), reason: 'Correção', reversed: true },
    ] })])
    expect(lines[1]).toContain('Ganho por perdão de dívida em 2026-12-04 · R$ 3,12 · Acordo')
    expect(lines[1]).toContain('Estorno de perdão em 2026-12-04 · R$ 3,12 · Correção')
  })

  it('usa os rótulos de origem e de meio da tela', () => {
    const { lines } = buildCash([
      cashRow({ entryOrigin: 'sale_refund', paymentMethod: 'bank_transfer' }),
      cashRow({ entryOrigin: 'exchange_boot_receipt', entryDirection: 'inflow', paymentMethod: 'credit_card' }),
    ])
    expect(lines[1]).toContain(';Saída;')
    expect(lines[1]).toContain(';Transferência bancária;')
    expect(lines[2]).toContain(';Entrada;')
    expect(lines[2]).toContain(';Cartão de crédito;')
  })

  it('escapa ;, aspas, quebras de linha e espaços nas bordas da descrição', () => {
    const a = buildCash([cashRow({ description: 'A;B' })]).file.content
    const b = buildCash([cashRow({ description: 'Diz "oi"' })]).file.content
    const c = buildCash([cashRow({ description: ' borda ' })]).file.content
    const d = buildCash([cashRow({ description: 'l1\nl2' })]).file.content
    expect(a).toContain('"A;B"')
    expect(b).toContain('"Diz ""oi"""')
    expect(c).toContain('" borda "')
    expect(d).toContain('"l1\nl2"')
  })

  it.each(['=1+1', '+SUM(A1)', '-2+3', '@SUM(1)', '\t=1', '  =1+1'])(
    'neutraliza fórmula na descrição: %j',
    (text) => {
      const { file } = buildCash([cashRow({ description: text })])
      expect(file.content).toMatch(/'[=+\-@\t\s]/)
      expect(file.content.split('\r\n')[1]).not.toMatch(/;[=+\-@][^;]*$/)
    },
  )

  it('prefixa apóstrofo na descrição que começa por fórmula', () => {
    const { lines } = buildCash([cashRow({ description: '=HYPERLINK("x")' })])
    expect(lines[1]!.split(';')[5]).toBe(`"'=HYPERLINK(""x"")"`)
  })
})

describe('buildFinanceCsv · contas a pagar (obrigações)', () => {
  it('gera cabeçalhos da tela, saldo em aberto e rótulos de origem e situação', () => {
    const { file, lines } = buildOb([obRow({ competenceDate: '2026-11-30' })])
    expect(file.filename).toBe('contas-a-pagar-2026-12-12.csv')
    expect(file.kind).toBe('obligations')
    expect(lines[0]).toBe(
      'Origem;Situação;Vencida;Descrição;Valor original (R$);Em aberto (R$);Vencimento;Contraparte;Categoria',
    )
    expect(lines[0]).toBe(OBLIGATIONS_CSV_HEADERS.join(';'))
    expect(lines[1]).toBe(
      'Fornecedor de compra;Parcialmente paga;Sim;Compra lote A;1000,00;600,00;2026-12-05;Fornecedor Sintético;',
    )
    expect(file.content).not.toContain('ob-1')
  })

  it('usa competência no pacote do contador, mesmo sem vencimento', () => {
    const data = obExport([
      obRow({ competenceDate: '2026-11-30' }),
      obRow({ id: 'ob-2', competenceDate: '2026-10-01', dueDate: null }),
    ])
    const result = buildAccountantFinanceCsv(data, 'obligations', { periodLabel: '2026' })
    if (!result.ok) throw new Error('esperava sucesso')
    const [, first, second] = result.file.content.split('\r\n')
    expect(first).toMatch(/^11\/2026;ob-1;/)
    expect(first).toContain(';05/12/2026;')
    expect(second).toMatch(/^10\/2026;ob-2;/)
  })

  it('zero contra ausente: quitada tem em aberto 0,00; sem vencimento e sem contraparte ficam vazios', () => {
    const { lines } = buildOb([
      obRow({ status: 'paid', isOverdue: false, remainingAmountCents: parseMoneyCents(0) }),
      obRow({ dueDate: null, counterpartyName: null, status: 'open', isOverdue: false }),
    ])
    const paid = lines[1]!.split(';')
    expect(paid[1]).toBe('Quitada')
    expect(paid[2]).toBe('Não')
    expect(paid[5]).toBe('0,00')
    const open = lines[2]!.split(';')
    expect(open[1]).toBe('Em aberto')
    expect(open[6]).toBe('')
    expect(open[7]).toBe('')
  })

  it.each([
    [0, '0,00'],
    [1, '0,01'],
    [99, '0,99'],
    [100, '1,00'],
    [123456, '1234,56'],
    [9007199254740991, '90071992547409,91'],
  ])('centavos %s viram %s em valor original e em aberto', (cents, expected) => {
    const { lines } = buildOb([
      obRow({ originalAmountCents: parseMoneyCents(cents), remainingAmountCents: parseMoneyCents(cents) }),
    ])
    const cells = lines[1]!.split(';')
    expect(cells[4]).toBe(expected)
    expect(cells[5]).toBe(expected)
  })

  it('neutraliza fórmula na contraparte e na descrição', () => {
    const { lines } = buildOb([obRow({ description: '=1+1', counterpartyName: '@cmd' })])
    const cells = lines[1]!.split(';')
    expect(cells[3]).toBe("'=1+1")
    expect(cells[7]).toBe("'@cmd")
  })
})

describe('buildFinanceCsv · contas a receber', () => {
  const data: FinanceExport = {
    ...cashExport([]),
    kind: 'receivables',
    total: 1,
    items: [{
      deliveryDate: '2026-12-10', customerName: null, description: '@Peça',
      chargedAmountCents: parseMoneyCents(99), receivedCents: parseMoneyCents(0),
      remainingCents: parseMoneyCents(99), dueDate: '2027-01-05', status: 'open',
    }],
  }

  it('separa a base de vendas e distingue zero de ausência', () => {
    const result = buildFinanceCsv(data, 'receivables')
    if (!result.ok) throw new Error(result.reason)
    expect(result.file.filename).toBe('contas-a-receber-2026-12-12.csv')
    expect(result.file.content.split('\r\n')[1]).toBe("2026-12-10;;'@Peça;0,99;0,00;0,99;2027-01-05;A receber")
    expect(buildFinanceCsv(data, 'cash').ok).toBe(false)
    expect(buildFinanceCsv(obExport([]), 'receivables').ok).toBe(false)
  })

  it('recusa resposta parcial, acima do teto ou com teto alterado', () => {
    expect(buildFinanceCsv({ ...data, total: 2 }, 'receivables').ok).toBe(false)
    expect(buildFinanceCsv({ ...data, maxRows: 5001 }, 'receivables').ok).toBe(false)
    expect(buildFinanceCsv({ ...data, status: 'too_large', total: 5001, items: [] }, 'receivables'))
      .toMatchObject({ ok: false, reason: 'too_large' })
  })
})

describe('buildFinanceCsv · recusas e separação das bases', () => {
  it('recusa too_large, status inválido, contagem divergente e data inválida', () => {
    expect(buildFinanceCsv(cashExport([], { status: 'too_large', total: 5001 }), 'cash')).toMatchObject({
      ok: false,
      reason: 'too_large',
      total: 5001,
      maxRows: 5000,
    })
    expect(buildFinanceCsv(obExport([], { status: 'too_large', total: 5001 }), 'obligations')).toMatchObject({
      ok: false,
      reason: 'too_large',
    })
    expect(buildFinanceCsv(cashExport([cashRow()], { total: 2 }), 'cash')).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildFinanceCsv(obExport([obRow()], { total: 0 }), 'obligations')).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildFinanceCsv(cashExport([cashRow()], { status: 'bogus' as never }), 'cash')).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildFinanceCsv(cashExport([cashRow()], { businessDate: '12/12/2026' }), 'cash')).toMatchObject({ ok: false, reason: 'incomplete' })
  })

  it('um arquivo nunca recebe linhas da outra base', () => {
    expect(buildFinanceCsv(obExport([obRow()]), 'cash')).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildFinanceCsv(cashExport([cashRow()]), 'obligations')).toMatchObject({ ok: false, reason: 'incomplete' })
    const cash = buildCash([cashRow({ description: 'Somente caixa' })])
    const ob = buildOb([obRow({ description: 'Somente obrigação' })])
    expect(cash.file.content).not.toContain('Somente obrigação')
    expect(cash.file.content).not.toContain('Em aberto (R$)')
    expect(ob.file.content).not.toContain('Somente caixa')
    expect(ob.file.content).not.toContain('Data efetiva')
  })

  it('exporta recorte vazio com só o cabeçalho', () => {
    expect(buildCash([]).lines).toEqual([CASH_CSV_HEADERS.join(';')])
    expect(buildOb([]).lines).toEqual([OBLIGATIONS_CSV_HEADERS.join(';')])
  })
})
