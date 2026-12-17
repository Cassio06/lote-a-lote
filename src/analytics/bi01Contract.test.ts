import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type MoneyCents } from '../domain/contracts'
import type { SignedMoneyCents } from '../domain/sales'
import type { ManagerialMonthlyResultSlice } from '../finance/types'
import {
  AnalyticsQueryValidationError,
  BI01_CONTRACT_VERSION,
  BI01_PENDING_POLICIES_SNAPSHOT,
  areMonthlyAnalyticsQueriesEqual,
  buildAcquisitionOriginRollups,
  buildLegacyMonthlyAnalytics,
  buildOperationalAdjustmentViaNeg04Preview,
  buildOperationalMonthlyAnalytics,
  buildReconciledAnalyticsUnavailable,
  buildUnitOriginDetail,
  comparePartialMonthFractions,
  computeAggregateRatioPercent,
  createDefaultMonthlyAnalyticsQuery,
  evaluateLegacyCostBasisState,
  isCompetencePastForBusinessDate,
  isCompetencePastInTimezone,
  reconcileMonthlyPointWithNeg04Slice,
  resolveBusinessDateInTimezone,
  toOperationalAdjustmentFromNeg04,
  toOperationalCashEntryFromFinance,
  toOperationalChargeRecoveryFromNeg04,
  toOperationalDisposalFromNeg04,
  toOperationalSaleUnitRecord,
  validateMonthlyAnalyticsQuery,
  type ExplicitPeriodClosingState,
  type LegacyMonthlySaleRecord,
  type OperationalCashEntryRecord,
  type OperationalDisposalRecord,
  type OperationalSaleUnitRecord,
} from './index'

function cents(value: number): MoneyCents {
  return parseMoneyCents(value)
}

function signedCents(value: number): SignedMoneyCents {
  return parseMoneyCents(value, { allowNegative: true })
}

const SYNTHETIC_COMPANY_ID = '11111111-1111-4111-8111-111111111111'
const SYNTHETIC_SHA256 = 'a'.repeat(64)

it('FIN-02 · mês só com movimentos do titular altera o caixa sem atividade operacional ou lacunas', () => {
  const report = buildOperationalMonthlyAnalytics({
    companyId: SYNTHETIC_COMPANY_ID, businessDate: '2026-06-20', timezone: 'America/Sao_Paulo', saleUnits: [],
    cashEntries: [
      { cashEntryId: '1', effectiveDate: '2026-05-02', direction: 'outflow', origin: 'owner_withdrawal', amountCents: cents(80000) },
      { cashEntryId: '2', effectiveDate: '2026-05-02', direction: 'inflow', origin: 'owner_contribution', amountCents: cents(50000) },
      { cashEntryId: '3', effectiveDate: '2026-05-02', direction: 'inflow', origin: 'owner_withdrawal_reversal', amountCents: cents(80000) },
      { cashEntryId: '4', effectiveDate: '2026-05-02', direction: 'outflow', origin: 'owner_contribution_reversal', amountCents: cents(50000) },
    ],
  }, { source: 'operational', startMonth: '2026-05', endMonth: '2026-05' })
  expect(report.competenceSeries[0]?.coverageStatus).toBe('no_data')
  expect(report.cashSeries).toMatchObject({ status: 'available', totalEntryCount: 4, totalNetCashFlowCents: 0n,
    unattributedCash: { entryCount: 0 } })
})

function makeUnit(
  overrides: Partial<OperationalSaleUnitRecord> & {
    readonly saleId: string
    readonly saleLineId: string
    readonly itemId: string
    readonly deliveryDate: string
    readonly competenceYear: number
    readonly competenceMonth: number
  },
): OperationalSaleUnitRecord {
  const gross = overrides.grossAmountCents ?? cents(1500_00)
  const discount = overrides.discountAmountCents ?? cents(0)
  const charged = overrides.chargedAmountCents ?? cents(gross - discount)
  const fee = overrides.feeAmountCents ?? cents(0)
  const freight = overrides.sellerFreightAmountCents ?? cents(0)
  const netRev = overrides.netRevenueAmountCents ?? signedCents(charged - fee - freight)
  const costState = overrides.costState ?? 'known'
  const allocated =
    overrides.allocatedCostCents !== undefined
      ? overrides.allocatedCostCents
      : costState === 'known'
        ? cents(1000_00)
        : null
  const direct = overrides.directCostCents ?? cents(0)
  const totalCost =
    overrides.totalCostCents !== undefined
      ? overrides.totalCostCents
      : costState === 'known' && allocated !== null
        ? cents(allocated + direct)
        : null
  const profit =
    overrides.profitCents !== undefined
      ? overrides.profitCents
      : totalCost !== null
        ? signedCents(netRev - totalCost)
        : null

  return {
    sku: `SKU-${overrides.itemId}`,
    title: `Peça sintética ${overrides.itemId}`,
    category: 'GPU',
    condition: 'used',
    itemCycleNumber: 1,
    salesChannel: 'direct_local',
    originAcquisitionId: 'acq-default',
    originAcquisitionTitle: 'Lote Sintético Padrão',
    originAcquisitionCompetenceDate: '2026-01-10',
    originExchangeId: null,
    costOrigin:
      costState === 'unknown'
        ? 'unknown'
        : direct > 0
          ? 'acquisition_plus_direct_costs'
          : 'acquisition_allocation',
    ...overrides,
    grossAmountCents: gross,
    discountAmountCents: discount,
    chargedAmountCents: charged,
    feeAmountCents: fee,
    sellerFreightAmountCents: freight,
    netRevenueAmountCents: netRev,
    costState,
    allocatedCostCents: allocated,
    directCostCents: direct,
    totalCostCents: totalCost,
    profitCents: profit,
  }
}

describe('BI-01 · Contrato tipado e funções puras', () => {
  describe('CA-50 · Peças do mesmo PC vendidas em meses distintos com caixa separado', () => {
    it('apura R$ 500 em março, R$ 1.000 em abril e R$ 1.500 acumulados na aquisição sem redistribuir pela data do caixa', () => {
      const pcAcquisitionId = 'acq-pc-gamer-sintetico'

      // Peça 1 (GPU do PC): vendida em março/2026 -> receita líquida R$ 1.500, custo R$ 950 + R$ 50 direto = R$ 1.000 -> lucro R$ 500
      const gpuUnit = makeUnit({
        saleId: 'sale-mar-01',
        saleLineId: 'line-mar-gpu',
        itemId: 'item-pc-gpu',
        sku: 'PC01-GPU',
        title: 'RTX 4060 Ti 8GB (PC Sintético 01)',
        category: 'GPU',
        deliveryDate: '2026-03-12',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: pcAcquisitionId,
        originAcquisitionTitle: 'PC Gamer Sintético 01',
        originAcquisitionCompetenceDate: '2026-02-15',
        grossAmountCents: cents(1500_00),
        allocatedCostCents: cents(950_00),
        directCostCents: cents(50_00),
        totalCostCents: cents(1000_00),
        profitCents: signedCents(500_00),
      })

      // Peça 2 (Kit CPU+Placa-mãe do mesmo PC): vendida em abril/2026 -> receita líquida R$ 2.500, custo R$ 1.500 -> lucro R$ 1.000
      const cpuKitUnit = makeUnit({
        saleId: 'sale-apr-01',
        saleLineId: 'line-apr-cpu',
        itemId: 'item-pc-cpu',
        sku: 'PC01-CPU',
        title: 'Ryzen 7 + B550 (PC Sintético 01)',
        category: 'CPU',
        deliveryDate: '2026-04-08',
        competenceYear: 2026,
        competenceMonth: 4,
        originAcquisitionId: pcAcquisitionId,
        originAcquisitionTitle: 'PC Gamer Sintético 01',
        originAcquisitionCompetenceDate: '2026-02-15',
        grossAmountCents: cents(2500_00),
        allocatedCostCents: cents(1500_00),
        directCostCents: cents(0),
        totalCostCents: cents(1500_00),
        profitCents: signedCents(1000_00),
      })

      // Caixa efetivo em meses completamente distintos da entrega (compra em fev, recebimentos em mai e jun)
      const cashEntries: readonly OperationalCashEntryRecord[] = [
        {
          cashEntryId: 'cash-buy-pc',
          effectiveDate: '2026-02-20',
          direction: 'outflow',
          origin: 'acquisition_supplier',
          amountCents: cents(2450_00),
          originAcquisitionId: pcAcquisitionId,
        },
        {
          cashEntryId: 'cash-repair-gpu',
          effectiveDate: '2026-02-25',
          direction: 'outflow',
          origin: 'direct_item_cost',
          amountCents: cents(50_00),
          originAcquisitionId: pcAcquisitionId,
          originItemId: 'item-pc-gpu',
        },
        {
          cashEntryId: 'cash-rcpt-mar-sale',
          effectiveDate: '2026-05-15',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: cents(1500_00),
          originSaleId: 'sale-mar-01',
        },
        {
          cashEntryId: 'cash-rcpt-apr-sale',
          effectiveDate: '2026-06-10',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: cents(2500_00),
          originSaleId: 'sale-apr-01',
        },
      ]

      const closings: readonly ExplicitPeriodClosingState[] = [
        {
          competenceYear: 2026,
          competenceMonth: 3,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-04-02T12:00:00Z',
          zeroActivityVerified: false,
        },
        {
          competenceYear: 2026,
          competenceMonth: 4,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-05-02T12:00:00Z',
          zeroActivityVerified: false,
        },
      ]

      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-06-20',
          timezone: 'America/Sao_Paulo',
          saleUnits: [gpuUnit, cpuKitUnit],
          cashEntries,
          periodClosings: closings,
        },
        {
          source: 'operational',
          startMonth: '2026-02',
          endMonth: '2026-06',
        },
      )

      expect(report.contractVersion).toBe(BI01_CONTRACT_VERSION)

      const byKey = new Map(report.competenceSeries.map((p) => [p.competenceKey, p]))
      const feb = byKey.get('2026-02')!
      const mar = byKey.get('2026-03')!
      const apr = byKey.get('2026-04')!
      const may = byKey.get('2026-05')!
      const jun = byKey.get('2026-06')!

      // Competência: março R$ 500, abril R$ 1.000; meses apenas com caixa ficam sem dados de venda (nunca zero inferido)
      expect(feb.coverageStatus).toBe('no_data')
      expect(feb.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })

      expect(mar.coverageStatus).toBe('complete')
      expect(mar.realizedProfit).toEqual({ status: 'available', value: 500_00n })
      expect(mar.recognizedCost).toEqual({ status: 'available', value: 1000_00n })
      expect(mar.originRefs.acquisitionIds).toEqual([pcAcquisitionId])
      expect(mar.originRefs.saleLineIds).toEqual(['line-mar-gpu'])

      expect(apr.coverageStatus).toBe('complete')
      expect(apr.realizedProfit).toEqual({ status: 'available', value: 1000_00n })
      expect(apr.recognizedCost).toEqual({ status: 'available', value: 1500_00n })
      expect(apr.originRefs.saleLineIds).toEqual(['line-apr-cpu'])

      expect(may.coverageStatus).toBe('no_data')
      expect(may.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })
      expect(jun.coverageStatus).toBe('no_data')

      // Acumulado da aquisição: R$ 1.500 com detalhamento por competência e por unidade
      expect(report.acquisitionRollups).toHaveLength(1)
      const rollup = report.acquisitionRollups[0]!
      expect(rollup.originAcquisitionId).toBe(pcAcquisitionId)
      expect(rollup.soldUnitCount).toBe(2)
      expect(rollup.costCoverage).toBe('complete')
      expect(rollup.totalNetRevenueCents).toBe(4000_00n)
      expect(rollup.totalRecognizedCost).toEqual({ status: 'available', value: 2500_00n })
      expect(rollup.accumulatedRealizedProfit).toEqual({ status: 'available', value: 1500_00n })
      expect(rollup.byCompetenceMonth).toHaveLength(2)
      expect(rollup.byCompetenceMonth[0]!.competenceKey).toBe('2026-03')
      expect(rollup.byCompetenceMonth[0]!.realizedProfit).toEqual({
        status: 'available',
        value: 500_00n,
      })
      expect(rollup.byCompetenceMonth[1]!.competenceKey).toBe('2026-04')
      expect(rollup.byCompetenceMonth[1]!.realizedProfit).toEqual({
        status: 'available',
        value: 1000_00n,
      })
      expect(rollup.unitOrigins.map((u) => u.saleLineId)).toEqual(['line-mar-gpu', 'line-apr-cpu'])
      expect(rollup.capitalRecoveryPolicy).toBe('deferred_to_bi03_d22')

      // Série de caixa estritamente separada, obedecendo datas efetivas (fev saída, mai/jun entradas)
      expect(report.cashSeries.status).toBe('available')
      if (report.cashSeries.status !== 'available') {
        throw new Error('Esperava cashSeries available.')
      }
      expect(report.cashSeries.cashWindow).toEqual({
        kind: 'query_period',
        startMonth: '2026-02',
        endMonth: '2026-06',
      })
      const cashByKey = new Map(report.cashSeries.byMonth.map((c) => [c.competenceKey, c]))
      expect(cashByKey.get('2026-02')!.outflowsCents).toBe(2500_00n)
      expect(cashByKey.get('2026-02')!.inflowsCents).toBe(0n)
      expect(cashByKey.get('2026-03')!.entryCount).toBe(0)
      expect(cashByKey.get('2026-04')!.entryCount).toBe(0)
      expect(cashByKey.get('2026-05')!.inflowsCents).toBe(1500_00n)
      expect(cashByKey.get('2026-06')!.inflowsCents).toBe(2500_00n)
      expect(report.cashSeries.totalNetCashFlowCents).toBe(1500_00n)
      expect(rollup.attributedCash).toEqual({
        status: 'available',
        cashWindow: {
          kind: 'query_period',
          startMonth: '2026-02',
          endMonth: '2026-06',
        },
        inflowsCents: 4000_00n,
        outflowsCents: 2500_00n,
        netCashCents: 1500_00n,
        cashEntryIds: [
          'cash-buy-pc',
          'cash-rcpt-apr-sale',
          'cash-rcpt-mar-sale',
          'cash-repair-gpu',
        ],
        unattributedMixedSaleCashInflowsCents: 0n,
        unattributedMixedSaleCashOutflowsCents: 0n,
        unattributedMixedSaleCashEntryIds: [],
        capitalRecoveryPolicy: 'deferred_to_bi03_d22',
      })
    })

    it('impede dupla contagem de custo para o mesmo ciclo da unidade, permitindo ciclo 2 após devolução (NEG-04)', () => {
      const cycle1 = makeUnit({
        saleId: 'sale-1',
        saleLineId: 'line-1',
        itemId: 'item-gpu-01',
        itemCycleNumber: 1,
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
      })
      const duplicateCycle1 = makeUnit({
        saleId: 'sale-2',
        saleLineId: 'line-2',
        itemId: 'item-gpu-01',
        itemCycleNumber: 1,
        deliveryDate: '2026-04-10',
        competenceYear: 2026,
        competenceMonth: 4,
      })

      expect(() =>
        buildOperationalMonthlyAnalytics(
          {
            companyId: SYNTHETIC_COMPANY_ID,
            businessDate: '2026-04-20',
            timezone: 'America/Sao_Paulo',
            saleUnits: [cycle1, duplicateCycle1],
          },
          { source: 'operational', startMonth: '2026-03', endMonth: '2026-04' },
        ),
      ).toThrow(/Ciclo vendido duplicado/)

      // Ciclo 2 (revenda legítima após devolução física em NEG-04) é aceito normalmente
      const cycle2 = makeUnit({
        saleId: 'sale-2',
        saleLineId: 'line-2',
        itemId: 'item-gpu-01',
        itemCycleNumber: 2,
        deliveryDate: '2026-04-15',
        competenceYear: 2026,
        competenceMonth: 4,
        allocatedCostCents: cents(1000_00),
        directCostCents: cents(80_00),
        totalCostCents: cents(1080_00),
        grossAmountCents: cents(1600_00),
        profitCents: signedCents(520_00),
      })

      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-20',
          timezone: 'America/Sao_Paulo',
          saleUnits: [cycle1, cycle2],
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-04' },
      )
      expect(report.unitOrigins).toHaveLength(2)
      expect(report.unitOrigins.map((u) => u.itemCycleNumber)).toEqual([1, 2])
    })
  })

  describe('CA-36 · Reaproveitamento direto da NEG-04 para estornos, sinal reaproveitado, caixa e recuperação', () => {
    it('reconcilia integralmente venda em março, estorno/devolução em abril (via NEG-04), caixa real e recuperação em maio', () => {
      // Venda em março (convertida de reserva cujo sinal de R$ 500 entrou no caixa em fevereiro)
      const saleUnit = makeUnit({
        saleId: 'sale-ca36',
        saleLineId: 'line-ca36',
        itemId: 'item-ca36',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: 'acq-ca36',
        grossAmountCents: cents(1500_00),
        discountAmountCents: cents(0),
        chargedAmountCents: cents(1500_00),
        feeAmountCents: cents(100_00),
        sellerFreightAmountCents: cents(0),
        netRevenueAmountCents: signedCents(1400_00),
        allocatedCostCents: cents(1000_00),
        directCostCents: cents(0),
        totalCostCents: cents(1000_00),
        profitCents: signedCents(400_00),
      })

      // Estorno / devolução física em abril construído diretamente pela função da NEG-04 (computeSaleAdjustmentPreview)
      // Cliente pagou R$ 500 (sinal em fev) + R$ 600 (recebimento em abr com R$ 100 retido de taxa) = R$ 1.100; saldo de R$ 400 cancelado sem caixa.
      const adjustment = buildOperationalAdjustmentViaNeg04Preview({
        adjustmentId: 'adj-ca36-apr',
        saleId: 'sale-ca36',
        reason: 'Devolução sintética CA-36',
        adjustmentKind: 'physical_return',
        effectiveDate: '2026-04-18',
        saleChargedAmountCents: cents(1500_00),
        totalReceivableSettledCents: cents(1100_00),
        priorCancelledReceivableCents: cents(0),
        priorAdjustedRevenueTotalCents: cents(0),
        originAcquisitionIdBySaleLineId: { 'line-ca36': 'acq-ca36' },
        lines: [
          {
            saleLineId: 'line-ca36',
            itemId: 'item-ca36',
            originalChargedAmountCents: cents(1500_00),
            alreadyAdjustedRevenueCents: cents(0),
            alreadyPhysicallyReturned: false,
            originalTotalCostCents: cents(1000_00),
            physicalReturn: true,
            revenueAdjustmentCents: cents(1500_00),
          },
        ],
      })

      expect(adjustment.cancelledReceivableCents).toBe(400_00)
      expect(adjustment.reintegratedCostCents).toBe(1000_00)
      expect(adjustment.profitImpactCents).toBe(-500_00)

      const cashEntries: readonly OperationalCashEntryRecord[] = [
        // Sinal da reserva em fevereiro — entra no caixa em fev, nunca gera receita ou lucro em fev
        {
          cashEntryId: 'cash-dep-feb',
          effectiveDate: '2026-02-20',
          direction: 'inflow',
          origin: 'reservation_receipt',
          amountCents: cents(500_00),
          originReservationId: 'res-ca36',
        },
        // Recebimento líquido de abril (R$ 600 bruto - R$ 100 taxa retida = R$ 500 caixa)
        {
          cashEntryId: 'cash-rcpt-apr',
          effectiveDate: '2026-04-05',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: cents(500_00),
          originSaleId: 'sale-ca36',
          saleReceiptId: 'rcpt-ca36',
        },
        // Reembolso efetivo ao cliente em abril (R$ 500 sinal + R$ 600 recebimento = R$ 1.100)
        {
          cashEntryId: 'cash-ref-apr',
          effectiveDate: '2026-04-20',
          direction: 'outflow',
          origin: 'sale_refund',
          amountCents: cents(1100_00),
          originSaleId: 'sale-ca36',
          saleRefundId: 'refund-ca36',
        },
        // Recuperação documentada da taxa em maio
        {
          cashEntryId: 'cash-rec-may',
          effectiveDate: '2026-05-02',
          direction: 'inflow',
          origin: 'sale_charge_recovery',
          amountCents: cents(100_00),
          originSaleId: 'sale-ca36',
          saleChargeRecoveryId: 'rec-ca36',
        },
      ]

      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-05-15',
          timezone: 'America/Sao_Paulo',
          saleUnits: [saleUnit],
          adjustments: [adjustment],
          chargeRecoveries: [
            {
              recoveryId: 'rec-ca36',
              saleId: 'sale-ca36',
              chargeId: 'chg-fee-ca36',
              chargeKind: 'sale_fee',
              effectiveDate: '2026-05-02',
              competenceYear: 2026,
              competenceMonth: 5,
              amountCents: cents(100_00),
              reason: 'Crédito de taxa estornada pelo marketplace',
              creditReference: 'CRED-2026-05',
            },
          ],
          cashEntries,
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 4,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-05-01T12:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 5,
              source: 'operational',
              closingStatus: 'unconfirmed',
              declaredCoverage: 'complete',
              closedAt: null,
              zeroActivityVerified: false,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-02', endMonth: '2026-05' },
      )

      const byKey = new Map(report.competenceSeries.map((p) => [p.competenceKey, p]))
      const feb = byKey.get('2026-02')!
      const mar = byKey.get('2026-03')!
      const apr = byKey.get('2026-04')!
      const may = byKey.get('2026-05')!

      // Fevereiro: apenas sinal no caixa -> sem receita ou lucro
      expect(feb.coverageStatus).toBe('no_data')
      expect(feb.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })

      // Março: venda preservada intacta (+R$ 400 lucro)
      expect(mar.realizedProfit).toEqual({ status: 'available', value: 400_00n })
      expect(mar.salesNetRevenueCents).toBe(1400_00n)

      // Abril: ajuste compensatório de devolução (-R$ 500 lucro; taxa de R$ 100 mantida como encargo)
      expect(apr.adjustmentsRevenueImpactCents).toBe(-1500_00n)
      expect(apr.adjustmentsReintegratedCostCents).toBe(1000_00n)
      expect(apr.adjustmentsKnownProfitImpactCents).toBe(-500_00n)
      expect(apr.realizedProfit).toEqual({ status: 'available', value: -500_00n })
      expect(apr.hasNegativeRealizedResult).toBe(true)
      expect(apr.marginPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'non_positive_revenue_denominator',
      })
      expect(apr.roiPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'non_positive_cost_denominator',
      })
      expect(apr.originRefs.adjustmentIds).toEqual(['adj-ca36-apr'])

      // Maio: recuperação documentada de taxa (+R$ 100 lucro) -> acumulado fev..mai = +400 - 500 + 100 = 0
      expect(may.chargeRecoveriesTotalCents).toBe(100_00n)
      expect(may.realizedProfit).toEqual({ status: 'available', value: 100_00n })

      // Reconciliação exata contra fatia de NEG-04 (`query_company_managerial_result`)
      const neg04AprilSlice: ManagerialMonthlyResultSlice = {
        competenceYear: 2026,
        competenceMonth: 4,
        salesNetRevenueCents: 0n,
        salesKnownProfitCents: 0n,
        salesIncompleteCostCount: 0,
        adjustmentsRevenueImpactCents: -1500_00n,
        adjustmentsReintegratedCostCents: 1000_00n,
        adjustmentsKnownProfitImpactCents: -500_00n,
        adjustmentsIncompleteCostCount: 0,
        chargeRecoveriesTotalCents: 0n,
        disposalCount: 0,
        disposalKnownCostCount: 0,
        disposalUnknownCostCount: 0,
        disposalKnownLossCents: 0n,
        netKnownManagerialResultCents: -500_00n,
        hasIncompleteCostCoverage: false,
      }
      expect(reconcileMonthlyPointWithNeg04Slice(apr, neg04AprilSlice)).toEqual({
        reconciled: true,
        discrepancies: [],
      })

      // Caixa separado: fev +500, abr +500 - 1100 = -600, mai +100 -> líquido total = 0
      expect(report.cashSeries.status).toBe('available')
      if (report.cashSeries.status !== 'available') {
        throw new Error('Esperava cashSeries available.')
      }
      const cashByKey = new Map(report.cashSeries.byMonth.map((c) => [c.competenceKey, c]))
      expect(cashByKey.get('2026-02')!.netCashFlowCents).toBe(500_00n)
      expect(cashByKey.get('2026-03')!.entryCount).toBe(0)
      expect(cashByKey.get('2026-04')!.inflowsCents).toBe(500_00n)
      expect(cashByKey.get('2026-04')!.outflowsCents).toBe(1100_00n)
      expect(cashByKey.get('2026-04')!.netCashFlowCents).toBe(-600_00n)
      expect(cashByKey.get('2026-05')!.inflowsCents).toBe(100_00n)
      expect(report.cashSeries.totalNetCashFlowCents).toBe(0n)
    })

    it('incorpora descarte NEG-04 (custo conhecido vs desconhecido) sem criar caixa', () => {
      const disposals: readonly OperationalDisposalRecord[] = [
        {
          eventId: 'disp-known',
          itemId: 'item-broken-1',
          sku: 'SKU-BRK-1',
          title: 'Placa-mãe sem reparo',
          cycleNumber: 1,
          originAcquisitionId: 'acq-disp',
          disposalDate: '2026-03-20',
          competenceYear: 2026,
          competenceMonth: 3,
          costState: 'known',
          managerialLossCents: cents(300_00),
          cashImpactCents: 0,
          reason: 'Defeito sem reparo',
        },
        {
          eventId: 'disp-unknown',
          itemId: 'item-broken-2',
          sku: 'SKU-BRK-2',
          title: 'Fonte sem custo alocado',
          cycleNumber: 1,
          originAcquisitionId: 'acq-disp',
          disposalDate: '2026-04-05',
          competenceYear: 2026,
          competenceMonth: 4,
          costState: 'unknown',
          managerialLossCents: null,
          cashImpactCents: 0,
          reason: 'Dano físico',
        },
      ]

      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-20',
          timezone: 'America/Sao_Paulo',
          saleUnits: [
            makeUnit({
              saleId: 's-mar',
              saleLineId: 'l-mar',
              itemId: 'i-mar',
              deliveryDate: '2026-03-10',
              competenceYear: 2026,
              competenceMonth: 3,
              grossAmountCents: cents(1500_00),
              allocatedCostCents: cents(1000_00),
              profitCents: signedCents(500_00),
            }),
          ],
          disposals,
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 4,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-05-01T12:00:00Z',
              zeroActivityVerified: false,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-04' },
      )

      const mar = report.competenceSeries[0]!
      const apr = report.competenceSeries[1]!

      // Março: +500 venda - 300 perda de descarte = +200, caixa = 0
      expect(mar.disposalKnownLossCents).toBe(300_00n)
      expect(mar.disposalLossCoverage).toBe('complete')
      expect(mar.realizedProfit).toEqual({ status: 'available', value: 200_00n })

      // Abril: apenas descarte com custo desconhecido -> perda indisponível (nunca zero!)
      expect(apr.disposalLossCoverage).toBe('unknown')
      expect(apr.coverageStatus).toBe('partial_cost')
      expect(apr.realizedProfit).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'cost_unknown',
      })
      expect(report.cashSeries.status).toBe('available')
      if (report.cashSeries.status === 'available') {
        expect(report.cashSeries.totalEntryCount).toBe(0)
      }
    })
  })

  describe('CA-37 · Recordes empatados, mês parcial com lucro maior, lacuna e fechamento explícito', () => {
    it('destaca os dois meses fechados empatados, mantém mês parcial fora do recorde e não converte lacuna em zero', () => {
      const units: readonly OperationalSaleUnitRecord[] = [
        // Jan fechado: lucro R$ 800
        makeUnit({
          saleId: 's-jan',
          saleLineId: 'l-jan',
          itemId: 'i-jan',
          deliveryDate: '2026-01-15',
          competenceYear: 2026,
          competenceMonth: 1,
          grossAmountCents: cents(1800_00),
          allocatedCostCents: cents(1000_00),
          profitCents: signedCents(800_00),
        }),
        // Fev fechado: lucro R$ 800 (empate com janeiro)
        makeUnit({
          saleId: 's-feb',
          saleLineId: 'l-feb',
          itemId: 'i-feb',
          deliveryDate: '2026-02-18',
          competenceYear: 2026,
          competenceMonth: 2,
          grossAmountCents: cents(2000_00),
          allocatedCostCents: cents(1200_00),
          profitCents: signedCents(800_00),
        }),
        // Mar sem registros e sem fechamento -> ausência / lacuna
        // Abr em andamento (parcial) com lucro maior: R$ 1.200
        makeUnit({
          saleId: 's-apr',
          saleLineId: 'l-apr',
          itemId: 'i-apr',
          deliveryDate: '2026-04-10',
          competenceYear: 2026,
          competenceMonth: 4,
          grossAmountCents: cents(2200_00),
          allocatedCostCents: cents(1000_00),
          profitCents: signedCents(1200_00),
        }),
      ]

      const closings: readonly ExplicitPeriodClosingState[] = [
        {
          competenceYear: 2026,
          competenceMonth: 1,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-02-02T10:00:00Z',
          zeroActivityVerified: false,
        },
        {
          competenceYear: 2026,
          competenceMonth: 2,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-03-02T10:00:00Z',
          zeroActivityVerified: false,
        },
        {
          competenceYear: 2026,
          competenceMonth: 4,
          source: 'operational',
          closingStatus: 'open_partial',
          declaredCoverage: 'partial',
          closedAt: null,
          zeroActivityVerified: false,
        },
      ]

      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-15',
          timezone: 'America/Sao_Paulo',
          saleUnits: units,
          periodClosings: closings,
        },
        { source: 'operational', startMonth: '2026-01', endMonth: '2026-04' },
      )

      // Empate explícito entre jan e fev (R$ 800)
      expect(report.recordSummary.status).toBe('tied')
      expect(report.recordSummary.isTie).toBe(true)
      expect(report.recordSummary.recordProfitCents).toBe(800_00n)
      expect(report.recordSummary.eligibleClosedMonthCount).toBe(2)
      expect(report.recordSummary.tiedMonths.map((m) => m.competenceKey)).toEqual([
        '2026-01',
        '2026-02',
      ])

      // Março sem cobertura não gera zero nem entra em recorde
      const mar = report.competenceSeries[2]!
      expect(mar.competenceKey).toBe('2026-03')
      expect(mar.closingStatus).toBe('unconfirmed')
      expect(mar.coverageStatus).toBe('no_data')
      expect(mar.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })
      expect(mar.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['not_closed', 'missing_coverage_evidence', 'no_data'],
      })

      // Abril parcial aparece separado em partialHighlights com flag exceedsClosedRecord = true
      const apr = report.competenceSeries[3]!
      expect(apr.closingStatus).toBe('open_partial')
      expect(apr.coverageStatus).toBe('partial_period')
      expect(apr.realizedProfit).toEqual({
        status: 'partial',
        knownValue: 1200_00n,
        knownRecordCount: 1,
        unavailableRecordCount: 0,
        reason: 'partial_period_coverage',
      })
      expect(apr.recordEligibility.eligible).toBe(false)
      expect(report.recordSummary.partialHighlights).toHaveLength(1)
      expect(report.recordSummary.partialHighlights[0]!).toMatchObject({
        competenceKey: '2026-04',
        closingStatus: 'open_partial',
        coverageStatus: 'partial_period',
        exceedsClosedRecord: true,
        deltaAgainstClosedRecordCents: 400_00n,
      })
    })

    it('nunca infere fechamento a partir do calendário e distingue zero verificado de ausência', () => {
      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-06-15', // meses de jan e fev já passaram no calendário!
          timezone: 'America/Sao_Paulo',
          saleUnits: [
            makeUnit({
              saleId: 's-jan',
              saleLineId: 'l-jan',
              itemId: 'i-jan',
              deliveryDate: '2026-01-20',
              competenceYear: 2026,
              competenceMonth: 1,
            }),
          ],
          periodClosings: [
            // Fevereiro explicitamente fechado com zero de atividade confirmado
            {
              competenceYear: 2026,
              competenceMonth: 2,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-03-01T12:00:00Z',
              zeroActivityVerified: true,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-01', endMonth: '2026-03' },
      )

      const [jan, feb, mar] = report.competenceSeries
      // Janeiro não tem ExplicitPeriodClosingState -> permanece 'unconfirmed' e fora do recorde fechado
      expect(jan!.closingStatus).toBe('unconfirmed')
      expect(jan!.recordEligibility.eligible).toBe(false)
      expect(jan!.recordEligibility.exclusionReasons).toContain('not_closed')

      // Fevereiro tem fechamento explícito com zeroActivityVerified: true -> zero confirmado (disponível = 0n)
      expect(feb!.closingStatus).toBe('closed')
      expect(feb!.coverageStatus).toBe('zero_activity_confirmed')
      expect(feb!.realizedProfit).toEqual({ status: 'available', value: 0n })
      expect(feb!.recordEligibility.eligible).toBe(true)

      // Março não tem fechamento nem vendas -> ausência (indisponível, nunca zero!)
      expect(mar!.closingStatus).toBe('unconfirmed')
      expect(mar!.coverageStatus).toBe('no_data')
      expect(mar!.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })
    })
  })

  describe('CA-45 · Custo indisponível versus custo zero confirmado e resultado negativo', () => {
    it('preserva os três estados distintamente na unidade e na agregação mensal', () => {
      // 1. Venda com custo não apurado (desconhecido)
      const unknownCostUnit = makeUnit({
        saleId: 's-unk',
        saleLineId: 'l-unk',
        itemId: 'i-unk',
        deliveryDate: '2026-03-05',
        competenceYear: 2026,
        competenceMonth: 3,
        grossAmountCents: cents(600_00),
        costState: 'unknown',
        allocatedCostCents: null,
        directCostCents: cents(0),
        totalCostCents: null,
        profitCents: null,
      })

      // 2. Venda com custo zero confirmado -> lucro +R$ 300, margem 100%, ROI indisponível por denominador zero
      const zeroCostUnit = makeUnit({
        saleId: 's-zero',
        saleLineId: 'l-zero',
        itemId: 'i-zero',
        deliveryDate: '2026-03-12',
        competenceYear: 2026,
        competenceMonth: 3,
        grossAmountCents: cents(300_00),
        costState: 'known',
        allocatedCostCents: cents(0),
        directCostCents: cents(0),
        totalCostCents: cents(0),
        profitCents: signedCents(300_00),
      })

      // 3. Venda com resultado negativo -> receita R$ 400, custo R$ 550 -> prejuízo -R$ 150 visível
      const negativeUnit = makeUnit({
        saleId: 's-neg',
        saleLineId: 'l-neg',
        itemId: 'i-neg',
        deliveryDate: '2026-03-20',
        competenceYear: 2026,
        competenceMonth: 3,
        grossAmountCents: cents(400_00),
        costState: 'known',
        allocatedCostCents: cents(550_00),
        directCostCents: cents(0),
        totalCostCents: cents(550_00),
        profitCents: signedCents(-150_00),
      })

      // Avaliação individual de cada unidade
      const dUnknown = buildUnitOriginDetail(unknownCostUnit)
      expect(dUnknown.costBasisState).toBe('unknown')
      expect(dUnknown.profit).toEqual({ status: 'unavailable', value: null, reason: 'cost_unknown' })
      expect(dUnknown.roiPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'cost_unknown',
      })

      const dZero = buildUnitOriginDetail(zeroCostUnit)
      expect(dZero.costBasisState).toBe('confirmed_zero')
      expect(dZero.profit).toEqual({ status: 'available', value: 300_00 })
      expect(dZero.marginPercent).toEqual({ status: 'available', value: 100 })
      expect(dZero.roiPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'zero_confirmed_cost_denominator',
      })

      const dNegative = buildUnitOriginDetail(negativeUnit)
      expect(dNegative.costBasisState).toBe('known_positive')
      expect(dNegative.hasNegativeProfit).toBe(true)
      expect(dNegative.profit).toEqual({ status: 'available', value: -150_00 })
      expect(dNegative.marginPercent).toEqual({ status: 'available', value: -37.5 })
      expect(dNegative.roiPercent).toEqual({ status: 'available', value: -27.27 })

      // Mês combinando as 3 vendas -> cobertura parcial, não elegível a recorde fechado
      const mixedReport = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [unknownCostUnit, zeroCostUnit, negativeUnit],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
      )

      const mar = mixedReport.competenceSeries[0]!
      expect(mar.coverageStatus).toBe('partial_cost')
      expect(mar.unknownCostUnitCount).toBe(1)
      expect(mar.confirmedZeroCostUnitCount).toBe(1)
      expect(mar.negativeProfitUnitCount).toBe(1)
      expect(mar.netRevenue).toEqual({ status: 'available', value: 1300_00n })
      expect(mar.recognizedCost).toEqual({
        status: 'partial',
        knownValue: 550_00n,
        knownRecordCount: 2,
        unavailableRecordCount: 1,
        reason: 'incomplete_cost_coverage',
      })
      expect(mar.realizedProfit).toEqual({
        status: 'partial',
        knownValue: 150_00n,
        knownRecordCount: 2,
        unavailableRecordCount: 1,
        reason: 'incomplete_cost_coverage',
      })
      expect(mar.marginPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'incomplete_cost_coverage',
      })
      expect(mar.roiPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'incomplete_cost_coverage',
      })
      expect(mar.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['incomplete_cost_coverage'],
      })

      // Mês contendo somente venda com custo zero confirmado (com cobertura completa declarada) -> lucro disponível, ROI indisponível por denominador zero
      const completeMarchClosing: readonly ExplicitPeriodClosingState[] = [
        {
          competenceYear: 2026,
          competenceMonth: 3,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-04-01T12:00:00Z',
          zeroActivityVerified: false,
        },
      ]
      const zeroOnlyReport = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [zeroCostUnit],
          periodClosings: completeMarchClosing,
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
      )
      expect(zeroOnlyReport.competenceSeries[0]!.realizedProfit).toEqual({
        status: 'available',
        value: 300_00n,
      })
      expect(zeroOnlyReport.competenceSeries[0]!.roiPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'zero_confirmed_cost_denominator',
      })

      // Mês contendo somente venda com prejuízo (com cobertura completa declarada) -> prejuízo negativo visível
      const negOnlyReport = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [negativeUnit],
          periodClosings: completeMarchClosing,
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
      )
      expect(negOnlyReport.competenceSeries[0]!.realizedProfit).toEqual({
        status: 'available',
        value: -150_00n,
      })
      expect(negOnlyReport.competenceSeries[0]!.hasNegativeRealizedResult).toBe(true)

      // No legado (MIG-02), zero sem confirmação explícita é tratado como desconhecido
      expect(evaluateLegacyCostBasisState(cents(0), false)).toBe('unknown')
      expect(evaluateLegacyCostBasisState(cents(0), true)).toBe('confirmed_zero')
    })
  })

  describe('CA-43 · Separação operacional vs legado, visão conciliada bloqueada até MIG-03 e guarda diária', () => {
    const operationalOverlapUnit = makeUnit({
      saleId: 'sale-op-4070',
      saleLineId: 'line-op-4070',
      itemId: 'item-op-4070',
      title: 'RTX 4070 Super 12GB',
      deliveryDate: '2026-03-14',
      competenceYear: 2026,
      competenceMonth: 3,
      grossAmountCents: cents(3200_00),
      allocatedCostCents: cents(2600_00),
      profitCents: signedCents(600_00),
    })

    const legacyMonthOnlyRow: LegacyMonthlySaleRecord = {
      legacyRecordId: 'leg-row-4070',
      batchId: 'batch-mig02-01',
      canonicalOriginKey: `${SYNTHETIC_COMPANY_ID}::${SYNTHETIC_SHA256}::s0::r12`,
      fileName: 'planilha-sintetica-2026.xlsx',
      sheetName: 'Marco 2026',
      sheetIndex: 0,
      rowNumber: 12,
      contentSha256: SYNTHETIC_SHA256,
      productName: 'RTX 4070 Super 12GB',
      normalizedProductName: 'rtx 4070 super 12gb',
      competence: {
        precision: 'month_only',
        businessDate: null,
        competenceYear: 2026,
        competenceMonth: 3,
      },
      quantity: 1,
      unitCostCents: cents(2600_00),
      unitSalePriceCents: cents(3200_00),
      totalCostCents: cents(2600_00),
      totalRevenueCents: cents(3200_00),
      unitCostZeroConfirmed: false,
      unitSalePriceZeroConfirmed: false,
    }

    it('mantém operacional e legado em séries independentes e bloqueia visão conciliada até evidência da MIG-03', () => {
      const legacyReport = buildLegacyMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-15',
          timezone: 'America/Sao_Paulo',
          sales: [legacyMonthOnlyRow],
          expenses: [
            {
              legacyExpenseId: 'leg-exp-01',
              batchId: 'batch-mig02-01',
              canonicalOriginKey: `${SYNTHETIC_COMPANY_ID}::${SYNTHETIC_SHA256}::s0::r25`,
              label: 'Taxa mensal histórica',
              competence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 3,
              },
              resolvedAmountCents: cents(150_00),
              zeroConfirmed: false,
              cashImpactStatus: 'not_paid_not_cash',
            },
          ],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'legacy',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
            },
          ],
        },
        { source: 'legacy', startMonth: '2026-03', endMonth: '2026-03' },
      )

      // Série legada isolada: nunca cria caixa, marca dailyGranularityAvailable = false e preserva despesas separadas
      expect(legacyReport.source).toBe('legacy')
      expect(legacyReport.cashSeries).toEqual({
        status: 'not_applicable_legacy_no_cash',
        reason: 'legacy_history_does_not_create_cash_entries',
        byMonth: [],
      })
      const legMar = legacyReport.competenceSeries[0]!
      expect(legMar.dailyGranularityAvailable).toBe(false)
      expect(legMar.datePrecisionsPresent).toEqual(['month_only'])
      expect(legMar.realizedProfit).toEqual({ status: 'available', value: 600_00n })
      expect(legMar.legacyRecordedExpensesCents).toBe(150_00n)
      expect(legMar.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'legacy_expense_deduction_disabled_pending_mig03_d11_d18',
      })

      // Visão conciliada explicitamente indisponível até MIG-03, diagnosticando a sobreposição sem duplicar
      const reconciled = buildReconciledAnalyticsUnavailable({
        companyId: SYNTHETIC_COMPANY_ID,
        businessDate: '2026-04-15',
        timezone: 'America/Sao_Paulo',
        query: { source: 'reconciled', startMonth: '2026-03', endMonth: '2026-04' },
        operationalSaleUnits: [operationalOverlapUnit],
        legacySales: [legacyMonthOnlyRow],
      })

      expect(reconciled.available).toBe(false)
      expect(reconciled.status).toBe('unavailable_pending_mig03')
      expect(reconciled.reasonCode).toBe('mig03_cutover_and_overlap_evidence_required')
      expect(reconciled.requiredMigrationMilestone).toBe('MIG-03')
      expect(reconciled.series).toBeNull()
      expect(reconciled.recordSummary).toBeNull()
      expect(reconciled.cashSeries).toBeNull()
      expect(reconciled.overlappingCompetenceKeys).toEqual(['2026-03'])
      expect(reconciled.potentialOverlapDiagnostics).toHaveLength(1)
      expect(reconciled.potentialOverlapDiagnostics[0]!).toMatchObject({
        competenceKey: '2026-03',
        operationalSaleId: 'sale-op-4070',
        legacyRecordId: 'leg-row-4070',
        legacyDatePrecision: 'month_only',
        resolutionState: 'unresolved_pending_mig03',
      })
      expect(reconciled.potentialOverlapDiagnostics[0]!.matchReasons).toEqual([
        'same_competence_month',
        'similar_title',
        'equal_revenue',
      ])
    })

    it('mantém linha apenas mensal fora de comparação diária parcial, permitindo comparação quando há datas exatas', () => {
      const blocked = comparePartialMonthFractions({
        baselineMonth: '2026-03',
        targetMonth: '2026-04',
        cutoffDay: 15,
        facts: [
          {
            competence: {
              precision: 'month_only',
              businessDate: null,
              competenceYear: 2026,
              competenceMonth: 3,
            },
            profitCents: signedCents(600_00),
          },
          {
            competence: {
              precision: 'exact_date',
              businessDate: '2026-04-10',
              competenceYear: 2026,
              competenceMonth: 4,
            },
            profitCents: signedCents(450_00),
          },
        ],
      })

      expect(blocked.status).toBe('unavailable')
      if (blocked.status === 'unavailable') {
        expect(blocked.reason).toBe('daily_granularity_unavailable')
        expect(blocked.ineligibleMonthKeys).toEqual(['2026-03'])
      }

      // Quando ambos têm granularidade diária exata, compara estritamente os dias 1..15
      const allowed = comparePartialMonthFractions({
        baselineMonth: '2026-03',
        targetMonth: '2026-04',
        cutoffDay: 15,
        facts: [
          {
            competence: {
              precision: 'exact_date',
              businessDate: '2026-03-10',
              competenceYear: 2026,
              competenceMonth: 3,
            },
            profitCents: signedCents(400_00),
          },
          {
            competence: {
              precision: 'exact_date',
              businessDate: '2026-03-22', // dia 22 > cutoffDay 15 -> fica fora da fração
              competenceYear: 2026,
              competenceMonth: 3,
            },
            profitCents: signedCents(900_00),
          },
          {
            competence: {
              precision: 'exact_date',
              businessDate: '2026-04-12',
              competenceYear: 2026,
              competenceMonth: 4,
            },
            profitCents: signedCents(550_00),
          },
        ],
      })

      expect(allowed).toEqual({
        status: 'available',
        cutoffDay: 15,
        baselineMonth: '2026-03',
        targetMonth: '2026-04',
        baselineProfit: { status: 'available', value: 400_00n },
        targetProfit: { status: 'available', value: 550_00n },
        deltaCents: 150_00n,
        baselineRecordCount: 1,
        targetRecordCount: 1,
      })
    })
  })

  describe('D-19, precisão em BigInt e validação de consulta', () => {
    it('mantém despesas gerais separadas do lucro realizado e informa o mínimo ajustável dos rankings', () => {
      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-15',
          timezone: 'America/Sao_Paulo',
          saleUnits: [
            makeUnit({
              saleId: 's-d19',
              saleLineId: 'l-d19',
              itemId: 'i-d19',
              deliveryDate: '2026-03-10',
              competenceYear: 2026,
              competenceMonth: 3,
              grossAmountCents: cents(1500_00),
              allocatedCostCents: cents(1000_00),
              profitCents: signedCents(500_00),
            }),
          ],
          generalExpensesReference: [
            {
              obligationId: 'obl-rent-mar',
              competenceDate: '2026-03-05',
              competenceYear: 2026,
              competenceMonth: 3,
              amountCents: cents(250_00),
              description: 'Despesa geral sintética de março',
            },
          ],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
      )

      const mar = report.competenceSeries[0]!
      // Lucro realizado não deduz despesa geral automaticamente; despesa fica como referência separada
      expect(mar.realizedProfit).toEqual({ status: 'available', value: 500_00n })
      expect(mar.recordedGeneralExpensesReferenceCents).toBe(250_00n)
      expect(mar.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'general_expenses_coverage_unattested',
      })
      expect(report.pendingPolicies).toEqual(BI01_PENDING_POLICIES_SNAPSHOT)
      expect(report.pendingPolicies.rankingDefaultMinSamplePolicy).toBe('bi02_adjustable')
      expect(report.pendingPolicies.rankingDefaultMinSampleThreshold).toBe(3)
    })

    it('calcula percentuais ponderados em BigInt acima de MAX_SAFE_INTEGER e valida consultas', () => {
      const hugeProfit = 10_000_000_000_000_000n // > Number.MAX_SAFE_INTEGER
      const hugeCost = 40_000_000_000_000_000n
      expect(computeAggregateRatioPercent(hugeProfit, hugeCost)).toBe(25)
      expect(computeAggregateRatioPercent(100n, 0n)).toBeNull()

      const defQuery = createDefaultMonthlyAnalyticsQuery('2026-04-15')
      expect(defQuery.startMonth).toBe('2025-11')
      expect(defQuery.endMonth).toBe('2026-04')
      expect(areMonthlyAnalyticsQueriesEqual(defQuery, { ...defQuery })).toBe(true)

      expect(
        validateMonthlyAnalyticsQuery({
          source: 'operational',
          startMonth: '2026-05',
          endMonth: '2026-03',
        }).ok,
      ).toBe(false)

      expect(
        validateMonthlyAnalyticsQuery({
          source: 'operational',
          startMonth: '2010-01',
          endMonth: '2026-12',
        }).ok,
      ).toBe(false)
    })

    it('reaproveita adaptadores diretos de NEG-04/FIN-01, isola filtro por aquisição e protege invariantes', () => {
      const unitFromLine = toOperationalSaleUnitRecord(
        {
          id: 'line-direct-1',
          saleId: 'sale-mixed-1',
          lineOrder: 1,
          itemId: 'item-pc-a',
          sku: 'PCA-01',
          title: 'SSD 1TB PC A',
          category: 'SSD / Armazenamento',
          condition: 'like_new',
          operationalStatusAfterSale: 'sold',
          itemVersionAfterSale: 2,
          originAcquisitionId: 'acq-a',
          originExchangeId: null,
          originAcquisitionTitle: 'PC A',
          originAcquisitionCompetenceDate: '2026-02-01',
          itemEntryDate: '2026-02-01',
          listedPriceCents: cents(450_00),
          grossAmountCents: cents(400_00),
          discountAmountCents: cents(0),
          chargedAmountCents: cents(400_00),
          feeAmountCents: cents(0),
          sellerFreightAmountCents: cents(0),
          allocatedChargesCents: cents(0),
          netRevenueAmountCents: signedCents(400_00),
          costState: 'known',
          costOrigin: 'acquisition_allocation',
          allocatedCostCents: cents(250_00),
          directCostCents: cents(0),
          directCostEntryCount: 0,
          totalCostCents: cents(250_00),
          profitCents: signedCents(150_00),
          deliveryDate: '2026-03-10',
          competenceYear: 2026,
          competenceMonth: 3,
          itemCycleNumber: 1,
        },
        'whatsapp',
      )

      const unitPcB = makeUnit({
        saleId: 'sale-mixed-1',
        saleLineId: 'line-direct-2',
        itemId: 'item-pc-b',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: 'acq-b',
        originAcquisitionTitle: 'PC B',
        grossAmountCents: cents(800_00),
        allocatedCostCents: cents(500_00),
        profitCents: signedCents(300_00),
      })

      const adjFromNeg04 = toOperationalAdjustmentFromNeg04(
        {
          id: 'adj-mixed-1',
          saleId: 'sale-mixed-1',
          adjustmentKind: 'physical_return',
          effectiveDate: '2026-04-04',
          competenceYear: 2026,
          competenceMonth: 4,
          reason: 'Devolução parcial das duas linhas',
          notes: null,
          affectedLineCount: 2,
          returnedItemCount: 2,
          revenueAdjustmentCents: cents(1200_00),
          cancelledReceivableCents: cents(0),
          costCompleteness: 'complete',
          reintegratedCostCents: cents(750_00),
          profitImpactCents: signedCents(-450_00),
          actorUserId: 'user-1',
          actorSource: 'user',
          recordedAt: '2026-04-04T12:00:00Z',
          lines: [
            {
              id: 'adj-line-a',
              adjustmentId: 'adj-mixed-1',
              saleId: 'sale-mixed-1',
              saleLineId: 'line-direct-1',
              itemId: 'item-pc-a',
              sku: 'PCA-01',
              title: 'SSD 1TB PC A',
              originalItemCycleNumber: 1,
              physicalReturn: true,
              openedCycleNumber: 2,
              itemVersionBeforeReturn: 2,
              itemVersionAfterReturn: 3,
              revenueAdjustmentCents: cents(400_00),
              costState: 'known',
              reintegratedCostCents: cents(250_00),
              profitImpactCents: signedCents(-150_00),
              effectiveDate: '2026-04-04',
              competenceYear: 2026,
              competenceMonth: 4,
              recordedAt: '2026-04-04T12:00:00Z',
            },
            {
              id: 'adj-line-b',
              adjustmentId: 'adj-mixed-1',
              saleId: 'sale-mixed-1',
              saleLineId: 'line-direct-2',
              itemId: 'item-pc-b',
              sku: 'PCB-01',
              title: 'Peça PC B',
              originalItemCycleNumber: 1,
              physicalReturn: true,
              openedCycleNumber: 2,
              itemVersionBeforeReturn: 2,
              itemVersionAfterReturn: 3,
              revenueAdjustmentCents: cents(800_00),
              costState: 'known',
              reintegratedCostCents: cents(500_00),
              profitImpactCents: signedCents(-300_00),
              effectiveDate: '2026-04-04',
              competenceYear: 2026,
              competenceMonth: 4,
              recordedAt: '2026-04-04T12:00:00Z',
            },
          ],
        },
        { 'line-direct-1': 'acq-a', 'line-direct-2': 'acq-b' },
      )

      const recFromNeg04 = toOperationalChargeRecoveryFromNeg04({
        recoveryId: 'rec-direct-1',
        saleId: 'sale-mixed-1',
        chargeId: 'chg-1',
        chargeKind: 'sale_fee',
        effectiveDate: '2026-04-10',
        competenceYear: 2026,
        competenceMonth: 4,
        amountCents: cents(20_00),
        reason: 'Estorno parcial de taxa',
        creditReference: 'CR-01',
        recordedAt: '2026-04-10T10:00:00Z',
      })

      const dispFromNeg04 = toOperationalDisposalFromNeg04(
        {
          eventId: 'disp-direct-1',
          itemId: 'item-pc-a',
          sku: 'PCA-01',
          title: 'SSD 1TB PC A',
          cycleNumber: 2,
          disposalDate: '2026-04-20',
          competenceYear: 2026,
          competenceMonth: 4,
          reason: 'Defeito sem reparo',
          costState: 'known',
          remainingCostCents: cents(250_00),
          managerialLossCents: cents(250_00),
          cashImpactCents: cents(0),
          recordedAt: '2026-04-20T10:00:00Z',
        },
        'acq-a',
      )

      const cashFromFinance = toOperationalCashEntryFromFinance({
        id: 'ce-direct-1',
        companyId: SYNTHETIC_COMPANY_ID,
        entryDirection: 'outflow',
        entryOrigin: 'acquisition_supplier',
        settlementId: 'set-1',
        obligationId: 'obl-1',
        originAcquisitionId: 'acq-a',
        originItemId: null,
        originCostEntryId: null,
        effectiveDate: '2026-03-01',
        currencyCode: 'BRL',
        amountCents: cents(250_00),
        description: 'Pagamento PC A',
        paymentMethod: 'pix',
        reconciliationStatus: 'reconciled',
        actorUserId: 'user-1',
        actorSource: 'user',
        recordedAt: '2026-03-01T10:00:00Z',
        counterpartyName: 'Fornecedor Sintético',
        obligationCompetenceDate: '2026-02-01',
        obligationDueDate: '2026-03-01',
        acquisitionTitle: 'PC A',
        itemSku: null,
        itemTitle: null,
      })

      // Filtro por acq-a isola somente a linha de acq-a no ajuste multi-aquisição (não vaza os -R$ 300 de acq-b)
      // e NÃO atribui 100% da recuperação de encargo da venda mista (sale-mixed-1) a acq-a!
      const filtered = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-25',
          timezone: 'America/Sao_Paulo',
          saleUnits: [unitFromLine, unitPcB],
          adjustments: [adjFromNeg04],
          chargeRecoveries: [recFromNeg04],
          disposals: [dispFromNeg04],
          cashEntries: [cashFromFinance],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'unconfirmed',
              declaredCoverage: 'complete',
              closedAt: null,
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 4,
              source: 'operational',
              closingStatus: 'unconfirmed',
              declaredCoverage: 'complete',
              closedAt: null,
              zeroActivityVerified: false,
            },
          ],
        },
        {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-04',
          acquisitionId: 'acq-a',
        },
      )

      expect(filtered.competenceSeries[0]!.realizedProfit).toEqual({
        status: 'available',
        value: 150_00n,
      })
      // Abril filtrado por acq-a: ajuste linha A (-150) - descarte A (250) = -400; recuperação de R$ 20 da venda mista fica na empresa
      expect(filtered.competenceSeries[1]!.adjustmentsKnownProfitImpactCents).toBe(-150_00n)
      expect(filtered.competenceSeries[1]!.chargeRecoveriesTotalCents).toBe(0n)
      expect(filtered.competenceSeries[1]!.disposalKnownLossCents).toBe(250_00n)
      expect(filtered.competenceSeries[1]!.realizedProfit).toEqual({
        status: 'available',
        value: -400_00n,
      })
      expect(filtered.sliceAttributionGaps).toMatchObject({
        hasGaps: true,
        unattributedChargeRecoveryCount: 1,
        unattributedChargeRecoveriesCents: 20_00n,
        unattributedChargeRecoveryIds: ['rec-direct-1'],
        companyTotalChargeRecoveriesCents: 20_00n,
      })
      expect(filtered.cashSeries.status).toBe('available')
      if (filtered.cashSeries.status === 'available') {
        expect(filtered.cashSeries.totalOutflowsCents).toBe(250_00n)
      }

      // Sem meses fechados, recorde fica indisponível (nunca usa mês aberto)
      expect(filtered.recordSummary.status).toBe('unavailable')
      expect(filtered.recordSummary.unavailableReason).toBe('no_comparable_closed_months')

      // Guardas de integridade: direção incoerente de caixa e fechamento sem timestamp são rejeitados
      expect(() =>
        buildOperationalMonthlyAnalytics(
          {
            companyId: SYNTHETIC_COMPANY_ID,
            businessDate: '2026-04-25',
            timezone: 'America/Sao_Paulo',
            saleUnits: [],
            cashEntries: [
              {
                cashEntryId: 'ce-bad-dir',
                effectiveDate: '2026-03-01',
                direction: 'inflow',
                origin: 'sale_refund',
                amountCents: cents(100_00),
              },
            ],
          },
          { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
        ),
      ).toThrow(/Direção de caixa inconsistente/)

      expect(() =>
        buildOperationalMonthlyAnalytics(
          {
            companyId: SYNTHETIC_COMPANY_ID,
            businessDate: '2026-04-25',
            timezone: 'America/Sao_Paulo',
            saleUnits: [],
            periodClosings: [
              {
                competenceYear: 2026,
                competenceMonth: 3,
                source: 'operational',
                closingStatus: 'closed',
                declaredCoverage: 'complete',
                closedAt: null,
                zeroActivityVerified: true,
              },
            ],
          },
          { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
        ),
      ).toThrow(/closedAt válido/)
    })
  })

  describe('Regressão Codex 1 · Fechamento e cobertura explícita (operacional e legado)', () => {
    it('impede recorde e totais completos quando closed possui declaredCoverage=missing em operacional e legado', () => {
      const opReport = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-06-15',
          timezone: 'America/Sao_Paulo',
          saleUnits: [
            // Jan: closed + declaredCoverage='missing' -> NÃO pode virar complete nem vencer recorde!
            makeUnit({
              saleId: 's-op-jan',
              saleLineId: 'l-op-jan',
              itemId: 'i-op-jan',
              deliveryDate: '2026-01-10',
              competenceYear: 2026,
              competenceMonth: 1,
              grossAmountCents: cents(3000_00),
              allocatedCostCents: cents(1500_00),
              profitCents: signedCents(1500_00),
            }),
            // Fev: open_partial + declaredCoverage='partial' -> parcial
            makeUnit({
              saleId: 's-op-feb',
              saleLineId: 'l-op-feb',
              itemId: 'i-op-feb',
              deliveryDate: '2026-02-12',
              competenceYear: 2026,
              competenceMonth: 2,
              grossAmountCents: cents(2000_00),
              allocatedCostCents: cents(1000_00),
              profitCents: signedCents(1000_00),
            }),
            // Mar: closed + declaredCoverage='complete' -> único elegível ao recorde (R$ 600)
            makeUnit({
              saleId: 's-op-mar',
              saleLineId: 'l-op-mar',
              itemId: 'i-op-mar',
              deliveryDate: '2026-03-15',
              competenceYear: 2026,
              competenceMonth: 3,
              grossAmountCents: cents(1600_00),
              allocatedCostCents: cents(1000_00),
              profitCents: signedCents(600_00),
            }),
          ],
          generalExpensesReference: [
            // Abr: mês com despesa geral registrada e SEM venda, sem zero verificado
            {
              obligationId: 'exp-op-apr',
              competenceDate: '2026-04-05',
              competenceYear: 2026,
              competenceMonth: 4,
              amountCents: cents(300_00),
              description: 'Aluguel sintético abril',
            },
            // Mai: mês com despesa geral registrada e SEM venda, COM zero verificado e cobertura completa
            {
              obligationId: 'exp-op-may',
              competenceDate: '2026-05-05',
              competenceYear: 2026,
              competenceMonth: 5,
              amountCents: cents(300_00),
              description: 'Aluguel sintético maio',
            },
          ],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 1,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'missing',
              closedAt: '2026-02-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 2,
              source: 'operational',
              closingStatus: 'open_partial',
              declaredCoverage: 'partial',
              closedAt: null,
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 4,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'missing',
              closedAt: '2026-05-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 5,
              source: 'operational',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-06-01T10:00:00Z',
              zeroActivityVerified: true,
            },
          ],
        },
        { source: 'operational', startMonth: '2026-01', endMonth: '2026-05' },
      )

      const [opJan, opFeb, opMar, opApr, opMay] = opReport.competenceSeries

      // Jan (closed + declaredCoverage=missing): cobertura não verificada, totais parciais e fora de recorde
      expect(opJan!.closingStatus).toBe('closed')
      expect(opJan!.coverageStatus).toBe('unverified_coverage')
      expect(opJan!.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['missing_coverage_evidence'],
      })
      expect(opJan!.netRevenue).toMatchObject({
        status: 'partial',
        knownValue: 3000_00n,
        reason: 'missing_period_coverage_evidence',
      })
      expect(opJan!.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 1500_00n,
        reason: 'missing_period_coverage_evidence',
      })
      expect(opJan!.marginPercent).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'missing_period_coverage_evidence',
      })

      // Fev (partial): totais parciais com partial_period_coverage e fora de recorde
      expect(opFeb!.coverageStatus).toBe('partial_period')
      expect(opFeb!.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 1000_00n,
        reason: 'partial_period_coverage',
      })
      expect(opFeb!.recordEligibility.eligible).toBe(false)

      // Mar (closed + complete): completo e único vencedor do recorde (R$ 600, nunca superado por jan/fev!)
      expect(opMar!.coverageStatus).toBe('complete')
      expect(opMar!.realizedProfit).toEqual({ status: 'available', value: 600_00n })
      expect(opMar!.recordEligibility.eligible).toBe(true)

      // Abr (despesa geral sem venda e cobertura ausente): não fabrica lucro zero, preserva referência de despesa
      expect(opApr!.coverageStatus).toBe('no_data')
      expect(opApr!.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })
      expect(opApr!.recordedGeneralExpensesReferenceCents).toBe(300_00n)
      expect(opApr!.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'no_data',
      })
      expect(opApr!.recordEligibility.eligible).toBe(false)

      // Mai (despesa geral sem venda e zero verificado): zero confirmado em lucro de vendas, despesa separada (não atestada)
      expect(opMay!.coverageStatus).toBe('zero_activity_confirmed')
      expect(opMay!.realizedProfit).toEqual({ status: 'available', value: 0n })
      expect(opMay!.recordedGeneralExpensesReferenceCents).toBe(300_00n)
      expect(opMay!.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'general_expenses_coverage_unattested',
      })
      expect(opMay!.recordEligibility.eligible).toBe(true)

      // Recorde fechado: apenas mar (R$ 600) e mai (R$ 0) elegíveis -> mar vence
      expect(opReport.recordSummary.status).toBe('single_winner')
      expect(opReport.recordSummary.recordProfitCents).toBe(600_00n)
      expect(opReport.recordSummary.tiedMonths.map((m) => m.competenceKey)).toEqual(['2026-03'])

      // Mesma matriz na fonte LEGADA (MIG-02)
      const makeLegacyRow = (
        id: string,
        rowNumber: number,
        month: number,
        cost: number,
        rev: number,
      ): LegacyMonthlySaleRecord => ({
        legacyRecordId: id,
        batchId: 'batch-cov-1',
        canonicalOriginKey: `${SYNTHETIC_COMPANY_ID}::${SYNTHETIC_SHA256}::s0::r${rowNumber}`,
        fileName: 'historico-cov.xlsx',
        sheetName: '2026',
        sheetIndex: 0,
        rowNumber,
        contentSha256: SYNTHETIC_SHA256,
        productName: `Item Legado ${id}`,
        normalizedProductName: `item legado ${id}`,
        competence: {
          precision: 'month_only',
          businessDate: null,
          competenceYear: 2026,
          competenceMonth: month,
        },
        quantity: 1,
        unitCostCents: cents(cost),
        unitSalePriceCents: cents(rev),
        totalCostCents: cents(cost),
        totalRevenueCents: cents(rev),
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
      })

      const legReport = buildLegacyMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-06-15',
          timezone: 'America/Sao_Paulo',
          sales: [
            makeLegacyRow('leg-jan', 1, 1, 1000_00, 2500_00), // lucro 1500, mas declaredCoverage=missing
            makeLegacyRow('leg-feb', 2, 2, 1000_00, 1900_00), // lucro 900, declaredCoverage=partial
            makeLegacyRow('leg-mar', 3, 3, 1000_00, 1500_00), // lucro 500, closed + complete
          ],
          expenses: [
            // Abr: despesa legada sem venda e cobertura ausente
            {
              legacyExpenseId: 'leg-exp-apr',
              batchId: 'batch-cov-1',
              canonicalOriginKey: `${SYNTHETIC_COMPANY_ID}::${SYNTHETIC_SHA256}::s0::r10`,
              label: 'Taxa legada abril',
              competence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 4,
              },
              resolvedAmountCents: cents(120_00),
              zeroConfirmed: false,
              cashImpactStatus: 'not_paid_not_cash',
            },
            // Mai: despesa legada sem venda e zero verificado
            {
              legacyExpenseId: 'leg-exp-may',
              batchId: 'batch-cov-1',
              canonicalOriginKey: `${SYNTHETIC_COMPANY_ID}::${SYNTHETIC_SHA256}::s0::r11`,
              label: 'Taxa legada maio',
              competence: {
                precision: 'month_only',
                businessDate: null,
                competenceYear: 2026,
                competenceMonth: 5,
              },
              resolvedAmountCents: cents(120_00),
              zeroConfirmed: false,
              cashImpactStatus: 'not_paid_not_cash',
            },
          ],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 1,
              source: 'legacy',
              closingStatus: 'closed',
              declaredCoverage: 'missing',
              closedAt: '2026-02-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 2,
              source: 'legacy',
              closingStatus: 'closed',
              declaredCoverage: 'partial',
              closedAt: '2026-03-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'legacy',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T10:00:00Z',
              zeroActivityVerified: false,
            },
            {
              competenceYear: 2026,
              competenceMonth: 5,
              source: 'legacy',
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-06-01T10:00:00Z',
              zeroActivityVerified: true,
            },
          ],
        },
        { source: 'legacy', startMonth: '2026-01', endMonth: '2026-05' },
      )

      const [legJan, legFeb, legMar, legApr, legMay] = legReport.competenceSeries
      expect(legJan!.coverageStatus).toBe('unverified_coverage')
      expect(legJan!.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['missing_coverage_evidence'],
      })
      expect(legJan!.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 1500_00n,
        reason: 'missing_period_coverage_evidence',
      })

      expect(legFeb!.coverageStatus).toBe('partial_period')
      expect(legFeb!.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['partial_period'],
      })
      expect(legFeb!.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 900_00n,
        reason: 'partial_period_coverage',
      })

      expect(legMar!.coverageStatus).toBe('complete')
      expect(legMar!.realizedProfit).toEqual({ status: 'available', value: 500_00n })

      expect(legApr!.coverageStatus).toBe('no_data')
      expect(legApr!.realizedProfit).toEqual({ status: 'unavailable', value: null, reason: 'no_data' })
      expect(legApr!.legacyRecordedExpensesCents).toBe(120_00n)

      expect(legMay!.coverageStatus).toBe('zero_activity_confirmed')
      expect(legMay!.realizedProfit).toEqual({ status: 'available', value: 0n })
      expect(legMay!.legacyRecordedExpensesCents).toBe(120_00n)

      expect(legReport.recordSummary.status).toBe('single_winner')
      expect(legReport.recordSummary.recordProfitCents).toBe(500_00n)
      expect(legReport.recordSummary.tiedMonths.map((m) => m.competenceKey)).toEqual(['2026-03'])
    })
  })

  describe('Regressão Codex 2 · Atribuição de kit misto, compra única, caixa posterior, origem explícita e janela', () => {
    it('nunca atribui 100% de recebimento ou recuperação de kit misto A+B a um único lote e expõe lacunas + janela de caixa', () => {
      // Kit misto (venda sale-kit-ab em março): 1 unidade do lote A + 1 unidade do lote B
      const kitUnitA = makeUnit({
        saleId: 'sale-kit-ab',
        saleLineId: 'line-kit-a',
        itemId: 'item-kit-a',
        category: 'GPU',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: 'acq-a',
        originAcquisitionTitle: 'Lote A',
        grossAmountCents: cents(1200_00),
        feeAmountCents: cents(60_00),
        netRevenueAmountCents: signedCents(1140_00),
        allocatedCostCents: cents(800_00),
        profitCents: signedCents(340_00),
      })
      const kitUnitB = makeUnit({
        saleId: 'sale-kit-ab',
        saleLineId: 'line-kit-b',
        itemId: 'item-kit-b',
        category: 'CPU',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: 'acq-b',
        originAcquisitionTitle: 'Lote B',
        grossAmountCents: cents(800_00),
        feeAmountCents: cents(40_00),
        netRevenueAmountCents: signedCents(760_00),
        allocatedCostCents: cents(500_00),
        profitCents: signedCents(260_00),
      })

      // Compra única (venda sale-single-a em março): todas as linhas pertencem exclusivamente ao lote A
      const singleUnitA = makeUnit({
        saleId: 'sale-single-a',
        saleLineId: 'line-single-a',
        itemId: 'item-single-a',
        category: 'GPU',
        deliveryDate: '2026-03-18',
        competenceYear: 2026,
        competenceMonth: 3,
        originAcquisitionId: 'acq-a',
        originAcquisitionTitle: 'Lote A',
        grossAmountCents: cents(1500_00),
        allocatedCostCents: cents(1000_00),
        profitCents: signedCents(500_00),
      })

      const cashEntries: readonly OperationalCashEntryRecord[] = [
        // 1. Recebimento do kit misto A+B em maio SEM originAcquisitionId explícito -> NÃO atribuível só a A ou só a B
        {
          cashEntryId: 'cash-kit-ab-may',
          effectiveDate: '2026-05-10',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: cents(2000_00),
          originSaleId: 'sale-kit-ab',
          originAcquisitionId: null,
        },
        // 2. Recebimento posterior (em maio) da venda exclusiva do lote A (vendida em março!) -> verificavelmente atribuível a acq-a
        {
          cashEntryId: 'cash-single-a-may',
          effectiveDate: '2026-05-15',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: cents(1500_00),
          originSaleId: 'sale-single-a',
          originAcquisitionId: null,
        },
        // 3. Pagamento com origem explícita em acq-a em maio
        {
          cashEntryId: 'cash-explicit-a-may',
          effectiveDate: '2026-05-20',
          direction: 'outflow',
          origin: 'acquisition_supplier',
          amountCents: cents(400_00),
          originAcquisitionId: 'acq-a',
        },
      ]

      const chargeRecoveries = [
        // Recuperação inteira de R$ 100 da venda mista A+B em abril -> NÃO pode ser duplicada em A e em B!
        {
          recoveryId: 'rec-kit-ab',
          saleId: 'sale-kit-ab',
          chargeId: 'chg-kit-ab',
          chargeKind: 'sale_fee' as const,
          effectiveDate: '2026-04-05',
          competenceYear: 2026,
          competenceMonth: 4,
          amountCents: cents(100_00),
          reason: 'Crédito de taxa do kit misto',
        },
        // Recuperação com origem explícita em acq-a em abril -> atribuída diretamente a acq-a
        {
          recoveryId: 'rec-explicit-a',
          saleId: 'sale-single-a',
          chargeId: 'chg-single-a',
          chargeKind: 'sale_fee' as const,
          originAcquisitionId: 'acq-a',
          effectiveDate: '2026-04-12',
          competenceYear: 2026,
          competenceMonth: 4,
          amountCents: cents(50_00),
          reason: 'Crédito de taxa da venda exclusiva A',
        },
      ]

      const dataset = {
        companyId: SYNTHETIC_COMPANY_ID,
        businessDate: '2026-05-25',
        timezone: 'America/Sao_Paulo',
        saleUnits: [kitUnitA, kitUnitB, singleUnitA],
        chargeRecoveries,
        cashEntries,
        periodClosings: [
          {
            competenceYear: 2026,
            competenceMonth: 3,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-04-01T10:00:00Z',
            zeroActivityVerified: false,
          },
          {
            competenceYear: 2026,
            competenceMonth: 4,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-05-01T10:00:00Z',
            zeroActivityVerified: false,
          },
        ],
      }

      // (a) Filtro por acq-a na janela mar..mai:
      const sliceA = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-05',
        acquisitionId: 'acq-a',
      })

      // Abril de acq-a recebe apenas rec-explicit-a (R$ 50), NÃO recebe rec-kit-ab (R$ 100)!
      const aprA = sliceA.competenceSeries[1]!
      expect(aprA.chargeRecoveriesTotalCents).toBe(50_00n)
      expect(aprA.originRefs.chargeRecoveryIds).toEqual(['rec-explicit-a'])

      // Lacunas de atribuição expostas e valor preservado no total da empresa (R$ 150 = 100 + 50)
      expect(sliceA.sliceAttributionGaps).toMatchObject({
        hasGaps: true,
        unattributedChargeRecoveryCount: 1,
        unattributedChargeRecoveriesCents: 100_00n,
        unattributedChargeRecoveryIds: ['rec-kit-ab'],
        companyTotalChargeRecoveriesCents: 150_00n,
        unattributedCashEntryCount: 1,
        unattributedCashInflowsCents: 2000_00n,
        unattributedCashEntryIds: ['cash-kit-ab-may'],
      })

      // Caixa de acq-a em mar..mai: entrada R$ 1.500 (venda exclusiva) + saída R$ 400 (origem explícita); kit misto R$ 2.000 fora do lote e mantido no total da empresa (R$ 3.500)
      expect(sliceA.cashSeries.status).toBe('available')
      if (sliceA.cashSeries.status === 'available') {
        expect(sliceA.cashSeries.cashWindow).toEqual({
          kind: 'query_period',
          startMonth: '2026-03',
          endMonth: '2026-05',
        })
        expect(sliceA.cashSeries.totalInflowsCents).toBe(1500_00n)
        expect(sliceA.cashSeries.totalOutflowsCents).toBe(400_00n)
        expect(sliceA.cashSeries.companyCashWindowTotals.inflowsCents).toBe(3500_00n)
        expect(sliceA.cashSeries.unattributedCash).toEqual({
          hasUnattributedEntries: true,
          entryCount: 1,
          inflowsCents: 2000_00n,
          outflowsCents: 0n,
          cashEntryIds: ['cash-kit-ab-may'],
          reason: 'mixed_sale_or_unverifiable_attribution_kept_at_company_level',
        })
      }

      // Rollup de acq-a informa janela de caixa e lacunas de kit misto sem inflar totais atribuídos
      const rollupA = sliceA.acquisitionRollups[0]!
      expect(rollupA.totalChargeRecoveriesCents).toBe(50_00n)
      expect(rollupA.unattributedMixedSaleChargeRecoveriesCents).toBe(100_00n)
      expect(rollupA.unattributedMixedSaleChargeRecoveryIds).toEqual(['rec-kit-ab'])
      expect(rollupA.attributedCash).toEqual({
        status: 'available',
        cashWindow: { kind: 'query_period', startMonth: '2026-03', endMonth: '2026-05' },
        inflowsCents: 1500_00n,
        outflowsCents: 400_00n,
        netCashCents: 1100_00n,
        cashEntryIds: ['cash-explicit-a-may', 'cash-single-a-may'],
        unattributedMixedSaleCashInflowsCents: 2000_00n,
        unattributedMixedSaleCashOutflowsCents: 0n,
        unattributedMixedSaleCashEntryIds: ['cash-kit-ab-may'],
        capitalRecoveryPolicy: 'deferred_to_bi03_d22',
      })

      // (b) Filtro por acq-b: também NÃO recebe rec-kit-ab nem cash-kit-ab-may (zero dupla contagem!)
      const sliceB = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-05',
        acquisitionId: 'acq-b',
      })
      expect(sliceB.competenceSeries[1]!.chargeRecoveriesTotalCents).toBe(0n)
      expect(sliceB.sliceAttributionGaps.unattributedChargeRecoveryIds).toEqual(['rec-kit-ab'])
      expect(sliceB.sliceAttributionGaps.unattributedCashEntryIds).toEqual(['cash-kit-ab-may'])

      // (c) Consulta SOMENTE da competência de caixa posterior (2026-05..2026-05) com venda original em março (fora da janela):
      // usa o conjunto completo de linhas para validar que sale-single-a é exclusiva de acq-a e sale-kit-ab é mista!
      const mayOnlyA = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-05',
        endMonth: '2026-05',
        acquisitionId: 'acq-a',
      })
      expect(mayOnlyA.cashSeries.status).toBe('available')
      if (mayOnlyA.cashSeries.status === 'available') {
        expect(mayOnlyA.cashSeries.cashWindow).toEqual({
          kind: 'query_period',
          startMonth: '2026-05',
          endMonth: '2026-05',
        })
        expect(mayOnlyA.cashSeries.totalInflowsCents).toBe(1500_00n)
        expect(mayOnlyA.cashSeries.totalOutflowsCents).toBe(400_00n)
        expect(mayOnlyA.cashSeries.unattributedCash.cashEntryIds).toEqual(['cash-kit-ab-may'])
      }

      // (d) Consulta somente de mar..abr: rollup declara janela mar..abr (sem incluir caixa de maio!)
      const marAprA = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        acquisitionId: 'acq-a',
      })
      expect(marAprA.acquisitionRollups[0]!.attributedCash).toMatchObject({
        status: 'available',
        cashWindow: { kind: 'query_period', startMonth: '2026-03', endMonth: '2026-04' },
        inflowsCents: 0n,
        outflowsCents: 0n,
      })
    })
  })

  describe('Regressão Codex 3 · Filtros indisponíveis no legado, escopo do caixa e includeCashSeries=false', () => {
    it('rejeita filtros operacionais na fonte legada com erro tipado em vez de devolver total global', () => {
      const queriesWithUnsupportedFilters = [
        {
          source: 'legacy' as const,
          startMonth: '2026-03' as const,
          endMonth: '2026-03' as const,
          acquisitionId: 'acq-1',
          expectedField: 'acquisitionId',
        },
        {
          source: 'legacy' as const,
          startMonth: '2026-03' as const,
          endMonth: '2026-03' as const,
          category: 'GPU',
          expectedField: 'category',
        },
        {
          source: 'legacy' as const,
          startMonth: '2026-03' as const,
          endMonth: '2026-03' as const,
          condition: 'used' as const,
          expectedField: 'condition',
        },
        {
          source: 'legacy' as const,
          startMonth: '2026-03' as const,
          endMonth: '2026-03' as const,
          salesChannel: 'whatsapp' as const,
          expectedField: 'salesChannel',
        },
      ]

      for (const item of queriesWithUnsupportedFilters) {
        const validation = validateMonthlyAnalyticsQuery(item)
        expect(validation.ok).toBe(false)
        if (!validation.ok) {
          expect(validation.code).toBe('unsupported_filter_for_source')
          expect(validation.unsupportedFilters).toEqual([item.expectedField])
        }

        let caught: unknown = null
        try {
          buildLegacyMonthlyAnalytics(
            {
              companyId: SYNTHETIC_COMPANY_ID,
              businessDate: '2026-04-15',
              timezone: 'America/Sao_Paulo',
              sales: [],
            },
            item,
          )
        } catch (err) {
          caught = err
        }
        expect(caught).toBeInstanceOf(AnalyticsQueryValidationError)
        const typedErr = caught as AnalyticsQueryValidationError
        expect(typedErr.code).toBe('unsupported_filter_for_source')
        expect(typedErr.unsupportedFilters).toEqual([item.expectedField])
      }
    })

    it('declara filterScope explícito no caixa sob filtros de categoria/condição/canal e retorna omitted_by_query quando includeCashSeries=false', () => {
      const unit = makeUnit({
        saleId: 's-scope-1',
        saleLineId: 'l-scope-1',
        itemId: 'i-scope-1',
        category: 'GPU',
        condition: 'used',
        salesChannel: 'mercado_livre',
        originAcquisitionId: 'acq-scope',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
      })

      const cashEntry: OperationalCashEntryRecord = {
        cashEntryId: 'ce-scope-1',
        effectiveDate: '2026-03-12',
        direction: 'inflow',
        origin: 'sale_receipt',
        amountCents: cents(1500_00),
        originSaleId: 's-scope-1',
      }

      // 1. Filtros por unidade sem acquisitionId -> cashSeries declara escopo company_wide_ignoring_unsupported_unit_filters
      const byUnitFilters = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [unit],
          cashEntries: [cashEntry],
        },
        {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-03',
          category: 'GPU',
          condition: 'used',
          salesChannel: 'mercado_livre',
        },
      )

      expect(byUnitFilters.cashSeries.status).toBe('available')
      if (byUnitFilters.cashSeries.status === 'available') {
        expect(byUnitFilters.cashSeries.filterScope).toMatchObject({
          scopeKind: 'company_wide_ignoring_unsupported_unit_filters',
          appliedAcquisitionId: null,
          unsupportedActiveFilters: ['category', 'condition', 'salesChannel'],
        })
      }

      // 2. acquisitionId + category -> cashSeries declara acquisition_verifiable_ignoring_unsupported_unit_filters
      const byAcqAndCategory = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [unit],
          cashEntries: [cashEntry],
        },
        {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-03',
          acquisitionId: 'acq-scope',
          category: 'GPU',
        },
      )

      expect(byAcqAndCategory.cashSeries.status).toBe('available')
      if (byAcqAndCategory.cashSeries.status === 'available') {
        expect(byAcqAndCategory.cashSeries.filterScope).toMatchObject({
          scopeKind: 'acquisition_verifiable_ignoring_unsupported_unit_filters',
          appliedAcquisitionId: 'acq-scope',
          unsupportedActiveFilters: ['category'],
        })
      }

      // 3. includeCashSeries=false -> estado omitido explícito (nunca status='available' com zeros fabricados!)
      const cashOmitted = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-04-05',
          timezone: 'America/Sao_Paulo',
          saleUnits: [unit],
          cashEntries: [cashEntry],
        },
        {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-03',
          includeCashSeries: false,
        },
      )

      expect(cashOmitted.cashSeries).toEqual({
        status: 'omitted_by_query',
        reason: 'excluded_by_query_option',
        currencyCode: 'BRL',
        cashWindow: null,
        byMonth: null,
      })
      expect(cashOmitted.acquisitionRollups[0]!.attributedCash).toEqual({
        status: 'omitted_by_query',
        reason: 'excluded_by_query_option',
        cashWindow: null,
        capitalRecoveryPolicy: 'deferred_to_bi03_d22',
      })
    })
  })

  describe('Reforços internos · Duas categorias do mesmo lote e API isolada sem allSaleUnitsForAttribution', () => {
    it('não aplica recuperação inteira de encargo no subtotal de uma única categoria quando a venda mistura duas categorias do mesmo lote', () => {
      const sameLotGpu = makeUnit({
        saleId: 'sale-same-lot-2cat',
        saleLineId: 'line-same-lot-gpu',
        itemId: 'item-same-lot-gpu',
        category: 'GPU',
        originAcquisitionId: 'acq-same-lot',
        originAcquisitionTitle: 'PC Completo Mesmo Lote',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        grossAmountCents: cents(1500_00),
        feeAmountCents: cents(60_00),
        netRevenueAmountCents: signedCents(1440_00),
        allocatedCostCents: cents(1000_00),
        profitCents: signedCents(440_00),
      })
      const sameLotCpu = makeUnit({
        saleId: 'sale-same-lot-2cat',
        saleLineId: 'line-same-lot-cpu',
        itemId: 'item-same-lot-cpu',
        category: 'CPU',
        originAcquisitionId: 'acq-same-lot',
        originAcquisitionTitle: 'PC Completo Mesmo Lote',
        deliveryDate: '2026-03-10',
        competenceYear: 2026,
        competenceMonth: 3,
        grossAmountCents: cents(1000_00),
        feeAmountCents: cents(40_00),
        netRevenueAmountCents: signedCents(960_00),
        allocatedCostCents: cents(700_00),
        profitCents: signedCents(260_00),
      })

      const dataset = {
        companyId: SYNTHETIC_COMPANY_ID,
        businessDate: '2026-04-20',
        timezone: 'America/Sao_Paulo',
        saleUnits: [sameLotGpu, sameLotCpu],
        chargeRecoveries: [
          {
            recoveryId: 'rec-same-lot-fee',
            saleId: 'sale-same-lot-2cat',
            chargeId: 'chg-same-lot-fee',
            chargeKind: 'sale_fee' as const,
            effectiveDate: '2026-04-05',
            competenceYear: 2026,
            competenceMonth: 4,
            amountCents: cents(100_00),
            reason: 'Crédito integral da taxa da venda',
          },
        ],
      }

      // Filtro por categoria GPU: nem o mensal nem o rollup do lote devem somar os R$ 100 da venda com 2 categorias
      const gpuSlice = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        category: 'GPU',
      })
      expect(gpuSlice.competenceSeries[1]!.chargeRecoveriesTotalCents).toBe(0n)
      expect(gpuSlice.sliceAttributionGaps).toMatchObject({
        hasGaps: true,
        unattributedChargeRecoveryCount: 1,
        unattributedChargeRecoveriesCents: 100_00n,
        unattributedChargeRecoveryIds: ['rec-same-lot-fee'],
        companyTotalChargeRecoveriesCents: 100_00n,
      })
      expect(gpuSlice.acquisitionRollups).toHaveLength(1)
      expect(gpuSlice.acquisitionRollups[0]!.totalChargeRecoveriesCents).toBe(0n)
      expect(gpuSlice.acquisitionRollups[0]!.accumulatedRealizedProfit).toEqual({
        status: 'available',
        value: 440_00n,
      })
      expect(gpuSlice.acquisitionRollups[0]!.unattributedMixedSaleChargeRecoveriesCents).toBe(
        100_00n,
      )
      expect(gpuSlice.acquisitionRollups[0]!.unattributedMixedSaleChargeRecoveryIds).toEqual([
        'rec-same-lot-fee',
      ])

      // Filtro por categoria CPU: mesma proteção (sem dupla contagem entre GPU e CPU)
      const cpuSlice = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        category: 'CPU',
      })
      expect(cpuSlice.acquisitionRollups[0]!.totalChargeRecoveriesCents).toBe(0n)
      expect(cpuSlice.acquisitionRollups[0]!.unattributedMixedSaleChargeRecoveriesCents).toBe(
        100_00n,
      )

      // Sem filtro de categoria (ou filtrando apenas pelo lote): todas as linhas da venda pertencem ao recorte -> R$ 100 atribuído 1 vez
      const lotOnlySlice = buildOperationalMonthlyAnalytics(dataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        acquisitionId: 'acq-same-lot',
      })
      expect(lotOnlySlice.competenceSeries[1]!.chargeRecoveriesTotalCents).toBe(100_00n)
      expect(lotOnlySlice.acquisitionRollups[0]!.totalChargeRecoveriesCents).toBe(100_00n)
      expect(lotOnlySlice.acquisitionRollups[0]!.unattributedMixedSaleChargeRecoveriesCents).toBe(0n)
      expect(lotOnlySlice.acquisitionRollups[0]!.accumulatedRealizedProfit).toEqual({
        status: 'available',
        value: 800_00n, // 440 + 260 + 100
      })
    })

    it('buildAcquisitionOriginRollups sem allSaleUnitsForAttribution não infere atribuição exclusiva por saleId e preserva origens explícitas', () => {
      const filteredUnitA = buildUnitOriginDetail(
        makeUnit({
          saleId: 'sale-unknown-completeness',
          saleLineId: 'line-a-only',
          itemId: 'item-a-only',
          originAcquisitionId: 'acq-a',
          originAcquisitionTitle: 'Lote A',
          deliveryDate: '2026-03-10',
          competenceYear: 2026,
          competenceMonth: 3,
          grossAmountCents: cents(1200_00),
          allocatedCostCents: cents(800_00),
          profitCents: signedCents(400_00),
        }),
      )

      const rollups = buildAcquisitionOriginRollups({
        unitOrigins: [filteredUnitA],
        // allSaleUnitsForAttribution intencionalmente omitido!
        chargeRecoveries: [
          {
            recoveryId: 'rec-sale-only',
            saleId: 'sale-unknown-completeness',
            chargeId: 'chg-1',
            chargeKind: 'sale_fee',
            effectiveDate: '2026-04-02',
            competenceYear: 2026,
            competenceMonth: 4,
            amountCents: cents(90_00),
            reason: 'Sem originAcquisitionId explícito',
          },
          {
            recoveryId: 'rec-explicit-acq',
            saleId: 'sale-unknown-completeness',
            chargeId: 'chg-2',
            chargeKind: 'sale_fee',
            originAcquisitionId: 'acq-a',
            effectiveDate: '2026-04-03',
            competenceYear: 2026,
            competenceMonth: 4,
            amountCents: cents(30_00),
            reason: 'Com originAcquisitionId explícito',
          },
        ],
        cashEntries: [
          {
            cashEntryId: 'ce-sale-only',
            effectiveDate: '2026-03-15',
            direction: 'inflow',
            origin: 'sale_receipt',
            amountCents: cents(1200_00),
            originSaleId: 'sale-unknown-completeness',
            originAcquisitionId: null,
          },
          {
            cashEntryId: 'ce-explicit-acq',
            effectiveDate: '2026-03-01',
            direction: 'outflow',
            origin: 'acquisition_supplier',
            amountCents: cents(800_00),
            originAcquisitionId: 'acq-a',
          },
        ],
      })

      expect(rollups).toHaveLength(1)
      const rollupA = rollups[0]!
      // Origens explícitas preservadas: R$ 30 de recuperação e R$ 800 de saída de fornecedor
      expect(rollupA.totalChargeRecoveriesCents).toBe(30_00n)
      expect(rollupA.accumulatedRealizedProfit).toEqual({
        status: 'available',
        value: 430_00n,
      })
      // Fatos sem originAcquisitionId explícito ficam em lacuna (não inferidos sem allSaleUnitsForAttribution)
      expect(rollupA.unattributedMixedSaleChargeRecoveriesCents).toBe(90_00n)
      expect(rollupA.unattributedMixedSaleChargeRecoveryIds).toEqual(['rec-sale-only'])
      expect(rollupA.attributedCash).toEqual({
        status: 'available',
        cashWindow: { kind: 'unbounded_dataset', startMonth: null, endMonth: null },
        inflowsCents: 0n,
        outflowsCents: 800_00n,
        netCashCents: -800_00n,
        cashEntryIds: ['ce-explicit-acq'],
        unattributedMixedSaleCashInflowsCents: 1200_00n,
        unattributedMixedSaleCashOutflowsCents: 0n,
        unattributedMixedSaleCashEntryIds: ['ce-sale-only'],
        capitalRecoveryPolicy: 'deferred_to_bi03_d22',
      })
    })
  })

  describe('BI-01 Fechamento v1 · Política de despesas gerais, invalidação retroativa e faixa de fuso', () => {
    it('deduz despesas gerais operacionais uma vez por competência apenas com cobertura atestada, lucro completo e sem filtro estreito', () => {
      const baseDataset = {
        companyId: SYNTHETIC_COMPANY_ID,
        businessDate: '2026-06-15',
        timezone: 'America/Sao_Paulo',
        saleUnits: [
          makeUnit({
            saleId: 's-mar-exp',
            saleLineId: 'l-mar-exp',
            itemId: 'i-mar-exp',
            deliveryDate: '2026-03-10',
            competenceYear: 2026,
            competenceMonth: 3,
            grossAmountCents: cents(1500_00),
            allocatedCostCents: cents(1000_00),
            profitCents: signedCents(500_00),
          }),
          makeUnit({
            saleId: 's-apr-exp',
            saleLineId: 'l-apr-exp',
            itemId: 'i-apr-exp',
            deliveryDate: '2026-04-12',
            competenceYear: 2026,
            competenceMonth: 4,
            grossAmountCents: cents(1200_00),
            allocatedCostCents: cents(1000_00),
            profitCents: signedCents(200_00),
          }),
          makeUnit({
            saleId: 's-may-unk',
            saleLineId: 'l-may-unk',
            itemId: 'i-may-unk',
            deliveryDate: '2026-05-10',
            competenceYear: 2026,
            competenceMonth: 5,
            grossAmountCents: cents(900_00),
            costState: 'unknown',
            costOrigin: 'unknown',
            allocatedCostCents: null,
            directCostCents: cents(0),
            totalCostCents: null,
            profitCents: null,
          }),
        ],
        generalExpensesReference: [
          {
            obligationId: 'obl-mar-1',
            competenceDate: '2026-03-05',
            competenceYear: 2026,
            competenceMonth: 3,
            amountCents: cents(250_00),
            description: 'Aluguel março',
          },
          {
            obligationId: 'obl-apr-1',
            competenceDate: '2026-04-05',
            competenceYear: 2026,
            competenceMonth: 4,
            amountCents: cents(350_00),
            description: 'Aluguel abril (gera resultado negativo após despesas)',
          },
          {
            obligationId: 'obl-may-1',
            competenceDate: '2026-05-05',
            competenceYear: 2026,
            competenceMonth: 5,
            amountCents: cents(100_00),
            description: 'Despesa de mês com custo desconhecido',
          },
          {
            obligationId: 'obl-feb-1',
            competenceDate: '2026-02-05',
            competenceYear: 2026,
            competenceMonth: 2,
            amountCents: cents(120_00),
            description: 'Despesa de mês com zero de vendas confirmado',
          },
        ],
        periodClosings: [
          {
            competenceYear: 2026,
            competenceMonth: 2,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-03-01T12:00:00Z',
            zeroActivityVerified: true,
            generalExpensesCoverageAttested: true,
            closingId: 'cl-feb',
            closingSequence: 1,
            validationStatus: 'valid' as const,
          },
          {
            competenceYear: 2026,
            competenceMonth: 3,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-04-01T12:00:00Z',
            zeroActivityVerified: false,
            generalExpensesCoverageAttested: true,
            closingId: 'cl-mar',
            closingSequence: 1,
            validationStatus: 'valid' as const,
          },
          {
            competenceYear: 2026,
            competenceMonth: 4,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-05-01T12:00:00Z',
            zeroActivityVerified: false,
            generalExpensesCoverageAttested: true,
            closingId: 'cl-apr',
            closingSequence: 1,
            validationStatus: 'valid' as const,
          },
          {
            competenceYear: 2026,
            competenceMonth: 5,
            source: 'operational' as const,
            closingStatus: 'closed' as const,
            declaredCoverage: 'complete' as const,
            closedAt: '2026-06-01T12:00:00Z',
            zeroActivityVerified: false,
            generalExpensesCoverageAttested: true,
            closingId: 'cl-may',
            closingSequence: 1,
            validationStatus: 'valid' as const,
          },
        ],
      }

      const report = buildOperationalMonthlyAnalytics(baseDataset, {
        source: 'operational',
        startMonth: '2026-02',
        endMonth: '2026-05',
      })

      const [feb, mar, apr, may] = report.competenceSeries
      // Fev: zero de vendas confirmado (lucro 0) - despesa atestada 120 = -120
      expect(feb!.realizedProfit).toEqual({ status: 'available', value: 0n })
      expect(feb!.resultAfterGeneralExpenses).toEqual({
        status: 'available',
        value: -120_00n,
        deductedGeneralExpensesCents: 120_00n,
        deductedObligationCount: 1,
        policyVersion: 'operational_v1_attested_once_per_competence',
      })

      // Mar: lucro realizado permanece R$ 500 (indicador separado!); resultado após despesas = R$ 250
      expect(mar!.realizedProfit).toEqual({ status: 'available', value: 500_00n })
      expect(mar!.resultAfterGeneralExpenses).toEqual({
        status: 'available',
        value: 250_00n,
        deductedGeneralExpensesCents: 250_00n,
        deductedObligationCount: 1,
        policyVersion: 'operational_v1_attested_once_per_competence',
      })
      // Recorde continua comparando lucro realizado (R$ 500), não resultado após despesas
      expect(report.recordSummary.status).toBe('single_winner')
      expect(report.recordSummary.recordProfitCents).toBe(500_00n)

      // Abr: lucro R$ 200 - despesas R$ 350 = prejuízo operacional líquido de -R$ 150
      expect(apr!.realizedProfit).toEqual({ status: 'available', value: 200_00n })
      expect(apr!.resultAfterGeneralExpenses).toEqual({
        status: 'available',
        value: -150_00n,
        deductedGeneralExpensesCents: 350_00n,
        deductedObligationCount: 1,
        policyVersion: 'operational_v1_attested_once_per_competence',
      })

      // Mai: custo desconhecido impede lucro completo -> bloqueia dedução de despesas mesmo com atestação!
      expect(may!.realizedProfit).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'cost_unknown',
      })
      expect(may!.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'cost_unknown',
      })

      // Recorte filtrado (ex.: por categoria) nunca deduz despesa geral da empresa!
      const filteredReport = buildOperationalMonthlyAnalytics(baseDataset, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-03',
        category: 'GPU',
      })
      expect(filteredReport.competenceSeries[0]!.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'narrow_filter_excludes_company_general_expenses',
      })

      // Obrigação de despesa geral duplicada é rejeitada para garantir que nunca entra duas vezes
      expect(() =>
        buildOperationalMonthlyAnalytics(
          {
            ...baseDataset,
            generalExpensesReference: [
              baseDataset.generalExpensesReference[0]!,
              baseDataset.generalExpensesReference[0]!,
            ],
          },
          { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
        ),
      ).toThrow(/Despesa geral duplicada/)
    })

    it('invalida elegibilidade e resultado após despesas quando o fechamento sofre alteração retroativa sem sobrescrever histórico', () => {
      const report = buildOperationalMonthlyAnalytics(
        {
          companyId: SYNTHETIC_COMPANY_ID,
          businessDate: '2026-05-15',
          timezone: 'America/Sao_Paulo',
          saleUnits: [
            makeUnit({
              saleId: 's-ret',
              saleLineId: 'l-ret',
              itemId: 'i-ret',
              deliveryDate: '2026-03-10',
              competenceYear: 2026,
              competenceMonth: 3,
              grossAmountCents: cents(1500_00),
              allocatedCostCents: cents(1000_00),
              profitCents: signedCents(500_00),
            }),
          ],
          generalExpensesReference: [
            {
              obligationId: 'obl-ret-1',
              competenceDate: '2026-03-05',
              competenceYear: 2026,
              competenceMonth: 3,
              amountCents: cents(100_00),
              description: 'Despesa retroativa',
            },
          ],
          periodClosings: [
            {
              competenceYear: 2026,
              competenceMonth: 3,
              source: 'operational',
              // Mesmo se algum chamador tentar passar 'closed', validationStatus=invalidated bloqueia defensivamente!
              closingStatus: 'closed',
              declaredCoverage: 'complete',
              closedAt: '2026-04-01T12:00:00Z',
              lastClosedAt: '2026-04-01T12:00:00Z',
              zeroActivityVerified: false,
              generalExpensesCoverageAttested: true,
              closingId: 'cl-ret-1',
              closingSequence: 1,
              closingHistoryCount: 1,
              validationStatus: 'invalidated_by_retroactive_change',
              invalidationReasons: ['general_expenses_changed'],
              evidenceFingerprint: 'a'.repeat(64),
              currentEvidenceFingerprint: 'b'.repeat(64),
            },
          ],
        },
        { source: 'operational', startMonth: '2026-03', endMonth: '2026-03' },
      )

      const mar = report.competenceSeries[0]!
      expect(mar.closingStatus).toBe('unconfirmed')
      expect(mar.closedAt).toBeNull()
      expect(mar.coverageStatus).toBe('unverified_coverage')
      expect(mar.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['not_closed', 'missing_coverage_evidence'],
      })
      expect(mar.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 500_00n,
        reason: 'missing_period_coverage_evidence',
      })
      expect(mar.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'closing_invalidated_by_retroactive_change',
      })
      expect(mar.closingEvidence).toMatchObject({
        closingId: 'cl-ret-1',
        closingSequence: 1,
        validationStatus: 'invalidated_by_retroactive_change',
        invalidationReasons: ['general_expenses_changed'],
        lastClosedAt: '2026-04-01T12:00:00Z',
        evidenceFingerprint: 'a'.repeat(64),
        currentEvidenceFingerprint: 'b'.repeat(64),
      })
      expect(report.recordSummary.status).toBe('unavailable')
    })

    it('rejeita atestação de dedução automática de despesas no legado e aplica faixa de fuso na virada do mês', () => {
      expect(() =>
        buildLegacyMonthlyAnalytics(
          {
            companyId: SYNTHETIC_COMPANY_ID,
            businessDate: '2026-05-15',
            timezone: 'America/Sao_Paulo',
            sales: [],
            periodClosings: [
              {
                competenceYear: 2026,
                competenceMonth: 3,
                source: 'legacy',
                closingStatus: 'closed',
                declaredCoverage: 'complete',
                closedAt: '2026-04-01T12:00:00Z',
                zeroActivityVerified: true,
                generalExpensesCoverageAttested: true,
              },
            ],
          },
          { source: 'legacy', startMonth: '2026-03', endMonth: '2026-03' },
        ),
      ).toThrow(/Fonte legada não permite atestar dedução automática/)

      // Instante exato de virada de mês UTC: 2026-05-01T01:30:00Z
      // - Em America/Sao_Paulo (UTC-3): ainda é 2026-04-30 -> 2026-04 é mês em curso (NÃO fechável)
      // - Em Asia/Tokyo (UTC+9): já é 2026-05-01 -> 2026-04 é mês passado (fechável), 2026-05 é em curso
      const rolloverInstant = new Date('2026-05-01T01:30:00Z')
      const spCheck = isCompetencePastInTimezone(2026, 4, 'America/Sao_Paulo', rolloverInstant)
      expect(spCheck).toEqual({
        isPast: false,
        resolvedTimezone: 'America/Sao_Paulo',
        businessDate: '2026-04-30',
        currentCompetenceKey: '2026-04',
      })

      const tokyoCheckApr = isCompetencePastInTimezone(2026, 4, 'Asia/Tokyo', rolloverInstant)
      expect(tokyoCheckApr).toEqual({
        isPast: true,
        resolvedTimezone: 'Asia/Tokyo',
        businessDate: '2026-05-01',
        currentCompetenceKey: '2026-05',
      })

      const tokyoCheckMay = isCompetencePastInTimezone(2026, 5, 'Asia/Tokyo', rolloverInstant)
      expect(tokyoCheckMay.isPast).toBe(false)

      // Fuso inválido cai para America/Sao_Paulo sem quebrar
      const fallback = resolveBusinessDateInTimezone('Mars/Olympus_Mons', rolloverInstant)
      expect(fallback).toEqual({
        resolvedTimezone: 'America/Sao_Paulo',
        businessDate: '2026-04-30',
      })
      expect(isCompetencePastForBusinessDate(2026, 3, '2026-04-30')).toBe(true)
      expect(isCompetencePastForBusinessDate(2026, 4, '2026-04-30')).toBe(false)
    })
  })
})
