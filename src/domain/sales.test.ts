import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from './contracts'
import {
  allocateSaleAmountDeterministically,
  computeSaleFinancialBreakdown,
  computeSaleMarginPercent,
  computeSaleReceiptBreakdown,
  computeSaleRoiPercent,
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
