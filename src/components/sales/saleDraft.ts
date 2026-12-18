/**
 * Rascunho da venda (direta ou conversão), prévia e validação.
 *
 * A prévia usa exclusivamente o domínio publicado (`src/domain/sales.ts`). Valores
 * confirmados vêm do servidor.
 */
import { formatBrlCents, formatCentsForInput, formatIsoDatePtBr, parseBrlInputToCents } from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import type { PaymentMethod } from '../../domain/finance'
import {
  allocateSaleAmountDeterministically,
  computeSaleFinancialBreakdown,
  computeSaleReceiptBreakdown,
  evaluateReservationConversionDeposit,
  type SaleChannel,
  type SalePreviewBreakdown,
} from '../../domain/sales'
import type { InventoryListItem } from '../../inventory/types'
import type { ReservationItemSnapshot } from '../../reservations/types'
import type {
  ConfirmSaleInitialChargeSettlementInput,
  ConfirmSaleInitialReceiptInput,
  CreateSaleInstallmentInput,
} from '../../sales/types'
import { isIsoDate } from '../reservations/reservationFormat'

export const MAX_INSTALLMENTS = 60

/** Unidade em venda, normalizada a partir do estoque ou da reserva convertida. */
export interface SaleUnit {
  readonly itemId: string
  readonly version: number
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly originTitle: string | null
  readonly entryDate: string | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly listedPriceCents: MoneyCents | null
}

export function unitFromInventory(row: InventoryListItem): SaleUnit {
  const allocated = row.item.allocated_cost_cents
  const derivedDirect =
    allocated !== null && row.totalCostCents != null ? row.totalCostCents - allocated : 0
  return {
    itemId: row.item.id,
    version: row.item.version,
    sku: row.item.sku,
    title: row.item.title,
    category: row.item.category,
    originTitle: row.origin?.title ?? null,
    entryDate: row.item.entry_date,
    allocatedCostCents: allocated,
    directCostCents: row.directCostCents ?? parseMoneyCents(derivedDirect),
    listedPriceCents: row.item.listed_price_cents,
  }
}

export function unitFromReservation(item: ReservationItemSnapshot): SaleUnit {
  return {
    itemId: item.itemId,
    version: item.itemVersion,
    sku: item.sku,
    title: item.title,
    category: item.category,
    originTitle: item.originAcquisitionTitle,
    entryDate: null,
    allocatedCostCents: item.allocatedCostCents,
    directCostCents: item.directCostCents,
    listedPriceCents: item.listedPriceCents,
  }
}

export interface InstallmentDraft {
  readonly key: number
  readonly amount: string
  readonly dueDate: string
  readonly label: string
}

export interface SettlementDraft {
  readonly enabled: boolean
  readonly amount: string
  /** `null` acompanha a data da empresa. */
  readonly date: string | null
  readonly method: PaymentMethod | ''
}

export interface SaleDraft {
  readonly deliveryDate: string | null
  readonly invoiceIssued: boolean
  /** Valor bruto digitado por `itemId`. */
  readonly gross: Readonly<Record<string, string>>
  readonly kitTotal: string
  readonly discount: string
  readonly fee: string
  readonly feeCounterparty: string
  readonly feeDueDate: string
  readonly freight: string
  readonly freightCounterparty: string
  readonly freightDueDate: string
  /** `null` acompanha o cadastro da reserva convertida. */
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly salesChannel: SaleChannel | ''
  readonly salesChannelNote: string
  readonly notes: string
  readonly installments: readonly InstallmentDraft[]
  readonly hasReceipt: boolean
  readonly receiptAmount: string
  readonly receiptDate: string | null
  readonly receiptMethod: PaymentMethod | ''
  readonly receiptWithheldFee: string
  readonly receiptWithheldFreight: string
  /** Chave da previsão escolhida explicitamente, ou vazio. */
  readonly receiptInstallment: string
  readonly feeSettlement: SettlementDraft
  readonly freightSettlement: SettlementDraft
}

const EMPTY_SETTLEMENT: SettlementDraft = { enabled: false, amount: '', date: null, method: 'pix' }

export const EMPTY_SALE_DRAFT: SaleDraft = {
  deliveryDate: null,
  invoiceIssued: false,
  gross: {},
  kitTotal: '',
  discount: '',
  fee: '',
  feeCounterparty: '',
  feeDueDate: '',
  freight: '',
  freightCounterparty: '',
  freightDueDate: '',
  customerName: null,
  customerContact: null,
  salesChannel: '',
  salesChannelNote: '',
  notes: '',
  installments: [],
  hasReceipt: false,
  receiptAmount: '',
  receiptDate: null,
  receiptMethod: 'pix',
  receiptWithheldFee: '',
  receiptWithheldFreight: '',
  receiptInstallment: '',
  feeSettlement: EMPTY_SETTLEMENT,
  freightSettlement: EMPTY_SETTLEMENT,
}

/** Campo em branco vale `blank`; texto inválido devolve `null`. */
export function readCents(raw: string, blank: number | null = null): MoneyCents | null {
  const parsed = parseBrlInputToCents(raw)
  if (!parsed.ok) return null
  if (parsed.value !== null) return parsed.value
  return blank === null ? null : parseMoneyCents(blank)
}

/** Rateia um total informado entre as unidades: pelo anúncio quando todas têm, senão por igual. */
export function distributeTotal(
  totalCents: MoneyCents,
  units: readonly SaleUnit[],
): ReadonlyMap<string, MoneyCents> {
  const listed = units.map((unit) => unit.listedPriceCents ?? 0)
  const weights = listed.every((value) => value > 0) ? listed : units.map(() => 1)
  const parts = allocateSaleAmountDeterministically(totalCents, weights)
  return new Map(units.map((unit, index) => [unit.itemId, parts[index]!]))
}

export function quickSalePrice(units: readonly SaleUnit[]): string {
  if (units.length === 0 || units.some((unit) => unit.listedPriceCents === null)) return ''
  const total = units.reduce((sum, unit) => sum + unit.listedPriceCents!, 0)
  return Number.isSafeInteger(total) ? formatCentsForInput(parseMoneyCents(total)) : ''
}

/** Preenche os mesmos campos usados no formulário completo. */
export function quickSaleTerms(
  draft: SaleDraft,
  units: readonly SaleUnit[],
  priceOverride: string | null,
): SaleDraft {
  const price = priceOverride ?? quickSalePrice(units)
  const total = readCents(price)
  const parts = priceOverride !== null && total !== null && units.length > 0
    ? distributeTotal(total, units)
    : null
  const gross = Object.fromEntries(units.map((unit) => [
    unit.itemId,
    parts ? formatCentsForInput(parts.get(unit.itemId)!) : formatCentsForInput(unit.listedPriceCents),
  ]))
  if (priceOverride !== null && total === null) {
    for (const unit of units) gross[unit.itemId] = units.length === 1 ? price : ''
  }
  return {
    ...draft,
    gross,
    hasReceipt: true,
    receiptAmount: price,
    kitTotal: units.length > 1 ? price : '',
  }
}

/** Prévia ao vivo; `null` enquanto o preenchimento não permite calcular. */
export function previewSale(
  draft: SaleDraft,
  units: readonly SaleUnit[],
): SalePreviewBreakdown | null {
  const discount = readCents(draft.discount, 0)
  const fee = readCents(draft.fee, 0)
  const freight = readCents(draft.freight, 0)
  const gross = units.map((unit) => readCents(draft.gross[unit.itemId] ?? ''))
  if (discount === null || fee === null || freight === null || gross.includes(null)) {
    return null
  }
  try {
    return computeSaleFinancialBreakdown({
      items: units.map((unit, index) => ({
        itemId: unit.itemId,
        grossAmountCents: gross[index]!,
        allocatedCostCents: unit.allocatedCostCents,
        directCostCents: unit.directCostCents,
      })),
      discountAmountCents: discount,
      feeAmountCents: fee,
      sellerFreightAmountCents: freight,
    })
  } catch {
    return null
  }
}

/** Conteúdo revisado, sem identificação de empresa, chave e origem. */
export interface ReviewedSale {
  readonly deliveryDate: string
  readonly invoiceIssued?: boolean
  readonly items: readonly {
    readonly itemId: string
    readonly expectedVersion: number
    readonly grossAmountCents: MoneyCents
  }[]
  readonly discountAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly feeCounterpartyName: string | null
  readonly feeDueDate: string | null
  readonly sellerFreightAmountCents: MoneyCents
  readonly sellerFreightCounterpartyName: string | null
  readonly sellerFreightDueDate: string | null
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly salesChannel: SaleChannel | null
  readonly salesChannelNote: string | null
  readonly notes: string | null
  readonly installments: readonly CreateSaleInstallmentInput[]
  readonly initialReceipt: ConfirmSaleInitialReceiptInput | null
  readonly initialChargeSettlements: readonly ConfirmSaleInitialChargeSettlementInput[]
}

export interface SaleContext {
  readonly businessDate: string
  /** Sinal líquido da reserva convertida; zero na venda direta. */
  readonly netDepositCents: MoneyCents
  readonly defaultCustomerName: string | null
  readonly defaultCustomerContact: string | null
}

export type SaleValidation =
  | {
      readonly ok: true
      readonly sale: ReviewedSale
      readonly preview: SalePreviewBreakdown
      /** Saldo previsto após o sinal e o recebimento inicial. */
      readonly receivableAfterCents: MoneyCents
    }
  | { readonly ok: false; readonly fieldId: string; readonly message: string }

function fail(fieldId: string, message: string): SaleValidation {
  return { ok: false, fieldId, message }
}

const text = (value: string) => value.trim() || null

export function validateSaleDraft(
  draft: SaleDraft,
  units: readonly SaleUnit[],
  context: SaleContext,
): SaleValidation {
  const { businessDate, netDepositCents } = context
  const today = formatIsoDatePtBr(businessDate)

  const deliveryDate = draft.deliveryDate ?? businessDate
  if (!isIsoDate(deliveryDate) || deliveryDate > businessDate) {
    return fail('sale-delivery-date', `Informe a data da entrega ou saída, até ${today}.`)
  }
  const unitWithLaterEntry = units.find(
    (unit) => unit.entryDate !== null && deliveryDate < unit.entryDate,
  )
  if (unitWithLaterEntry && unitWithLaterEntry.entryDate !== null) {
    return fail(
      'sale-delivery-date',
      `A entrega não pode ser anterior à entrada no estoque de ${unitWithLaterEntry.sku} (${formatIsoDatePtBr(unitWithLaterEntry.entryDate)}).`,
    )
  }

  for (const unit of units) {
    if (readCents(draft.gross[unit.itemId] ?? '') === null) {
      return fail(`sale-gross-${unit.itemId}`, `Informe o valor de venda de ${unit.sku}.`)
    }
  }
  const gross = units.map((unit) => readCents(draft.gross[unit.itemId] ?? '')!)
  const grossTotal = gross.reduce((total, value) => total + value, 0)
  if (grossTotal <= 0) {
    return fail(`sale-gross-${units[0]!.itemId}`, 'O valor total da venda deve ser maior que zero.')
  }

  const discount = readCents(draft.discount, 0)
  if (discount === null || discount >= grossTotal) {
    return fail('sale-discount', 'O desconto deve ser um valor menor que o total bruto.')
  }
  const fee = readCents(draft.fee, 0)
  if (fee === null) return fail('sale-fee', 'Revise a taxa (ex.: 30,00) ou deixe em branco.')
  const freight = readCents(draft.freight, 0)
  if (freight === null) {
    return fail('sale-freight', 'Revise o frete (ex.: 25,00) ou deixe em branco.')
  }
  if (fee > 0 && draft.feeDueDate && !isIsoDate(draft.feeDueDate)) {
    return fail('sale-fee-due', 'Revise o vencimento da taxa.')
  }
  if (freight > 0 && draft.freightDueDate && !isIsoDate(draft.freightDueDate)) {
    return fail('sale-freight-due', 'Revise o vencimento do frete.')
  }

  const preview = previewSale(draft, units)
  if (!preview) {
    return fail(`sale-gross-${units[0]!.itemId}`, 'Revise os valores: o total excede o permitido.')
  }
  const deposit = evaluateReservationConversionDeposit(preview.chargedAmountCents, netDepositCents)
  if (deposit.exceedsSaleCharged) {
    return fail(
      'sale-discount',
      `O sinal líquido supera o valor cobrado em ${formatBrlCents(deposit.excessDepositCents)}. Trate o excedente na reserva antes de converter.`,
    )
  }
  const receivable = deposit.receivableRemainingAfterDepositCents

  if (draft.installments.length > MAX_INSTALLMENTS) {
    return fail('sale-add-installment', `Informe no máximo ${MAX_INSTALLMENTS} previsões.`)
  }
  const installments: CreateSaleInstallmentInput[] = []
  for (const [index, installment] of draft.installments.entries()) {
    const number = index + 1
    const amount = readCents(installment.amount)
    if (amount === null || amount <= 0) {
      return fail(`sale-installment-amount-${installment.key}`, `Informe o valor da previsão ${number}.`)
    }
    if (!isIsoDate(installment.dueDate)) {
      return fail(`sale-installment-date-${installment.key}`, `Informe o vencimento da previsão ${number}.`)
    }
    installments.push({
      dueDate: installment.dueDate,
      expectedAmountCents: amount,
      label: text(installment.label),
    })
  }
  const installmentsTotal = installments.reduce((sum, item) => sum + item.expectedAmountCents, 0)
  if (installmentsTotal > receivable && draft.installments.length > 0) {
    return fail(
      `sale-installment-amount-${draft.installments[0]!.key}`,
      `A soma das previsões (${formatBrlCents(parseMoneyCents(installmentsTotal))}) excede o saldo a receber (${formatBrlCents(receivable)}).`,
    )
  }

  let initialReceipt: ConfirmSaleInitialReceiptInput | null = null
  let withheldFee = 0
  let withheldFreight = 0
  let receivedNow = 0
  if (draft.hasReceipt) {
    const amount = readCents(draft.receiptAmount)
    if (amount === null || amount <= 0) {
      return fail('sale-receipt-amount', 'Informe o valor recebido (ex.: 500,00).')
    }
    const feeHeld = readCents(draft.receiptWithheldFee, 0)
    if (feeHeld === null || feeHeld > fee) {
      return fail('sale-receipt-fee', 'A taxa descontada do pagamento não pode superar a taxa da venda.')
    }
    const freightHeld = readCents(draft.receiptWithheldFreight, 0)
    if (freightHeld === null || freightHeld > freight) {
      return fail('sale-receipt-freight', 'O frete descontado do pagamento não pode superar o frete da venda.')
    }
    if (amount > receivable) {
      return fail(
        'sale-receipt-amount',
        `O recebimento excede o saldo a receber (${formatBrlCents(receivable)}).`,
      )
    }
    try {
      computeSaleReceiptBreakdown({
        grossAmountCents: amount,
        receivableRemainingCents: receivable,
        withheldFeeCents: feeHeld,
        feeRemainingCents: fee,
        withheldFreightCents: freightHeld,
        freightRemainingCents: freight,
      })
    } catch (error) {
      return fail('sale-receipt-amount', error instanceof Error ? error.message : 'Revise o recebimento.')
    }
    const date = draft.receiptDate ?? businessDate
    if (!isIsoDate(date) || date > businessDate) {
      return fail('sale-receipt-date', `Informe a data em que o valor entrou, até ${today}.`)
    }
    const linkedIndex = draft.installments.findIndex(
      (installment) => String(installment.key) === draft.receiptInstallment,
    )
    const linked = linkedIndex >= 0 ? installments[linkedIndex] : undefined
    if (linked && amount > linked.expectedAmountCents) {
      return fail(
        'sale-receipt-amount',
        `O recebimento supera a previsão ${linkedIndex + 1} (${formatBrlCents(linked.expectedAmountCents)}). Ajuste o valor ou o vínculo.`,
      )
    }
    if (!linked && installmentsTotal > 0) {
      const unscheduled = receivable - installmentsTotal
      if (amount > unscheduled) {
        return fail(
          'sale-receipt-installment',
          unscheduled <= 0
            ? 'Todo o saldo a receber já está comprometido nas previsões. Vincule este recebimento a uma previsão ou reduza o valor das previsões.'
            : `Sem vínculo, o recebimento inicial vai até ${formatBrlCents(parseMoneyCents(unscheduled))} (saldo fora das previsões). Acima disso, vincule a uma previsão.`,
        )
      }
    }
    withheldFee = feeHeld
    withheldFreight = freightHeld
    receivedNow = amount
    initialReceipt = {
      grossAmountCents: amount,
      effectiveDate: date,
      withheldFeeCents: feeHeld,
      withheldFreightCents: freightHeld,
      paymentMethod: draft.receiptMethod || null,
      installmentSequence: linked ? linkedIndex + 1 : null,
    }
  }

  const initialChargeSettlements: ConfirmSaleInitialChargeSettlementInput[] = []
  for (const charge of [
    { kind: 'sale_fee', prefix: 'sale-fee-paid', value: draft.feeSettlement, open: fee - withheldFee, total: fee },
    { kind: 'seller_freight', prefix: 'sale-freight-paid', value: draft.freightSettlement, open: freight - withheldFreight, total: freight },
  ] as const) {
    if (charge.total === 0 || !charge.value.enabled) continue
    const amount = readCents(charge.value.amount)
    if (amount === null || amount <= 0 || amount > charge.open) {
      return fail(
        `${charge.prefix}-amount`,
        `Informe um valor pago de até ${formatBrlCents(parseMoneyCents(charge.open))}, o que sobra após a retenção.`,
      )
    }
    const date = charge.value.date ?? businessDate
    if (!isIsoDate(date) || date > businessDate) {
      return fail(`${charge.prefix}-date`, `Informe a data do pagamento, até ${today}.`)
    }
    initialChargeSettlements.push({
      chargeKind: charge.kind,
      amountCents: amount,
      effectiveDate: date,
      paymentMethod: charge.value.method || null,
    })
  }

  return {
    ok: true,
    preview,
    receivableAfterCents: parseMoneyCents(receivable - receivedNow),
    sale: {
      deliveryDate,
      ...(draft.invoiceIssued ? { invoiceIssued: true } : {}),
      items: units.map((unit, index) => ({
        itemId: unit.itemId,
        expectedVersion: unit.version,
        grossAmountCents: gross[index]!,
      })),
      discountAmountCents: discount,
      feeAmountCents: fee,
      feeCounterpartyName: fee > 0 ? text(draft.feeCounterparty) : null,
      feeDueDate: fee > 0 ? draft.feeDueDate || null : null,
      sellerFreightAmountCents: freight,
      sellerFreightCounterpartyName: freight > 0 ? text(draft.freightCounterparty) : null,
      sellerFreightDueDate: freight > 0 ? draft.freightDueDate || null : null,
      customerName: text(draft.customerName ?? context.defaultCustomerName ?? ''),
      customerContact: text(draft.customerContact ?? context.defaultCustomerContact ?? ''),
      salesChannel: draft.salesChannel || null,
      salesChannelNote: text(draft.salesChannelNote),
      notes: text(draft.notes),
      installments,
      initialReceipt,
      initialChargeSettlements,
    },
  }
}
