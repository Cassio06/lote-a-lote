import { MAX_SAFE_CENTS } from './acquisitions'
import {
  parseMoneyCents,
  type AggregateMoneyCents,
  type ItemOperationalStatus,
  type MoneyCents,
} from './contracts'
import type { SignedMoneyCents } from './sales'

/**
 * Domínio compartilhado da NEG-03 (Trocas rastreáveis com preservação de origem,
 * rateio proporcional padrão com ajuste manual na conferência, volta recebida na data
 * efetiva, custo carregado líquido e recuperação separada do lucro).
 *
 * Escopo aprovado neste incremento (RF-06, D-07 parcial em 13511ff, D-22 parcial, CA-09/10/51):
 * - Troca de 1 ou mais unidades entregues (`available`, com custo-base conhecido e mesma origem
 *   de aquisição) por 1 ou mais unidades recebidas, sem volta (`boot.kind = 'none'`) ou com
 *   volta efetivamente recebida na data efetiva (`boot.kind = 'received_now'`).
 * - Com várias unidades recebidas, o sistema sugere rateio proporcional padrão de custo e volta
 *   pelos valores atribuídos (`agreedValueCents`) usando maior resto determinístico em `BigInt`,
 *   permitindo ajuste manual na conferência com fechamento exato em centavos e confirmação
 *   explícita do proprietário.
 * - Nenhuma nova compra externa (`public.acquisitions`) é criada: as unidades recebidas herdam
 *   `originAcquisitionId` e preservam a linhagem da troca (`originExchangeId`, `chainDepth`).
 * - Nenhuma receita nem lucro gerencial são reconhecidos na data da troca.
 * - Somente a volta efetivamente recebida entra no caixa (`exchange_boot_receipt`) na
 *   `effectiveDate`, abatendo quanto falta recuperar (D-22) e formando o custo carregado
 *   líquido de cada unidade recebida (`carriedCostBasisCents = allocatedOriginCost - allocatedBoot`)
 *   para que a volta entre uma única vez no caixa e no lucro gerencial de cada revenda —
 *   reconhecido exclusivamente no mês da revenda (CA-09 e CA-51).
 *
 * Regras pendentes NÃO congeladas neste módulo (explicitamente barradas ou sinalizadas):
 * - Correção/ajuste após a confirmação da troca — D-07 complementos.
 * - Unidades entregues vindas de lotes de aquisição distintos (multi-lote) — D-07 complementos.
 * - Custo de origem nulo/desconhecido (`allocatedCostCents === null`) em troca.
 * - Volta a pagar pelo negócio (`paid_now`) ou volta pendente/a prazo (`deferred`) — D-07 / D-22.
 * - Excesso de volta sobre o custo de origem (no total ou em linha recebida) — D-07 complementos.
 * - Despesas compartilhadas ou acessórias rateadas na troca — D-05 / D-07 complementos.
 * - Indicador definitivo de recuperação de investimento para compras parceladas e
 *   contraprestação não monetária — D-22.
 */

export const EXCHANGE_PAGE_SIZE = 25
export const MAX_EXCHANGE_PAGE_SIZE = 100

/**
 * Representação inteira exata de 100,00% de participação de origem (10.000 basis points),
 * compatível com a futura tabela `item_origin_allocations` para múltiplos lotes (D-07).
 */
export const FULL_ORIGIN_SHARE_BASIS_POINTS = 10000

export type ExchangeStatus = 'confirmed'

/**
 * Escopo de origem suportado neste incremento: todas as unidades entregues pertencem
 * à mesma origem (`single_origin`, cobrindo 1:1 e N:M do mesmo lote como CA-09).
 * A evolução para `'multi_origin'` depende da aprovação dos complementos de D-07.
 */
export type ExchangeOriginScope = 'single_origin'

/**
 * Modo de rateio de custo de origem e volta entre as unidades recebidas (D-07 parcial).
 * `'proportional'` é o padrão sugerido; `'manual'` permite ajuste durante a conferência
 * mantendo fechamento exato em centavos e confirmação explícita do proprietário.
 */
export type ExchangeAllocationMode = 'proportional' | 'manual'

/**
 * Modos de volta confirmáveis no recorte aprovado da NEG-03.
 */
export type ExchangeBootKind = 'none' | 'received_now'

/**
 * União estendida usada apenas em validação/revisão para diagnosticar explicitamente
 * modos de volta ainda pendentes de decisão (D-07 / D-22) sem congelar sua fórmula.
 */
export type ExchangeRequestedBootKind = ExchangeBootKind | 'paid_now' | 'deferred'

/**
 * Situação operacional inicial permitida para cada unidade física recebida na troca
 * (ambas já existentes em `ItemOperationalStatus` e `public.inventory_items`).
 */
export type ExchangeReceivedInitialStatus = 'pending_inspection' | 'available'

/**
 * Origem tipada prevista para a evolução aditiva de `public.cash_entries` e `src/domain/finance.ts`
 * na fase de implementação de backend da NEG-03 (sem tabela paralela de caixa).
 */
export type ExchangeCashOrigin = 'exchange_boot_receipt'

/**
 * Situação posterior (downstream) de uma unidade recebida na troca.
 */
export type ExchangeUnitResaleStatus = 'in_stock' | 'exited_non_sale' | 'resold'

/**
 * Situação consolidada da cadeia de revenda de uma troca (1 ou várias unidades recebidas).
 */
export type ExchangeChainResaleStatus =
  | 'in_stock'
  | 'partially_resold'
  | 'fully_resold'
  | 'exited_non_sale'

export type ExchangeBootFilter = 'all' | 'with_boot' | 'without_boot'

export type ExchangeResaleFilter = 'all' | ExchangeChainResaleStatus

export type ExchangePendingDecisionId = 'D-05' | 'D-07' | 'D-22'

/**
 * Motivos explícitos pelos quais um cenário permanece fora do recorte aprovado,
 * aguardando decisão de Cássio sem congelar fórmula em código.
 */
export type ExchangeScopeGuardReason =
  | 'multi_origin_pending_d07'
  | 'unknown_origin_acquisition_for_multi_exchange_pending_d07'
  | 'unknown_origin_cost_pending_decision'
  | 'boot_paid_pending_decision'
  | 'boot_deferred_pending_d07'
  | 'boot_exceeds_origin_cost_pending_d07'
  | 'shared_exchange_expense_pending_d05_d07'
  | 'post_confirmation_adjustment_pending_d07'

/**
 * Origem rastreável preservada pela troca no recorte aprovado:
 * - `'acquisition'`: todas as unidades entregues possuem a mesma `originAcquisitionId` conhecida.
 * - `'delivered_item_only'`: exclusivamente troca 1:1 de unidade com custo-base conhecido e
 *   `originAcquisitionId === null`, preservando rastreabilidade explícita à unidade entregue
 *   sem inventar aquisição externa.
 */
export type ExchangeOriginTraceabilityKind = 'acquisition' | 'delivered_item_only'

export interface ExchangeOriginTraceability {
  readonly kind: ExchangeOriginTraceabilityKind
  readonly originAcquisitionId: string | null
  readonly originDeliveredItemId: string | null
}

/**
 * Motivos explícitos de inelegibilidade de uma unidade física para sair em troca.
 */
export type ExchangeItemIneligibilityReason =
  | 'not_found'
  | 'reserved'
  | 'already_exited'
  | 'not_available'
  | 'unknown_cost_pending_decision'

export const EXCHANGE_STATUS_LABELS: Record<ExchangeStatus, string> = {
  confirmed: 'Confirmada',
}

export const EXCHANGE_ALLOCATION_MODE_LABELS: Record<ExchangeAllocationMode, string> = {
  proportional: 'Proporcional aos valores combinados (padrão)',
  manual: 'Ajuste manual na conferência',
}

export const EXCHANGE_BOOT_KIND_LABELS: Record<ExchangeBootKind, string> = {
  none: 'Sem volta em dinheiro',
  received_now: 'Volta recebida na data efetiva',
}

export const EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS: Record<
  ExchangeReceivedInitialStatus,
  string
> = {
  pending_inspection: 'Aguardando triagem',
  available: 'Disponível para venda/troca',
}

export const EXCHANGE_CASH_ORIGIN_LABELS: Record<ExchangeCashOrigin, string> = {
  exchange_boot_receipt: 'Volta recebida em troca',
}

export const EXCHANGE_UNIT_RESALE_STATUS_LABELS: Record<ExchangeUnitResaleStatus, string> = {
  in_stock: 'Em estoque',
  exited_non_sale: 'Saída sem venda (nova troca ou descarte)',
  resold: 'Revendida',
}

export const EXCHANGE_CHAIN_RESALE_STATUS_LABELS: Record<ExchangeChainResaleStatus, string> = {
  in_stock: 'Recebidas ainda em estoque',
  partially_resold: 'Parcialmente revendida',
  fully_resold: 'Totalmente revendida',
  exited_non_sale: 'Saída sem venda (nova troca ou descarte)',
}

export const EXCHANGE_BOOT_FILTER_LABELS: Record<ExchangeBootFilter, string> = {
  all: 'Todas as trocas',
  with_boot: 'Com volta recebida',
  without_boot: 'Sem volta (troca pura)',
}

export const EXCHANGE_RESALE_FILTER_LABELS: Record<ExchangeResaleFilter, string> = {
  all: 'Todos os desfechos',
  in_stock: 'Recebidas ainda em estoque',
  partially_resold: 'Parcialmente revendidas',
  fully_resold: 'Totalmente revendidas',
  exited_non_sale: 'Recebidas com outra saída',
}

export const EXCHANGE_SCOPE_GUARD_LABELS: Record<ExchangeScopeGuardReason, string> = {
  multi_origin_pending_d07:
    'Troca combinando unidades entregues de lotes de aquisição distintos aguarda definição dos complementos de D-07 por Cássio.',
  unknown_origin_acquisition_for_multi_exchange_pending_d07:
    'Troca com múltiplas unidades no recorte aprovado exige origem de aquisição conhecida e idêntica em todas as unidades entregues; origens nulas não são tratadas como um único lote (aguarda complementos de D-07).',
  unknown_origin_cost_pending_decision:
    'Troca de unidade com custo de entrada nulo/pendente não está fechada no recorte aprovado.',
  boot_paid_pending_decision:
    'Volta paga pelo negócio aguarda definição de composição de capital e tratamento em D-07/D-22.',
  boot_deferred_pending_d07:
    'Volta pendente ou a receber em data posterior aguarda aprovação dos complementos de D-07 por Cássio.',
  boot_exceeds_origin_cost_pending_d07:
    'Volta recebida superior ao custo de origem (no total ou em uma unidade recebida) aguarda aprovação dos complementos de D-07 por Cássio.',
  shared_exchange_expense_pending_d05_d07:
    'Despesas compartilhadas na troca aguardam aprovação de D-05/D-07 por Cássio.',
  post_confirmation_adjustment_pending_d07:
    'Correção de rateio ou valores após confirmar a troca aguarda aprovação da política pós-confirmação em D-07.',
}

export const EXCHANGE_ITEM_INELIGIBILITY_LABELS: Record<
  ExchangeItemIneligibilityReason,
  string
> = {
  not_found: 'Unidade não encontrada na empresa selecionada',
  reserved: 'Unidade reservada (libere ou converta a reserva antes)',
  already_exited: 'Unidade já possui saída definitiva (vendida, trocada ou descartada)',
  not_available: 'Unidade precisa estar com situação "Disponível" para sair em troca',
  unknown_cost_pending_decision:
    'Unidade com custo de entrada desconhecido/pendente — bloqueada até definição de regra',
}

export interface ExchangeListQuery {
  readonly bootFilter: ExchangeBootFilter
  readonly resaleStatus: ExchangeResaleFilter
  readonly dateFrom: string
  readonly dateTo: string
  readonly search: string
  readonly page: number
  readonly limit: number
}

export const DEFAULT_EXCHANGE_LIST_QUERY: ExchangeListQuery = {
  bootFilter: 'all',
  resaleStatus: 'all',
  dateFrom: '',
  dateTo: '',
  search: '',
  page: 0,
  limit: EXCHANGE_PAGE_SIZE,
}

export function areExchangeListQueriesEqual(a: ExchangeListQuery, b: ExchangeListQuery): boolean {
  return (
    a.bootFilter === b.bootFilter &&
    a.resaleStatus === b.resaleStatus &&
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.search === b.search &&
    a.page === b.page &&
    a.limit === b.limit
  )
}

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Valida uma data de negócio ISO (`YYYY-MM-DD`) de calendário real, sem inventar dia.
 */
export function parseExchangeIsoDate(
  value: string,
  fieldLabel = 'data da troca',
): {
  readonly isoDate: string
  readonly year: number
  readonly month: number
  readonly day: number
} {
  const trimmed = value.trim()
  const match = ISO_DATE_REGEX.exec(trimmed)
  if (!match) {
    throw new RangeError(`Formato inválido para ${fieldLabel}: "${value}" (use YYYY-MM-DD).`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new RangeError(`Data fora do intervalo válido para ${fieldLabel}: "${value}".`)
  }
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Data de calendário inexistente para ${fieldLabel}: "${value}".`)
  }
  return { isoDate: trimmed, year, month, day }
}

/**
 * Distribui `totalCents` entre `weights` não-negativos pelo método do maior resto em `BigInt`,
 * com desempate determinístico pelo menor índice (ordem das unidades recebidas).
 *
 * - Para 1 unidade recebida, atribui 100% de `totalCents` independentemente do peso.
 * - Para múltiplas unidades recebidas, exige soma dos pesos > 0 quando `totalCents > 0`;
 *   unidades com peso `0` recebem exatamente `0` centavos e não disputam o resíduo.
 * - Espelha o mesmo algoritmo de `EST-01` e `NEG-02` para fechamento exato em centavos (CA-09).
 */
export function allocateExchangeAmountDeterministically(
  totalCents: MoneyCents,
  weights: readonly number[],
): MoneyCents[] {
  const normalizedTotal = parseMoneyCents(totalCents)
  if (weights.length < 1) {
    throw new RangeError('Informe ao menos uma unidade recebida para o rateio da troca.')
  }

  const safeWeights = weights.map((weight, index) => {
    if (!Number.isSafeInteger(weight) || weight < 0) {
      throw new RangeError(
        `O peso de rateio da unidade recebida ${index + 1} deve ser inteiro não-negativo (recebido: ${String(weight)}).`,
      )
    }
    return BigInt(weight)
  })

  if (weights.length === 1) {
    return [normalizedTotal]
  }

  if (normalizedTotal === 0) {
    return weights.map(() => parseMoneyCents(0))
  }

  const weightSum = safeWeights.reduce((acc, current) => acc + current, 0n)
  if (weightSum <= 0n) {
    throw new RangeError(
      'Para rateio proporcional com várias unidades recebidas, a soma dos valores combinados deve ser maior que zero.',
    )
  }

  const totalBig = BigInt(normalizedTotal)
  const bases: bigint[] = []
  const remainders: { readonly index: number; readonly remainder: bigint }[] = []
  let baseSum = 0n

  for (let index = 0; index < safeWeights.length; index += 1) {
    const weight = safeWeights[index]!
    if (weight === 0n) {
      bases.push(0n)
      continue
    }
    const numerator = totalBig * weight
    const base = numerator / weightSum
    const remainder = numerator % weightSum
    bases.push(base)
    remainders.push({ index, remainder })
    baseSum += base
  }

  const residual = Number(totalBig - baseSum)
  remainders.sort((a, b) => {
    if (a.remainder !== b.remainder) {
      return a.remainder > b.remainder ? -1 : 1
    }
    return a.index - b.index
  })

  for (let i = 0; i < residual; i += 1) {
    const targetIndex = remainders[i]!.index
    bases[targetIndex] = bases[targetIndex]! + 1n
  }

  const finalSum = bases.reduce((acc, current) => acc + current, 0n)
  if (finalSum !== totalBig) {
    throw new Error('Falha interna: o rateio da troca não fechou o valor total exato em centavos.')
  }

  return bases.map((value) => parseMoneyCents(Number(value)))
}

export type DeliveredItemEligibilityCheck =
  | { readonly eligible: true }
  | {
      readonly eligible: false
      readonly reason: ExchangeItemIneligibilityReason
      readonly pendingDecisionId: ExchangePendingDecisionId | null
      readonly message: string
    }

/**
 * Valida a elegibilidade de uma unidade existente em `public.inventory_items` para sair
 * em troca no recorte aprovado:
 * - Exige `operationalStatus === 'available'` (bloqueia reservada, em manutenção, triagem e saídas).
 * - Exige custo-base conhecido (`allocatedCostCents !== null`, distinguindo `0` confirmado de `null`).
 */
export function evaluateDeliveredItemEligibility(input: {
  readonly operationalStatus: ItemOperationalStatus
  readonly allocatedCostCents: MoneyCents | null
}): DeliveredItemEligibilityCheck {
  if (input.operationalStatus === 'reserved') {
    return {
      eligible: false,
      reason: 'reserved',
      pendingDecisionId: null,
      message: EXCHANGE_ITEM_INELIGIBILITY_LABELS.reserved,
    }
  }
  if (
    input.operationalStatus === 'sold' ||
    input.operationalStatus === 'traded' ||
    input.operationalStatus === 'discarded' ||
    input.operationalStatus === 'own_use'
  ) {
    return {
      eligible: false,
      reason: 'already_exited',
      pendingDecisionId: null,
      message: EXCHANGE_ITEM_INELIGIBILITY_LABELS.already_exited,
    }
  }
  if (input.operationalStatus !== 'available') {
    return {
      eligible: false,
      reason: 'not_available',
      pendingDecisionId: null,
      message: EXCHANGE_ITEM_INELIGIBILITY_LABELS.not_available,
    }
  }
  if (input.allocatedCostCents === null) {
    return {
      eligible: false,
      reason: 'unknown_cost_pending_decision',
      pendingDecisionId: 'D-07',
      message: EXCHANGE_ITEM_INELIGIBILITY_LABELS.unknown_cost_pending_decision,
    }
  }
  return { eligible: true }
}

export interface ExchangeScopeGuardIssue {
  readonly kind: 'pending_decision' | 'validation'
  readonly reason: ExchangeScopeGuardReason | 'validation'
  readonly pendingDecisionId: ExchangePendingDecisionId | null
  readonly message: string
}

export interface ExchangeDeliveredEvaluationItem {
  readonly itemId: string
  readonly operationalStatus?: ItemOperationalStatus
  readonly originAcquisitionId: string | null
  /**
   * Data real de entrada da unidade em estoque (`inventory_items.entry_date`), quando conhecida.
   * Se informada, a saída (`exchangeDate`) não pode precedê-la; quando `null`/ausente,
   * nenhuma data é pressuposta ou imputada.
   */
  readonly entryDate?: string | null
  /** Custo-base vigente da unidade entregue (`null` = pendente/desconhecido; `0` = zero confirmado). */
  readonly allocatedCostCents: MoneyCents | null
  /** Soma dos custos diretos pré-venda vigentes (EST-03) da unidade entregue. */
  readonly directCostCents: MoneyCents
  /** Valor comercial atribuído/acordado para conferência (RF-06 §3.6; não é receita nem caixa). */
  readonly agreedValueCents: MoneyCents
}

export interface ExchangeReceivedEvaluationItem {
  /** Valor comercial atribuído/acordado na conferência; orienta o rateio proporcional padrão (D-07). */
  readonly agreedValueCents: MoneyCents
  readonly initialOperationalStatus?: ExchangeReceivedInitialStatus
  /**
   * Ajuste manual opcional de custo de origem durante a conferência.
   * Obrigatório em todas as linhas quando `allocationMode === 'manual'`; omitido em `'proportional'`.
   */
  readonly manualAllocatedOriginCostCents?: MoneyCents | null
  /**
   * Ajuste manual opcional da parcela de volta durante a conferência.
   * Obrigatório em todas as linhas quando `allocationMode === 'manual'` e houver volta (`boot > 0`);
   * quando `boot.kind === 'none'`, assume `0`.
   */
  readonly manualAllocatedBootReceivedCents?: MoneyCents | null
}

export type ExchangeBootEvaluationInput =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'received_now'
      readonly amountCents: MoneyCents
      readonly effectiveDate: string
    }
  | {
      readonly kind: 'paid_now'
      readonly amountCents: MoneyCents
      readonly effectiveDate?: string | null
    }
  | {
      readonly kind: 'deferred'
      readonly amountCents: MoneyCents
      readonly dueDate?: string | null
    }

export interface ExchangeEvaluationInput {
  readonly exchangeDate: string
  /**
   * Data de negócio vigente no fuso da empresa (`YYYY-MM-DD`, fallback `America/Sao_Paulo` no servidor).
   * Quando informada, valida que nem `exchangeDate` nem `boot.effectiveDate` sejam futuras.
   */
  readonly businessDate?: string | null
  /** Padrão `'proportional'` (D-07 parcial); `'manual'` permite ajuste durante a conferência. */
  readonly allocationMode?: ExchangeAllocationMode
  /** Exigido na confirmação (`true`) para garantir revisão explícita pelo proprietário (RF-06 / D-07). */
  readonly allocationConfirmedByUser?: boolean
  readonly deliveredItems: readonly ExchangeDeliveredEvaluationItem[]
  readonly receivedItems: readonly ExchangeReceivedEvaluationItem[]
  readonly boot: ExchangeBootEvaluationInput
  /** Sinalizador explícito para barrar despesas compartilhadas não aprovadas em D-05/D-07. */
  readonly hasSharedExchangeExpenses?: boolean
}

export interface ExchangeReceivedLineAllocationBreakdown {
  readonly lineIndex: number
  readonly agreedValueCents: MoneyCents
  /** Parcela do custo de origem atribuída a esta unidade recebida (soma exata = `originCostBasisTotalCents`). */
  readonly allocatedOriginCostCents: MoneyCents
  /** Parcela da volta recebida atribuída a esta unidade recebida (soma exata = `bootReceivedCents`). */
  readonly allocatedBootReceivedCents: MoneyCents
  /**
   * Custo carregado líquido atribuído à unidade recebida (`allocatedOriginCost - allocatedBoot >= 0`),
   * base contábil para apurar o lucro exclusivamente no mês de revenda desta peça (CA-09 / CA-51).
   */
  readonly carriedCostBasisCents: MoneyCents
  /**
   * Sugestão proporcional calculada antes de eventual ajuste manual, permitindo à UI
   * destacar o desvio revisado pelo proprietário durante a conferência.
   */
  readonly proportionalSuggestedOriginCostCents: MoneyCents | null
  readonly proportionalSuggestedBootReceivedCents: MoneyCents | null
}

export interface ExchangeBreakdown {
  readonly originScope: ExchangeOriginScope
  readonly allocationMode: ExchangeAllocationMode
  readonly allocationConfirmedByUser: boolean
  readonly isOneToOne: boolean
  readonly exchangeDate: string
  /** Preserva a aquisição raiz sem criar nova compra externa. */
  readonly createsExternalAcquisition: false
  readonly preservedOriginAcquisitionId: string | null
  /** Rastreabilidade explícita da origem (aquisição comum ou, apenas em 1:1, unidade entregue). */
  readonly originTraceability: ExchangeOriginTraceability
  readonly originShareBasisPoints: typeof FULL_ORIGIN_SHARE_BASIS_POINTS
  readonly deliveredCount: number
  readonly receivedCount: number
  /** Soma dos custos-base das unidades entregues. */
  readonly deliveredAllocatedCostTotalCents: MoneyCents
  /** Soma dos custos diretos pré-venda (EST-03) das unidades entregues. */
  readonly deliveredDirectCostTotalCents: MoneyCents
  /** Custo total de origem transferido na cadeia (`deliveredAllocatedTotal + deliveredDirectTotal`). */
  readonly originCostBasisTotalCents: MoneyCents
  /** Tipo de volta efetivamente aplicado no recorte aprovado. */
  readonly bootKind: ExchangeBootKind
  /** Dinheiro efetivamente recebido como volta na data efetiva (`0` em troca pura). */
  readonly bootReceivedCents: MoneyCents
  readonly bootEffectiveDate: string | null
  /** Apenas volta > 0 gera entrada única em `cash_entries` (`exchange_boot_receipt`). */
  readonly createsCashEntry: boolean
  readonly cashInflowCents: MoneyCents
  /** Soma exata do custo carregado líquido das unidades recebidas (`originCostBasisTotal - bootReceived`). */
  readonly carriedCostBasisTotalCents: MoneyCents
  /** Alocação exata por unidade recebida (soma de custo e soma de volta fecham em centavos). */
  readonly receivedAllocations: readonly ExchangeReceivedLineAllocationBreakdown[]
  /** Troca nunca reconhece receita ou lucro no ato da troca (D-07 / CA-09 / CA-51). */
  readonly recognizedRevenueOnExchangeCents: MoneyCents
  readonly recognizedProfitOnExchangeCents: SignedMoneyCents
  /** Recuperação de capital efetiva na data da volta (D-22 parcial / CA-51). */
  readonly recoveryDeltaOnExchangeCents: MoneyCents
  /** Parcela do custo de origem ainda por recuperar nas revendas futuras das unidades recebidas. */
  readonly remainingCostToRecoverCents: MoneyCents
  /**
   * Explicita que o indicador definitivo de recuperação de investimento (compras parceladas
   * e contraprestação não monetária) e a política pós-confirmação seguem pendentes.
   */
  readonly definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval'
  readonly postConfirmationAdjustmentPolicyStatus: 'pending_d07_approval'
  /** Conferência comercial dos valores atribuídos (RF-06 §3.6), separada de custo e caixa. */
  readonly deliveredAgreedTotalCents: MoneyCents
  readonly receivedAgreedTotalCents: MoneyCents
  readonly deliveredSideAgreedTotalCents: MoneyCents
  readonly receivedSideAgreedTotalCents: MoneyCents
  readonly agreedBalanceDifferenceCents: SignedMoneyCents
  readonly agreedValuesReconcile: boolean
}

export type ExchangeEvaluationResult =
  | { readonly ok: true; readonly breakdown: ExchangeBreakdown }
  | { readonly ok: false; readonly issues: readonly ExchangeScopeGuardIssue[] }

function toSignedSafeCents(value: bigint, label: string): SignedMoneyCents {
  if (value > BigInt(MAX_SAFE_CENTS) || value < BigInt(-MAX_SAFE_CENTS)) {
    throw new RangeError(`${label} excede a faixa inteira segura em centavos.`)
  }
  return parseMoneyCents(Number(value), { allowNegative: true })
}

function sumSafeMoneyBigInt(values: readonly MoneyCents[], label: string): MoneyCents {
  const total = values.reduce((acc, current) => acc + BigInt(parseMoneyCents(current)), 0n)
  if (total > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError(`${label} excede a faixa inteira segura em centavos.`)
  }
  return parseMoneyCents(Number(total))
}

/**
 * Avalia e decompõe uma troca 1:1 ou multi-unidade no recorte aprovado (RF-06, D-07 parcial,
 * D-22 parcial, CA-09 e CA-51), com rateio proporcional padrão + ajuste manual na conferência
 * e fechamento exato em centavos. Barra explicitamente — sem congelar fórmula — os cenários
 * ainda dependentes de decisão pendente (multi-lote, custo nulo, volta paga/pendente,
 * excesso de volta e despesas compartilhadas).
 */
export function evaluateExchangeBreakdown(input: ExchangeEvaluationInput): ExchangeEvaluationResult {
  const issues: ExchangeScopeGuardIssue[] = []
  const allocationMode: ExchangeAllocationMode = input.allocationMode ?? 'proportional'
  const allocationConfirmedByUser = input.allocationConfirmedByUser ?? false

  let normalizedExchangeDate = ''
  try {
    normalizedExchangeDate = parseExchangeIsoDate(input.exchangeDate, 'data da troca').isoDate
  } catch (error) {
    issues.push({
      kind: 'validation',
      reason: 'validation',
      pendingDecisionId: null,
      message: error instanceof Error ? error.message : 'Data da troca inválida.',
    })
  }

  let normalizedBusinessDate: string | null = null
  if (input.businessDate !== undefined && input.businessDate !== null) {
    try {
      normalizedBusinessDate = parseExchangeIsoDate(
        input.businessDate,
        'data de negócio da empresa',
      ).isoDate
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: error instanceof Error ? error.message : 'Data de negócio da empresa inválida.',
      })
    }
  }

  if (
    normalizedExchangeDate.length > 0 &&
    normalizedBusinessDate !== null &&
    normalizedExchangeDate > normalizedBusinessDate
  ) {
    issues.push({
      kind: 'validation',
      reason: 'validation',
      pendingDecisionId: null,
      message: `A data da troca (${normalizedExchangeDate}) não pode ser futura em relação à data de negócio da empresa (${normalizedBusinessDate}).`,
    })
  }

  if (input.hasSharedExchangeExpenses) {
    issues.push({
      kind: 'pending_decision',
      reason: 'shared_exchange_expense_pending_d05_d07',
      pendingDecisionId: 'D-07',
      message: EXCHANGE_SCOPE_GUARD_LABELS.shared_exchange_expense_pending_d05_d07,
    })
  }

  if (input.deliveredItems.length < 1) {
    issues.push({
      kind: 'validation',
      reason: 'validation',
      pendingDecisionId: null,
      message: 'Informe ao menos uma unidade física entregue na troca.',
    })
  }

  if (input.receivedItems.length < 1) {
    issues.push({
      kind: 'validation',
      reason: 'validation',
      pendingDecisionId: null,
      message: 'Informe ao menos uma unidade física recebida na troca.',
    })
  }

  if (input.boot.kind === 'paid_now') {
    issues.push({
      kind: 'pending_decision',
      reason: 'boot_paid_pending_decision',
      pendingDecisionId: 'D-22',
      message: EXCHANGE_SCOPE_GUARD_LABELS.boot_paid_pending_decision,
    })
  } else if (input.boot.kind === 'deferred') {
    issues.push({
      kind: 'pending_decision',
      reason: 'boot_deferred_pending_d07',
      pendingDecisionId: 'D-07',
      message: EXCHANGE_SCOPE_GUARD_LABELS.boot_deferred_pending_d07,
    })
  }

  // Valida unicidade das unidades entregues e restrição de origem única:
  // - Troca múltipla (> 1 entregue ou > 1 recebida): exige origem de aquisição conhecida e idêntica
  //   em todas as unidades entregues (dois ids nulos nunca são tratados como um único lote).
  // - Troca 1:1 com custo conhecido: preserva `originAcquisitionId === null` sem inventar origem,
  //   mantendo rastreabilidade explícita à unidade entregue (`originTraceability.kind = 'delivered_item_only'`).
  const isOneToOne = input.deliveredItems.length === 1 && input.receivedItems.length === 1
  const seenDeliveredIds = new Set<string>()
  const knownOriginAcquisitionIds = new Set<string>()
  let nullOriginCount = 0
  let firstNormalizedDeliveredId = ''

  const deliveredAllocatedCosts: MoneyCents[] = []
  const deliveredDirectCosts: MoneyCents[] = []
  const deliveredAgreedValues: MoneyCents[] = []
  let hasUnknownOriginCost = false

  for (let index = 0; index < input.deliveredItems.length; index += 1) {
    const item = input.deliveredItems[index]!
    const normalizedId = item.itemId.trim()
    if (index === 0) {
      firstNormalizedDeliveredId = normalizedId
    }
    if (normalizedId.length === 0) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: `Unidade entregue ${index + 1} exige identificador válido.`,
      })
    } else if (seenDeliveredIds.has(normalizedId)) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: `A unidade entregue "${normalizedId}" foi informada em duplicidade na mesma troca.`,
      })
    } else {
      seenDeliveredIds.add(normalizedId)
    }

    if (item.originAcquisitionId === null) {
      nullOriginCount += 1
    } else {
      const normalizedOriginId = item.originAcquisitionId.trim()
      if (normalizedOriginId.length === 0) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message: `Unidade entregue ${index + 1} não pode informar origem de aquisição em branco; use null quando não houver aquisição vinculada.`,
        })
      } else {
        knownOriginAcquisitionIds.add(normalizedOriginId)
      }
    }

    // Valida saída anterior à entrada conhecida sem pressupor data quando `entryDate` for nula/ausente
    if (item.entryDate !== undefined && item.entryDate !== null) {
      try {
        const normalizedEntryDate = parseExchangeIsoDate(
          item.entryDate,
          `data de entrada da unidade entregue ${index + 1}`,
        ).isoDate
        if (normalizedExchangeDate.length > 0 && normalizedExchangeDate < normalizedEntryDate) {
          issues.push({
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message: `A data da troca (${normalizedExchangeDate}) não pode ser anterior à data de entrada conhecida (${normalizedEntryDate}) da unidade entregue "${normalizedId || `#${index + 1}`}".`,
          })
        }
      } catch (error) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message:
            error instanceof Error
              ? error.message
              : `Data de entrada da unidade entregue ${index + 1} inválida.`,
        })
      }
    }

    if (item.operationalStatus !== undefined) {
      const eligibility = evaluateDeliveredItemEligibility({
        operationalStatus: item.operationalStatus,
        allocatedCostCents: item.allocatedCostCents,
      })
      if (!eligibility.eligible) {
        if (eligibility.reason === 'unknown_cost_pending_decision') {
          hasUnknownOriginCost = true
        }
        issues.push({
          kind: eligibility.pendingDecisionId ? 'pending_decision' : 'validation',
          reason:
            eligibility.reason === 'unknown_cost_pending_decision'
              ? 'unknown_origin_cost_pending_decision'
              : 'validation',
          pendingDecisionId: eligibility.pendingDecisionId,
          message: eligibility.message,
        })
      }
    } else if (item.allocatedCostCents === null) {
      hasUnknownOriginCost = true
      issues.push({
        kind: 'pending_decision',
        reason: 'unknown_origin_cost_pending_decision',
        pendingDecisionId: 'D-07',
        message: EXCHANGE_SCOPE_GUARD_LABELS.unknown_origin_cost_pending_decision,
      })
    }

    try {
      deliveredDirectCosts.push(parseMoneyCents(item.directCostCents))
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message:
          error instanceof Error
            ? error.message
            : `Custo direto da unidade entregue ${index + 1} inválido.`,
      })
    }

    try {
      deliveredAgreedValues.push(parseMoneyCents(item.agreedValueCents))
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message:
          error instanceof Error
            ? error.message
            : `Valor combinado da unidade entregue ${index + 1} inválido.`,
      })
    }

    if (item.allocatedCostCents !== null) {
      try {
        deliveredAllocatedCosts.push(parseMoneyCents(item.allocatedCostCents))
      } catch (error) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message:
            error instanceof Error
              ? error.message
              : `Custo-base da unidade entregue ${index + 1} inválido.`,
        })
      }
    }
  }

  let preservedOriginAcquisitionId: string | null = null
  let originTraceability: ExchangeOriginTraceability | null = null

  if (!isOneToOne && input.deliveredItems.length > 0 && input.receivedItems.length > 0) {
    if (nullOriginCount > 0) {
      issues.push({
        kind: 'pending_decision',
        reason: 'unknown_origin_acquisition_for_multi_exchange_pending_d07',
        pendingDecisionId: 'D-07',
        message: EXCHANGE_SCOPE_GUARD_LABELS.unknown_origin_acquisition_for_multi_exchange_pending_d07,
      })
    }
    if (knownOriginAcquisitionIds.size > 1) {
      issues.push({
        kind: 'pending_decision',
        reason: 'multi_origin_pending_d07',
        pendingDecisionId: 'D-07',
        message: EXCHANGE_SCOPE_GUARD_LABELS.multi_origin_pending_d07,
      })
    }
    if (nullOriginCount === 0 && knownOriginAcquisitionIds.size === 1) {
      preservedOriginAcquisitionId = [...knownOriginAcquisitionIds][0]!
      originTraceability = {
        kind: 'acquisition',
        originAcquisitionId: preservedOriginAcquisitionId,
        originDeliveredItemId: null,
      }
    }
  } else if (isOneToOne) {
    if (knownOriginAcquisitionIds.size === 1) {
      preservedOriginAcquisitionId = [...knownOriginAcquisitionIds][0]!
      originTraceability = {
        kind: 'acquisition',
        originAcquisitionId: preservedOriginAcquisitionId,
        originDeliveredItemId: null,
      }
    } else if (nullOriginCount === 1 && firstNormalizedDeliveredId.length > 0) {
      preservedOriginAcquisitionId = null
      originTraceability = {
        kind: 'delivered_item_only',
        originAcquisitionId: null,
        originDeliveredItemId: firstNormalizedDeliveredId,
      }
    }
  }

  const receivedAgreedValues: MoneyCents[] = []
  for (let index = 0; index < input.receivedItems.length; index += 1) {
    const item = input.receivedItems[index]!
    try {
      receivedAgreedValues.push(parseMoneyCents(item.agreedValueCents))
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message:
          error instanceof Error
            ? error.message
            : `Valor combinado da unidade recebida ${index + 1} inválido.`,
      })
    }
  }

  let deliveredAllocatedCostTotalCents: MoneyCents | null = null
  let deliveredDirectCostTotalCents: MoneyCents | null = null
  let originCostBasisTotalCents: MoneyCents | null = null
  let deliveredAgreedTotalCents: MoneyCents | null = null
  let receivedAgreedTotalCents: MoneyCents | null = null

  if (
    !hasUnknownOriginCost &&
    deliveredAllocatedCosts.length === input.deliveredItems.length &&
    deliveredDirectCosts.length === input.deliveredItems.length &&
    input.deliveredItems.length > 0
  ) {
    try {
      deliveredAllocatedCostTotalCents = sumSafeMoneyBigInt(
        deliveredAllocatedCosts,
        'Soma do custo de entrada entregue',
      )
      deliveredDirectCostTotalCents = sumSafeMoneyBigInt(
        deliveredDirectCosts,
        'Soma do custo direto entregue',
      )
      originCostBasisTotalCents = sumSafeMoneyBigInt(
        [deliveredAllocatedCostTotalCents, deliveredDirectCostTotalCents],
        'Custo total de origem da troca',
      )
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: error instanceof Error ? error.message : 'Custo total de origem fora da faixa.',
      })
    }
  }

  if (deliveredAgreedValues.length === input.deliveredItems.length && input.deliveredItems.length > 0) {
    try {
      deliveredAgreedTotalCents = sumSafeMoneyBigInt(
        deliveredAgreedValues,
        'Soma dos valores combinados entregues',
      )
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message:
          error instanceof Error ? error.message : 'Valores combinados entregues fora da faixa.',
      })
    }
  }

  if (receivedAgreedValues.length === input.receivedItems.length && input.receivedItems.length > 0) {
    try {
      receivedAgreedTotalCents = sumSafeMoneyBigInt(
        receivedAgreedValues,
        'Soma dos valores combinados recebidos',
      )
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message:
          error instanceof Error ? error.message : 'Valores combinados recebidos fora da faixa.',
      })
    }
  }

  let bootKind: ExchangeBootKind = 'none'
  let bootReceivedCents = parseMoneyCents(0)
  let bootEffectiveDate: string | null = null

  if (input.boot.kind === 'received_now') {
    bootKind = 'received_now'
    try {
      bootReceivedCents = parseMoneyCents(input.boot.amountCents)
      if (bootReceivedCents <= 0) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message:
            'Quando houver volta recebida, informe valor maior que zero; para troca sem volta, use boot.kind = "none".',
        })
      }
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: error instanceof Error ? error.message : 'Valor da volta recebida inválido.',
      })
    }

    try {
      if (typeof input.boot.effectiveDate !== 'string' || input.boot.effectiveDate.trim().length === 0) {
        throw new RangeError(
          'Quando houver volta recebida, a data efetiva de caixa é obrigatória e não é inferida da data da troca.',
        )
      }
      bootEffectiveDate = parseExchangeIsoDate(
        input.boot.effectiveDate,
        'data efetiva da volta',
      ).isoDate
      if (normalizedBusinessDate !== null && bootEffectiveDate > normalizedBusinessDate) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message: `A data efetiva da volta (${bootEffectiveDate}) não pode ser futura em relação à data de negócio da empresa (${normalizedBusinessDate}).`,
        })
      }
    } catch (error) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: error instanceof Error ? error.message : 'Data efetiva da volta inválida.',
      })
    }

    if (originCostBasisTotalCents !== null && bootReceivedCents > originCostBasisTotalCents) {
      issues.push({
        kind: 'pending_decision',
        reason: 'boot_exceeds_origin_cost_pending_d07',
        pendingDecisionId: 'D-07',
        message: EXCHANGE_SCOPE_GUARD_LABELS.boot_exceeds_origin_cost_pending_d07,
      })
    }
  }

  if (
    issues.length > 0 ||
    originTraceability === null ||
    deliveredAllocatedCostTotalCents === null ||
    deliveredDirectCostTotalCents === null ||
    originCostBasisTotalCents === null ||
    deliveredAgreedTotalCents === null ||
    receivedAgreedTotalCents === null
  ) {
    return { ok: false, issues }
  }

  // Sugestão proporcional padrão (calculada sempre que possível para referência na conferência)
  let proportionalCosts: MoneyCents[] | null = null
  let proportionalBoots: MoneyCents[] | null = null
  const canComputeProportional =
    input.receivedItems.length === 1 || receivedAgreedTotalCents > 0

  if (canComputeProportional) {
    proportionalCosts = allocateExchangeAmountDeterministically(
      originCostBasisTotalCents,
      receivedAgreedValues,
    )
    proportionalBoots = allocateExchangeAmountDeterministically(
      bootReceivedCents,
      receivedAgreedValues,
    )
  }

  let allocatedOriginCosts: MoneyCents[]
  let allocatedBoots: MoneyCents[]

  if (allocationMode === 'proportional') {
    const hasUnexpectedManualFields = input.receivedItems.some(
      (item) =>
        (item.manualAllocatedOriginCostCents !== undefined &&
          item.manualAllocatedOriginCostCents !== null) ||
        (item.manualAllocatedBootReceivedCents !== undefined &&
          item.manualAllocatedBootReceivedCents !== null),
    )
    if (hasUnexpectedManualFields) {
      return {
        ok: false,
        issues: [
          {
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message:
              'Para aplicar ajustes manuais de custo ou volta na conferência, selecione allocationMode = "manual".',
          },
        ],
      }
    }
    if (!proportionalCosts || !proportionalBoots) {
      return {
        ok: false,
        issues: [
          {
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message:
              'Para rateio proporcional entre várias unidades recebidas, informe valores combinados cuja soma seja maior que zero ou use ajuste manual.',
          },
        ],
      }
    }
    allocatedOriginCosts = proportionalCosts
    allocatedBoots = proportionalBoots
  } else {
    // allocationMode === 'manual': exige fechamento exato em centavos tanto para custo quanto para volta
    const manualCosts: MoneyCents[] = []
    const manualBoots: MoneyCents[] = []

    for (let index = 0; index < input.receivedItems.length; index += 1) {
      const item = input.receivedItems[index]!
      if (
        item.manualAllocatedOriginCostCents === undefined ||
        item.manualAllocatedOriginCostCents === null
      ) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message: `Informe o custo de origem manual da unidade recebida ${index + 1}.`,
        })
      } else {
        try {
          manualCosts.push(parseMoneyCents(item.manualAllocatedOriginCostCents))
        } catch (error) {
          issues.push({
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message:
              error instanceof Error
                ? error.message
                : `Custo manual da unidade recebida ${index + 1} inválido.`,
          })
        }
      }

      if (bootReceivedCents === 0) {
        if (
          item.manualAllocatedBootReceivedCents !== undefined &&
          item.manualAllocatedBootReceivedCents !== null &&
          parseMoneyCents(item.manualAllocatedBootReceivedCents) !== 0
        ) {
          issues.push({
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message: 'Troca sem volta não admite alocação manual de volta diferente de zero.',
          })
        } else {
          manualBoots.push(parseMoneyCents(0))
        }
      } else if (
        item.manualAllocatedBootReceivedCents === undefined ||
        item.manualAllocatedBootReceivedCents === null
      ) {
        issues.push({
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message: `Informe a parcela manual da volta da unidade recebida ${index + 1}.`,
        })
      } else {
        try {
          manualBoots.push(parseMoneyCents(item.manualAllocatedBootReceivedCents))
        } catch (error) {
          issues.push({
            kind: 'validation',
            reason: 'validation',
            pendingDecisionId: null,
            message:
              error instanceof Error
                ? error.message
                : `Volta manual da unidade recebida ${index + 1} inválida.`,
          })
        }
      }
    }

    if (issues.length > 0) {
      return { ok: false, issues }
    }

    const manualCostSum = manualCosts.reduce((acc, current) => acc + BigInt(current), 0n)
    if (manualCostSum !== BigInt(originCostBasisTotalCents)) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: `A soma manual dos custos atribuídos (${manualCostSum.toString()} centavos) deve fechar exatamente o custo de origem total (${originCostBasisTotalCents} centavos).`,
      })
    }

    const manualBootSum = manualBoots.reduce((acc, current) => acc + BigInt(current), 0n)
    if (manualBootSum !== BigInt(bootReceivedCents)) {
      issues.push({
        kind: 'validation',
        reason: 'validation',
        pendingDecisionId: null,
        message: `A soma manual da volta atribuída (${manualBootSum.toString()} centavos) deve fechar exatamente a volta recebida (${bootReceivedCents} centavos).`,
      })
    }

    if (issues.length > 0) {
      return { ok: false, issues }
    }

    allocatedOriginCosts = manualCosts
    allocatedBoots = manualBoots
  }

  // Valida que nenhuma unidade recebida fique com volta superior ao seu custo alocado
  // (excesso de volta segue pendente em D-07, inclusive em casos extremos de arredondamento).
  const receivedAllocations: ExchangeReceivedLineAllocationBreakdown[] = []
  for (let index = 0; index < input.receivedItems.length; index += 1) {
    const lineOriginCost = allocatedOriginCosts[index]!
    const lineBoot = allocatedBoots[index]!
    if (lineBoot > lineOriginCost) {
      issues.push({
        kind: 'pending_decision',
        reason: 'boot_exceeds_origin_cost_pending_d07',
        pendingDecisionId: 'D-07',
        message: `Unidade recebida ${index + 1}: ${EXCHANGE_SCOPE_GUARD_LABELS.boot_exceeds_origin_cost_pending_d07}`,
      })
      continue
    }
    receivedAllocations.push({
      lineIndex: index,
      agreedValueCents: receivedAgreedValues[index]!,
      allocatedOriginCostCents: lineOriginCost,
      allocatedBootReceivedCents: lineBoot,
      carriedCostBasisCents: parseMoneyCents(lineOriginCost - lineBoot),
      proportionalSuggestedOriginCostCents: proportionalCosts ? proportionalCosts[index]! : null,
      proportionalSuggestedBootReceivedCents: proportionalBoots ? proportionalBoots[index]! : null,
    })
  }

  if (issues.length > 0) {
    return { ok: false, issues }
  }

  const carriedCostBasisTotalCents = parseMoneyCents(originCostBasisTotalCents - bootReceivedCents)
  const receivedSideAgreedBig = BigInt(receivedAgreedTotalCents) + BigInt(bootReceivedCents)
  if (receivedSideAgreedBig > BigInt(MAX_SAFE_CENTS)) {
    return {
      ok: false,
      issues: [
        {
          kind: 'validation',
          reason: 'validation',
          pendingDecisionId: null,
          message:
            'A soma dos valores combinados das unidades recebidas com a volta excede a faixa segura.',
        },
      ],
    }
  }

  const receivedSideAgreedTotalCents = parseMoneyCents(Number(receivedSideAgreedBig))
  const deliveredSideAgreedTotalCents = deliveredAgreedTotalCents
  const agreedBalanceDifferenceCents = toSignedSafeCents(
    BigInt(receivedSideAgreedTotalCents) - BigInt(deliveredSideAgreedTotalCents),
    'Diferença dos valores combinados na troca',
  )

  return {
    ok: true,
    breakdown: {
      originScope: 'single_origin',
      allocationMode,
      allocationConfirmedByUser,
      isOneToOne,
      exchangeDate: normalizedExchangeDate,
      createsExternalAcquisition: false,
      preservedOriginAcquisitionId,
      originTraceability,
      originShareBasisPoints: FULL_ORIGIN_SHARE_BASIS_POINTS,
      deliveredCount: input.deliveredItems.length,
      receivedCount: input.receivedItems.length,
      deliveredAllocatedCostTotalCents,
      deliveredDirectCostTotalCents,
      originCostBasisTotalCents,
      bootKind,
      bootReceivedCents,
      bootEffectiveDate,
      createsCashEntry: bootReceivedCents > 0,
      cashInflowCents: bootReceivedCents,
      carriedCostBasisTotalCents,
      receivedAllocations,
      recognizedRevenueOnExchangeCents: parseMoneyCents(0),
      recognizedProfitOnExchangeCents: parseMoneyCents(0, { allowNegative: true }),
      recoveryDeltaOnExchangeCents: bootReceivedCents,
      remainingCostToRecoverCents: carriedCostBasisTotalCents,
      definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval',
      postConfirmationAdjustmentPolicyStatus: 'pending_d07_approval',
      deliveredAgreedTotalCents,
      receivedAgreedTotalCents,
      deliveredSideAgreedTotalCents,
      receivedSideAgreedTotalCents,
      agreedBalanceDifferenceCents,
      agreedValuesReconcile: agreedBalanceDifferenceCents === 0,
    },
  }
}

/**
 * Movimento real de recebimento de caixa de uma revenda (ou parcela/sinal reaproveitado).
 * Exige data efetiva comprovada (ISO `YYYY-MM-DD`) e nunca imputa a data de entrega/competência.
 */
export interface ExchangeResaleCashReceiptInput {
  /**
   * Identificador opcional do lançamento real em `public.cash_entries`.
   * Quando duas ou mais unidades recebidas forem revendidas no mesmo kit (`saleId`),
   * repetir o mesmo `cashEntryId` deduplica o dinheiro no consolidado da linhagem.
   */
  readonly cashEntryId?: string | null
  /** Identificador opcional da venda de origem (útil para auditoria de vendas de kit). */
  readonly saleId?: string | null
  /** Valor efetivamente recebido neste movimento (`> 0`). */
  readonly amountCents: MoneyCents
  /** Data efetiva comprovada de caixa (`YYYY-MM-DD`); ausente/nula é rejeitada sem imputação. */
  readonly effectiveDate: string | null
}

export interface ExchangeResaleCashReceipt {
  readonly cashEntryId: string | null
  readonly saleId: string | null
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly effectiveYear: number
  readonly effectiveMonth: number
}

export type ExchangeChainCashEventKind = 'exchange_boot_receipt' | 'sale_receipt'

/**
 * Evento real de caixa na reconciliação de linhagem, preservando origem temporal comprovada
 * por movimento (sem forçar uma única data agregada para várias parcelas e sem duplicar
 * lançamentos compartilhados de venda de kit).
 */
export interface ExchangeChainCashEvent {
  readonly cashEntryId: string | null
  readonly kind: ExchangeChainCashEventKind
  readonly saleId: string | null
  readonly relatedUnitLabels: readonly string[]
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly effectiveYear: number
  readonly effectiveMonth: number
}

export interface ExchangeUnitResaleInput {
  readonly unitLabel: string
  readonly allocatedOriginCostCents: MoneyCents
  readonly allocatedBootReceivedCents: MoneyCents
  /** Custos diretos pré-venda (EST-03) lançados nesta peça recebida após a troca (default `0`). */
  readonly postTradeDirectCostCents?: MoneyCents
  /** Receita líquida da revenda (NEG-02); `null` quando a unidade ainda está em estoque. */
  readonly resaleNetRevenueCents: SignedMoneyCents | null
  /** Data de entrega/saída da revenda (define o mês de competência do lucro); `null` se em estoque. */
  readonly resaleDeliveryDate: string | null
  /**
   * Movimentos reais de recebimento em caixa vinculados à revenda desta peça, preservando
   * a data efetiva comprovada de cada movimento (inclusive várias parcelas em meses distintos).
   * Omitido ou `[]` indica nenhum recebimento efetivo registrado até o momento (ex.: venda a prazo).
   */
  readonly resaleCashReceipts?: readonly ExchangeResaleCashReceiptInput[]
}

export interface ExchangeUnitResaleResult {
  readonly unitLabel: string
  readonly allocatedOriginCostCents: MoneyCents
  readonly allocatedBootReceivedCents: MoneyCents
  readonly carriedCostBasisCents: MoneyCents
  readonly postTradeDirectCostCents: MoneyCents
  readonly resaleTotalCostCents: MoneyCents
  readonly isResold: boolean
  readonly resaleNetRevenueCents: SignedMoneyCents | null
  readonly resaleDeliveryDate: string | null
  readonly profitCompetenceYear: number | null
  readonly profitCompetenceMonth: number | null
  readonly profitRecognizedOnResaleCents: SignedMoneyCents | null
  readonly reconcilesWithUnitFormula: boolean
  /**
   * Resumo de valor dos recebimentos listados nesta unidade (sem forçar data única agregada).
   * Quando `hasSharedKitCashReceipts === true`, não somar este campo entre linhas da mesma venda;
   * use `ExchangeChainResaleReconciliation.totalCashCollectedCents` e `cashEvents`.
   */
  readonly resaleCashCollectedCents: MoneyCents
  /** Origem temporal comprovada de cada movimento real de caixa desta unidade. */
  readonly resaleCashReceipts: readonly ExchangeResaleCashReceipt[]
  readonly hasSharedKitCashReceipts: boolean
}

export interface ExchangeChainResaleReconciliation {
  readonly units: readonly ExchangeUnitResaleResult[]
  readonly originCostBasisTotalCents: MoneyCents
  readonly bootReceivedTotalCents: MoneyCents
  readonly bootEffectiveDate: string | null
  readonly postTradeDirectCostTotalCents: MoneyCents
  readonly totalCapitalBasisCents: MoneyCents
  readonly profitRecognizedOnExchangeCents: SignedMoneyCents
  readonly resoldUnitCount: number
  readonly inStockUnitCount: number
  readonly isChainClosed: boolean
  /** Lucro gerencial acumulado somente das unidades já revendidas (cada uma no seu mês). */
  readonly accumulatedRealizedProfitCents: AggregateMoneyCents
  /** Lucro agrupado por competência (`YYYY-MM`), refletindo cada revenda no mês da entrega. */
  readonly profitByCompetenceMonth: Readonly<Record<string, AggregateMoneyCents>>
  /**
   * Origem temporal comprovada de cada movimento real de caixa da cadeia (volta + recebimentos
   * de revenda deduplicados por `cashEntryId`, ordenados por `effectiveDate`), sem imputação
   * de data de entrega nem colapso de várias parcelas em uma única data agregada.
   */
  readonly cashEvents: readonly ExchangeChainCashEvent[]
  /** Caixa efetivo consolidado agrupado por mês real de recebimento (`YYYY-MM`), deduplicado por `cashEntryId`. */
  readonly cashCollectedByEffectiveMonth: Readonly<Record<string, AggregateMoneyCents>>
  /** Resumo de valor do caixa total acumulado da cadeia (`bootReceived + sum(deduplicated resaleCash)`), sem duplicar volta nem venda de kit. */
  readonly totalCashCollectedCents: AggregateMoneyCents
  readonly recoveredByBootCents: MoneyCents
  readonly remainingToRecoverBeforeResalesCents: MoneyCents
  readonly recoveredByResalesCents: MoneyCents
  readonly remainingToRecoverAfterResalesCents: MoneyCents
  readonly surplusCashAboveCapitalCents: AggregateMoneyCents
  /** Quando todas as unidades foram revendidas, verifica `sum(unitProfits) === sum(netRevenues) + boot - totalCapital`. */
  readonly closedChainReconciles: boolean | null
}

function normalizeOptionalReferenceId(value: string | null | undefined, label: string): string | null {
  if (value === undefined || value === null) {
    return null
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new RangeError(`${label} não pode ser texto em branco; omita ou informe null quando ausente.`)
  }
  return trimmed
}

/**
 * Reconcilia uma cadeia completa de troca (1:1 de CA-51 ou multi-unidade de CA-09) com revendas
 * parciais ou totais em meses diferentes, comprovando:
 * 1. Lucro na data da troca é zero; cada unidade recebida reconhece seu lucro exclusivamente
 *    no mês da sua revenda (`resaleDeliveryDate`).
 * 2. A volta entra uma única vez no caixa (na `bootEffectiveDate`) e uma única vez na apuração
 *    (via `carriedCostBasisCents = allocatedOriginCostCents - allocatedBootReceivedCents`).
 * 3. Recuperação de capital acompanha exclusivamente os movimentos reais de caixa nas suas
 *    datas efetivas comprovadas (inclusive várias parcelas em meses distintos), sem nunca
 *    imputar a data de entrega e sem duplicar recebimentos compartilhados de venda de kit.
 */
export function evaluateExchangeChainResaleReconciliation(input: {
  readonly bootEffectiveDate: string | null
  readonly bootCashEntryId?: string | null
  readonly units: readonly ExchangeUnitResaleInput[]
}): ExchangeChainResaleReconciliation {
  if (input.units.length < 1) {
    throw new RangeError('Informe ao menos uma unidade recebida para reconciliar a cadeia.')
  }

  const normalizedBootCashEntryId = normalizeOptionalReferenceId(
    input.bootCashEntryId,
    'bootCashEntryId',
  )

  const originCosts: MoneyCents[] = []
  const allocatedBoots: MoneyCents[] = []
  const postTradeDirects: MoneyCents[] = []

  interface MutableChainCashEvent {
    readonly cashEntryId: string | null
    readonly kind: ExchangeChainCashEventKind
    readonly saleId: string | null
    readonly relatedUnitLabels: string[]
    readonly amountCents: MoneyCents
    readonly effectiveDate: string
    readonly effectiveYear: number
    readonly effectiveMonth: number
  }

  const draftUnitResults: Array<{
    readonly unitLabel: string
    readonly allocatedOriginCostCents: MoneyCents
    readonly allocatedBootReceivedCents: MoneyCents
    readonly carriedCostBasisCents: MoneyCents
    readonly postTradeDirectCostCents: MoneyCents
    readonly resaleTotalCostCents: MoneyCents
    readonly isResold: boolean
    readonly resaleNetRevenueCents: SignedMoneyCents | null
    readonly resaleDeliveryDate: string | null
    readonly profitCompetenceYear: number | null
    readonly profitCompetenceMonth: number | null
    readonly profitRecognizedOnResaleCents: SignedMoneyCents | null
    readonly reconcilesWithUnitFormula: boolean
    readonly resaleCashCollectedCents: MoneyCents
    readonly resaleCashReceipts: readonly ExchangeResaleCashReceipt[]
  }> = []

  const resaleCashEvents: MutableChainCashEvent[] = []
  const seenResaleEventsByCashEntryId = new Map<string, MutableChainCashEvent>()
  let resoldUnitCount = 0
  let inStockUnitCount = 0
  let accumulatedRealizedProfitCents = 0n
  let totalResaleCashCents = 0n
  let totalResaleNetRevenueCents = 0n
  const profitByCompetenceMonth: Record<string, AggregateMoneyCents> = {}

  for (const unit of input.units) {
    const originCost = parseMoneyCents(unit.allocatedOriginCostCents)
    const boot = parseMoneyCents(unit.allocatedBootReceivedCents)
    if (boot > originCost) {
      throw new RangeError(EXCHANGE_SCOPE_GUARD_LABELS.boot_exceeds_origin_cost_pending_d07)
    }
    const postDirect = parseMoneyCents(unit.postTradeDirectCostCents ?? 0)
    const carried = parseMoneyCents(originCost - boot)
    const resaleTotalCostBig = BigInt(carried) + BigInt(postDirect)
    if (resaleTotalCostBig > BigInt(MAX_SAFE_CENTS)) {
      throw new RangeError('Custo total da unidade recebida excede a faixa segura.')
    }
    const resaleTotalCostCents = parseMoneyCents(Number(resaleTotalCostBig))
    const rawReceipts = unit.resaleCashReceipts ?? []

    originCosts.push(originCost)
    allocatedBoots.push(boot)
    postTradeDirects.push(postDirect)

    const isResold = unit.resaleNetRevenueCents !== null || unit.resaleDeliveryDate !== null
    if (isResold) {
      if (unit.resaleNetRevenueCents === null || unit.resaleDeliveryDate === null) {
        throw new RangeError(
          `Unidade "${unit.unitLabel}" revendida exige resaleNetRevenueCents e resaleDeliveryDate.`,
        )
      }
      const netRev = parseMoneyCents(unit.resaleNetRevenueCents, { allowNegative: true })
      const delivery = parseExchangeIsoDate(
        unit.resaleDeliveryDate,
        `data de entrega da revenda (${unit.unitLabel})`,
      )

      const normalizedReceipts: ExchangeResaleCashReceipt[] = []
      const seenUnitCashEntryIds = new Set<string>()
      let unitReceiptsTotalBig = 0n

      for (let receiptIndex = 0; receiptIndex < rawReceipts.length; receiptIndex += 1) {
        const rawReceipt = rawReceipts[receiptIndex]!
        const amountCents = parseMoneyCents(rawReceipt.amountCents)
        if (amountCents <= 0) {
          throw new RangeError(
            `Recebimento efetivo #${receiptIndex + 1} da revenda (${unit.unitLabel}) deve ter valor maior que zero.`,
          )
        }
        if (typeof rawReceipt.effectiveDate !== 'string' || rawReceipt.effectiveDate.trim().length === 0) {
          throw new RangeError(
            `Recebimento efetivo #${receiptIndex + 1} da revenda (${unit.unitLabel}) exige data efetiva de caixa comprovada; não imputar pela data de entrega.`,
          )
        }
        const parsedCashDate = parseExchangeIsoDate(
          rawReceipt.effectiveDate,
          `data efetiva do recebimento #${receiptIndex + 1} (${unit.unitLabel})`,
        )
        const cashEntryId = normalizeOptionalReferenceId(
          rawReceipt.cashEntryId,
          `cashEntryId do recebimento #${receiptIndex + 1} (${unit.unitLabel})`,
        )
        const saleId = normalizeOptionalReferenceId(
          rawReceipt.saleId,
          `saleId do recebimento #${receiptIndex + 1} (${unit.unitLabel})`,
        )

        if (cashEntryId !== null) {
          if (normalizedBootCashEntryId !== null && cashEntryId === normalizedBootCashEntryId) {
            throw new RangeError(
              `Movimento de caixa "${cashEntryId}" não pode ser reutilizado entre volta da troca e recebimento de revenda.`,
            )
          }
          if (seenUnitCashEntryIds.has(cashEntryId)) {
            throw new RangeError(
              `Movimento de caixa "${cashEntryId}" informado em duplicidade na mesma unidade "${unit.unitLabel}".`,
            )
          }
          seenUnitCashEntryIds.add(cashEntryId)
        }

        const normalizedReceipt: ExchangeResaleCashReceipt = {
          cashEntryId,
          saleId,
          amountCents,
          effectiveDate: parsedCashDate.isoDate,
          effectiveYear: parsedCashDate.year,
          effectiveMonth: parsedCashDate.month,
        }
        normalizedReceipts.push(normalizedReceipt)
        unitReceiptsTotalBig += BigInt(amountCents)

        if (cashEntryId !== null && seenResaleEventsByCashEntryId.has(cashEntryId)) {
          const existing = seenResaleEventsByCashEntryId.get(cashEntryId)!
          if (
            existing.amountCents !== amountCents ||
            existing.effectiveDate !== parsedCashDate.isoDate ||
            existing.saleId !== saleId
          ) {
            throw new RangeError(
              `Movimento de caixa compartilhado "${cashEntryId}" possui dados conflitantes entre unidades da cadeia.`,
            )
          }
          if (!existing.relatedUnitLabels.includes(unit.unitLabel)) {
            existing.relatedUnitLabels.push(unit.unitLabel)
          }
        } else {
          const event: MutableChainCashEvent = {
            cashEntryId,
            kind: 'sale_receipt',
            saleId,
            relatedUnitLabels: [unit.unitLabel],
            amountCents,
            effectiveDate: parsedCashDate.isoDate,
            effectiveYear: parsedCashDate.year,
            effectiveMonth: parsedCashDate.month,
          }
          resaleCashEvents.push(event)
          if (cashEntryId !== null) {
            seenResaleEventsByCashEntryId.set(cashEntryId, event)
          }
          totalResaleCashCents += BigInt(amountCents)
        }
      }

      if (unitReceiptsTotalBig > BigInt(MAX_SAFE_CENTS)) {
        throw new RangeError(
          `Soma de recebimentos efetivos da unidade "${unit.unitLabel}" excede a faixa segura.`,
        )
      }

      const profitViaCarried = BigInt(netRev) - resaleTotalCostBig
      const profitViaUnit = BigInt(netRev) + BigInt(boot) - BigInt(originCost) - BigInt(postDirect)
      const profitCents = toSignedSafeCents(
        profitViaCarried,
        `Lucro gerencial da revenda (${unit.unitLabel})`,
      )

      const monthKey = `${delivery.year}-${String(delivery.month).padStart(2, '0')}`
      profitByCompetenceMonth[monthKey] =
        (profitByCompetenceMonth[monthKey] ?? 0n) + BigInt(profitCents)
      accumulatedRealizedProfitCents += BigInt(profitCents)
      totalResaleNetRevenueCents += BigInt(netRev)
      resoldUnitCount += 1

      draftUnitResults.push({
        unitLabel: unit.unitLabel,
        allocatedOriginCostCents: originCost,
        allocatedBootReceivedCents: boot,
        carriedCostBasisCents: carried,
        postTradeDirectCostCents: postDirect,
        resaleTotalCostCents,
        isResold: true,
        resaleNetRevenueCents: netRev,
        resaleDeliveryDate: delivery.isoDate,
        profitCompetenceYear: delivery.year,
        profitCompetenceMonth: delivery.month,
        profitRecognizedOnResaleCents: profitCents,
        reconcilesWithUnitFormula: profitViaCarried === profitViaUnit,
        resaleCashCollectedCents: parseMoneyCents(Number(unitReceiptsTotalBig)),
        resaleCashReceipts: normalizedReceipts,
      })
    } else {
      if (rawReceipts.length > 0) {
        throw new RangeError(
          `Unidade "${unit.unitLabel}" ainda em estoque não pode registrar recebimento de revenda.`,
        )
      }
      inStockUnitCount += 1
      draftUnitResults.push({
        unitLabel: unit.unitLabel,
        allocatedOriginCostCents: originCost,
        allocatedBootReceivedCents: boot,
        carriedCostBasisCents: carried,
        postTradeDirectCostCents: postDirect,
        resaleTotalCostCents,
        isResold: false,
        resaleNetRevenueCents: null,
        resaleDeliveryDate: null,
        profitCompetenceYear: null,
        profitCompetenceMonth: null,
        profitRecognizedOnResaleCents: null,
        reconcilesWithUnitFormula: true,
        resaleCashCollectedCents: parseMoneyCents(0),
        resaleCashReceipts: [],
      })
    }
  }

  const originCostBasisTotalCents = sumSafeMoneyBigInt(originCosts, 'Custo total de origem')
  const bootReceivedTotalCents = sumSafeMoneyBigInt(allocatedBoots, 'Volta total recebida')
  const postTradeDirectCostTotalCents = sumSafeMoneyBigInt(
    postTradeDirects,
    'Custos diretos pós-troca',
  )
  const totalCapitalBasisCents = sumSafeMoneyBigInt(
    [originCostBasisTotalCents, postTradeDirectCostTotalCents],
    'Base de capital total da cadeia',
  )

  let normalizedBootDate: ReturnType<typeof parseExchangeIsoDate> | null = null
  if (bootReceivedTotalCents > 0) {
    if (!input.bootEffectiveDate) {
      throw new RangeError('Volta recebida maior que zero exige data efetiva de caixa.')
    }
    normalizedBootDate = parseExchangeIsoDate(input.bootEffectiveDate, 'data efetiva da volta')
  } else if (input.bootEffectiveDate !== null) {
    throw new RangeError('Troca sem volta não deve informar data efetiva da volta.')
  }

  const unitResults: ExchangeUnitResaleResult[] = draftUnitResults.map((unit) => {
    const hasSharedKitCashReceipts = unit.resaleCashReceipts.some((receipt) => {
      if (receipt.cashEntryId === null) {
        return false
      }
      const event = seenResaleEventsByCashEntryId.get(receipt.cashEntryId)
      return event !== undefined && event.relatedUnitLabels.length > 1
    })
    return {
      ...unit,
      hasSharedKitCashReceipts,
    }
  })

  const allCashEvents: ExchangeChainCashEvent[] = []
  if (bootReceivedTotalCents > 0 && normalizedBootDate !== null) {
    const bootRelatedUnits = unitResults
      .filter((unit) => unit.allocatedBootReceivedCents > 0)
      .map((unit) => unit.unitLabel)
    allCashEvents.push({
      cashEntryId: normalizedBootCashEntryId,
      kind: 'exchange_boot_receipt',
      saleId: null,
      relatedUnitLabels:
        bootRelatedUnits.length > 0 ? bootRelatedUnits : unitResults.map((unit) => unit.unitLabel),
      amountCents: bootReceivedTotalCents,
      effectiveDate: normalizedBootDate.isoDate,
      effectiveYear: normalizedBootDate.year,
      effectiveMonth: normalizedBootDate.month,
    })
  }
  for (const resaleEvent of resaleCashEvents) {
    allCashEvents.push({
      cashEntryId: resaleEvent.cashEntryId,
      kind: resaleEvent.kind,
      saleId: resaleEvent.saleId,
      relatedUnitLabels: [...resaleEvent.relatedUnitLabels],
      amountCents: resaleEvent.amountCents,
      effectiveDate: resaleEvent.effectiveDate,
      effectiveYear: resaleEvent.effectiveYear,
      effectiveMonth: resaleEvent.effectiveMonth,
    })
  }

  allCashEvents.sort((a, b) => {
    if (a.effectiveDate !== b.effectiveDate) {
      return a.effectiveDate < b.effectiveDate ? -1 : 1
    }
    if (a.kind !== b.kind) {
      return a.kind === 'exchange_boot_receipt' ? -1 : 1
    }
    return (a.cashEntryId ?? '').localeCompare(b.cashEntryId ?? '')
  })

  const cashCollectedByEffectiveMonth: Record<string, AggregateMoneyCents> = {}
  for (const event of allCashEvents) {
    const monthKey = `${event.effectiveYear}-${String(event.effectiveMonth).padStart(2, '0')}`
    cashCollectedByEffectiveMonth[monthKey] =
      (cashCollectedByEffectiveMonth[monthKey] ?? 0n) + BigInt(event.amountCents)
  }

  const totalCashCollectedCents = BigInt(bootReceivedTotalCents) + totalResaleCashCents
  const remainingBeforeResalesBig = BigInt(totalCapitalBasisCents) - BigInt(bootReceivedTotalCents)
  const recoveredByResalesBig =
    totalResaleCashCents < remainingBeforeResalesBig
      ? totalResaleCashCents
      : remainingBeforeResalesBig
  const remainingAfterResalesBig = remainingBeforeResalesBig - recoveredByResalesBig
  const surplusCashAboveCapitalCents =
    totalCashCollectedCents > BigInt(totalCapitalBasisCents)
      ? totalCashCollectedCents - BigInt(totalCapitalBasisCents)
      : 0n

  const isChainClosed = inStockUnitCount === 0
  const closedChainReconciles = isChainClosed
    ? accumulatedRealizedProfitCents ===
      totalResaleNetRevenueCents + BigInt(bootReceivedTotalCents) - BigInt(totalCapitalBasisCents)
    : null

  return {
    units: unitResults,
    originCostBasisTotalCents,
    bootReceivedTotalCents,
    bootEffectiveDate: normalizedBootDate ? normalizedBootDate.isoDate : null,
    postTradeDirectCostTotalCents,
    totalCapitalBasisCents,
    profitRecognizedOnExchangeCents: parseMoneyCents(0, { allowNegative: true }),
    resoldUnitCount,
    inStockUnitCount,
    isChainClosed,
    accumulatedRealizedProfitCents,
    profitByCompetenceMonth,
    cashEvents: allCashEvents,
    cashCollectedByEffectiveMonth,
    totalCashCollectedCents,
    recoveredByBootCents: bootReceivedTotalCents,
    remainingToRecoverBeforeResalesCents: parseMoneyCents(Number(remainingBeforeResalesBig)),
    recoveredByResalesCents: parseMoneyCents(Number(recoveredByResalesBig)),
    remainingToRecoverAfterResalesCents: parseMoneyCents(Number(remainingAfterResalesBig)),
    surplusCashAboveCapitalCents,
    closedChainReconciles,
  }
}
