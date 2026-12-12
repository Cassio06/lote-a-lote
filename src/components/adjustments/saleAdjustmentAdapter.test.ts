import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { computeSaleAdjustmentPreview } from '../../domain/sales'
import type { SaleDetail } from '../../sales/types'
import { cents, carriedPayment, feeCharge, saleDetail, saleLine } from '../sales/saleTestFixtures'
import type { AdjustmentDraftView } from './adjustmentTypes'
import {
  describeSale,
  initialAdjustmentDraft,
  initialChargeRecoveryDraft,
  initialRefundDraft,
  prepareAdjustment,
  prepareChargeRecovery,
  prepareRefund,
  toAdjustmentLines,
  toOriginalSaleView,
  toRecoverableCharges,
  toRefundSources,
} from './saleAdjustmentAdapter'

/**
 * Kit de duas unidades vendido em março: R$ 1.000,01 cobrados (600,01 + 400,00), sinal reaproveitado de
 * R$ 200,00 e recebimento direto de R$ 300,00 com taxa retida de R$ 50,00. Saldo a receber: R$ 500,01.
 */
function kitDetail(patch: Partial<SaleDetail> = {}, salePatch = {}): SaleDetail {
  return saleDetail(
    {
      businessDate: '2026-12-11',
      lines: [
        saleLine({ id: 'line-1', itemId: 'item-1', title: 'GPU Teste', sku: 'GPU-1', chargedAmountCents: cents(60001), totalCostCents: cents(40000), itemVersionAfterSale: 5, remainingAdjustableRevenueCents: cents(60001), adjustedRevenueTotalCents: cents(0) }),
        saleLine({ id: 'line-2', itemId: 'item-2', title: 'Placa-mãe Teste', sku: 'MB-1', chargedAmountCents: cents(40000), totalCostCents: null, allocatedCostCents: null, itemVersionAfterSale: 8, remainingAdjustableRevenueCents: cents(40000), adjustedRevenueTotalCents: cents(0) }),
      ],
      carriedReservationPayments: [carriedPayment({ id: 'car-1', netAppliedCents: cents(20000), originalAmountCents: cents(20000), effectiveDate: '2026-03-02' })],
      receipts: [
        {
          id: 'rec-1',
          saleId: 'sale-1',
          cashEntryId: 'cash-1',
          installmentId: null,
          grossAmountCents: cents(30000),
          withheldFeeCents: cents(5000),
          withheldFeeChargeId: 'charge-fee',
          withheldFreightCents: cents(0),
          withheldFreightChargeId: null,
          netCashInflowCents: cents(25000),
          refundedAmountCents: cents(0),
          refundableRemainingCents: cents(30000),
          effectiveDate: '2026-03-12',
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
          actorUserId: null,
          actorSource: 'user',
          notes: null,
          recordedAt: '2026-03-12T12:00:00Z',
        },
      ],
      charges: [feeCharge({ id: 'charge-fee', withheldAmountCents: cents(5000), settledAmountCents: cents(5000), recoveredAmountCents: cents(0), recoverableRemainingCents: cents(5000) })],
      ...patch,
    },
    {
      deliveryDate: '2026-03-10',
      chargedAmountCents: cents(100001),
      totalReceivableSettledCents: cents(50000),
      receivableRemainingCents: cents(50001),
      cancelledReceivableCents: cents(0),
      adjustedRevenueTotalCents: cents(0),
      refundedAmountTotalCents: cents(0),
      version: 7,
      ...salePatch,
    },
  )
}

const keys = () => {
  let n = 0
  return () => `key-${++n}`
}

function draftFor(detail: SaleDetail, ids: readonly string[], patch: Partial<AdjustmentDraftView> = {}): AdjustmentDraftView {
  return { ...initialAdjustmentDraft(detail, ids), effectiveDate: '2026-04-20', reason: 'Cliente devolveu', ...patch }
}

describe('toOriginalSaleView · venda original preservada', () => {
  it('traduz linhas do kit, custo desconhecido, ciclo e a venda imutável', () => {
    const view = toOriginalSaleView(kitDetail())
    expect(view.isKit).toBe(true)
    expect(view.saleCode).toBe('Venda de 10/03/2026 · Cliente Sintético')
    expect(view.chargedAmountCents).toBe(100001)
    expect(view.version).toBe(7)
    expect(view.lines.map((line) => [line.lineId, line.allocatedPriceCents, line.unitCostCents, line.cycleNumber, line.selectable])).toEqual([
      ['line-1', 60001, 40000, 1, true],
      ['line-2', 40000, null, 1, true],
    ])
  })

  it('marca linhas já devolvidas como não selecionáveis, com motivo e data', () => {
    const detail = kitDetail({
      lines: [
        saleLine({ id: 'line-1', returnedInAdjustmentId: 'adj-1', returnedEffectiveDate: '2026-04-20', itemCycleNumber: 1, openedCycleNumber: 2 }),
        saleLine({ id: 'line-2', itemId: 'item-2' }),
      ],
    })
    const [first, second] = toOriginalSaleView(detail).lines
    expect(first).toMatchObject({ state: 'returned', selectable: false })
    expect(first?.unavailableReason).toBe('Esta unidade já foi devolvida em 20/04/2026.')
    expect(second).toMatchObject({ state: 'sold', selectable: true })
  })

  it('para abatimento sem retorno, linha sem valor ajustável deixa de ser elegível', () => {
    const detail = kitDetail({ lines: [saleLine({ id: 'line-1', remainingAdjustableRevenueCents: cents(0) })] })
    expect(toOriginalSaleView(detail, 'physical_return').lines[0]?.selectable).toBe(true)
    expect(toOriginalSaleView(detail, 'post_sale_discount').lines[0]).toMatchObject({
      selectable: false,
      unavailableReason: 'Esta linha não tem mais valor cobrado para ajustar.',
    })
  })

  it('monta o histórico em ordem de data, com cada fato distinto e as taxas como encargo', () => {
    const detail = kitDetail({
      adjustments: [
        {
          id: 'adj-1', saleId: 'sale-1', adjustmentKind: 'physical_return', effectiveDate: '2026-04-20', competenceYear: 2026, competenceMonth: 4,
          reason: 'Devolução', notes: null, affectedLineCount: 1, returnedItemCount: 1, revenueAdjustmentCents: cents(60001), cancelledReceivableCents: cents(50001),
          costCompleteness: 'complete', reintegratedCostCents: cents(40000), profitImpactCents: parseMoneyCents(-20001, { allowNegative: true }), actorUserId: null, actorSource: 'user', recordedAt: '2026-04-20T12:00:00Z', lines: [],
        },
      ],
      refunds: [
        {
          id: 'ref-1', saleId: 'sale-1', saleAdjustmentId: 'adj-1', sourceKind: 'sale_receipt', saleReceiptId: 'rec-1', carriedReservationPaymentId: null, originReservationPaymentId: null,
          cashEntryId: 'cash-9', amountCents: cents(30000), effectiveDate: '2026-05-02', paymentMethod: 'pix', reconciliationStatus: 'unreconciled', reason: 'Devolução ao cliente', notes: null,
          actorUserId: null, actorSource: 'user', recordedAt: '2026-05-02T12:00:00Z',
        },
      ],
    })
    const history = toOriginalSaleView(detail).history
    expect(history.map((entry) => entry.key)).toEqual(['carried-rpay-1', 'sale-sale-1', 'receipt-rec-1', 'adjustment-adj-1', 'refund-ref-1'])
    expect(history[2]?.note).toContain('Retido na fonte')
    expect(history[3]).toMatchObject({ label: 'Devolução física com ajuste gerencial', amountCents: 60001 })
    expect(history[4]).toMatchObject({ label: 'Reembolso efetivo', amountCents: 30000 })
  })
})

describe('prepareAdjustment · devolução parcial de kit (CA-16)', () => {
  it('devolve uma unidade, preserva os centavos do rateio e deixa a outra intacta', () => {
    const detail = kitDetail()
    const { review, input } = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1']), newKey: keys() })

    expect(review.blockers).toEqual([])
    expect(review.baseVersion).toBe(7)
    const fact = (key: string) => review.facts.find((item) => item.key === key)
    expect(fact('revenue')?.cents).toBe(60001)
    expect(fact('cancelled')?.cents).toBe(50001)
    expect(fact('after')?.cents).toBe(0)
    expect(fact('cost')?.cents).toBe(40000)
    expect(fact('profit')?.cents).toBe(-20001)

    expect(review.effects.map((effect) => [effect.kind, effect.amountCents, effect.cashMovement, effect.competenceMonth])).toEqual([
      ['sale_adjustment', 60001, 'none', '2026-04'],
      ['physical_return', 40000, 'none', '2026-04'],
      ['balance_cancellation', 50001, 'none', null],
    ])
    expect(input).toMatchObject({
      companyId: 'comp-1',
      idempotencyKey: 'key-1',
      saleId: 'sale-1',
      expectedVersion: 7,
      adjustmentKind: 'physical_return',
      effectiveDate: '2026-04-20',
      cancelReceivableCents: null,
    })
    expect(input?.lines).toEqual([{ saleLineId: 'line-1', physicalReturn: true, expectedItemVersion: 5, revenueAdjustmentCents: 60001 }])
  })

  it('concorda com o helper de domínio, sem refazer a conta', () => {
    const detail = kitDetail()
    const preview = computeSaleAdjustmentPreview({
      adjustmentKind: 'physical_return',
      effectiveDate: '2026-04-20',
      saleChargedAmountCents: detail.sale.chargedAmountCents,
      totalReceivableSettledCents: detail.sale.totalReceivableSettledCents,
      priorCancelledReceivableCents: cents(0),
      priorAdjustedRevenueTotalCents: cents(0),
      lines: [
        { saleLineId: 'line-1', itemId: 'item-1', originalChargedAmountCents: cents(60001), alreadyAdjustedRevenueCents: cents(0), alreadyPhysicallyReturned: false, originalTotalCostCents: cents(40000), physicalReturn: true, revenueAdjustmentCents: cents(60001) },
      ],
    })
    const { review } = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1']) })
    expect(review.facts.find((item) => item.key === 'profit')?.cents).toBe(preview.profitImpactCents)
    expect(review.facts.find((item) => item.key === 'excess')?.cents).toBe(preview.refundableExcessDeltaCents)
  })

  it('custo desconhecido deixa o custo reintegrado e o lucro sem valor, com aviso', () => {
    const detail = kitDetail()
    const { review } = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-2'], draft: draftFor(detail, ['line-2']) })
    const fact = (key: string) => review.facts.find((item) => item.key === key)
    expect(fact('cost')?.cents).toBeNull()
    expect(fact('profit')?.cents).toBeNull()
    expect(review.effects.find((effect) => effect.kind === 'physical_return')?.amountCents).toBeNull()
    expect(review.warnings.join(' ')).toContain('impacto no lucro fica indisponível')
  })

  it('devolve o kit inteiro com custo parcial: lucro indisponível e as duas linhas no comando', () => {
    const detail = kitDetail()
    const draft = draftFor(detail, ['line-1', 'line-2'])
    const { review, input } = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-1', 'line-2'], draft, itemVersions: { 'item-2': 9 } })
    expect(review.facts.find((item) => item.key === 'profit')?.cents).toBeNull()
    expect(review.facts.find((item) => item.key === 'cost')?.note).toContain('parcialmente conhecido')
    expect(input?.lines.map((line) => [line.saleLineId, line.expectedItemVersion])).toEqual([['line-1', 5], ['line-2', 9]])
  })

  it('cancelamento de saldo informado vai no comando e a revisão respeita o domínio', () => {
    const detail = kitDetail()
    const { review, input } = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1'], { cancelReceivable: '500,01' }) })
    expect(review.blockers).toEqual([])
    expect(input?.cancelReceivableCents).toBe(50001)
  })

  it.each([
    ['unidade já devolvida', () => kitDetail({ lines: [saleLine({ id: 'line-1', returnedInAdjustmentId: 'adj-1' }), saleLine({ id: 'line-2', itemId: 'item-2' })] }), /já foi devolvida/],
    ['ajuste acima do ajustável', () => kitDetail(), /supera o valor cobrado ainda ajustável/],
  ])('bloqueia %s com a mensagem do domínio e sem comando', (_name, build, message) => {
    const detail = build()
    const draft = draftFor(detail, ['line-1'], { lineRevenue: { 'line-1': '600,02' } })
    const prepared = prepareAdjustment({ companyId: 'comp-1', detail, kind: 'physical_return', lineIds: ['line-1'], draft })
    expect(prepared.input).toBeNull()
    expect(prepared.review.blockers[0]).toMatch(message)
    expect(prepared.review.effects).toEqual([])
  })

  it('bloqueia linha inexistente, valor ilegível e saldo inválido sem chamar o domínio', () => {
    const detail = kitDetail()
    expect(prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['nao-existe'], draft: draftFor(detail, []) }).review.blockers[0]).toMatch(/não existe mais/)
    expect(prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1'], { lineRevenue: { 'line-1': 'xx' } }) }).review.blockers[0]).toMatch(/informe a contra-receita/)
    expect(prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1'], { cancelReceivable: '9x' }) }).review.blockers[0]).toMatch(/Saldo a cancelar/)
  })

  it('abatimento sem retorno exige valor positivo e não manda versão de unidade', () => {
    const detail = kitDetail()
    const zero = prepareAdjustment({ companyId: 'c', detail, kind: 'post_sale_discount', lineIds: ['line-1'], draft: draftFor(detail, ['line-1'], { lineRevenue: { 'line-1': '0,00' } }) })
    expect(zero.review.blockers[0]).toMatch(/exige ajuste de receita maior que zero/)

    const ok = prepareAdjustment({ companyId: 'c', detail, kind: 'post_sale_discount', lineIds: ['line-1'], draft: draftFor(detail, ['line-1'], { lineRevenue: { 'line-1': '50,00' } }) })
    expect(ok.review.blockers).toEqual([])
    expect(ok.review.effects.map((effect) => effect.kind)).toEqual(['sale_adjustment', 'balance_cancellation'])
    expect(ok.input?.lines).toEqual([{ saleLineId: 'line-1', physicalReturn: false, expectedItemVersion: null, revenueAdjustmentCents: 5000 }])
  })

  it('cada revisão gera uma chave nova e não altera a venda lida', () => {
    const detail = kitDetail()
    const snapshot = JSON.stringify(detail)
    const draft = draftFor(detail, ['line-1'])
    const a = prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['line-1'], draft })
    const b = prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['line-1'], draft })
    expect(a.input?.idempotencyKey).toBeTruthy()
    expect(a.input?.idempotencyKey).not.toBe(b.input?.idempotencyKey)
    expect(JSON.stringify(detail)).toBe(snapshot)
  })

  it('prefill usa o valor ainda ajustável e a lista de linhas segue a seleção', () => {
    const detail = kitDetail()
    expect(initialAdjustmentDraft(detail, ['line-1'])).toEqual({ effectiveDate: '2026-12-11', reason: '', lineRevenue: { 'line-1': '600,01' }, cancelReceivable: '' })
    expect(toAdjustmentLines(detail, ['line-2', 'x'])).toEqual([{ lineId: 'line-2', label: 'Placa-mãe Teste', remainingAdjustableCents: 40000 }])
    expect(describeSale(saleDetail({}, { customerName: null }))).toBe('Venda de 10/12/2026')
  })
})

describe('prepareRefund · saída efetiva por origem (CA-36)', () => {
  it('lista as origens e reembolsa um recebimento na data real, sem competência', () => {
    const detail = kitDetail()
    expect(toRefundSources(detail).map((source) => [source.key, source.refundableRemainingCents])).toEqual([
      ['sale_receipt:rec-1', 30000],
      ['carried_reservation_payment:car-1', null],
    ])
    const { review, input } = prepareRefund({
      companyId: 'comp-1',
      detail,
      draft: { ...initialRefundDraft(detail), sourceKey: 'sale_receipt:rec-1', amount: '300,00', effectiveDate: '2026-05-02', reason: 'Devolução ao cliente', paymentMethod: 'pix' },
      saleAdjustmentId: 'adj-1',
      newKey: keys(),
    })
    expect(review.blockers).toEqual([])
    expect(review.effects).toEqual([
      expect.objectContaining({ kind: 'cash_refund', effectiveDate: '2026-05-02', competenceMonth: null, amountCents: 30000, cashMovement: 'outflow' }),
    ])
    expect(review.facts.find((item) => item.key === 'cap')?.cents).toBe(30000)
    expect(review.facts.find((item) => item.key === 'sale-after')?.cents).toBe(20000)
    expect(input).toMatchObject({
      sourceKind: 'sale_receipt',
      saleReceiptId: 'rec-1',
      carriedReservationPaymentId: null,
      saleAdjustmentId: 'adj-1',
      amountCents: 30000,
      effectiveDate: '2026-05-02',
      paymentMethod: 'pix',
      expectedVersion: 7,
      idempotencyKey: 'key-1',
    })
  })

  it('reembolsa o sinal reaproveitado com o vínculo da conversão', () => {
    const detail = kitDetail()
    const { review, input } = prepareRefund({
      companyId: 'comp-1',
      detail,
      draft: { ...initialRefundDraft(detail), sourceKey: 'carried_reservation_payment:car-1', amount: '200,00', effectiveDate: '2026-05-02', reason: 'Sinal devolvido' },
    })
    expect(review.blockers).toEqual([])
    expect(input).toMatchObject({ sourceKind: 'carried_reservation_payment', carriedReservationPaymentId: 'car-1', saleReceiptId: null, paymentMethod: null })
  })

  it('o teto cumulativo vem do domínio: acima do saldo da origem, bloqueia', () => {
    const detail = kitDetail()
    const prepared = prepareRefund({
      companyId: 'comp-1',
      detail,
      draft: { ...initialRefundDraft(detail), sourceKey: 'sale_receipt:rec-1', amount: '300,01', effectiveDate: '2026-05-02', reason: 'x' },
    })
    expect(prepared.input).toBeNull()
    expect(prepared.review.blockers[0]).toMatch(/supera o saldo ainda reembolsável desta origem/)
  })

  it('considera reembolsos anteriores da origem e da venda', () => {
    const detail = kitDetail({}, { refundedAmountTotalCents: cents(10000) })
    const receipts = detail.receipts.map((receipt) => ({ ...receipt, refundedAmountCents: cents(10000), refundableRemainingCents: cents(20000) }))
    const adjusted = { ...detail, receipts }
    const over = prepareRefund({ companyId: 'c', detail: adjusted, draft: { ...initialRefundDraft(adjusted), sourceKey: 'sale_receipt:rec-1', amount: '200,01', effectiveDate: '2026-05-02', reason: 'x' } })
    expect(over.review.blockers[0]).toMatch(/supera o saldo ainda reembolsável/)
    const ok = prepareRefund({ companyId: 'c', detail: adjusted, draft: { ...initialRefundDraft(adjusted), sourceKey: 'sale_receipt:rec-1', amount: '200,00', effectiveDate: '2026-05-02', reason: 'x' } })
    expect(ok.review.blockers).toEqual([])
    expect(ok.review.facts.find((item) => item.key === 'before')?.cents).toBe(10000)
  })

  it('bloqueia origem inexistente e valor ilegível', () => {
    const detail = kitDetail()
    expect(prepareRefund({ companyId: 'c', detail, draft: { ...initialRefundDraft(detail), sourceKey: 'sale_receipt:nada', amount: '1,00', reason: 'x' } }).review.blockers[0]).toMatch(/origem do dinheiro/)
    expect(prepareRefund({ companyId: 'c', detail, draft: { ...initialRefundDraft(detail), sourceKey: 'sale_receipt:rec-1', amount: '', reason: 'x' } }).review.blockers[0]).toMatch(/valor do reembolso/)
  })
})

describe('prepareChargeRecovery · recuperação documentada', () => {
  it('só lista encargos efetivamente suportados e recupera na competência da data do crédito', () => {
    const detail = kitDetail({ charges: [feeCharge({ id: 'charge-fee', settledAmountCents: cents(5000), withheldAmountCents: cents(5000), recoverableRemainingCents: cents(5000) }), feeCharge({ id: 'charge-open', settledAmountCents: cents(0) })] })
    expect(toRecoverableCharges(detail).map((charge) => [charge.chargeId, charge.recoverableRemainingCents])).toEqual([['charge-fee', 5000]])

    const { review, input } = prepareChargeRecovery({
      companyId: 'comp-1',
      detail,
      draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'charge-fee', amount: '50,00', effectiveDate: '2026-05-10', reason: 'Marketplace devolveu', creditReference: ' CRED-9 ' },
      newKey: keys(),
    })
    expect(review.blockers).toEqual([])
    expect(review.effects).toEqual([
      expect.objectContaining({ kind: 'charge_recovery', amountCents: 5000, cashMovement: 'inflow', competenceMonth: '2026-05', effectiveDate: '2026-05-10' }),
    ])
    expect(input).toMatchObject({ chargeId: 'charge-fee', amountCents: 5000, creditReference: 'CRED-9', idempotencyKey: 'key-1', paymentMethod: null })
  })

  it('não permite recuperar mais do que foi efetivamente pago ou retido, e crédito em branco vira nulo', () => {
    const detail = kitDetail()
    const over = prepareChargeRecovery({ companyId: 'c', detail, draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'charge-fee', amount: '50,01', reason: 'x' } })
    expect(over.input).toBeNull()
    expect(over.review.blockers[0]).toMatch(/supera o valor efetivamente pago ou retido/)

    const ok = prepareChargeRecovery({ companyId: 'c', detail, draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'charge-fee', amount: '20,00', reason: 'x' } })
    expect(ok.input?.creditReference).toBeNull()
  })

  it('bloqueia encargo inexistente e valor ilegível', () => {
    const detail = kitDetail()
    expect(prepareChargeRecovery({ companyId: 'c', detail, draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'nada', amount: '1,00' } }).review.blockers[0]).toMatch(/encargo escolhido/)
    expect(prepareChargeRecovery({ companyId: 'c', detail, draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'charge-fee', amount: '' } }).review.blockers[0]).toMatch(/valor recuperado/)
  })
})

describe('CA-36 · fatos em meses distintos', () => {
  it('venda em março, ajuste em abril, reembolso em maio e recuperação em junho: cada fato com sua data e competência', () => {
    const detail = kitDetail()
    const adjustment = prepareAdjustment({ companyId: 'c', detail, kind: 'physical_return', lineIds: ['line-1'], draft: draftFor(detail, ['line-1']) })
    const refund = prepareRefund({ companyId: 'c', detail, draft: { ...initialRefundDraft(detail), sourceKey: 'sale_receipt:rec-1', amount: '100,00', effectiveDate: '2026-05-02', reason: 'x' } })
    const recovery = prepareChargeRecovery({ companyId: 'c', detail, draft: { ...initialChargeRecoveryDraft(detail), chargeId: 'charge-fee', amount: '50,00', effectiveDate: '2026-06-15', reason: 'x' } })

    expect(adjustment.review.effects[0]).toMatchObject({ effectiveDate: '2026-04-20', competenceMonth: '2026-04' })
    expect(refund.review.effects[0]).toMatchObject({ effectiveDate: '2026-05-02', competenceMonth: null })
    expect(recovery.review.effects[0]).toMatchObject({ effectiveDate: '2026-06-15', competenceMonth: '2026-06' })
    expect(detail.sale.deliveryDate).toBe('2026-03-10')
  })
})
