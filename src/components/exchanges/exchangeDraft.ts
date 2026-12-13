/**
 * Rascunho da troca, validação local e montagem dos comandos.
 *
 * A interface só valida o que é preenchimento (campos obrigatórios, datas, formato de valores) e
 * as regras de seleção publicadas no contrato. Custo, rateio, origem, versões e disponibilidade
 * vêm da revisão autoritativa do servidor (`reviewExchange`); nada disso é recalculado aqui.
 */
import { formatBrlCents, formatCentsForInput, parseBrlInputToCents } from '../../domain/acquisitions'
import { parseMoneyCents, type ItemCondition, type MoneyCents } from '../../domain/contracts'
import {
  parseExchangeIsoDate,
  type ExchangeAllocationMode,
  type ExchangeReceivedInitialStatus,
} from '../../domain/exchanges'
import type { PaymentMethod } from '../../domain/finance'
import type { InventoryListItem } from '../../inventory/types'
import type {
  ConfirmExchangeInput,
  ExchangeReviewSnapshot,
  ReviewExchangeInput,
} from '../../exchanges/types'

/** Unidade escolhida para sair em troca, normalizada a partir do estoque. */
export interface ExchangeUnit {
  readonly itemId: string
  readonly version: number
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly originAcquisitionId: string | null
  readonly originTitle: string | null
  readonly entryDate: string | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents | null
  readonly listedPriceCents: MoneyCents | null
}

export function unitFromInventory(row: InventoryListItem): ExchangeUnit {
  return {
    itemId: row.item.id,
    version: row.item.version,
    sku: row.item.sku,
    title: row.item.title,
    category: row.item.category,
    originAcquisitionId: row.item.origin_acquisition_id,
    originTitle: row.origin?.title ?? null,
    entryDate: row.item.entry_date,
    allocatedCostCents: row.item.allocated_cost_cents,
    directCostCents: row.directCostCents ?? null,
    listedPriceCents: row.item.listed_price_cents,
  }
}

/**
 * Regras de seleção do contrato (seção 4): várias unidades só com a mesma aquisição conhecida;
 * unidade sem aquisição vinculada só em troca 1:1 (rastreada pela própria peça entregue).
 * Retorna o motivo quando `candidate` não pode entrar na seleção atual.
 */
export function selectionBlockReason(
  selected: readonly ExchangeUnit[],
  candidate: ExchangeUnit,
): string | null {
  if (selected.length === 0) return null
  if (candidate.originAcquisitionId === null) {
    return 'Sem aquisição vinculada: só pode sair em troca 1:1, sozinha.'
  }
  if (selected.some((unit) => unit.originAcquisitionId === null)) {
    return 'A unidade já escolhida não tem aquisição vinculada e só sai em troca 1:1.'
  }
  if (selected.some((unit) => unit.originAcquisitionId !== candidate.originAcquisitionId)) {
    return 'Aquisição diferente: trocas com várias unidades exigem a mesma aquisição (aguarda D-07).'
  }
  return null
}

/** Origem desconhecida limita a troca a uma única unidade recebida (1:1). */
export function maxReceivedUnits(selected: readonly ExchangeUnit[]): number | null {
  return selected.some((unit) => unit.originAcquisitionId === null) ? 1 : null
}

export type BootChoice = 'none' | 'received_now'

export interface ReceivedDraft {
  readonly key: number
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly condition: ItemCondition | ''
  readonly status: ExchangeReceivedInitialStatus
  readonly agreed: string
  readonly listed: string
  readonly brand: string
  readonly model: string
  readonly serial: string
}

export interface ExchangeDraft {
  readonly exchangeDate: string
  readonly agreedOut: Readonly<Record<string, string>>
  readonly received: readonly ReceivedDraft[]
  readonly bootChoice: BootChoice
  readonly bootAmount: string
  readonly bootDate: string
  readonly bootMethod: PaymentMethod | ''
  readonly bootNotes: string
  readonly counterpartyName: string
  readonly counterpartyContact: string
  readonly evidence: string
  readonly notes: string
}

export function emptyReceived(key: number): ReceivedDraft {
  return {
    key,
    sku: '',
    category: '',
    title: '',
    condition: '',
    status: 'pending_inspection',
    agreed: '',
    listed: '',
    brand: '',
    model: '',
    serial: '',
  }
}

export const EMPTY_EXCHANGE_DRAFT: ExchangeDraft = {
  exchangeDate: '',
  agreedOut: {},
  received: [emptyReceived(1)],
  bootChoice: 'none',
  bootAmount: '',
  bootDate: '',
  bootMethod: '',
  bootNotes: '',
  counterpartyName: '',
  counterpartyContact: '',
  evidence: '',
  notes: '',
}

export const receivedFieldId = (key: number, field: string) => `exchange-received-${key}-${field}`
export const agreedOutFieldId = (itemId: string) => `exchange-agreed-out-${itemId}`

function textOrNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** Lê um valor em reais. Em branco é ausência (`null`); formato inválido vira mensagem. */
function readMoney(
  raw: string,
): { readonly ok: true; readonly value: MoneyCents | null } | { readonly ok: false; readonly error: string } {
  return parseBrlInputToCents(raw)
}

export interface ValidatedReceived {
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly condition: ItemCondition
  readonly initialOperationalStatus: ExchangeReceivedInitialStatus
  readonly agreedValueCents: MoneyCents
  readonly listedPriceCents: MoneyCents | null
  readonly brand: string | null
  readonly model: string | null
  readonly serialNumber: string | null
}

export type ValidatedBoot =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'received_now'
      readonly amountCents: MoneyCents
      readonly effectiveDate: string
      readonly paymentMethod: PaymentMethod | null
      readonly notes: string | null
    }

/** Conteúdo conferido no formulário, congelado quando a revisão é pedida. */
export interface ValidatedExchange {
  readonly exchangeDate: string
  readonly delivered: readonly {
    readonly unit: ExchangeUnit
    readonly agreedValueCents: MoneyCents
  }[]
  readonly received: readonly ValidatedReceived[]
  readonly boot: ValidatedBoot
  readonly counterpartyName: string | null
  readonly counterpartyContact: string | null
  readonly evidenceSummary: string | null
  readonly notes: string | null
}

export type ExchangeValidation =
  | { readonly ok: true; readonly exchange: ValidatedExchange }
  | { readonly ok: false; readonly fieldId: string; readonly message: string }

function fail(fieldId: string, message: string): ExchangeValidation {
  return { ok: false, fieldId, message }
}

export function validateExchangeDraft(
  draft: ExchangeDraft,
  units: readonly ExchangeUnit[],
  context: { readonly businessDate: string },
): ExchangeValidation {
  if (units.length === 0) {
    return fail('exchange-item-search', 'Selecione ao menos uma unidade a entregar.')
  }
  for (const [index, unit] of units.entries()) {
    const blocked = selectionBlockReason(units.slice(0, index), unit)
    if (blocked) {
      return fail('exchange-item-search', `${unit.sku}: ${blocked}`)
    }
  }

  // Data da troca: obrigatória, nunca presumida, nunca futura e nunca anterior à entrada conhecida.
  if (draft.exchangeDate.trim() === '') {
    return fail('exchange-date', 'Informe a data da troca.')
  }
  let exchangeDate: string
  try {
    exchangeDate = parseExchangeIsoDate(draft.exchangeDate, 'data da troca').isoDate
  } catch {
    return fail('exchange-date', 'Informe uma data da troca válida.')
  }
  if (exchangeDate > context.businessDate) {
    return fail('exchange-date', 'A data da troca não pode ser futura.')
  }
  for (const unit of units) {
    if (unit.entryDate && exchangeDate < unit.entryDate) {
      return fail(
        'exchange-date',
        `A data da troca não pode ser anterior à entrada de ${unit.sku} no estoque (${unit.entryDate.split('-').reverse().join('/')}).`,
      )
    }
  }

  const delivered: { unit: ExchangeUnit; agreedValueCents: MoneyCents }[] = []
  for (const unit of units) {
    const parsed = readMoney(draft.agreedOut[unit.itemId] ?? '')
    const fieldId = agreedOutFieldId(unit.itemId)
    if (!parsed.ok) return fail(fieldId, parsed.error)
    if (parsed.value === null) {
      return fail(fieldId, `Informe o valor combinado de ${unit.sku} na troca.`)
    }
    delivered.push({ unit, agreedValueCents: parsed.value })
  }

  const limit = maxReceivedUnits(units)
  if (draft.received.length === 0) {
    return fail('exchange-add-received', 'Informe ao menos uma unidade recebida.')
  }
  if (limit !== null && draft.received.length > limit) {
    return fail(
      'exchange-add-received',
      'Unidade sem aquisição vinculada só pode ser trocada 1:1: mantenha uma única unidade recebida.',
    )
  }

  const received: ValidatedReceived[] = []
  const seenSkus = new Set<string>()
  for (const [index, line] of draft.received.entries()) {
    const label = `unidade recebida ${index + 1}`
    const sku = line.sku.trim()
    if (sku === '') return fail(receivedFieldId(line.key, 'sku'), `Informe o SKU da ${label}.`)
    const skuKey = sku.toLowerCase()
    if (seenSkus.has(skuKey)) {
      return fail(receivedFieldId(line.key, 'sku'), `O SKU "${sku}" aparece mais de uma vez nesta troca.`)
    }
    seenSkus.add(skuKey)
    if (units.some((unit) => unit.sku.toLowerCase() === skuKey)) {
      return fail(
        receivedFieldId(line.key, 'sku'),
        `O SKU "${sku}" é de uma unidade que está saindo: use outro SKU para a unidade recebida.`,
      )
    }
    const category = line.category.trim()
    if (category === '') {
      return fail(receivedFieldId(line.key, 'category'), `Informe a categoria da ${label}.`)
    }
    const title = line.title.trim()
    if (title === '') return fail(receivedFieldId(line.key, 'title'), `Informe o nome da ${label}.`)
    if (line.condition === '') {
      return fail(receivedFieldId(line.key, 'condition'), `Informe a condição da ${label}.`)
    }
    const agreed = readMoney(line.agreed)
    if (!agreed.ok) return fail(receivedFieldId(line.key, 'agreed'), agreed.error)
    if (agreed.value === null) {
      return fail(receivedFieldId(line.key, 'agreed'), `Informe o valor combinado da ${label}.`)
    }
    const listed = readMoney(line.listed)
    if (!listed.ok) return fail(receivedFieldId(line.key, 'listed'), listed.error)
    received.push({
      sku,
      category,
      title,
      condition: line.condition,
      initialOperationalStatus: line.status,
      agreedValueCents: agreed.value,
      listedPriceCents: listed.value,
      brand: textOrNull(line.brand),
      model: textOrNull(line.model),
      serialNumber: textOrNull(line.serial),
    })
  }

  let boot: ValidatedBoot = { kind: 'none' }
  if (draft.bootChoice === 'received_now') {
    const amount = readMoney(draft.bootAmount)
    if (!amount.ok) return fail('exchange-boot-amount', amount.error)
    if (amount.value === null || amount.value <= 0) {
      return fail('exchange-boot-amount', 'Informe o valor da volta recebida, maior que zero.')
    }
    // A data efetiva do caixa é própria da volta: nunca é copiada da data da troca.
    if (draft.bootDate.trim() === '') {
      return fail('exchange-boot-date', 'Informe a data efetiva em que a volta entrou no caixa.')
    }
    let bootDate: string
    try {
      bootDate = parseExchangeIsoDate(draft.bootDate, 'data efetiva da volta').isoDate
    } catch {
      return fail('exchange-boot-date', 'Informe uma data efetiva válida para a volta.')
    }
    if (bootDate > context.businessDate) {
      return fail('exchange-boot-date', 'A data efetiva da volta não pode ser futura.')
    }
    boot = {
      kind: 'received_now',
      amountCents: amount.value,
      effectiveDate: bootDate,
      paymentMethod: draft.bootMethod === '' ? null : draft.bootMethod,
      notes: textOrNull(draft.bootNotes),
    }
  }

  return {
    ok: true,
    exchange: {
      exchangeDate,
      delivered,
      received,
      boot,
      counterpartyName: textOrNull(draft.counterpartyName),
      counterpartyContact: textOrNull(draft.counterpartyContact),
      evidenceSummary: textOrNull(draft.evidence),
      notes: textOrNull(draft.notes),
    },
  }
}

/** Divisão manual digitada, uma entrada por unidade recebida. */
export interface ManualAllocationDraft {
  readonly costs: readonly string[]
  readonly boots: readonly string[]
}

export interface ManualAllocationEntry {
  readonly costCents: MoneyCents
  readonly bootCents: MoneyCents
}

export interface ManualAllocationCheck {
  /** Valores lidos; ausente enquanto algum campo estiver em branco ou inválido. */
  readonly entries: readonly ManualAllocationEntry[] | null
  readonly fieldError: { readonly fieldId: string; readonly message: string } | null
  /** `total - soma`: positivo falta distribuir, negativo passou do total. */
  readonly costDifference: bigint | null
  readonly bootDifference: bigint | null
  readonly exact: boolean
}

export const manualCostFieldId = (index: number) => `exchange-manual-cost-${index}`
export const manualBootFieldId = (index: number) => `exchange-manual-boot-${index}`

/** Confere localmente o fechamento exato em centavos; o servidor repete a conferência. */
export function checkManualAllocation(
  draft: ManualAllocationDraft,
  originCostTotalCents: MoneyCents,
  bootTotalCents: MoneyCents,
): ManualAllocationCheck {
  const hasBoot = bootTotalCents > 0
  const entries: ManualAllocationEntry[] = []
  let fieldError: ManualAllocationCheck['fieldError'] = null
  let costSum = 0n
  let bootSum = 0n
  let complete = true

  for (const [index, rawCost] of draft.costs.entries()) {
    const cost = readMoney(rawCost)
    let costCents: MoneyCents | null = null
    if (!cost.ok) {
      fieldError ??= { fieldId: manualCostFieldId(index), message: cost.error }
      complete = false
    } else if (cost.value === null) {
      fieldError ??= {
        fieldId: manualCostFieldId(index),
        message: `Informe o custo de origem da unidade recebida ${index + 1}.`,
      }
      complete = false
    } else {
      costCents = cost.value
      costSum += BigInt(cost.value)
    }

    let bootCents: MoneyCents | null = parseMoneyCents(0)
    if (hasBoot) {
      const boot = readMoney(draft.boots[index] ?? '')
      if (!boot.ok) {
        fieldError ??= { fieldId: manualBootFieldId(index), message: boot.error }
        complete = false
        bootCents = null
      } else if (boot.value === null) {
        fieldError ??= {
          fieldId: manualBootFieldId(index),
          message: `Informe a parcela da volta da unidade recebida ${index + 1}.`,
        }
        complete = false
        bootCents = null
      } else {
        bootCents = boot.value
        bootSum += BigInt(boot.value)
      }
    }
    if (costCents !== null && bootCents !== null) {
      entries.push({ costCents, bootCents })
    }
  }

  const costDifference = complete ? BigInt(originCostTotalCents) - costSum : null
  const bootDifference = complete ? BigInt(bootTotalCents) - bootSum : null
  return {
    entries: complete ? entries : null,
    fieldError,
    costDifference,
    bootDifference,
    exact: complete && costDifference === 0n && bootDifference === 0n,
  }
}

export function buildReviewInput(
  companyId: string,
  exchange: ValidatedExchange,
  manual: readonly ManualAllocationEntry[] | null,
): ReviewExchangeInput {
  return {
    companyId,
    exchangeDate: exchange.exchangeDate,
    allocationMode: manual ? 'manual' : 'proportional',
    deliveredItems: exchange.delivered.map(({ unit, agreedValueCents }) => ({
      itemId: unit.itemId,
      expectedVersion: unit.version,
      agreedValueCents,
    })),
    receivedItems: exchange.received.map((line, index) => ({
      sku: line.sku,
      category: line.category,
      title: line.title,
      condition: line.condition,
      initialOperationalStatus: line.initialOperationalStatus,
      agreedValueCents: line.agreedValueCents,
      listedPriceCents: line.listedPriceCents,
      ...(manual
        ? {
            manualAllocatedOriginCostCents: manual[index]!.costCents,
            manualAllocatedBootReceivedCents: manual[index]!.bootCents,
          }
        : {}),
    })),
    boot:
      exchange.boot.kind === 'received_now'
        ? {
            kind: 'received_now',
            amountCents: exchange.boot.amountCents,
            effectiveDate: exchange.boot.effectiveDate,
          }
        : { kind: 'none' },
  }
}

/** Revisão aceita pela pessoa: o que foi conferido, exatamente como o servidor devolveu. */
export interface ExchangeReview {
  readonly exchange: ValidatedExchange
  readonly snapshot: ExchangeReviewSnapshot
  readonly mode: ExchangeAllocationMode
  /** Divisão manual que gerou esta revisão (`null` na proporcional). */
  readonly manualKey: string | null
  readonly idempotencyKey: string
}

export function manualKeyOf(entries: readonly ManualAllocationEntry[] | null): string | null {
  return entries ? entries.map((entry) => `${entry.costCents}/${entry.bootCents}`).join('|') : null
}

/** Motivos que impedem confirmar a partir de uma revisão, em linguagem de negócio. */
export function reviewProblems(snapshot: ExchangeReviewSnapshot): readonly string[] {
  const problems: string[] = []
  for (const item of snapshot.deliveredItems) {
    if (!item.eligible) {
      problems.push(`${item.sku}: unidade inelegível para troca.`)
    }
    if (!item.versionMatchesExpected) {
      problems.push(
        `${item.sku}: a unidade mudou depois da seleção (versão atual ${item.currentVersion}). Reconfira antes de confirmar.`,
      )
    }
    if (item.allocatedCostCents === null) {
      problems.push(`${item.sku}: custo de entrada desconhecido; a troca não é aceita.`)
    }
  }
  for (const item of snapshot.receivedItems) {
    if (!item.skuAvailable) {
      problems.push(`${item.sku}: SKU já usado na empresa.`)
    }
    if (item.duplicateSkuInDraft) {
      problems.push(`${item.sku}: SKU repetido nesta troca.`)
    }
  }
  return problems
}

export function canConfirmReview(review: ExchangeReview): boolean {
  const { snapshot } = review
  return (
    snapshot.canConfirm &&
    snapshot.breakdown !== null &&
    snapshot.blockingIssues.length === 0 &&
    reviewProblems(snapshot).length === 0 &&
    snapshot.receivedItems.every(
      (item) =>
        item.allocatedOriginCostCents !== null &&
        item.allocatedBootReceivedCents !== null &&
        item.carriedCostBasisCents !== null,
    )
  )
}

/** A revisão vale para as versões conferidas; qualquer divergência na seleção a invalida. */
export function isReviewStale(review: ExchangeReview, units: readonly ExchangeUnit[]): boolean {
  const { delivered } = review.exchange
  return (
    delivered.length !== units.length ||
    !delivered.every(({ unit }) =>
      units.some((current) => current.itemId === unit.itemId && current.version === unit.version),
    )
  )
}

/**
 * Comando de confirmação montado só do snapshot conferido: versões, custos de origem, rateio e
 * valores atribuídos seguem exatamente como exibidos, mesmo que a tela seja atualizada depois.
 */
export function buildConfirmInput(companyId: string, review: ExchangeReview): ConfirmExchangeInput {
  const { exchange, snapshot, idempotencyKey } = review
  const breakdown = snapshot.breakdown
  if (!breakdown) {
    throw new Error('A revisão sem divisão calculada não pode ser confirmada.')
  }
  const boot = exchange.boot
  return {
    companyId,
    idempotencyKey,
    exchangeDate: exchange.exchangeDate,
    allocationMode: breakdown.allocationMode,
    allocationConfirmedByUser: true,
    deliveredItems: snapshot.deliveredItems.map((item) => ({
      itemId: item.itemId,
      expectedVersion: item.currentVersion,
      ...(item.originCostBasisCents !== null
        ? { expectedOriginCostBasisCents: item.originCostBasisCents }
        : {}),
      agreedValueCents: item.agreedValueCents,
    })),
    receivedItems: snapshot.receivedItems.map((item) => {
      const typed = exchange.received[item.lineIndex]!
      return {
        sku: item.sku,
        category: item.category,
        title: item.title,
        brand: typed.brand,
        model: typed.model,
        serialNumber: typed.serialNumber,
        condition: item.condition,
        initialOperationalStatus: item.initialOperationalStatus,
        agreedValueCents: item.agreedValueCents,
        listedPriceCents: item.listedPriceCents,
        allocatedOriginCostCents: item.allocatedOriginCostCents,
        allocatedBootReceivedCents: item.allocatedBootReceivedCents,
      }
    }),
    boot:
      boot.kind === 'received_now'
        ? {
            kind: 'received_now',
            amountCents: boot.amountCents,
            effectiveDate: boot.effectiveDate,
            paymentMethod: boot.paymentMethod,
            notes: boot.notes,
          }
        : { kind: 'none' },
    counterpartyName: exchange.counterpartyName,
    counterpartyContact: exchange.counterpartyContact,
    evidenceSummary: exchange.evidenceSummary,
    notes: exchange.notes,
  }
}

export function describeAmount(cents: MoneyCents | null): string {
  return formatBrlCents(cents, 'Indisponível')
}

/** Alocação exibida na revisão, na ordem das unidades recebidas (`null` se algo faltar). */
export function allocationEntriesOf(
  snapshot: ExchangeReviewSnapshot,
): readonly ManualAllocationEntry[] | null {
  const entries: ManualAllocationEntry[] = []
  for (const item of snapshot.receivedItems) {
    if (item.allocatedOriginCostCents === null || item.allocatedBootReceivedCents === null) {
      return null
    }
    entries.push({
      costCents: item.allocatedOriginCostCents,
      bootCents: item.allocatedBootReceivedCents,
    })
  }
  return entries
}

/** Ponto de partida do ajuste manual: a divisão que o servidor acabou de devolver. */
export function manualDraftFromSnapshot(snapshot: ExchangeReviewSnapshot): ManualAllocationDraft {
  return {
    costs: snapshot.receivedItems.map((item) => formatCentsForInput(item.allocatedOriginCostCents)),
    boots: snapshot.receivedItems.map((item) =>
      formatCentsForInput(item.allocatedBootReceivedCents),
    ),
  }
}
