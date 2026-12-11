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
    expect(breakdown.originTraceability).toEqual({
      kind: 'acquisition',
      originAcquisitionId: 'acq-1',
      originDeliveredItemId: null,
    })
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
      bootCashEntryId: 'ce-boot-ca51',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: receivedAlloc.allocatedOriginCostCents,
          allocatedBootReceivedCents: receivedAlloc.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(90000),
          resaleDeliveryDate: '2026-11-15',
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-sale-ca51',
              saleId: 'sale-ca51',
              amountCents: cents(90000),
              effectiveDate: '2026-11-15',
            },
          ],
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
    expect(resale.cashCollectedByEffectiveMonth).toEqual({
      '2026-10': 30000n,
      '2026-11': 90000n,
    })
    expect(resale.cashEvents).toHaveLength(2)
    expect(resale.closedChainReconciles).toBe(true)
    expect(resale.units[0]).toMatchObject({
      carriedCostBasisCents: cents(70000),
      profitCompetenceYear: 2026,
      profitCompetenceMonth: 11,
      profitRecognizedOnResaleCents: signedCents(20000),
      reconcilesWithUnitFormula: true,
      resaleCashCollectedCents: cents(90000),
      hasSharedKitCashReceipts: false,
    })
    expect(resale.units[0]!.resaleCashReceipts).toEqual([
      {
        cashEntryId: 'ce-sale-ca51',
        saleId: 'sale-ca51',
        amountCents: cents(90000),
        effectiveDate: '2026-11-15',
        effectiveYear: 2026,
        effectiveMonth: 11,
      },
    ])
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
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-pure-profit',
              amountCents: cents(125000),
              effectiveDate: '2026-12-01',
            },
          ],
        },
      ],
    })
    expect(resaleProfit.accumulatedRealizedProfitCents).toBe(21000n)
    expect(resaleProfit.totalCashCollectedCents).toBe(125000n)
    expect(resaleProfit.cashCollectedByEffectiveMonth).toEqual({ '2026-12': 125000n })
    expect(resaleProfit.closedChainReconciles).toBe(true)

    // Revenda com prejuízo e venda a prazo (recebimento parcial em data distinta da entrega)
    const resaleLoss = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: null,
      units: [
        {
          unitLabel: 'GPU Recebida',
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(0),
          resaleNetRevenueCents: signedCents(85000),
          resaleDeliveryDate: '2026-12-01',
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-pure-loss-1',
              amountCents: cents(40000),
              effectiveDate: '2026-12-20',
            },
          ],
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
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-chain-c',
              amountCents: cents(90000),
              effectiveDate: '2026-11-20',
            },
          ],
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
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-ca09-gpu',
              amountCents: cents(170000),
              effectiveDate: '2026-10-22',
            },
          ],
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: null,
          resaleDeliveryDate: null,
          resaleCashReceipts: [],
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
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-ca09-gpu',
              amountCents: cents(170000),
              effectiveDate: '2026-10-22',
            },
          ],
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(22500),
          resaleDeliveryDate: '2026-11-08',
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-ca09-fonte',
              amountCents: cents(22500),
              effectiveDate: '2026-11-08',
            },
          ],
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
    expect(closedResale.cashCollectedByEffectiveMonth).toEqual({
      '2026-10': 225000n, // R$ 550 + R$ 1.700
      '2026-11': 22500n, // R$ 225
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
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-manual-gpu',
              amountCents: cents(170000),
              effectiveDate: '2026-10-22',
            },
          ],
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: fonteB!.allocatedOriginCostCents,
          allocatedBootReceivedCents: fonteB!.allocatedBootReceivedCents,
          resaleNetRevenueCents: signedCents(22500),
          resaleDeliveryDate: '2026-11-08',
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-manual-fonte',
              amountCents: cents(22500),
              effectiveDate: '2026-11-08',
            },
          ],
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

  it('P1.1 · rejeita recebimento efetivo sem data de caixa (sem imputar data de entrega) e aceita revenda a prazo sem recebimento', () => {
    // Data de caixa ausente (null) com valor > 0 deve falhar explicitamente, jamais imputando resaleDeliveryDate
    expect(() =>
      evaluateExchangeChainResaleReconciliation({
        bootEffectiveDate: '2026-10-10',
        units: [
          {
            unitLabel: 'GPU B',
            allocatedOriginCostCents: cents(100000),
            allocatedBootReceivedCents: cents(30000),
            resaleNetRevenueCents: signedCents(90000),
            resaleDeliveryDate: '2026-11-15',
            resaleCashReceipts: [
              {
                cashEntryId: 'ce-missing-date',
                amountCents: cents(90000),
                effectiveDate: null,
              },
            ],
          },
        ],
      }),
    ).toThrow(/data efetiva de caixa comprovada/i)

    // Data de caixa em branco também é rejeitada sem imputação
    expect(() =>
      evaluateExchangeChainResaleReconciliation({
        bootEffectiveDate: null,
        units: [
          {
            unitLabel: 'GPU B',
            allocatedOriginCostCents: cents(100000),
            allocatedBootReceivedCents: cents(0),
            resaleNetRevenueCents: signedCents(110000),
            resaleDeliveryDate: '2026-11-15',
            resaleCashReceipts: [
              {
                amountCents: cents(50000),
                effectiveDate: '   ',
              },
            ],
          },
        ],
      }),
    ).toThrow(/data efetiva de caixa comprovada/i)

    // Revenda a prazo (sem recebimento efetivo ainda): lucro na competência da entrega, zero caixa e nenhum evento inventado
    const creditSaleNoReceipts = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      bootCashEntryId: 'ce-boot-only',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(30000),
          resaleNetRevenueCents: signedCents(90000),
          resaleDeliveryDate: '2026-11-15',
          resaleCashReceipts: [],
        },
      ],
    })
    expect(creditSaleNoReceipts.profitByCompetenceMonth).toEqual({ '2026-11': 20000n })
    expect(creditSaleNoReceipts.totalCashCollectedCents).toBe(30000n)
    expect(creditSaleNoReceipts.cashCollectedByEffectiveMonth).toEqual({ '2026-10': 30000n })
    expect(creditSaleNoReceipts.cashEvents).toHaveLength(1)
    expect(creditSaleNoReceipts.cashEvents[0]).toMatchObject({
      kind: 'exchange_boot_receipt',
      effectiveDate: '2026-10-10',
      amountCents: cents(30000),
    })
    expect(creditSaleNoReceipts.units[0]!.resaleCashCollectedCents).toBe(cents(0))
    expect(creditSaleNoReceipts.units[0]!.resaleCashReceipts).toEqual([])
  })

  it('P1.1 · preserva múltiplas parcelas em meses distintos sem forçar data única agregada e separa competência do lucro de caixa efetivo', () => {
    // Troca em 2026-10 (volta R$ 300 em 2026-10-10); revenda entregue em 2026-10-28 por R$ 900,
    // recebida em duas parcelas reais em meses distintos (R$ 500 em 2026-11-05 e R$ 400 em 2026-12-10)
    const multiInstallment = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      bootCashEntryId: 'ce-boot-1',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(30000),
          resaleNetRevenueCents: signedCents(90000),
          resaleDeliveryDate: '2026-10-28',
          resaleCashReceipts: [
            {
              cashEntryId: 'ce-parcela-1',
              saleId: 'sale-parcelada-1',
              amountCents: cents(50000),
              effectiveDate: '2026-11-05',
            },
            {
              cashEntryId: 'ce-parcela-2',
              saleId: 'sale-parcelada-1',
              amountCents: cents(40000),
              effectiveDate: '2026-12-10',
            },
          ],
        },
      ],
    })

    // Competência do lucro pertence exclusivamente ao mês da entrega (2026-10)
    expect(multiInstallment.profitByCompetenceMonth).toEqual({ '2026-10': 20000n })
    // Caixa efetivo preserva os três movimentos nos seus meses reais (2026-10, 2026-11 e 2026-12)
    expect(multiInstallment.cashCollectedByEffectiveMonth).toEqual({
      '2026-10': 30000n,
      '2026-11': 50000n,
      '2026-12': 40000n,
    })
    expect(multiInstallment.totalCashCollectedCents).toBe(120000n)
    expect(multiInstallment.units[0]!.resaleCashCollectedCents).toBe(cents(90000))
    expect(multiInstallment.units[0]!.resaleCashReceipts.map((r) => r.effectiveDate)).toEqual([
      '2026-11-05',
      '2026-12-10',
    ])
    expect(multiInstallment.cashEvents.map((e) => ({ kind: e.kind, date: e.effectiveDate, amount: e.amountCents }))).toEqual([
      { kind: 'exchange_boot_receipt', date: '2026-10-10', amount: cents(30000) },
      { kind: 'sale_receipt', date: '2026-11-05', amount: cents(50000) },
      { kind: 'sale_receipt', date: '2026-12-10', amount: cents(40000) },
    ])
    expect(multiInstallment.closedChainReconciles).toBe(true)
  })

  it('P1.1 · deduplica movimentos compartilhados de venda em kit por cashEntryId sem dobrar caixa da linhagem', () => {
    // GPU B e Fonte B (da troca CA-09) revendidas juntas no mesmo kit (sale-kit-1),
    // pago em duas parcelas (R$ 1.000 em 2026-11-10 e R$ 925 em 2026-12-10)
    const kitReceipts = [
      {
        cashEntryId: 'ce-kit-p1',
        saleId: 'sale-kit-1',
        amountCents: cents(100000),
        effectiveDate: '2026-11-10',
      },
      {
        cashEntryId: 'ce-kit-p2',
        saleId: 'sale-kit-1',
        amountCents: cents(92500),
        effectiveDate: '2026-12-10',
      },
    ] as const

    const kitReconciliation = evaluateExchangeChainResaleReconciliation({
      bootEffectiveDate: '2026-10-10',
      bootCashEntryId: 'ce-boot-kit',
      units: [
        {
          unitLabel: 'GPU B',
          allocatedOriginCostCents: cents(133333),
          allocatedBootReceivedCents: cents(48889),
          resaleNetRevenueCents: signedCents(170000),
          resaleDeliveryDate: '2026-11-10',
          resaleCashReceipts: kitReceipts,
        },
        {
          unitLabel: 'Fonte B',
          allocatedOriginCostCents: cents(16667),
          allocatedBootReceivedCents: cents(6111),
          resaleNetRevenueCents: signedCents(22500),
          resaleDeliveryDate: '2026-11-10',
          resaleCashReceipts: kitReceipts,
        },
      ],
    })

    // Caixa consolidado conta volta (550) + parcela 1 (1.000) + parcela 2 (925) = R$ 2.475,00 (nunca R$ 4.400,00)
    expect(kitReconciliation.totalCashCollectedCents).toBe(247500n)
    expect(kitReconciliation.cashCollectedByEffectiveMonth).toEqual({
      '2026-10': 55000n,
      '2026-11': 100000n,
      '2026-12': 92500n,
    })
    expect(kitReconciliation.cashEvents).toHaveLength(3)
    expect(kitReconciliation.cashEvents[1]!.relatedUnitLabels).toEqual(['GPU B', 'Fonte B'])
    expect(kitReconciliation.cashEvents[2]!.relatedUnitLabels).toEqual(['GPU B', 'Fonte B'])
    expect(kitReconciliation.units[0]!.hasSharedKitCashReceipts).toBe(true)
    expect(kitReconciliation.units[1]!.hasSharedKitCashReceipts).toBe(true)
    expect(kitReconciliation.accumulatedRealizedProfitCents).toBe(97500n)
    expect(kitReconciliation.closedChainReconciles).toBe(true)

    // Divergência de valor/data para o mesmo cashEntryId compartilhado é rejeitada
    expect(() =>
      evaluateExchangeChainResaleReconciliation({
        bootEffectiveDate: null,
        units: [
          {
            unitLabel: 'GPU B',
            allocatedOriginCostCents: cents(50000),
            allocatedBootReceivedCents: cents(0),
            resaleNetRevenueCents: signedCents(60000),
            resaleDeliveryDate: '2026-11-10',
            resaleCashReceipts: [
              { cashEntryId: 'ce-dup', saleId: 'sale-kit', amountCents: cents(80000), effectiveDate: '2026-11-10' },
            ],
          },
          {
            unitLabel: 'Fonte B',
            allocatedOriginCostCents: cents(10000),
            allocatedBootReceivedCents: cents(0),
            resaleNetRevenueCents: signedCents(20000),
            resaleDeliveryDate: '2026-11-10',
            resaleCashReceipts: [
              { cashEntryId: 'ce-dup', saleId: 'sale-kit', amountCents: cents(79999), effectiveDate: '2026-11-10' },
            ],
          },
        ],
      }),
    ).toThrow(/dados conflitantes/i)
  })

  it('P1.2 · exige origem de aquisição conhecida e idêntica em troca múltipla (rejeita dois nulos) e preserva 1:1 com custo conhecido rastreável à unidade entregue', () => {
    // 1. Troca 2:1 com dois originAcquisitionId = null NÃO pode tratá-los como um único lote
    const twoNullOrigins = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'legacy-1',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: cents(50000),
          directCostCents: cents(0),
          agreedValueCents: cents(60000),
        },
        {
          itemId: 'legacy-2',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: cents(40000),
          directCostCents: cents(0),
          agreedValueCents: cents(50000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(110000) }],
      boot: { kind: 'none' },
    })
    expect(twoNullOrigins.ok).toBe(false)
    if (!twoNullOrigins.ok) {
      expect(
        twoNullOrigins.issues.some(
          (i) =>
            i.reason === 'unknown_origin_acquisition_for_multi_exchange_pending_d07' &&
            i.pendingDecisionId === 'D-07',
        ),
      ).toBe(true)
    }

    // 2. Troca 2:1 misturando origem conhecida e nula também é bloqueada
    const mixedKnownAndNull = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'acq-item-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(50000),
          directCostCents: cents(0),
          agreedValueCents: cents(60000),
        },
        {
          itemId: 'legacy-item-2',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: cents(40000),
          directCostCents: cents(0),
          agreedValueCents: cents(50000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(110000) }],
      boot: { kind: 'none' },
    })
    expect(mixedKnownAndNull.ok).toBe(false)
    if (!mixedKnownAndNull.ok) {
      expect(
        mixedKnownAndNull.issues.some(
          (i) => i.reason === 'unknown_origin_acquisition_for_multi_exchange_pending_d07',
        ),
      ).toBe(true)
    }

    // 3. Troca 1:2 com unidade entregue de origem nula (troca múltipla) também é bloqueada
    const oneToTwoNullOrigin = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'legacy-only',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(120000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(80000) }, { agreedValueCents: cents(40000) }],
      boot: { kind: 'none' },
    })
    expect(oneToTwoNullOrigin.ok).toBe(false)
    if (!oneToTwoNullOrigin.ok) {
      expect(
        oneToTwoNullOrigin.issues.some(
          (i) => i.reason === 'unknown_origin_acquisition_for_multi_exchange_pending_d07',
        ),
      ).toBe(true)
    }

    // 4. Troca múltipla (2:1) com origem de aquisição conhecida e comum passa com rastreabilidade à aquisição
    const commonKnownOrigin = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'pc-part-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-common-1',
          allocatedCostCents: cents(70000),
          directCostCents: cents(0),
          agreedValueCents: cents(80000),
        },
        {
          itemId: 'pc-part-2',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-common-1',
          allocatedCostCents: cents(30000),
          directCostCents: cents(0),
          agreedValueCents: cents(40000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(120000) }],
      boot: { kind: 'none' },
    })
    expect(commonKnownOrigin.ok).toBe(true)
    if (commonKnownOrigin.ok) {
      expect(commonKnownOrigin.breakdown.preservedOriginAcquisitionId).toBe('acq-common-1')
      expect(commonKnownOrigin.breakdown.originTraceability).toEqual({
        kind: 'acquisition',
        originAcquisitionId: 'acq-common-1',
        originDeliveredItemId: null,
      })
    }

    // 5. Troca 1:1 com originAcquisitionId = null e custo conhecido é preservada sem inventar aquisição
    const oneToOneNullOrigin = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: 'gpu-legacy-1',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: cents(80000),
          directCostCents: cents(5000),
          agreedValueCents: cents(95000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(75000) }],
      boot: {
        kind: 'received_now',
        amountCents: cents(20000),
        effectiveDate: '2026-10-10',
      },
    })
    expect(oneToOneNullOrigin.ok).toBe(true)
    if (oneToOneNullOrigin.ok) {
      expect(oneToOneNullOrigin.breakdown.isOneToOne).toBe(true)
      expect(oneToOneNullOrigin.breakdown.preservedOriginAcquisitionId).toBeNull()
      expect(oneToOneNullOrigin.breakdown.originTraceability).toEqual({
        kind: 'delivered_item_only',
        originAcquisitionId: null,
        originDeliveredItemId: 'gpu-legacy-1',
      })
      expect(oneToOneNullOrigin.breakdown.carriedCostBasisTotalCents).toBe(cents(65000))
    }

    // 6. Troca 1:1 com originAcquisitionId = null E custo nulo continua bloqueada
    const oneToOneNullOriginUnknownCost = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      deliveredItems: [
        {
          itemId: 'gpu-legacy-unknown-cost',
          operationalStatus: 'available',
          originAcquisitionId: null,
          allocatedCostCents: null,
          directCostCents: cents(0),
          agreedValueCents: cents(95000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(95000) }],
      boot: { kind: 'none' },
    })
    expect(oneToOneNullOriginUnknownCost.ok).toBe(false)
    if (!oneToOneNullOriginUnknownCost.ok) {
      expect(
        oneToOneNullOriginUnknownCost.issues.some(
          (i) => i.reason === 'unknown_origin_cost_pending_decision',
        ),
      ).toBe(true)
    }
  })

  it('valida data futura pelo businessDate, bloqueia saída anterior à entrada conhecida sem pressupor entrada ausente e mantém data da volta independente', () => {
    // 1. Data da troca futura em relação ao businessDate da empresa é rejeitada
    const futureExchange = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-12',
      businessDate: '2026-10-11',
      deliveredItems: [
        {
          itemId: 'gpu-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          entryDate: '2026-10-01',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(100000) }],
      boot: { kind: 'none' },
    })
    expect(futureExchange.ok).toBe(false)
    if (!futureExchange.ok) {
      expect(futureExchange.issues.some((i) => /futura/i.test(i.message))).toBe(true)
    }

    // 2. Data efetiva da volta futura em relação ao businessDate é rejeitada
    const futureBoot = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-10',
      businessDate: '2026-10-11',
      deliveredItems: [
        {
          itemId: 'gpu-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          entryDate: '2026-10-01',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(70000) }],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: '2026-10-12' },
    })
    expect(futureBoot.ok).toBe(false)
    if (!futureBoot.ok) {
      expect(futureBoot.issues.some((i) => /volta.*futura/i.test(i.message))).toBe(true)
    }

    // 3. Saída anterior à data de entrada conhecida é rejeitada
    const exitBeforeEntry = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-05',
      businessDate: '2026-10-11',
      deliveredItems: [
        {
          itemId: 'gpu-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          entryDate: '2026-10-08',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(100000) }],
      boot: { kind: 'none' },
    })
    expect(exitBeforeEntry.ok).toBe(false)
    if (!exitBeforeEntry.ok) {
      expect(exitBeforeEntry.issues.some((i) => /anterior à data de entrada conhecida/i.test(i.message))).toBe(true)
    }

    // 4. Entrada ausente (null) não é pressuposta; data efetiva da volta independente (anterior ou posterior à troca até businessDate) é aceita
    const independentBootAndNullEntry = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-09',
      businessDate: '2026-10-11',
      deliveredItems: [
        {
          itemId: 'gpu-null-entry',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          entryDate: null,
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(70000) }],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: '2026-10-11' },
    })
    expect(independentBootAndNullEntry.ok).toBe(true)
    if (independentBootAndNullEntry.ok) {
      expect(independentBootAndNullEntry.breakdown.exchangeDate).toBe('2026-10-09')
      expect(independentBootAndNullEntry.breakdown.bootEffectiveDate).toBe('2026-10-11')
    }

    // 5. Volta recebida com data ausente/em branco é rejeitada (nunca inferida da exchangeDate)
    const missingBootDate = evaluateExchangeBreakdown({
      exchangeDate: '2026-10-09',
      businessDate: '2026-10-11',
      deliveredItems: [
        {
          itemId: 'gpu-1',
          operationalStatus: 'available',
          originAcquisitionId: 'acq-1',
          allocatedCostCents: cents(100000),
          directCostCents: cents(0),
          agreedValueCents: cents(100000),
        },
      ],
      receivedItems: [{ agreedValueCents: cents(70000) }],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: '' },
    })
    expect(missingBootDate.ok).toBe(false)
    if (!missingBootDate.ok) {
      expect(missingBootDate.issues.some((i) => /data efetiva de caixa é obrigatória/i.test(i.message))).toBe(true)
    }
  })
})
