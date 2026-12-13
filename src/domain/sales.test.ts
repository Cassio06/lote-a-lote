import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from './contracts'
import {
  allocateSaleAmountDeterministically,
  computeSaleAdjustmentPreview,
  computeSaleChargeRecoveryPreview,
  computeSaleFinancialBreakdown,
  computeSaleMarginPercent,
  computeSaleReceiptBreakdown,
  computeSaleReceivableState,
  computeSaleRefundPreview,
  computeSaleRoiPercent,
  deriveSaleAdjustmentSummaryStatus,
  deriveSaleChargeStatus,
  deriveSaleReceivableStatus,
  evaluateReservationConversionDeposit,
  evaluateSaleLineCost,
  extractSaleCompetence,
} from './sales'
import { isUncertainSaleOutcome, type ConfirmSaleInput } from '../sales/types'

const cents = (value: number) => parseMoneyCents(value)
const signedCents = (value: number) => parseMoneyCents(value, { allowNegative: true })

describe('NEG-02 · Domínio de vendas, conversão, rateio, retenção e recebíveis', () => {
  it('reproduz CA-08: venda R$ 900, taxa R$ 30, custo-base R$ 600 e reparo R$ 50 -> receita líquida R$ 870 e lucro R$ 220', () => {
    const breakdown = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'gpu-1',
          grossAmountCents: cents(90000),
          allocatedCostCents: cents(60000),
          directCostCents: cents(5000),
        },
      ],
      feeAmountCents: cents(3000),
    })

    expect(breakdown.grossAmountCents).toBe(cents(90000))
    expect(breakdown.discountAmountCents).toBe(cents(0))
    expect(breakdown.chargedAmountCents).toBe(cents(90000))
    expect(breakdown.feeAmountCents).toBe(cents(3000))
    expect(breakdown.sellerFreightAmountCents).toBe(cents(0))
    expect(breakdown.netRevenueAmountCents).toBe(signedCents(87000))
    expect(breakdown.costCompleteness).toBe('complete')
    expect(breakdown.totalCostCents).toBe(cents(65000))
    expect(breakdown.profitCents).toBe(signedCents(22000))
    expect(breakdown.marginPercent).toBe(25.29)
    expect(breakdown.roiPercent).toBe(33.85)
    expect(breakdown.lines[0]).toMatchObject({
      costState: 'known',
      costOrigin: 'acquisition_plus_direct_costs',
      allocatedCostCents: cents(60000),
      directCostCents: cents(5000),
      totalCostCents: cents(65000),
      profitCents: signedCents(22000),
    })

    // Cenário A: taxa retida na fonte no recebimento -> entrada única líquida de R$ 870 no caixa
    const withheldReceipt = computeSaleReceiptBreakdown({
      grossAmountCents: cents(90000),
      receivableRemainingCents: breakdown.chargedAmountCents,
      withheldFeeCents: cents(3000),
      feeRemainingCents: breakdown.feeAmountCents,
    })
    expect(withheldReceipt).toEqual({
      grossAmountCents: cents(90000),
      withheldFeeCents: cents(3000),
      withheldFreightCents: cents(0),
      totalWithheldCents: cents(3000),
      netCashInflowCents: cents(87000),
      createsCashEntry: true,
    })
    expect(deriveSaleChargeStatus(cents(3000), cents(3000), cents(0))).toBe('settled')

    // Cenário B: recebimento bruto R$ 900 + liquidação separada de R$ 30 -> mesmo líquido R$ 870
    const separateReceipt = computeSaleReceiptBreakdown({
      grossAmountCents: cents(90000),
      receivableRemainingCents: breakdown.chargedAmountCents,
      withheldFeeCents: cents(0),
      feeRemainingCents: breakdown.feeAmountCents,
    })
    expect(separateReceipt.netCashInflowCents).toBe(cents(90000))
    expect(deriveSaleChargeStatus(cents(3000), cents(0), cents(0))).toBe('open')
    expect(deriveSaleChargeStatus(cents(3000), cents(0), cents(3000))).toBe('settled')
  })

  it('reproduz CA-06: conversão de reserva R$ 1.500 com sinal de R$ 500 e bloqueio quando sinal supera venda', () => {
    // Sinal líquido integral R$ 500 -> saldo a receber R$ 1.000
    expect(evaluateReservationConversionDeposit(cents(150000), cents(50000))).toEqual({
      chargedAmountCents: cents(150000),
      netDepositCents: cents(50000),
      exceedsSaleCharged: false,
      excessDepositCents: cents(0),
      receivableRemainingAfterDepositCents: cents(100000),
    })
    expect(deriveSaleReceivableStatus(cents(150000), cents(50000))).toBe('partially_received')
    expect(deriveSaleReceivableStatus(cents(150000), cents(150000))).toBe('received')

    // Devolução prévia parcial de R$ 200 -> sinal líquido R$ 300 -> saldo a receber R$ 1.200
    expect(evaluateReservationConversionDeposit(cents(150000), cents(30000))).toEqual({
      chargedAmountCents: cents(150000),
      netDepositCents: cents(30000),
      exceedsSaleCharged: false,
      excessDepositCents: cents(0),
      receivableRemainingAfterDepositCents: cents(120000),
    })

    // Venda abaixo do sinal líquido -> exige tratamento explícito do excedente antes de converter
    expect(evaluateReservationConversionDeposit(cents(40000), cents(50000))).toEqual({
      chargedAmountCents: cents(40000),
      netDepositCents: cents(50000),
      exceedsSaleCharged: true,
      excessDepositCents: cents(10000),
      receivableRemainingAfterDepositCents: cents(0),
    })
  })

  it('reproduz CA-22: rateio determinístico de desconto, taxa e frete em kit até o último centavo', () => {
    const breakdown = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'cpu-1',
          grossAmountCents: cents(100000),
          allocatedCostCents: cents(70000),
          directCostCents: cents(0),
        },
        {
          itemId: 'mobo-1',
          grossAmountCents: cents(100000),
          allocatedCostCents: cents(60000),
          directCostCents: cents(2500),
        },
        {
          itemId: 'ram-1',
          grossAmountCents: cents(100000),
          allocatedCostCents: cents(40000),
          directCostCents: cents(0),
        },
      ],
      discountAmountCents: cents(10000), // R$ 100,00 -> 3334, 3333, 3333 (desempate por índice)
      feeAmountCents: cents(5000), // R$ 50,00 rateado sobre cobrados [96666, 96667, 96667]
      sellerFreightAmountCents: cents(2500), // R$ 25,00 rateado sobre cobrados
    })

    expect(breakdown.lines.map((line) => line.discountAmountCents)).toEqual([
      cents(3334),
      cents(3333),
      cents(3333),
    ])
    expect(breakdown.lines.map((line) => line.chargedAmountCents)).toEqual([
      cents(96666),
      cents(96667),
      cents(96667),
    ])

    const sum = (values: readonly number[]) => values.reduce((acc, current) => acc + current, 0)
    expect(sum(breakdown.lines.map((l) => l.grossAmountCents))).toBe(breakdown.grossAmountCents)
    expect(sum(breakdown.lines.map((l) => l.discountAmountCents))).toBe(
      breakdown.discountAmountCents,
    )
    expect(sum(breakdown.lines.map((l) => l.chargedAmountCents))).toBe(breakdown.chargedAmountCents)
    expect(sum(breakdown.lines.map((l) => l.feeAmountCents))).toBe(breakdown.feeAmountCents)
    expect(sum(breakdown.lines.map((l) => l.sellerFreightAmountCents))).toBe(
      breakdown.sellerFreightAmountCents,
    )
    expect(sum(breakdown.lines.map((l) => l.netRevenueAmountCents))).toBe(
      breakdown.netRevenueAmountCents,
    )
    expect(sum(breakdown.lines.map((l) => l.profitCents ?? 0))).toBe(breakdown.profitCents)
  })

  it('sinaliza custo desconhecido e parcial em kit sem confundir null com zero nem bloquear receita (CA-22/D-04)', () => {
    const partialKit = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'known-zero-cost',
          grossAmountCents: cents(50000),
          allocatedCostCents: cents(0), // zero confirmado -> custo conhecido = 0
          directCostCents: cents(0),
        },
        {
          itemId: 'unknown-with-direct',
          grossAmountCents: cents(50000),
          allocatedCostCents: null, // custo-base ausente -> totalCost e lucro nulos
          directCostCents: cents(4000),
        },
      ],
      feeAmountCents: cents(2000),
    })

    expect(partialKit.chargedAmountCents).toBe(cents(100000))
    expect(partialKit.netRevenueAmountCents).toBe(signedCents(98000))
    expect(partialKit.costCompleteness).toBe('partial')
    expect(partialKit.knownCostItemCount).toBe(1)
    expect(partialKit.unknownCostItemCount).toBe(1)
    expect(partialKit.totalCostCents).toBeNull()
    expect(partialKit.profitCents).toBeNull()
    expect(partialKit.marginPercent).toBeNull()
    expect(partialKit.roiPercent).toBeNull()

    // Linha 1 (custo zero confirmado): lucro conhecido; ROI indisponível por denominador zero
    expect(partialKit.lines[0]).toMatchObject({
      costState: 'known',
      costOrigin: 'acquisition_allocation',
      allocatedCostCents: cents(0),
      totalCostCents: cents(0),
      profitCents: signedCents(49000),
    })
    expect(computeSaleRoiPercent(partialKit.lines[0]!.profitCents, cents(0))).toBeNull()

    // Linha 2 (custo-base ausente com custo direto existente): preserva directCost sem fingir custo completo
    expect(partialKit.lines[1]).toMatchObject({
      costState: 'unknown',
      costOrigin: 'direct_costs_without_base',
      allocatedCostCents: null,
      directCostCents: cents(4000),
      totalCostCents: null,
      profitCents: null,
    })

    expect(evaluateSaleLineCost(null, cents(0))).toEqual({
      costState: 'unknown',
      costOrigin: 'unknown',
      allocatedCostCents: null,
      directCostCents: cents(0),
      totalCostCents: null,
    })
  })

  it('reproduz CA-15 e CA-50: competência segue a data de entrega e separa peças do mesmo PC por mês', () => {
    expect(extractSaleCompetence('2026-11-28')).toEqual({
      competenceYear: 2026,
      competenceMonth: 11,
    })
    expect(extractSaleCompetence('2026-12-10')).toEqual({
      competenceYear: 2026,
      competenceMonth: 12,
    })
    expect(() => extractSaleCompetence('2026-02-30')).toThrow(RangeError)

    const novSale = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'pc-part-a',
          grossAmountCents: cents(150000),
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
        },
      ],
    })
    const decSale = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'pc-part-b',
          grossAmountCents: cents(250000),
          allocatedCostCents: cents(150000),
          directCostCents: cents(0),
        },
      ],
    })

    expect(novSale.profitCents).toBe(signedCents(50000))
    expect(decSale.profitCents).toBe(signedCents(100000))
    expect((novSale.profitCents ?? 0) + (decSale.profitCents ?? 0)).toBe(150000)
  })

  it('protege contra sobrepagamento, retenção acima do saldo do encargo ou acima do bruto e prejuízo negativo', () => {
    expect(() =>
      computeSaleReceiptBreakdown({
        grossAmountCents: cents(100001),
        receivableRemainingCents: cents(100000),
      }),
    ).toThrow(RangeError)

    expect(() =>
      computeSaleReceiptBreakdown({
        grossAmountCents: cents(50000),
        receivableRemainingCents: cents(100000),
        withheldFeeCents: cents(3001),
        feeRemainingCents: cents(3000),
      }),
    ).toThrow(RangeError)

    expect(() =>
      computeSaleReceiptBreakdown({
        grossAmountCents: cents(2000),
        receivableRemainingCents: cents(10000),
        withheldFeeCents: cents(1500),
        feeRemainingCents: cents(3000),
        withheldFreightCents: cents(600),
        freightRemainingCents: cents(1000),
      }),
    ).toThrow(RangeError)

    // Caso limite: retenção igual ao recebimento -> líquido 0 e não cria lançamento zerado no caixa
    expect(
      computeSaleReceiptBreakdown({
        grossAmountCents: cents(3000),
        receivableRemainingCents: cents(3000),
        withheldFeeCents: cents(3000),
        feeRemainingCents: cents(3000),
      }),
    ).toMatchObject({
      netCashInflowCents: cents(0),
      createsCashEntry: false,
    })

    // Venda com prejuízo preserva lucro negativo e margem negativa
    const lossSale = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'loss-item',
          grossAmountCents: cents(50000),
          allocatedCostCents: cents(60000),
          directCostCents: cents(0),
        },
      ],
    })
    expect(lossSale.profitCents).toBe(signedCents(-10000))
    expect(computeSaleMarginPercent(lossSale.profitCents, lossSale.netRevenueAmountCents)).toBe(-20)
    expect(allocateSaleAmountDeterministically(cents(100), [0, 1, 1])).toEqual([
      cents(0),
      cents(50),
      cents(50),
    ])
  })

  it('classifica códigos incertos de resultado e garante tipagem discriminada de confirmação', () => {
    expect(isUncertainSaleOutcome('network')).toBe(true)
    expect(isUncertainSaleOutcome('unknown')).toBe(true)
    expect(isUncertainSaleOutcome('version_conflict')).toBe(false)
    expect(isUncertainSaleOutcome('deposit_exceeds_sale_charged')).toBe(false)
    expect(isUncertainSaleOutcome('overpayment')).toBe(false)

    const directInput: ConfirmSaleInput = {
      originKind: 'direct',
      companyId: 'comp-1',
      idempotencyKey: 'neg02-sale-1',
      deliveryDate: '2026-12-11',
      items: [{ itemId: 'item-1', expectedVersion: 1, grossAmountCents: cents(90000) }],
    }
    const conversionInput: ConfirmSaleInput = {
      originKind: 'reservation_conversion',
      companyId: 'comp-1',
      idempotencyKey: 'neg02-conv-1',
      deliveryDate: '2026-12-11',
      reservationId: 'res-1',
      expectedReservationVersion: 3,
      expectedNetDepositCents: cents(50000),
      items: [{ itemId: 'item-1', expectedVersion: 2, grossAmountCents: cents(150000) }],
    }
    expect(directInput.originKind).toBe('direct')
    expect(conversionInput.reservationId).toBe('res-1')
  })
})

describe('NEG-04 · Domínio de estornos, devoluções, cancelamento de saldo, reembolsos e recuperação de encargos (D-14 / CA-16 / CA-36)', () => {
  it('reproduz D-14 exemplo 1: venda em março (R$ 1.200 / custo R$ 800) e estorno com devolução em abril -> ajuste de -R$ 400 na competência de abril', () => {
    const marchSale = computeSaleFinancialBreakdown({
      items: [
        {
          itemId: 'gpu-d14',
          grossAmountCents: cents(120000),
          allocatedCostCents: cents(80000),
          directCostCents: cents(0),
        },
      ],
    })
    expect(marchSale.profitCents).toBe(signedCents(40000))

    const aprilAdjustment = computeSaleAdjustmentPreview({
      adjustmentKind: 'physical_return',
      effectiveDate: '2026-04-12',
      saleChargedAmountCents: cents(120000),
      totalReceivableSettledCents: cents(120000),
      priorCancelledReceivableCents: cents(0),
      priorAdjustedRevenueTotalCents: cents(0),
      lines: [
        {
          saleLineId: 'line-1',
          itemId: 'gpu-d14',
          originalChargedAmountCents: cents(120000),
          alreadyAdjustedRevenueCents: cents(0),
          alreadyPhysicallyReturned: false,
          originalTotalCostCents: cents(80000),
          physicalReturn: true,
          revenueAdjustmentCents: cents(120000),
        },
      ],
    })

    expect(aprilAdjustment.competenceYear).toBe(2026)
    expect(aprilAdjustment.competenceMonth).toBe(4)
    expect(aprilAdjustment.revenueAdjustmentCents).toBe(cents(120000))
    expect(aprilAdjustment.reintegratedCostCents).toBe(cents(80000))
    expect(aprilAdjustment.profitImpactCents).toBe(signedCents(-40000))
    expect(aprilAdjustment.costCompleteness).toBe('complete')
    expect(aprilAdjustment.cancelledReceivableCents).toBe(cents(0))
    expect(aprilAdjustment.cashImpactCents).toBe(cents(0))
    expect(aprilAdjustment.refundableExcessDeltaCents).toBe(cents(120000))
  })

  it('reproduz CA-36 / D-14 exemplo 2: venda R$ 1.000, sinal R$ 200, recebimento bruto R$ 300 com taxa R$ 50, cancelamento R$ 500 sem caixa e reembolsos por origem preservando taxa efetiva', () => {
    const adjustment = computeSaleAdjustmentPreview({
      adjustmentKind: 'physical_return',
      effectiveDate: '2026-04-05',
      saleChargedAmountCents: cents(100000),
      totalReceivableSettledCents: cents(50000),
      priorCancelledReceivableCents: cents(0),
      priorAdjustedRevenueTotalCents: cents(0),
      lines: [
        {
          saleLineId: 'line-ca36',
          itemId: 'item-ca36',
          originalChargedAmountCents: cents(100000),
          alreadyAdjustedRevenueCents: cents(0),
          alreadyPhysicallyReturned: false,
          originalTotalCostCents: cents(70000),
          physicalReturn: true,
          revenueAdjustmentCents: cents(100000),
        },
      ],
    })

    // Venda original teve charged 1000, fee 50 (netRevenue 950), cost 700 -> lucro março +250.
    // Estorno reverte charged (-1000) e reintegra custo (+700) -> abril -300. Acumulado = -50 (taxa efetiva!).
    expect(adjustment.cancelledReceivableCents).toBe(cents(50000))
    expect(adjustment.receivableRemainingAfterCents).toBe(cents(0))
    expect(adjustment.receivableStatusAfter).toBe('received')
    expect(adjustment.profitImpactCents).toBe(signedCents(-30000))
    expect(adjustment.cashImpactCents).toBe(cents(0))

    // Reembolso 1: R$ 200 no sinal reaproveitado da reserva
    const refundDeposit = computeSaleRefundPreview({
      sourceKind: 'carried_reservation_payment',
      amountCents: cents(20000),
      sourceCapCents: cents(20000),
      sourceAlreadyRefundedCents: cents(0),
      saleCustomerPaidGrossCents: cents(50000),
      saleAlreadyRefundedCents: cents(0),
    })
    expect(refundDeposit.sourceRefundableRemainingAfterCents).toBe(cents(0))
    expect(refundDeposit.saleRefundableRemainingAfterCents).toBe(cents(30000))

    // Reembolso 2: R$ 300 no recebimento bruto da venda (base bruta 300, não líquida 250!)
    const refundReceipt = computeSaleRefundPreview({
      sourceKind: 'sale_receipt',
      amountCents: cents(30000),
      sourceCapCents: cents(30000),
      sourceAlreadyRefundedCents: cents(0),
      saleCustomerPaidGrossCents: cents(50000),
      saleAlreadyRefundedCents: cents(20000),
    })
    expect(refundReceipt.sourceRefundableRemainingAfterCents).toBe(cents(0))
    expect(refundReceipt.saleRefundableRemainingAfterCents).toBe(cents(0))

    // Bloqueia 1 centavo acima do teto da origem
    expect(() =>
      computeSaleRefundPreview({
        sourceKind: 'sale_receipt',
        amountCents: cents(1),
        sourceCapCents: cents(30000),
        sourceAlreadyRefundedCents: cents(30000),
        saleCustomerPaidGrossCents: cents(50000),
        saleAlreadyRefundedCents: cents(50000),
      }),
    ).toThrow(RangeError)

    // Recuperação explícita e documentada da taxa de R$ 50
    const recovery = computeSaleChargeRecoveryPreview({
      chargeKind: 'sale_fee',
      amountCents: cents(5000),
      withheldAmountCents: cents(5000),
      paidSeparatelyCents: cents(0),
      alreadyRecoveredCents: cents(0),
    })
    expect(recovery.recoverableRemainingAfterCents).toBe(cents(0))
    expect(recovery.cashInflowCents).toBe(cents(5000))

    expect(() =>
      computeSaleChargeRecoveryPreview({
        chargeKind: 'sale_fee',
        amountCents: cents(5001),
        withheldAmountCents: cents(5000),
        paidSeparatelyCents: cents(0),
        alreadyRecoveredCents: cents(0),
      }),
    ).toThrow(RangeError)
  })

  it('trata kit parcial CA-16, custo nulo/zero, desconto posterior e cancelamento integral de saldo', () => {
    // Kit: item A (custo conhecido 0) + item B (custo desconhecido null) devolvidos juntos -> parcial
    const partialCostKit = computeSaleAdjustmentPreview({
      adjustmentKind: 'physical_return',
      effectiveDate: '2026-04-20',
      saleChargedAmountCents: cents(160000),
      totalReceivableSettledCents: cents(30000),
      priorCancelledReceivableCents: cents(0),
      priorAdjustedRevenueTotalCents: cents(0),
      lines: [
        {
          saleLineId: 'line-a',
          itemId: 'item-a',
          originalChargedAmountCents: cents(120000),
          alreadyAdjustedRevenueCents: cents(0),
          alreadyPhysicallyReturned: false,
          originalTotalCostCents: cents(0),
          physicalReturn: true,
          revenueAdjustmentCents: cents(120000),
        },
        {
          saleLineId: 'line-b',
          itemId: 'item-b',
          originalChargedAmountCents: cents(40000),
          alreadyAdjustedRevenueCents: cents(0),
          alreadyPhysicallyReturned: false,
          originalTotalCostCents: null,
          physicalReturn: true,
          revenueAdjustmentCents: cents(40000),
        },
      ],
    })
    expect(partialCostKit.costCompleteness).toBe('partial')
    expect(partialCostKit.reintegratedCostCents).toBeNull()
    expect(partialCostKit.profitImpactCents).toBeNull()
    expect(partialCostKit.lines[0]?.reintegratedCostCents).toBe(cents(0))
    expect(partialCostKit.lines[0]?.profitImpactCents).toBe(signedCents(-120000))
    expect(partialCostKit.lines[1]?.reintegratedCostCents).toBeNull()
    expect(partialCostKit.lines[1]?.profitImpactCents).toBeNull()

    // Desconto posterior sem retorno físico
    const discount = computeSaleAdjustmentPreview({
      adjustmentKind: 'post_sale_discount',
      effectiveDate: '2026-04-21',
      saleChargedAmountCents: cents(100000),
      totalReceivableSettledCents: cents(100000),
      priorCancelledReceivableCents: cents(0),
      priorAdjustedRevenueTotalCents: cents(0),
      lines: [
        {
          saleLineId: 'line-1',
          itemId: 'item-1',
          originalChargedAmountCents: cents(100000),
          alreadyAdjustedRevenueCents: cents(0),
          alreadyPhysicallyReturned: false,
          originalTotalCostCents: null,
          physicalReturn: false,
          revenueAdjustmentCents: cents(15000),
        },
      ],
    })
    expect(discount.costCompleteness).toBe('not_applicable')
    expect(discount.reintegratedCostCents).toBe(cents(0))
    expect(discount.profitImpactCents).toBe(signedCents(-15000))
    expect(discount.refundableExcessDeltaCents).toBe(cents(15000))

    // Cancelamento integral de saldo sem pagamento prévio -> receivableStatus = 'cancelled'
    const cancelled = computeSaleReceivableState({
      chargedAmountCents: cents(100000),
      carriedReservationDepositCents: cents(0),
      directReceiptsGrossCents: cents(0),
      cancelledReceivableCents: cents(100000),
    })
    expect(cancelled.receivableRemainingCents).toBe(cents(0))
    expect(cancelled.receivableStatus).toBe('cancelled')

    expect(
      deriveSaleAdjustmentSummaryStatus({
        itemCount: 2,
        returnedItemCount: 1,
        adjustedRevenueTotalCents: cents(120000),
      }),
    ).toBe('partial_return')
    expect(
      deriveSaleAdjustmentSummaryStatus({
        itemCount: 2,
        returnedItemCount: 2,
        adjustedRevenueTotalCents: cents(160000),
      }),
    ).toBe('full_return')
    expect(
      deriveSaleAdjustmentSummaryStatus({
        itemCount: 2,
        returnedItemCount: 0,
        adjustedRevenueTotalCents: cents(15000),
      }),
    ).toBe('adjusted_no_return')
  })
})
