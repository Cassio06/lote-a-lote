/**
 * Adaptador entre o contrato de Vendas da NEG-04 (`SaleDetail` e os comandos de ajuste,
 * reembolso e recuperação) e os modelos de visualização dos painéis.
 *
 * Os números de cada revisão saem dos helpers puros de `src/domain/sales.ts`
 * (`computeSaleAdjustmentPreview`, `computeSaleRefundPreview` e `computeSaleChargeRecoveryPreview`).
 * Este módulo só traduz entradas e saídas: não repete fórmula, não infere pagamento e trata a
 * recusa do domínio (`RangeError`) como bloqueio da revisão.
 */
import { formatBrlCents, formatCentsForInput, formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import type { PaymentMethod } from '../../domain/finance'
import {
  SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS,
  SALE_ADJUSTMENT_KIND_LABELS,
  SALE_CHARGE_KIND_LABELS,
  SALE_REFUND_SOURCE_KIND_LABELS,
  computeSaleAdjustmentPreview,
  computeSaleChargeRecoveryPreview,
  computeSaleRefundPreview,
  extractSaleCompetence,
  type SaleRefundSourceKind,
} from '../../domain/sales'
import type {
  RecordSaleAdjustmentInput,
  RecordSaleChargeRecoveryInput,
  RecordSaleRefundInput,
  SaleDetail,
  SaleLineItem,
} from '../../sales/types'
import type {
  AdjustmentDraftView,
  AdjustmentKindView,
  AdjustmentLineView,
  AdjustmentReviewView,
  ChargeRecoveryDraftView,
  ChargeRecoveryReviewView,
  EffectLineView,
  OriginalSaleView,
  RecoverableChargeView,
  RefundDraftView,
  RefundReviewView,
  RefundSourceView,
  ReviewFactView,
  SaleHistoryEntryView,
  SaleLineView,
} from './adjustmentTypes'

const zero = parseMoneyCents(0)

function competenceKey(isoDate: string): string {
  const { competenceYear, competenceMonth } = extractSaleCompetence(isoDate)
  return `${competenceYear}-${String(competenceMonth).padStart(2, '0')}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Não foi possível calcular a revisão.'
}

/** Resultado de uma preparação: a revisão sempre existe; a entrada só quando não há bloqueio. */
export interface PreparedCommand<TReview, TInput> {
  readonly review: TReview
  readonly input: TInput | null
}

/* ---------- Venda original, linhas e histórico ---------- */

export function describeSale(detail: SaleDetail): string {
  const base = `Venda de ${formatIsoDatePtBr(detail.sale.deliveryDate)}`
  return detail.sale.customerName ? `${base} · ${detail.sale.customerName}` : base
}

function isReturned(line: SaleLineItem): boolean {
  return Boolean(line.returnedInAdjustmentId)
}

function toLineView(line: SaleLineItem, kind: AdjustmentKindView): SaleLineView {
  const returned = isReturned(line)
  const remaining = line.remainingAdjustableRevenueCents ?? line.chargedAmountCents
  const adjustable = kind === 'physical_return' ? true : remaining > 0
  const selectable = !returned && adjustable
  return {
    lineId: line.id,
    unitLabel: line.title,
    sku: line.sku,
    serial: null,
    cycleNumber: line.itemCycleNumber ?? 1,
    allocatedPriceCents: line.chargedAmountCents,
    unitCostCents: line.totalCostCents,
    remainingAdjustableRevenueCents: line.remainingAdjustableRevenueCents ?? null,
    state: returned ? 'returned' : 'sold',
    selectable,
    unavailableReason: returned
      ? `Esta unidade já foi devolvida${line.returnedEffectiveDate ? ` em ${formatIsoDatePtBr(line.returnedEffectiveDate)}` : ''}.`
      : !adjustable
        ? 'Esta linha não tem mais valor cobrado para ajustar.'
        : undefined,
  }
}

function historyOf(detail: SaleDetail): readonly SaleHistoryEntryView[] {
  const entries: SaleHistoryEntryView[] = [
    {
      key: `sale-${detail.sale.id}`,
      label: 'Venda confirmada',
      date: detail.sale.deliveryDate,
      amountCents: detail.sale.chargedAmountCents,
      note: 'Valor cobrado original, que nunca é reescrito.',
    },
  ]
  for (const payment of detail.carriedReservationPayments) {
    entries.push({
      key: `carried-${payment.reservationPaymentId}`,
      label: 'Sinal reaproveitado da reserva',
      date: payment.effectiveDate,
      amountCents: payment.netAppliedCents,
    })
  }
  for (const receipt of detail.receipts) {
    const withheld = receipt.withheldFeeCents + receipt.withheldFreightCents
    entries.push({
      key: `receipt-${receipt.id}`,
      label: 'Recebimento do cliente',
      date: receipt.effectiveDate,
      amountCents: receipt.grossAmountCents,
      note: withheld > 0 ? `Taxa e frete descontados do pagamento: ${formatBrlCents(parseMoneyCents(withheld))}` : undefined,
    })
  }
  for (const settlement of detail.chargeSettlements) {
    entries.push({
      key: `settlement-${settlement.id}`,
      label: `Liquidação de encargo · ${SALE_CHARGE_KIND_LABELS[settlement.chargeKind]}`,
      date: settlement.effectiveDate,
      amountCents: settlement.amountCents,
      note: 'Saída de caixa',
    })
  }
  for (const adjustment of detail.adjustments ?? []) {
    entries.push({
      key: `adjustment-${adjustment.id}`,
      label: SALE_ADJUSTMENT_KIND_LABELS[adjustment.adjustmentKind],
      date: adjustment.effectiveDate,
      amountCents: adjustment.revenueAdjustmentCents,
      note:
        adjustment.cancelledReceivableCents > 0
          ? `Saldo cancelado: ${formatBrlCents(adjustment.cancelledReceivableCents)} · ${adjustment.reason}`
          : adjustment.reason,
    })
  }
  for (const refund of detail.refunds ?? []) {
    entries.push({
      key: `refund-${refund.id}`,
      label: 'Reembolso efetivo',
      date: refund.effectiveDate,
      amountCents: refund.amountCents,
      note: `${SALE_REFUND_SOURCE_KIND_LABELS[refund.sourceKind]} · ${refund.reason}`,
    })
  }
  for (const recovery of detail.chargeRecoveries ?? []) {
    entries.push({
      key: `recovery-${recovery.id}`,
      label: `Recuperação de encargo · ${SALE_CHARGE_KIND_LABELS[recovery.chargeKind]}`,
      date: recovery.effectiveDate,
      amountCents: recovery.amountCents,
      note: recovery.creditReference ? `Crédito ${recovery.creditReference}` : recovery.reason,
    })
  }
  // A ordenação é estável: fatos do mesmo dia mantêm a ordem acima (venda antes dos ajustes).
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry.date === b.entry.date ? a.index - b.index : a.entry.date < b.entry.date ? -1 : 1))
    .map(({ entry }) => entry)
}

export function toOriginalSaleView(detail: SaleDetail, kind: AdjustmentKindView = 'physical_return'): OriginalSaleView {
  return {
    saleId: detail.sale.id,
    saleCode: describeSale(detail),
    saleDate: detail.sale.deliveryDate,
    customerLabel: detail.sale.customerName,
    version: detail.sale.version,
    chargedAmountCents: detail.sale.chargedAmountCents,
    isKit: detail.lines.length > 1,
    lines: detail.lines.map((line) => toLineView(line, kind)),
    history: historyOf(detail),
  }
}

/* ---------- Ajuste de receita e retorno físico ---------- */

export function toAdjustmentLines(detail: SaleDetail, lineIds: readonly string[]): readonly AdjustmentLineView[] {
  return lineIds.flatMap((lineId) => {
    const line = detail.lines.find((candidate) => candidate.id === lineId)
    return line
      ? [{ lineId, label: line.title, remainingAdjustableCents: line.remainingAdjustableRevenueCents ?? null }]
      : []
  })
}

/** Rascunho inicial: data de hoje e contra-receita sugerida igual ao que ainda pode ser ajustado. */
export function initialAdjustmentDraft(detail: SaleDetail, lineIds: readonly string[]): AdjustmentDraftView {
  const lineRevenue: Record<string, string> = {}
  for (const line of detail.lines) {
    if (lineIds.includes(line.id)) {
      lineRevenue[line.id] = formatCentsForInput(line.remainingAdjustableRevenueCents ?? line.chargedAmountCents)
    }
  }
  return { effectiveDate: detail.businessDate, reason: '', lineRevenue, cancelReceivable: '' }
}

export interface AdjustmentPrepareOptions {
  readonly companyId: string
  readonly detail: SaleDetail
  readonly kind: AdjustmentKindView
  readonly lineIds: readonly string[]
  readonly draft: AdjustmentDraftView
  /**
   * Versão vigente de cada unidade devolvida, lida do estoque. Obrigatória na devolução física:
   * sem ela a revisão fica bloqueada. A versão após a venda nunca substitui a vigente.
   */
  readonly itemVersions?: Readonly<Record<string, number | undefined>>
  /** Texto do bloqueio quando a leitura das versões vigentes não foi possível (serviço ausente). */
  readonly itemVersionsUnavailableMessage?: string
  /** Gera a chave da tentativa; injetável para testes. */
  readonly newKey?: () => string
}

function blockedReview<TDraft>(forDraft: TDraft, baseVersion: number, blockers: readonly string[]) {
  return { forDraft, baseVersion, facts: [], effects: [], blockers, warnings: [] } as const
}

export function prepareAdjustment(options: AdjustmentPrepareOptions): PreparedCommand<AdjustmentReviewView, RecordSaleAdjustmentInput> {
  const { companyId, detail, kind, lineIds, draft, itemVersions = {}, itemVersionsUnavailableMessage, newKey = () => generateIdempotencyKey('neg04-adjustment') } = options
  const { sale } = detail
  const fail = (message: string) => ({ review: blockedReview(draft, sale.version, [message]), input: null })

  const lines = lineIds.map((lineId) => detail.lines.find((candidate) => candidate.id === lineId))
  if (lines.some((line) => line === undefined)) return fail('Uma das linhas escolhidas não existe mais nesta venda.')
  const selected = lines as readonly SaleLineItem[]

  const revenueByLine = new Map<string, MoneyCents>()
  for (const line of selected) {
    const parsed = parseBrlInputToCents(draft.lineRevenue[line.id] ?? '')
    if (!parsed.ok || parsed.value === null) return fail(`${line.title}: informe a contra-receita em reais.`)
    revenueByLine.set(line.id, parsed.value)
  }
  let cancelReceivableCents: MoneyCents | null = null
  if (draft.cancelReceivable.trim() !== '') {
    const parsed = parseBrlInputToCents(draft.cancelReceivable)
    if (!parsed.ok) return fail(`Saldo a cancelar: ${parsed.error}`)
    cancelReceivableCents = parsed.value
  }

  const physicalReturn = kind === 'physical_return'
  const currentItemVersions = new Map<string, number>()
  if (physicalReturn) {
    for (const line of selected) {
      const version = itemVersions[line.itemId]
      if (version !== undefined && Number.isInteger(version) && version >= 0) currentItemVersions.set(line.itemId, version)
    }
    const unknown = selected.filter((line) => !currentItemVersions.has(line.itemId))
    if (unknown.length > 0) {
      if (itemVersionsUnavailableMessage) return fail(itemVersionsUnavailableMessage)
      return fail(
        `Atualize a versão atual no estoque de ${unknown.map((line) => line.title).join(', ')} antes de revisar a devolução física.`,
      )
    }
  }
  let preview: ReturnType<typeof computeSaleAdjustmentPreview>
  try {
    preview = computeSaleAdjustmentPreview({
      adjustmentKind: kind,
      effectiveDate: draft.effectiveDate,
      saleChargedAmountCents: sale.chargedAmountCents,
      totalReceivableSettledCents: sale.totalReceivableSettledCents,
      priorCancelledReceivableCents: sale.cancelledReceivableCents ?? zero,
      priorAdjustedRevenueTotalCents: sale.adjustedRevenueTotalCents ?? zero,
      cancelReceivableCents,
      lines: selected.map((line) => ({
        saleLineId: line.id,
        itemId: line.itemId,
        originalChargedAmountCents: line.chargedAmountCents,
        alreadyAdjustedRevenueCents: line.adjustedRevenueTotalCents ?? zero,
        alreadyPhysicallyReturned: isReturned(line),
        originalTotalCostCents: line.totalCostCents,
        physicalReturn,
        revenueAdjustmentCents: revenueByLine.get(line.id) ?? zero,
      })),
    })
  } catch (error) {
    return fail(messageOf(error))
  }

  const competence = competenceKey(preview.effectiveDate)
  const effects: EffectLineView[] = [
    {
      key: 'revenue-adjustment',
      kind: 'sale_adjustment',
      label: 'Ajuste de receita (contra-receita)',
      effectiveDate: preview.effectiveDate,
      competenceMonth: competence,
      amountCents: preview.revenueAdjustmentCents,
      cashMovement: 'none',
      note: 'Reduz a receita do mês da data efetiva. A venda original e o mês dela não mudam.',
    },
  ]
  if (preview.returnedItemCount > 0) {
    effects.push({
      key: 'physical-return',
      kind: 'physical_return',
      label: `Retorno físico ao estoque · ${preview.returnedItemCount} ${preview.returnedItemCount === 1 ? 'unidade' : 'unidades'}`,
      effectiveDate: preview.effectiveDate,
      competenceMonth: competence,
      amountCents: preview.reintegratedCostCents,
      cashMovement: 'none',
      note:
        preview.reintegratedCostCents === null
          ? `${SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS[preview.costCompleteness]}. Custo reintegrado não apurado, nunca R$ 0,00.`
          : 'Custo da venda original devolvido ao estoque. Cada unidade volta em avaliação, em um novo ciclo.',
    })
  }
  effects.push({
    key: 'balance-cancellation',
    kind: 'balance_cancellation',
    label: 'Cancelamento de saldo a receber',
    effectiveDate: preview.effectiveDate,
    competenceMonth: null,
    amountCents: preview.cancelledReceivableCents,
    cashMovement: 'none',
    note: 'Só reduz o que ainda era devido. Não gera caixa.',
  })

  const facts: ReviewFactView[] = [
    { key: 'revenue', label: 'Contra-receita do ajuste', cents: preview.revenueAdjustmentCents, note: `Data de referência ${formatIsoDatePtBr(preview.effectiveDate)}` },
    { key: 'cancelled', label: 'Saldo a cancelar', cents: preview.cancelledReceivableCents, note: 'Sem movimento de caixa' },
    { key: 'after', label: 'Saldo a receber depois', cents: preview.receivableRemainingAfterCents, note: `Antes: ${formatBrlCents(preview.receivableRemainingBeforeCents)}` },
    {
      key: 'cost',
      label: 'Custo reintegrado',
      cents: preview.reintegratedCostCents,
      emptyLabel: 'Custo desconhecido',
      note: SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS[preview.costCompleteness],
    },
    { key: 'profit', label: 'Impacto no lucro', cents: preview.profitImpactCents, emptyLabel: 'Indisponível' },
    {
      key: 'excess',
      label: 'Excedente sobre o saldo',
      cents: preview.refundableExcessDeltaCents,
      note: 'Só vira reembolso quando o dinheiro sair de fato, em passo separado.',
    },
  ]

  const warnings: string[] = ['Taxas e fretes já efetivos continuam como encargo. A recuperação é um passo separado e documentado.']
  if (preview.costCompleteness === 'partial' || preview.costCompleteness === 'unknown') {
    warnings.push('O impacto no lucro fica indisponível porque há unidade devolvida com custo desconhecido.')
  }

  const review: AdjustmentReviewView = {
    forDraft: draft,
    baseVersion: sale.version,
    facts,
    effects,
    blockers: [],
    warnings,
  }

  const input: RecordSaleAdjustmentInput = {
    companyId,
    idempotencyKey: newKey(),
    saleId: sale.id,
    expectedVersion: sale.version,
    adjustmentKind: kind,
    effectiveDate: draft.effectiveDate,
    reason: draft.reason.trim(),
    cancelReceivableCents,
    lines: selected.map((line) => ({
      saleLineId: line.id,
      physicalReturn,
      expectedItemVersion: physicalReturn ? (currentItemVersions.get(line.itemId) ?? null) : null,
      revenueAdjustmentCents: revenueByLine.get(line.id) ?? zero,
    })),
  }
  return { review, input }
}

/* ---------- Reembolso efetivo ---------- */

export function toRefundSources(detail: SaleDetail): readonly RefundSourceView[] {
  const sources: RefundSourceView[] = []
  for (const receipt of detail.receipts) {
    sources.push({
      key: `sale_receipt:${receipt.id}`,
      label: `Recebimento de ${formatBrlCents(receipt.grossAmountCents)}`,
      receivedOn: receipt.effectiveDate,
      refundableRemainingCents: receipt.refundableRemainingCents ?? null,
    })
  }
  for (const payment of detail.carriedReservationPayments) {
    if (!payment.id) continue
    sources.push({
      key: `carried_reservation_payment:${payment.id}`,
      label: `Sinal reaproveitado de ${formatBrlCents(payment.netAppliedCents)}`,
      receivedOn: payment.effectiveDate,
      refundableRemainingCents: payment.saleRefundableRemainingCents ?? null,
    })
  }
  return sources
}

export function initialRefundDraft(detail: SaleDetail): RefundDraftView {
  return { sourceKey: '', amount: '', effectiveDate: detail.businessDate, paymentMethod: '', reason: '' }
}

export interface RefundPrepareOptions {
  readonly companyId: string
  readonly detail: SaleDetail
  readonly draft: RefundDraftView
  /** Ajuste que motivou o reembolso, quando houver. */
  readonly saleAdjustmentId?: string | null
  readonly newKey?: () => string
}

export function prepareRefund(options: RefundPrepareOptions): PreparedCommand<RefundReviewView, RecordSaleRefundInput> {
  const { companyId, detail, draft, saleAdjustmentId = null, newKey = () => generateIdempotencyKey('neg04-refund') } = options
  const { sale } = detail
  const fail = (message: string) => ({ review: blockedReview(draft, sale.version, [message]), input: null })

  const [kindRaw, sourceId] = draft.sourceKey.split(':')
  const sourceKind = kindRaw as SaleRefundSourceKind
  const receipt = sourceKind === 'sale_receipt' ? detail.receipts.find((item) => item.id === sourceId) : undefined
  const carried = sourceKind === 'carried_reservation_payment' ? detail.carriedReservationPayments.find((item) => item.id === sourceId) : undefined
  if (!receipt && !carried) return fail('A origem do dinheiro escolhida não existe mais nesta venda.')

  const parsed = parseBrlInputToCents(draft.amount)
  if (!parsed.ok || parsed.value === null) return fail('Informe o valor do reembolso em reais.')

  let preview: ReturnType<typeof computeSaleRefundPreview>
  try {
    preview = computeSaleRefundPreview({
      sourceKind,
      amountCents: parsed.value,
      sourceCapCents: receipt ? receipt.grossAmountCents : (carried?.netAppliedCents ?? zero),
      sourceAlreadyRefundedCents: receipt ? (receipt.refundedAmountCents ?? zero) : (carried?.saleRefundedAmountCents ?? zero),
      saleCustomerPaidGrossCents: sale.totalReceivableSettledCents,
      saleAlreadyRefundedCents: sale.refundedAmountTotalCents ?? zero,
    })
  } catch (error) {
    return fail(messageOf(error))
  }

  const facts: ReviewFactView[] = [
    { key: 'amount', label: 'Valor do reembolso', cents: preview.amountCents, note: 'Saída real de caixa' },
    { key: 'cap', label: 'Teto bruto da origem', cents: preview.sourceCapCents, note: 'O que o cliente pagou nesta origem' },
    { key: 'before', label: 'Já reembolsado na origem', cents: preview.sourceRefundedBeforeCents },
    { key: 'after', label: 'Reembolsável na origem depois', cents: preview.sourceRefundableRemainingAfterCents },
    { key: 'paid', label: 'Total pago pelo cliente na venda', cents: preview.saleCustomerPaidGrossCents },
    { key: 'sale-after', label: 'Reembolsável na venda depois', cents: preview.saleRefundableRemainingAfterCents },
  ]
  const effects: EffectLineView[] = [
    {
      key: 'cash-refund',
      kind: 'cash_refund',
      label: `Reembolso efetivo · ${SALE_REFUND_SOURCE_KIND_LABELS[preview.sourceKind]}`,
      effectiveDate: draft.effectiveDate,
      competenceMonth: null,
      amountCents: preview.cashOutflowCents,
      cashMovement: 'outflow',
      note: 'Entra no caixa na data real da saída. Não muda a venda original nem recupera taxas e fretes.',
    },
  ]
  const review: RefundReviewView = {
    forDraft: draft,
    baseVersion: sale.version,
    facts,
    effects,
    blockers: [],
    warnings: ['Taxas e fretes já efetivos continuam como encargo até uma recuperação documentada.'],
  }
  const input: RecordSaleRefundInput = {
    companyId,
    idempotencyKey: newKey(),
    saleId: sale.id,
    expectedVersion: sale.version,
    sourceKind,
    saleReceiptId: receipt ? receipt.id : null,
    carriedReservationPaymentId: carried ? (carried.id ?? null) : null,
    saleAdjustmentId,
    amountCents: parsed.value,
    effectiveDate: draft.effectiveDate,
    reason: draft.reason.trim(),
    paymentMethod: draft.paymentMethod === '' ? null : (draft.paymentMethod as PaymentMethod),
  }
  return { review, input }
}

/* ---------- Recuperação documentada de encargo ---------- */

export function toRecoverableCharges(detail: SaleDetail): readonly RecoverableChargeView[] {
  return detail.charges
    .filter((charge) => charge.settledAmountCents > 0)
    .map((charge) => ({
      chargeId: charge.id,
      label: `${SALE_CHARGE_KIND_LABELS[charge.chargeKind]} · ${formatBrlCents(charge.settledAmountCents)} efetivos`,
      recoverableRemainingCents: charge.recoverableRemainingCents ?? null,
    }))
}

export function initialChargeRecoveryDraft(detail: SaleDetail): ChargeRecoveryDraftView {
  return { chargeId: '', amount: '', effectiveDate: detail.businessDate, paymentMethod: '', creditReference: '', reason: '' }
}

export interface ChargeRecoveryPrepareOptions {
  readonly companyId: string
  readonly detail: SaleDetail
  readonly draft: ChargeRecoveryDraftView
  readonly saleAdjustmentId?: string | null
  readonly newKey?: () => string
}

export function prepareChargeRecovery(
  options: ChargeRecoveryPrepareOptions,
): PreparedCommand<ChargeRecoveryReviewView, RecordSaleChargeRecoveryInput> {
  const { companyId, detail, draft, saleAdjustmentId = null, newKey = () => generateIdempotencyKey('neg04-recovery') } = options
  const { sale } = detail
  const fail = (message: string) => ({ review: blockedReview(draft, sale.version, [message]), input: null })

  const charge = detail.charges.find((candidate) => candidate.id === draft.chargeId)
  if (!charge) return fail('O encargo escolhido não existe mais nesta venda.')
  const parsed = parseBrlInputToCents(draft.amount)
  if (!parsed.ok || parsed.value === null) return fail('Informe o valor recuperado em reais.')

  let preview: ReturnType<typeof computeSaleChargeRecoveryPreview>
  try {
    preview = computeSaleChargeRecoveryPreview({
      chargeKind: charge.chargeKind,
      amountCents: parsed.value,
      withheldAmountCents: charge.withheldAmountCents,
      paidSeparatelyCents: charge.paidSeparatelyCents,
      alreadyRecoveredCents: charge.recoveredAmountCents ?? zero,
    })
  } catch (error) {
    return fail(messageOf(error))
  }

  const review: ChargeRecoveryReviewView = {
    forDraft: draft,
    baseVersion: sale.version,
    facts: [
      { key: 'amount', label: 'Valor recuperado', cents: preview.amountCents, note: 'Entrada real de caixa' },
      { key: 'settled', label: 'Encargo efetivamente suportado', cents: preview.effectiveSettledCents },
      { key: 'before', label: 'Já recuperado antes', cents: preview.alreadyRecoveredCents },
      { key: 'remaining', label: 'Ainda recuperável depois', cents: preview.recoverableRemainingAfterCents },
    ],
    effects: [
      {
        key: 'charge-recovery',
        kind: 'charge_recovery',
        label: `Recuperação · ${SALE_CHARGE_KIND_LABELS[preview.chargeKind]}`,
        effectiveDate: draft.effectiveDate,
        competenceMonth: competenceKey(draft.effectiveDate),
        amountCents: preview.cashInflowCents,
        cashMovement: 'inflow',
        note: 'Só existe com crédito documentado. Entra no caixa e no mês de referência da data do crédito.',
      },
    ],
    blockers: [],
    warnings: [],
  }
  const input: RecordSaleChargeRecoveryInput = {
    companyId,
    idempotencyKey: newKey(),
    saleId: sale.id,
    expectedVersion: sale.version,
    chargeId: charge.id,
    saleAdjustmentId,
    amountCents: parsed.value,
    effectiveDate: draft.effectiveDate,
    reason: draft.reason.trim(),
    creditReference: draft.creditReference.trim() === '' ? null : draft.creditReference.trim(),
    paymentMethod: draft.paymentMethod === '' ? null : (draft.paymentMethod as PaymentMethod),
  }
  return { review, input }
}
