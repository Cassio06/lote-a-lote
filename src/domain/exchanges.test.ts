import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from './contracts'
import {
  FULL_ORIGIN_SHARE_BASIS_POINTS,
  allocateExchangeAmountDeterministically,
  areExchangeListQueriesEqual,
  DEFAULT_EXCHANGE_LIST_QUERY,
  evaluateDeliveredItemEligibility,
  evaluateExchangeBreakdown,
  evaluateExchangeChainResaleReconciliation,
  parseExchangeIsoDate,
} from './exchanges'
import {
  isUncertainExchangeOutcome,
  type ConfirmExchangeInput,
  type ExchangeErrorCode,
} from '../exchanges/types'

const cents = (value: number) => parseMoneyCents(value)
const signedCents = (value: number) => parseMoneyCents(value, { allowNegative: true })

describe('NEG-03 · Domínio de trocas rastreáveis (CA-09, CA-51, D-07 parcial e D-22)', () => {
  it('reproduz CA-51: troca 1:1 com custo R$ 1.000, volta R$ 300 recebida na data efetiva e revenda por R$ 900 em outro mês', () => {
    const exchangeEval = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(115000),
        },
      ],
      receivedItems: [
        {
          agreedValueCents: cents(85000),
          initialOperationalStatus: 'pending_inspection',
        },
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(30000),
        effectiveDate: '2026-10-10',
      },
    })

    expect(exchangeEval.ok).toBe(true)
    if (!exchangeEval.ok) return

    const { breakdown } = exchangeEval
    expect(breakdown.isOneToOne).toBe(true)
    expect(breakdown.originScope).toBe('single_origin')
    expect(breakdown.createsExternalAcquisition).toBe(false)
    expect(breakdown.preservedOriginAcquisitionId).toBe('acq-1')
    expect(breakdown.originShareBasisPoints).toBe(FULL_ORIGIN_SHARE_BASIS_POINTS)

    // Separação explícita entre custo de origem, valor atribuído, caixa e recuperação
    expect(breakdown.originCostBasisTotalCents).toBe(cents(100000))
    expect(breakdown.bootReceivedCents).toBe(cents(30000))
    expect(breakdown.createsCashEntry).toBe(true)
    expect(breakdown.cashInflowCents).toBe(cents(30000))
    expect(breakdown.carriedCostBasisTotalCents).toBe(cents(70000))
    expect(breakdown.recoveryDeltaOnExchangeCents).toBe(cents(30000))
    expect(breakdown.remainingCostToRecoverCents).toBe(cents(70000))
    expect(breakdown.recognizedRevenueOnExchangeCents).toBe(cents(0))
    expect(breakdown.recognizedProfitOnExchangeCents).toBe(signedCents(0))

    // Conferência comercial dos valores atribuídos: R$ 850 + R$ 300 = R$ 1.150 (sem gerar receita ou caixa)
    expect(breakdown.deliveredAgreedTotalCents).toBe(cents(115000))
    expect(breakdown.receivedAgreedTotalCents).toBe(cents(85000))
    expect(breakdown.receivedSideAgreedTotalCents).toBe(cents(115000))
    expect(breakdown.agreedBalanceDifferenceCents).toBe(signedCents(0))
    expect(breakdown.agreedValuesReconcile).toBe(true)

    // Políticas ainda pendentes seguem sinalizadas explicitamente
    expect(breakdown.definitiveInvestmentRecoveryMetricStatus).toBe('pending_d22_approval')
    expect(breakdown.postConfirmationAdjustmentPolicyStatus).toBe('pending_d07_approval')

    const receivedAlloc = breakdown.receivedAllocations[0]!
    expect(receivedAlloc).toMatchObject({
      allocatedOriginCostCents: cents(100000),
      allocatedBootReceivedCents: cents(30000),
      carriedCostBasisCents: cents(70000),
    })

    // Revenda da peça recebida em outro mês por R$ 900 à vista, sem despesas adicionais
    const resale = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: breakdown.bootEffectiveDate,
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: receivedAlloc.allocatedOriginCostCents,
          allocatedBootReceivedCents: receivedAlloc.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(90000),
          resaleDeliveryDate: '2026-11-15',
          resaleCashCollectedCents: cents(90000),
          resaleCashEffectiveDate: '2026-11-15',
        },
      ],
    })

    expect(resale.profitRecognizedOnExchangeCents).toBe(signedCents(0))
    expect(resale.recoveredByBootCents).toBe(cents(30000))
    expect(resale.remainingToRecoverBeforeResalesCents).toBe(cents(70000))
    expect(resale.recoveredByResalesCents).toBe(cents(70000))
    expect(resale.remainingToRecoverAfterResalesCents).toBe(cents(0))
    expect(resale.totalCashCollectedCents).toBe(120000n)
    expect(resale.surplusCashAboveCapitalCents).toBe(20000n)
    expect(resale.accumulatedRealizedProfitCents).toBe(20000n)
    expect(resale.profitByCompetenceMonth).toEqual({ '2026-11': 20000n })
    expect(resale.closedChainReconciles).toBe(true)
    expect(resale.units[0]).toMatchObject({
      carriedCostBasisCents: cents(70000),
      profitCompetenceYear: 2026,
      profitCompetenceMonth: 11,
      profitRecognizedOnResaleCents: signedCents(20000),
      reconcilesWithUnitFormula: true,
    })
  })

  it('cobre troca 1:1 sem volta (troca pura) com custo direto pré-venda e revenda posterior com lucro ou prejuízo', () => {
    const pureExchange = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-05',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-pure-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pure',
          allocatedCostCents: cents(95000),
          directCostCents: cents(5000), // reparo EST-03 na peça entregue entra uma vez na base de origem
          agreedValueCents: cents(110000),
        },
      ],
      receivedItems: [
        {
          agreedValueCents: cents(110000),
          initialOperationalStatus: 'available',
        },
      ],
      boot: { kind: 'none' },
    })

    expect(pureExchange.ok).toBe(true)
    if (!pureExchange.ok) return

    expect(pureExchange.breakdown.originCostBasisTotalCents).toBe(cents(100000))
    expect(pureExchange.breakdown.bootKind).toBe('none')
    expect(pureExchange.breakdown.bootReceivedCents).toBe(cents(0))
    expect(pureExchange.breakdown.bootEffectiveDate).toBeNull()
    expect(pureExchange.breakdown.createsCashEntry).toBe(false)
    expect(pureExchange.breakdown.cashInflowCents).toBe(cents(0))
    expect(pureExchange.breakdown.recoveryDeltaOnExchangeCents).toBe(cents(0))
    expect(pureExchange.breakdown.carriedCostBasisTotalCents).toBe(cents(100000))
    expect(pureExchange.breakdown.recognizedProfitOnExchangeCents).toBe(signedCents(0))

    // Revenda com custo direto pós-troca (R$ 40) e lucro (R$ 1.250 - R$ 1.040 = R$ 210)
    const resaleProfit = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: null,
      units: [
        {
          unitLabel: 'GPU Recebida',
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(0),
          postTradeDirectCostCents: cents(4000),
          resaleNetRevenueCents: signedCents(125000),
          resaleDeliveryDate: '2026-12-01',
          resaleCashCollectedCents: cents(125000),
        },
      ],
    })
    expect(resaleProfit.accumulatedRealizedProfitCents).toBe(21000n)
    expect(resaleProfit.totalCashCollectedCents).toBe(125000n)
    expect(resaleProfit.closedChainReconciles).toBe(true)

    // Revenda com prejuízo e venda a prazo (recebimento parcial)
    const resaleLoss = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: null,
      units: [
        {
          unitLabel: 'GPU Recebida',
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(0),
          resaleNetRevenueCents: signedCents(85000),
          resaleDeliveryDate: '2026-12-01',
          resaleCashCollectedCents: cents(40000),
          resaleCashEffectiveDate: '2026-12-20',
        },
      ],
    })
    expect(resaleLoss.accumulatedRealizedProfitCents).toBe(-15000n)
    expect(resaleLoss.profitByCompetenceMonth).toEqual({ '2026-12': -15000n })
    expect(resaleLoss.recoveredByResalesCents).toBe(cents(40000))
    expect(resaleLoss.remainingToRecoverAfterResalesCents).toBe(cents(60000))
    expect(resaleLoss.closedChainReconciles).toBe(true)
  })

  it('reconcilia cadeia encadeada 1:1 em dois saltos (A -> B + R$ 300 -> reparo R$ 50 -> C + R$ 100 -> revenda R$ 900)', () => {
    const hop1 = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-01',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'item-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-root',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(110000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(80000) }],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: '2026-10-01' },
    })
    expect(hop1.ok).toBe(true)
    if (!hop1.ok) return
    expect(hop1.breakdown.carriedCostBasisTotalCents).toBe(cents(70000))

    // Item B recebe R$ 50 de manutenção EST-03 e é trocado por Item C + R$ 100 de volta
    const hop2 = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-15',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'item-b',
          operationalStatus: 'available',
          originAcquisitionId: hop1.breakdown.preservedOriginAcquisitionId,
          allocatedCostCents: hop1.breakdown.carriedCostBasisTotalCents,
          directCostCents: cents(5000),
          agreedValueCents: cents(85000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(75000) }],
      boot: { kind: 'received_now', amountCents: cents(10000), effectiveDate: '2026-10-15' },
    })
    expect(hop2.ok).toBe(true)
    if (!hop2.ok) return
    expect(hop2.breakdown.preservedOriginAcquisitionId).toBe('acq-root')
    expect(hop2.breakdown.originCostBasisTotalCents).toBe(cents(75000))
    expect(hop2.breakdown.carriedCostBasisTotalCents).toBe(cents(65000))

    // Revenda final de C por R$ 900 -> lucro = 900 - 650 = 250 = (300 + 100 + 900) - (1.000 + 50)
    const resaleC = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-15',
      units: [
        {
          unitLabel: 'Item C',
          allocatedOriginCostCents: hop2.breakdown.receivedAllocations[0]!.allocatedOriginCostCents,
          allocatedBootReceivedCents:
            hop2.breakdown.receivedAllocations[0]!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(90000),
          resaleDeliveryDate: '2026-11-20',
          resaleCashCollectedCents: cents(90000),
        },
      ],
    })
    expect(resaleC.accumulatedRealizedProfitCents).toBe(25000n)
    expect(resaleC.closedChainReconciles).toBe(true)
  })

  it('reproduz CA-09 e seção 4.4 atualizada (13511ff): rateio proporcional padrão e revendas em meses distintos', () => {
    const evalCa09 = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pc-1',
          allocatedCostCents: cents(120000),
          directCostCents: cents(0),
          agreedValueCents: cents(190000),
        },
        {
          itemId: 'fonte-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pc-1',
          allocatedCostCents: cents(30000),
          directCostCents: cents(0),
          agreedValueCents: cents(45000),
        },
      ],
      receivedItems: [
        { agreedValueCents: cents(160000), initialOperationalStatus: 'pending_inspection' }, // GPU B
        { agreedValueCents: cents(20000), initialOperationalStatus: 'pending_inspection' }, // Fonte B
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(55000),
        effectiveDate: '2026-10-10',
      },
    })

    expect(evalCa09.ok).toBe(true)
    if (!evalCa09.ok) return

    const { breakdown } = evalCa09
    expect(breakdown.isOneToOne).toBe(false)
    expect(breakdown.originScope).toBe('single_origin')
    expect(breakdown.originCostBasisTotalCents).toBe(cents(150000))
    expect(breakdown.bootReceivedCents).toBe(cents(55000))
    expect(breakdown.cashInflowCents).toBe(cents(55000))
    expect(breakdown.carriedCostBasisTotalCents).toBe(cents(95000))
    expect(breakdown.recognizedProfitOnExchangeCents).toBe(signedCents(0))
    expect(breakdown.agreedValuesReconcile).toBe(true) // 1.600 + 200 + 550 = 2.350 = 1.900 + 450

    const [gpuB, fonteB] = breakdown.receivedAllocations
    expect(gpuB).toMatchObject({
      allocatedOriginCostCents: cents(133333), // R$ 1.333,33
      allocatedBootReceivedCents: cents(48889), // R$ 488,89
      carriedCostBasisCents: cents(84444), // R$ 844,44
    })
    expect(fonteB).toMatchObject({
      allocatedOriginCostCents: cents(16667), // R$ 166,67
      allocatedBootReceivedCents: cents(6111), // R$ 61,11
      carriedCostBasisCents: cents(10556), // R$ 105,56
    })

    // Etapa 1: venda da GPU B por R$ 1.700 à vista em 2026-10; fonte B continua em estoque
    const partialResale = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: gpuB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: gpuB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(170000),
          resaleDeliveryDate: '2026-10-22',
          resaleCashCollectedCents: cents(170000),
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: null,
          resaleDeliveryDate: null,
          resaleCashCollectedCents: cents(0),
        },
      ],
    })

    expect(partialResale.isChainClosed).toBe(false)
    expect(partialResale.inStockUnitCount).toBe(1)
    expect(partialResale.resoldUnitCount).toBe(1)
    expect(partialResale.totalCashCollectedCents).toBe(225000n) // R$ 550 + R$ 1.700 = R$ 2.250 (nunca R$ 2.350)
    expect(partialResale.accumulatedRealizedProfitCents).toBe(85556n) // R$ 855,56
    expect(partialResale.profitByCompetenceMonth).toEqual({ '2026-10': 85556n })

    // Etapa 2: venda da Fonte B por R$ 225 à vista em 2026-11 -> fecha a cadeia com R$ 975,00
    const closedResale = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: gpuB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: gpuB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(170000),
          resaleDeliveryDate: '2026-10-22',
          resaleCashCollectedCents: cents(170000),
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(22500),
          resaleDeliveryDate: '2026-11-08',
          resaleCashCollectedCents: cents(22500),
        },
      ],
    })

    expect(closedResale.isChainClosed).toBe(true)
    expect(closedResale.totalCashCollectedCents).toBe(247500n) // R$ 550 + R$ 1.700 + R$ 225
    expect(closedResale.accumulatedRealizedProfitCents).toBe(97500n) // R$ 975,00
    expect(closedResale.profitByCompetenceMonth).toEqual({
      '2026-10': 85556n, // R$ 855,56
      '2026-11': 11944n, // R$ 119,44
    })
    expect(closedResale.closedChainReconciles).toBe(true)
  })

  it('cobre ajuste manual durante a conferência mantendo totais exatos de custo e volta (CA-09 / D-07)', () => {
    const manualEval = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationMode: 'manual',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pc-1',
          allocatedCostCents: cents(120000),
          directCostCents: cents(0),
          agreedValueCents: cents(190000),
        },
        {
          itemId: 'fonte-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pc-1',
          allocatedCostCents: cents(30000),
          directCostCents: cents(0),
          agreedValueCents: cents(45000),
        },
      ],
      receivedItems: [
        {
          agreedValueCents: cents(160000),
          manualAllocatedOriginCostCents: cents(130000),
          manualAllocatedBootReceivedCents: cents(50000),
        },
        {
          agreedValueCents: cents(20000),
          manualAllocatedOriginCostCents: cents(20000),
          manualAllocatedBootReceivedCents: cents(5000),
        },
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(55000),
        effectiveDate: '2026-10-10',
      },
    })

    expect(manualEval.ok).toBe(true)
    if (!manualEval.ok) return

    const [gpuB, fonteB] = manualEval.breakdown.receivedAllocations
    expect(gpuB).toMatchObject({
      allocatedOriginCostCents: cents(130000),
      allocatedBootReceivedCents: cents(50000),
      carriedCostBasisCents: cents(80000),
      proportionalSuggestedOriginCostCents: cents(133333),
      proportionalSuggestedBootReceivedCents: cents(48889),
    })
    expect(fonteB).toMatchObject({
      allocatedOriginCostCents: cents(20000),
      allocatedBootReceivedCents: cents(5000),
      carriedCostBasisCents: cents(15000),
      proportionalSuggestedOriginCostCents: cents(16667),
      proportionalSuggestedBootReceivedCents: cents(6111),
    })

    // Resultado fechado total continua idêntico (R$ 975,00), com lucros mensais conforme divisão confirmada
    const closedManual = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: gpuB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: gpuB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(170000),
          resaleDeliveryDate: '2026-10-22',
          resaleCashCollectedCents: cents(170000),
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(22500),
          resaleDeliveryDate: '2026-11-08',
          resaleCashCollectedCents: cents(22500),
        },
      ],
    })
    expect(closedManual.profitByCompetenceMonth).toEqual({
      '2026-10': 90000n, // R$ 1.700 - R$ 800
      '2026-11': 7500n, // R$ 225 - R$ 150
    })
    expect(closedManual.accumulatedRealizedProfitCents).toBe(97500n)
    expect(closedManual.closedChainReconciles).toBe(true)

    // Ajuste manual que diverge em 1 centavo é rejeitado
    const badSum = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationMode: 'manual',
      deliveredItems: [
        {
          itemId: 'gpu-a',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-pc-1',
          allocatedCostCents: cents(150000),
          directCostCents: cents(0),
          agreedValueCents: cents(235000),
        },
      ],
      receivedItems: [
        {
          agreedValueCents: cents(160000),
          manualAllocatedOriginCostCents: cents(130001),
          manualAllocatedBootReceivedCents: cents(50000),
        },
        {
          agreedValueCents: cents(20000),
          manualAllocatedOriginCostCents: cents(20000),
          manualAllocatedBootReceivedCents: cents(4999),
        },
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(55000),
        effectiveDate: '2026-10-10',
      },
    })
    expect(badSum.ok).toBe(false)
    if (!badSum.ok) {
      expect(badSum.issues.length).toBe(2)
    }
  })

  it('barra explicitamente todas as exceções pendentes sem congelar fórmula (multi-lote, custo nulo, volta paga/pendente, excesso de volta e despesa compartilhada)', () => {
    // 1. Múltiplos lotes de origem distintos (D-07 complementos)
    const multiOrigin = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'item-lote-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(50000),
          directCostCents: cents(0),
          agreedValueCents: cents(60000),
        },
        {
          itemId: 'item-lote-2',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-2',
          allocatedCostCents: cents(50000),
          directCostCents: cents(0),
          agreedValueCents: cents(60000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(120000) }],
      boot: { kind: 'none' },
    })
    expect(multiOrigin.ok).toBe(false)
    if (!multiOrigin.ok) {
      expect(multiOrigin.issues.some((i) => i.reason === 'multi_origin_pending_d07')).toBe(true)
    }

    // 2. Custo de origem nulo (não converte para zero!)
    const unknownCost = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'item-unknown',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: null,
          directCostCents: cents(5000),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(100000) }],
      boot: { kind: 'none' },
    })
    expect(unknownCost.ok).toBe(false)
    if (!unknownCost.ok) {
      expect(
        unknownCost.issues.some((i) => i.reason === 'unknown_origin_cost_pending_decision'),
      ).toBe(true)
    }

    // 3. Volta a pagar pelo negócio (D-07 / D-22)
    const bootPaid = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'item-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(130000) }],
      boot: { kind: 'paid_now', amountCents: cents(30000), effectiveDate: '2026-10-10' },
    })
    expect(bootPaid.ok).toBe(false)
    if (!bootPaid.ok) {
      expect(bootPaid.issues.some((i) => i.reason === 'boot_paid_pending_decision')).toBe(true)
    }

    // 4. Volta pendente / a receber depois (D-07)
    const bootDeferred = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'item-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(70000) }],
      boot: { kind: 'deferred', amountCents: cents(30000), dueDate: '2026-11-10' },
    })
    expect(bootDeferred.ok).toBe(false)
    if (!bootDeferred.ok) {
      expect(bootDeferred.issues.some((i) => i.reason === 'boot_deferred_pending_d07')).toBe(true)
    }

    // 5. Excesso de volta sobre o custo total (D-07)
    const bootExceedsTotal = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'item-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(150000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(30000) }],
      boot: { kind: 'received_now', amountCents: cents(120000), effectiveDate: '2026-10-10' },
    })
    expect(bootExceedsTotal.ok).toBe(false)
    if (!bootExceedsTotal.ok) {
      expect(
        bootExceedsTotal.issues.some((i) => i.reason === 'boot_exceeds_origin_cost_pending_d07'),
      ).toBe(true)
    }

    // 6. Excesso de volta em linha individual por paradoxo de arredondamento (4c custo, 3c volta, pesos 44/44/12)
    const alabamaEdge = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationMode: 'proportional',
      deliveredItems: [
        {
          itemId: 'item-edge',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(4),
          directCostCents: cents(0),
          agreedValueCents: cents(103),
        },
      ],
      receivedItems: [
        { agreedValueCents: cents(44) },
        { agreedValueCents: cents(44) },
        { agreedValueCents: cents(12) },
      ],
      boot: { kind: 'received_now', amountCents: cents(3), effectiveDate: '2026-10-10' },
    })
    expect(alabamaEdge.ok).toBe(false)
    if (!alabamaEdge.ok) {
      expect(
        alabamaEdge.issues.some((i) => i.reason === 'boot_exceeds_origin_cost_pending_d07'),
      ).toBe(true)
    }

    // 7. Despesa compartilhada na troca (D-05 / D-07)
    const sharedExpense = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      hasSharedExchangeExpenses: true,
      deliveredItems: [
        {
          itemId: 'item-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(100000) }],
      boot: { kind: 'none' },
    })
    expect(sharedExpense.ok).toBe(false)
    if (!sharedExpense.ok) {
      expect(
        sharedExpense.issues.some((i) => i.reason === 'shared_exchange_expense_pending_d05_d07'),
      ).toBe(true)
    }
  })

  it('valida elegibilidade contra estados existentes de inventory_items e distingue zero confirmado de custo nulo', () => {
    expect(
      evaluateDeliveredItemEligibility({
        operationalStatus: 'available',
        allocatedCostCents: cents(0), // zero confirmado é válido!
      }),
    ).toEqual({ eligible: true })

    expect(
      evaluateDeliveredItemEligibility({
        operationalStatus: 'available',
        allocatedCostCents: null,
      }),
    ).toMatchObject({
      eligible: false,
      reason: 'unknown_cost_pending_decision',
      pendingDecisionId: 'D-07',
    })

    expect(
      evaluateDeliveredItemEligibility({
        operationalStatus: 'reserved',
        allocatedCostCents: cents(50000),
      }),
    ).toMatchObject({ eligible: false, reason: 'reserved' })

    for (const exitedStatus of ['sold', 'traded', 'discarded'] as const) {
      expect(
        evaluateDeliveredItemEligibility({
          operationalStatus: exitedStatus,
          allocatedCostCents: cents(50000),
        }),
      ).toMatchObject({ eligible: false, reason: 'already_exited' })
    }

    for (const nonAvail of [
      'pending_inspection',
      'in_maintenance',
      'returned_for_inspection',
    ] as const) {
      expect(
        evaluateDeliveredItemEligibility({
          operationalStatus: nonAvail,
          allocatedCostCents: cents(50000),
        }),
      ).toMatchObject({ eligible: false, reason: 'not_available' })
    }
  })

  it('garante rateio determinístico por maior resto, datas válidas, queries e classificação de resultado incerto', () => {
    // Desempate determinístico pelo menor índice: 100 centavos entre 3 pesos iguais -> [34, 33, 33]
    expect(allocateExchangeAmountDeterministically(cents(100), [1, 1, 1])).toEqual([
      cents(34),
      cents(33),
      cents(33),
    ])

    // Peso zero recebe exatamente 0 e não entra na disputa de resto
    expect(allocateExchangeAmountDeterministically(cents(100), [0, 1, 2])).toEqual([
      cents(0),
      cents(33),
      cents(67),
    ])

    expect(parseExchangeIsoDate('2026-10-10')).toEqual({
      isoDate: '2026-10-10',
      year: 2026,
      month: 10,
      day: 10,
    })
    expect(() => parseExchangeIsoDate('2026-02-30')).toThrow(RangeError)

    expect(areExchangeListQueriesEqual(DEFAULT_EXCHANGE_LIST_QUERY, { ...DEFAULT_EXCHANGE_LIST_QUERY })).toBe(
      true,
    )
    expect(
      areExchangeListQueriesEqual(DEFAULT_EXCHANGE_LIST_QUERY, {
        ...DEFAULT_EXCHANGE_LIST_QUERY,
        bootFilter: 'with_boot',
      }),
    ).toBe(false)

    // Resultado incerto vs erros determinísticos
    expect(isUncertainExchangeOutcome('network')).toBe(true)
    expect(isUncertainExchangeOutcome('unknown')).toBe(true)
    const deterministicErrors: readonly ExchangeErrorCode[] = [
      'session_expired',
      'forbidden',
      'not_found',
      'validation',
      'allocation_confirmation_required',
      'allocation_mismatch',
      'item_unavailable',
      'item_reserved',
      'sku_conflict',
      'version_conflict',
      'cost_unknown_pending_decision',
      'boot_exceeds_origin_cost',
      'pending_decision_scope',
      'idempotency_conflict',
      'command_abandoned',
    ]
    for (const code of deterministicErrors) {
      expect(isUncertainExchangeOutcome(code)).toBe(false)
    }

    // Verificação estática do contrato de entrada de confirmação (exige confirmação explícita)
    const sampleConfirm: ConfirmExchangeInput = {
      companyId: 'comp-1',
      idempotencyKey: 'neg03-ex-1',
      exchangeDate: '2026-10-10',
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-a',
          expectedVersion: 2,
          expectedOriginCostBasisCents: cents(100000),
          agreedValueCents: cents(115000),
        },
      ],
      receivedItems: [
        {
          sku: 'GPU-B-001',
          category: 'GPU',
          title: 'RTX 4060 Ti 8GB',
          condition: 'used',
          initialOperationalStatus: 'pending_inspection',
          agreedValueCents: cents(85000),
          listedPriceCents: cents(95000),
        },
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(30000),
        effectiveDate: '2026-10-10',
        paymentMethod: 'pix',
      },
    }
    expect(sampleConfirm.allocationConfirmedByUser).toBe(true)
  })
})
