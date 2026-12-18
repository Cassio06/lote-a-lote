import {
  parseMoneyCents,
  type AcquisitionRecord,
  type AcquisitionType,
  type AggregateMoneyCents,
  type CostAllocationMethod,
  type InventoryItemEventType,
  type InventoryItemRecord,
  type ItemCondition,
  type ItemOperationalStatus,
  type MoneyCents,
} from './contracts'

export type AcquisitionAllocationMode = 'manual' | 'proportional' | 'pending' | 'unknown_cost'

export type DerivedAllocationStatus = 'allocated' | 'pending' | 'unknown_cost'

export const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER

export const ACQUISITION_TYPE_OPTIONS: readonly {
  readonly value: AcquisitionType
  readonly label: string
  readonly description: string
}[] = [
  {
    value: 'pc',
    label: 'PC completo',
    description: 'Computador montado que será registrado por componentes individuais.',
  },
  {
    value: 'kit',
    label: 'Kit de hardware',
    description: 'Conjunto combinado (ex.: CPU + placa-mãe + memórias).',
  },
  {
    value: 'lot',
    label: 'Lote de peças',
    description: 'Compra de várias peças juntas, com o custo dividido entre elas.',
  },
  {
    value: 'single_item',
    label: 'Peça avulsa',
    description: 'Aquisição direta de uma única unidade física.',
  },
] as const

export const ITEM_CATEGORY_SUGGESTIONS: readonly string[] = [
  'GPU',
  'CPU',
  'Placa-mãe',
  'Memória RAM',
  'SSD / Armazenamento',
  'Fonte',
  'Gabinete',
  'Cooler / Refrigeração',
  'Periférico',
  'Outro componente',
] as const

export const ITEM_CONDITION_OPTIONS: readonly {
  readonly value: ItemCondition
  readonly label: string
}[] = [
  { value: 'new_sealed', label: 'Novo lacrado' },
  { value: 'new_open_box', label: 'Novo caixa aberta' },
  { value: 'like_new', label: 'Seminovo' },
  { value: 'used', label: 'Usado' },
  { value: 'defective', label: 'Com defeito' },
  { value: 'unknown', label: 'Não informado' },
] as const

export const ACQUISITION_TYPE_LABELS: Record<AcquisitionType, string> = {
  pc: 'PC completo',
  kit: 'Kit',
  lot: 'Lote',
  single_item: 'Peça avulsa',
}

export const ITEM_CONDITION_LABELS: Record<ItemCondition, string> = {
  new_sealed: 'Novo lacrado',
  new_open_box: 'Novo caixa aberta',
  like_new: 'Seminovo',
  used: 'Usado',
  defective: 'Com defeito',
  unknown: 'Não informado',
}

export const OPERATIONAL_STATUS_LABELS: Record<ItemOperationalStatus, string> = {
  pending_inspection: 'Aguardando triagem',
  available: 'Disponível',
  reserved: 'Reservado',
  in_maintenance: 'Em manutenção',
  in_testing: 'Em teste',
  sold: 'Vendido',
  returned_for_inspection: 'Devolvido p/ inspeção',
  traded: 'Trocado',
  discarded: 'Descartado',
  own_use: 'Uso próprio',
}

export const EVENT_TYPE_LABELS: Record<InventoryItemEventType, string> = {
  acquired: 'Entrada de aquisição',
  inspected: 'Inspeção registrada',
  status_changed: 'Mudança de status',
  maintenance_started: 'Manutenção iniciada',
  maintenance_completed: 'Manutenção concluída',
  reserved: 'Reservado',
  reservation_cancelled: 'Reserva cancelada',
  sold: 'Vendido',
  traded_out: 'Saída em troca',
  traded_in: 'Entrada em troca',
  returned: 'Devolvido',
  discarded: 'Descartado',
  adjustment_note: 'Registro de ajuste / alocação',
  opening_recorded: 'Entrada por abertura',
}

export const ALLOCATION_METHOD_LABELS: Record<CostAllocationMethod, string> = {
  manual: 'Divisão manual',
  proportional: 'Divisão proporcional por pesos',
}

const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/
const PT_BR_MONEY_REGEX = /^(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/
const PLAIN_DOT_DECIMAL_REGEX = /^(\d+)\.(\d{1,2})$/

function formatBigIntDecimalParts(cents: MoneyCents | AggregateMoneyCents): {
  readonly negative: boolean
  readonly groupedWhole: string
  readonly frac: string
} {
  const big =
    typeof cents === 'bigint'
      ? cents
      : BigInt(parseMoneyCents(cents, { allowNegative: true }))
  const negative = big < 0n
  const abs = negative ? -big : big
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  const groupedWhole = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return { negative, groupedWhole, frac }
}

/**
 * Formata centavos inteiros (unitários `MoneyCents` ou agregados `AggregateMoneyCents`)
 * em BRL usando aritmética exata em BigInt, evitando perda de precisão de ponto flutuante
 * nos extremos e acima da faixa segura de números JavaScript.
 */
export function formatBrlCents(
  cents: MoneyCents | AggregateMoneyCents | null | undefined,
  emptyLabel = 'Não informado',
): string {
  if (cents === null || cents === undefined) {
    return emptyLabel
  }
  const { negative, groupedWhole, frac } = formatBigIntDecimalParts(cents)
  return `${negative ? '-' : ''}R$\u00A0${groupedWhole},${frac}`
}

export function formatCentsForInput(cents: MoneyCents | null | undefined): string {
  if (cents === null || cents === undefined) {
    return ''
  }
  const { negative, groupedWhole, frac } = formatBigIntDecimalParts(cents)
  return `${negative ? '-' : ''}${groupedWhole},${frac}`
}

export function formatIsoDatePtBr(isoDate: string | null | undefined): string {
  if (!isoDate) {
    return 'Não informada'
  }
  const match = ISO_DATE_ONLY_REGEX.exec(isoDate.trim())
  if (!match) {
    return isoDate
  }
  return `${match[3]}/${match[2]}/${match[1]}`
}

export function formatTimestampPtBr(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) {
    return '—'
  }
  const parsed = new Date(isoTimestamp)
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp
  }
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(parsed)
}

export type ParseBrlInputResult =
  | { readonly ok: true; readonly value: MoneyCents | null }
  | { readonly ok: false; readonly error: string }

/**
 * Converte entrada textual em BRL para centavos inteiros exatos sem usar ponto flutuante.
 * Campo em branco retorna null (ausência), nunca 0.
 * Zero explícito ("0", "0,00", "R$ 0,00") retorna 0.
 */
export function parseBrlInputToCents(raw: string): ParseBrlInputResult {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }

  const withoutPrefix = trimmed.replace(/^R\$\s*/i, '').replace(/\s+/g, '')
  if (withoutPrefix === '') {
    return { ok: false, error: 'Informe um valor em reais (ex.: 3.500,00 ou 0,00).' }
  }

  if (withoutPrefix.startsWith('-')) {
    return { ok: false, error: 'O valor não pode ser negativo.' }
  }

  let wholeDigits: string
  let fracDigits: string

  const ptMatch = PT_BR_MONEY_REGEX.exec(withoutPrefix)
  if (ptMatch) {
    wholeDigits = ptMatch[1]!.replace(/\./g, '')
    fracDigits = (ptMatch[2] ?? '').padEnd(2, '0')
  } else {
    const dotDecimalMatch = PLAIN_DOT_DECIMAL_REGEX.exec(withoutPrefix)
    if (dotDecimalMatch) {
      wholeDigits = dotDecimalMatch[1]!
      fracDigits = dotDecimalMatch[2]!.padEnd(2, '0')
    } else {
      return {
        ok: false,
        error: 'Formato inválido. Use reais e centavos com vírgula (ex.: 3.500,00).',
      }
    }
  }

  const centsBigInt = BigInt(wholeDigits) * 100n + BigInt(fracDigits)
  if (centsBigInt > BigInt(MAX_SAFE_CENTS)) {
    return { ok: false, error: 'Valor fora da faixa numérica permitida.' }
  }

  return { ok: true, value: parseMoneyCents(Number(centsBigInt)) }
}

export type ParsePositiveWeightResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: string }

/**
 * Converte estimativa/peso positivo (em formato numérico/BRL) para peso inteiro positivo (> 0).
 * Escalar todos os pesos em centavos (x100) preserva razões exatas tanto para pesos simples (1, 2, 3)
 * quanto para estimativas de valor de mercado (ex.: 1.200,50).
 */
export function parsePositiveWeightInput(raw: string): ParsePositiveWeightResult {
  const parsed = parseBrlInputToCents(raw)
  if (!parsed.ok) {
    return { ok: false, error: parsed.error }
  }
  if (parsed.value === null) {
    return { ok: false, error: 'Informe uma estimativa ou peso positivo para esta unidade.' }
  }
  if (parsed.value < 1) {
    return { ok: false, error: 'O peso ou estimativa proporcional deve ser maior que zero.' }
  }
  return { ok: true, value: parsed.value }
}

/**
 * Distribui `totalCents` em centavos inteiros pelo método do maior resto com desempate
 * determinístico pela ordem das unidades (índice crescente).
 * Espelha exatamente `internal.allocate_cost_proportional` no PostgreSQL.
 */
export function allocateCostProportional(
  totalCents: MoneyCents,
  weights: readonly number[],
): MoneyCents[] {
  const normalizedTotal = parseMoneyCents(totalCents)
  if (weights.length < 1) {
    throw new RangeError('Informe ao menos uma unidade para a alocação proporcional.')
  }

  const safeWeights = weights.map((weight, index) => {
    if (!Number.isSafeInteger(weight) || weight < 1) {
      throw new RangeError(
        `O peso proporcional da unidade ${index + 1} deve ser um inteiro positivo (recebido: ${String(weight)}).`,
      )
    }
    return BigInt(weight)
  })

  const totalBig = BigInt(normalizedTotal)
  const weightSum = safeWeights.reduce((acc, current) => acc + current, 0n)

  const bases: bigint[] = []
  const remainders: { readonly index: number; readonly remainder: bigint }[] = []
  let baseSum = 0n

  for (let index = 0; index < safeWeights.length; index += 1) {
    const numerator = totalBig * safeWeights[index]!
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
    throw new Error('Falha interna: a soma da alocação proporcional não fechou o valor contratado.')
  }

  return bases.map((value) => parseMoneyCents(Number(value)))
}

export interface ManualAllocationSummary {
  readonly allocatedSumCents: MoneyCents
  readonly differenceCents: number
  readonly hasMissingItems: boolean
  readonly matchesContracted: boolean
}

export function summarizeManualAllocation(
  contractedAmountCents: MoneyCents,
  itemCosts: readonly (MoneyCents | null)[],
): ManualAllocationSummary {
  let sum = 0n
  let hasMissingItems = false

  for (const cost of itemCosts) {
    if (cost === null) {
      hasMissingItems = true
    } else {
      sum += BigInt(parseMoneyCents(cost))
    }
  }

  if (sum > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('A soma da alocação manual excedeu a faixa inteira segura.')
  }

  const allocatedSumCents = parseMoneyCents(Number(sum))
  const differenceCents = contractedAmountCents - allocatedSumCents

  return {
    allocatedSumCents,
    differenceCents,
    hasMissingItems,
    matchesContracted: !hasMissingItems && differenceCents === 0,
  }
}

export function deriveAcquisitionAllocationStatus(
  acquisition: Pick<AcquisitionRecord, 'contracted_amount_cents' | 'cost_allocated_at'>,
  items: readonly Pick<InventoryItemRecord, 'allocated_cost_cents'>[],
): DerivedAllocationStatus {
  if (acquisition.contracted_amount_cents === null) {
    return 'unknown_cost'
  }
  if (acquisition.cost_allocated_at !== null && acquisition.cost_allocated_at !== undefined) {
    return 'allocated'
  }
  if (items.length > 0 && items.every((item) => item.allocated_cost_cents !== null)) {
    return 'allocated'
  }
  return 'pending'
}

export function canCompleteInitialAllocation(
  acquisition: Pick<AcquisitionRecord, 'status' | 'contracted_amount_cents' | 'cost_allocated_at'>,
  items: readonly Pick<InventoryItemRecord, 'allocated_cost_cents'>[],
): boolean {
  if (acquisition.status === 'cancelled') {
    return false
  }
  if (acquisition.contracted_amount_cents === null) {
    return false
  }
  if (acquisition.cost_allocated_at !== null && acquisition.cost_allocated_at !== undefined) {
    return false
  }
  if (items.length === 0) {
    return false
  }
  return items.every((item) => item.allocated_cost_cents === null)
}

export function generateIdempotencyKey(prefix: string): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'cmd'
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${safePrefix}-${crypto.randomUUID()}`
  }
  const randomPart = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  return `${safePrefix}-${randomPart}`
}

export function getTodayIsoDate(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
