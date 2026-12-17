import { expect, it } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import type { Bi03AcquisitionRecord, Bi03Dataset, Bi03ItemRecord, Bi03ObligationRecord } from './bi03Types'
import type { OperationalCashEntryRecord, OperationalSaleUnitRecord } from './types'
import { classifyBi03CashEntries } from './bi03Domain'
import { buildLotProfit } from './lotProfit'

const ACQUISITION_DATE = '2026-01-05'
const c = (v: number) => parseMoneyCents(v)
const signed = (v: number) => parseMoneyCents(v, { allowNegative: true })

function acquisition(id: string, over: Partial<Bi03AcquisitionRecord> = {}): Bi03AcquisitionRecord {
  return {
    acquisitionId: id,
    title: `Lote ${id}`,
    acquisitionType: 'lot',
    competenceDate: ACQUISITION_DATE,
    contractedAmountCents: c(100_000),
    ...over,
  }
}

function item(id: string, acquisitionId: string, over: Partial<Bi03ItemRecord> = {}): Bi03ItemRecord {
  return {
    itemId: id,
    title: `Peça ${id}`,
    originAcquisitionId: acquisitionId,
    originExchangeId: null,
    operationalStatus: 'sold',
    costBasis: 'known_positive',
    carriedCostCents: c(100_000),
    exitDate: '2026-02-10',
    estimatedExitValueCents: null,
    estimateBasis: null,
    ...over,
  }
}

interface UnitOptions {
  readonly line: string
  readonly item: string
  readonly sale: string
  readonly acquisition: string
  readonly date: string
  readonly revenue: number
  /** `null` = custo pendente; `0` = custo zero confirmado. */
  readonly cost: number | null
  readonly exchange?: string | null
}

function unit(o: UnitOptions): OperationalSaleUnitRecord {
  const known = o.cost !== null
  return {
    saleId: o.sale,
    saleLineId: o.line,
    itemId: o.item,
    sku: `SKU-${o.item}`,
    title: `Peça ${o.item}`,
    category: 'GPU',
    condition: 'used',
    itemCycleNumber: 1,
    deliveryDate: o.date,
    competenceYear: Number(o.date.slice(0, 4)),
    competenceMonth: Number(o.date.slice(5, 7)),
    salesChannel: 'direct_local',
    originAcquisitionId: o.acquisition,
    originAcquisitionTitle: `Lote ${o.acquisition}`,
    originAcquisitionCompetenceDate: ACQUISITION_DATE,
    originExchangeId: o.exchange ?? null,
    grossAmountCents: c(o.revenue),
    discountAmountCents: c(0),
    chargedAmountCents: c(o.revenue),
    feeAmountCents: c(0),
    sellerFreightAmountCents: c(0),
    netRevenueAmountCents: signed(o.revenue),
    costState: known ? 'known' : 'unknown',
    costOrigin: known ? (o.exchange ? 'exchange_carried_cost' : 'acquisition_allocation') : 'unknown',
    allocatedCostCents: o.cost === null ? null : c(o.cost),
    directCostCents: c(0),
    totalCostCents: o.cost === null ? null : c(o.cost),
    profitCents: o.cost === null ? null : signed(o.revenue - o.cost),
  }
}


const sale = (id = 'a') => unit({ line: id, item: id, sale: 's', acquisition: id, date: ACQUISITION_DATE, revenue: 5000, cost: 1000 })
const cash = (amount: number, month = 1, origin: OperationalCashEntryRecord['origin'] = 'sale_receipt'): OperationalCashEntryRecord => ({
  cashEntryId: origin + month, effectiveDate: `2026-0${month}-12`, origin, amountCents: c(amount),
  direction: ['sale_receipt', 'reservation_receipt', 'exchange_boot_receipt'].includes(origin) ? 'inflow' : 'outflow',
  originSaleId: 's', originReservationId: 'r', originItemId: 'a', originExchangeId: 'x',
})
const base = {
  companyId: 'test', businessDate: '2026-02-28', timezone: 'America/Sao_Paulo',
}
function data(cashEntries: OperationalCashEntryRecord[], patch: Partial<Bi03Dataset> = {}, saleUnits = [sale()]): Bi03Dataset {
  return { ...base, readCompleteness: 'complete', obligations: [], acquisitions: [acquisition('a')],
    items: [item('a','a'), item('stock','a',{ operationalStatus: 'available', exitDate: null })],
    operational: { ...base, cashEntries, saleUnits }, ...patch }
}
const calc = (d: Bi03Dataset, date = base.businessDate) => buildLotProfit(d,date)
const values = (d: Bi03Dataset, date?: string) => calc(d,date).months.map(m => m.profitCents)

it('R$ 3.000 pago em três meses e devolvido no quarto', () => {
  const d = data([cash(190000),cash(130000,2),cash(70000,3),cash(100000,4,'sale_refund')], {
    acquisitions: [acquisition('a',{ contractedAmountCents: c(300000) })],
  })
  expect(values(d,'2026-04-30')).toEqual([0n,20000n,70000n,-90000n])
  expect(calc(d,'2026-04-30').entries[0]?.paidSince).toBeNull()
})
it('lote de R$ 970 com uma peça de R$ 340', () => {
  const d = data([cash(34000)], { acquisitions: [acquisition('a',{ contractedAmountCents: c(97000) })] })
  expect(calc(d).entries[0]).toMatchObject({ profitCents: 0n, remainingCents: 63000n, paidSince: null })
  expect(values(d)).toEqual([0n,0n])
})
it('cobre exatamente a meta, ignora futuro e preenche meses vazios', () => {
  const d = data([cash(100000),cash(10,3)])
  expect(calc(d).entries[0]).toMatchObject({ paidSince: '2026-01-12', remainingCents: 0n, profitCents: 0n })
  expect(values(d,'2026-03-31')).toEqual([0n,0n,10n])
})
it('a prazo só conta ao receber', () => {
  expect(values(data([]))).toEqual([])
  expect(values(data([cash(120000,2)]))).toEqual([20000n])
})
it('mantém principal a pagar e soma frete original e compromisso, exceto cancelado', () => {
  const freight: Bi03ObligationRecord = { origin: 'acquisition_freight', obligationId: 'f', originAcquisitionId: 'a',
    originalAmountCents: c(10000), settlements: [], status: 'open', dueDate: null }
  const d = data([], { acquisitions: [acquisition('a',{ contractedAmountCents: c(300000) })],
    obligations: [freight,{ ...freight, obligationId: 'c', status: 'cancelled' },{ ...freight, obligationId: 'p', origin: 'acquisition_supplier' }] })
  expect(calc(d).entries[0]?.goalCents).toBe(310000n)
  expect(calc({ ...d, commitments: [{ kind: 'freight_payment_unproven', commitmentId: 'x', amountCents: c(50), acquisitionId: 'a', saleId: null }] }).entries[0]?.goalCents).toBe(310050n)
})
it('atribui volta e revenda, desconta taxa, frete e reparo', () => {
  const d = data([cash(100000),cash(500,1,'exchange_boot_receipt'),cash(20,1,'sale_fee_settlement'),
    cash(30,1,'sale_freight_settlement'),cash(50,1,'direct_item_cost')], {
    exchanges: [{ exchangeId: 'x', exchangeDate: ACQUISITION_DATE, originAcquisitionId: 'a', deliveredItemIds: ['old'], receivedItemIds: ['a'] }],
  }, [{ ...sale(), originExchangeId: 'x' }])
  expect(values(d)).toEqual([400n,0n])
})
const mixed = data([cash(10001)], { acquisitions: [acquisition('a'),acquisition('b')], items: [item('a','a'),item('b','b')] }, [sale(),sale('b')])
it('divide centavos por linha sem alterar o BI-03 e independe da ordem', () => {
  expect(classifyBi03CashEntries(mixed,base.businessDate).entries[0]?.status).toBe('unattributed')
  expect(calc(mixed).entries.map(e => e.recoveredCents)).toEqual([5001n,5000n])
  expect(calc({ ...mixed, acquisitions: [...mixed.acquisitions].reverse(), operational: { ...mixed.operational, saleUnits: [sale('b'),sale()] } })).toEqual(calc(mixed))
})
it('tira a devolução da peça certa', () => {
  const d: Bi03Dataset = { ...mixed, operational: { ...mixed.operational, cashEntries: [cash(10001),cash(800,2,'sale_refund')],
    adjustments: [{ adjustmentId: 'adj', saleId: 's', adjustmentKind: 'post_sale_discount', effectiveDate: '2026-02-12', competenceYear: 2026,
      competenceMonth: 2, revenueAdjustmentCents: c(800), cancelledReceivableCents: c(0), costCompleteness: 'not_applicable',
      reintegratedCostCents: null, profitImpactCents: signed(-800), reason: 'teste',
      lines: [{ saleLineId: 'b', itemId: 'b', revenueAdjustmentCents: c(800), physicalReturn: false, reintegratedCostCents: null, profitImpactCents: signed(-800) }] }] } }
  expect(calc(d).entries.map(e => e.recoveredCents)).toEqual([5001n,4200n])
})
it('sinal misto só entra na liberação confirmada e exige todas as peças', () => {
  const d = { ...mixed, operational: { ...mixed.operational, cashEntries: [cash(101,1,'reservation_receipt')] } }
  const r = { reservationId: 'r', itemIds: ['a','b'], status: 'converted' as const, releaseDate: '2026-02-01' }
  expect(values({ ...d, reservations: [{ ...r, status: 'open' }] },'2026-01-31')).toEqual([])
  const result = calc({ ...d, reservations: [r] })
  expect(result.months[0]?.competenceKey).toBe('2026-02')
  expect(result.entries.map(e => e.recoveredCents)).toEqual([51n,50n])
  expect(calc({ ...d, reservations: [r], operational: { ...d.operational, saleUnits: [sale()] } }).entries[1]?.gaps).toContain('cash_attribution_incomplete')
})
it('abertura usa custo alocado e debita reparo uma vez, exclui custo desconhecido ou troca', () => {
  const u = { ...sale(), originAcquisitionId: null, directCostCents: c(200), totalCostCents: c(1200) }
  const d = data([cash(1500),cash(200,1,'direct_item_cost')], { acquisitions: [], items: [item('a','a',{ originAcquisitionId: null })] }, [u])
  expect(calc(d).entries[0]).toMatchObject({ goalCents: 1000n, recoveredCents: 1300n, profitCents: 300n })
  for (const patch of [{ allocatedCostCents: null },{ originExchangeId: 'x' }]) {
    expect(calc({ ...d, operational: { ...d.operational, saleUnits: [{ ...u,...patch }] } }).excludedCount).toBe(1)
  }
})
const closed = data([cash(50000),cash(30000,2)], { items: [item('a','a')] })
it('desconta prejuízo no encerramento e desloca para o último recebimento', () => {
  expect(values(closed)).toEqual([0n,-20000n])
  expect(calc(closed).entries[0]).toMatchObject({ closedLossCents: 20000n, closedLossDeducted: true, closedOn: '2026-02-12', profitCents: -20000n })
  expect(values(data([cash(50000),cash(30000,2),cash(5000,3)], { items: closed.items }),'2026-03-31')).toEqual([0n,0n,-15000n])
})
it('recebível ou devolução ao estoque reabre, lacuna só avisa', () => {
  for (const d of [{ ...closed, receivables: [{ receivableId: 'r', saleId: 's', openAmountCents: c(5), dueDate: null }] },
    { ...closed, items: [item('a','a',{ operationalStatus: 'returned_for_inspection', exitDate: null })] }]) {
    expect(calc(d).entries[0]?.closedLossCents).toBeNull()
    expect(values(d)).toEqual([0n,0n])
  }
  const result = calc({ ...closed, readCompleteness: 'partial' })
  expect(result.entries[0]).toMatchObject({ closedLossCents: 20000n, closedLossDeducted: false })
  expect(result.months[1]).toMatchObject({ partial: true, profitCents: 0n })
})
it('descarte da abertura desconta apenas o custo carregado', () => {
  expect(values(data([cash(2000,1,'direct_item_cost')], { acquisitions: [], items: [item('a','a',{
    originAcquisitionId: null, operationalStatus: 'discarded', carriedCostCents: c(10000) })] }, []))).toEqual([-10000n])
})
it('exclui contratado ausente e sinaliza parcial', () => {
  const r = calc({ ...closed, acquisitions: [acquisition('a',{ contractedAmountCents: null })] })
  expect(r.excludedCount).toBe(1)
  expect(r.months[0]).toMatchObject({ partial: true, profitCents: 0n })
})

const charges: Bi03Dataset['commitments'] = [{
  kind: 'sale_charge_open', commitmentId: 'charge', acquisitionId: null, saleId: 's', amountCents: c(50),
}]

it('taxa em aberto deixa o lucro parcial, sem descontar a despesa antes do pagamento', () => {
  const result = calc(data([cash(110000)], { commitments: charges }))
  expect(result.entries[0]).toMatchObject({ profitCents: 10000n, gaps: ['expense_payment_unproven'] })
  expect(result.months[0]).toMatchObject({ profitCents: 10000n, partial: true })
})

it('encargo em venda mista impede descontar prejuízo dos dois lotes e não afeta outro lote', () => {
  const result = calc({ ...mixed, commitments: charges, acquisitions: [...mixed.acquisitions, acquisition('c')] })
  expect(result.entries.slice(0, 2)).toEqual([5001n, 5000n].map(recoveredCents => expect.objectContaining({
    recoveredCents, profitCents: 0n, closedLossCents: 100000n - recoveredCents, closedLossDeducted: false,
    gaps: ['expense_payment_unproven'],
  })))
  expect(result.entries[2]?.gaps).toEqual([])
  expect(result.months[1]).toMatchObject({ profitCents: 0n, partial: true })
})

it('frete de venda em aberto da peça de abertura também impede confirmar o prejuízo', () => {
  const result = calc(data([cash(900)], {
    acquisitions: [], items: [item('a','a',{ originAcquisitionId: null })], commitments: charges,
  }, [{ ...sale(), originAcquisitionId: null }]))
  expect(result.entries[0]).toMatchObject({ kind: 'opening_item', closedLossCents: 100n,
    closedLossDeducted: false, gaps: ['expense_payment_unproven'] })
  expect(result.months[1]).toMatchObject({ profitCents: 0n, partial: true })
})
