/**
 * Contratos puros de precisão monetária, granularidade temporal legada,
 * proveniência e entidades fundacionais do banco (FND-03 / EST-01).
 *
 * Mantém fora de escopo fórmulas financeiras ainda em aberto (D-05, D-07, D-14, D-22).
 */

export type CurrencyCode = 'BRL'

export type MoneyCents = number & { readonly __brand: 'MoneyCents' }

/**
 * Total monetário agregado em centavos exatos com precisão arbitrária (`bigint`),
 * suportando somas que excedam `Number.MAX_SAFE_INTEGER` (9.007.199.254.740.991).
 */
export type AggregateMoneyCents = bigint

export type RecordSource = 'app' | 'migration' | 'system'

export type ActorSource = 'user' | 'system' | 'migration'

export type AcquisitionType = 'pc' | 'kit' | 'lot' | 'single_item'

export type AcquisitionStatus = 'draft' | 'open' | 'closed' | 'cancelled'

export type CostAllocationMethod = 'manual' | 'proportional'

export type ItemCondition =
  | 'new_sealed'
  | 'new_open_box'
  | 'like_new'
  | 'used'
  | 'defective'
  | 'unknown'

export type ItemOperationalStatus =
  | 'pending_inspection'
  | 'available'
  | 'reserved'
  | 'in_maintenance'
  | 'in_testing'
  | 'sold'
  | 'returned_for_inspection'
  | 'traded'
  | 'discarded'
  | 'own_use'

export type InventoryItemEventType =
  | 'acquired'
  | 'inspected'
  | 'status_changed'
  | 'maintenance_started'
  | 'maintenance_completed'
  | 'reserved'
  | 'reservation_cancelled'
  | 'sold'
  | 'traded_out'
  | 'traded_in'
  | 'returned'
  | 'discarded'
  | 'adjustment_note'
  | 'opening_recorded'

export type LegacyDatePrecision = 'exact_date' | 'month_only' | 'unknown'

export type LegacyBusinessDate =
  | {
      readonly precision: 'exact_date'
      readonly businessDate: string
      readonly competenceYear: number
      readonly competenceMonth: number
    }
  | {
      readonly precision: 'month_only'
      readonly businessDate: null
      readonly competenceYear: number
      readonly competenceMonth: number
    }
  | {
      readonly precision: 'unknown'
      readonly businessDate: null
      readonly competenceYear: null
      readonly competenceMonth: null
    }

export interface LegacyRowProvenance {
  readonly fileName: string
  readonly contentSha256: string
  readonly sheetName: string
  readonly rowNumber: number
  readonly mappingVersion: string
  readonly importedByUserId: string | null
  readonly importedAt: string
}

export interface AcquisitionRecord {
  readonly supplier_id?: string | null
  readonly supplier_name?: string | null
  readonly provenance_note?: string | null
  readonly id: string
  readonly company_id: string
  readonly acquisition_type: AcquisitionType
  readonly title: string
  readonly status: AcquisitionStatus
  readonly competence_date: string
  readonly currency_code: CurrencyCode
  readonly contracted_amount_cents: MoneyCents | null
  readonly direct_freight_cents?: MoneyCents | null
  readonly freight_mode?: 'not_declared' | 'additional' | 'included'
  readonly cost_allocation_method?: CostAllocationMethod | null
  readonly cost_allocated_at?: string | null
  readonly notes: string | null
  readonly source_system: RecordSource
  readonly recorded_by_source: ActorSource
  readonly created_by: string | null
  readonly recorded_at: string
  readonly updated_at: string
}

export interface InventoryItemRecord {
  readonly id: string
  readonly company_id: string
  readonly origin_acquisition_id: string | null
  readonly origin_exchange_id?: string | null
  readonly chain_depth?: number
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly brand: string | null
  readonly model: string | null
  readonly serial_number: string | null
  readonly condition: ItemCondition
  readonly operational_status: ItemOperationalStatus
  readonly entry_date: string | null
  readonly currency_code: CurrencyCode
  readonly allocated_cost_cents: MoneyCents | null
  readonly listed_price_cents: MoneyCents | null
  readonly notes: string | null
  readonly recorded_by_source: ActorSource
  readonly created_by: string | null
  readonly recorded_at: string
  readonly updated_at: string
  readonly version: number
}

export interface InventoryItemEventRecord {
  readonly id: string
  readonly company_id: string
  readonly item_id: string
  readonly acquisition_id: string | null
  readonly event_type: InventoryItemEventType
  readonly previous_status: ItemOperationalStatus | null
  readonly new_status: ItemOperationalStatus | null
  readonly business_date: string
  readonly recorded_at: string
  readonly actor_user_id: string | null
  readonly actor_source: ActorSource
  readonly command_execution_id: string | null
  readonly summary: string
  readonly details: Record<string, unknown>
}

export interface IdempotentCommandResult<TPayload = Record<string, unknown>> {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: TPayload
}

const EXACT_INTEGER_REGEX = /^-?\d+$/
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/

export interface ParseMoneyCentsOptions {
  readonly allowNegative?: boolean
}

/**
 * Converte a fronteira serializada (number inteiro ou string decimal inteira vinda de bigint)
 * em MoneyCents exato. Rejeita ponto flutuante fracionário, NaN, overflow e strings vazias.
 */
export function parseMoneyCents(
  raw: number | string,
  options: ParseMoneyCentsOptions = {},
): MoneyCents {
  const allowNegative = options.allowNegative ?? false
  let parsed: number

  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      throw new RangeError(
        `Valor monetário em centavos deve ser inteiro seguro (recebido: ${String(raw)}).`,
      )
    }
    parsed = Object.is(raw, -0) ? 0 : raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!EXACT_INTEGER_REGEX.test(trimmed)) {
      throw new RangeError(
        `Valor monetário serializado deve conter apenas dígitos inteiros exatos (recebido: "${raw}").`,
      )
    }
    const asBigInt = BigInt(trimmed)
    if (
      asBigInt > BigInt(Number.MAX_SAFE_INTEGER) ||
      asBigInt < BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      throw new RangeError(`Valor monetário excede o intervalo inteiro seguro: ${trimmed}.`)
    }
    parsed = Number(asBigInt)
    if (Object.is(parsed, -0)) {
      parsed = 0
    }
  } else {
    throw new TypeError('Valor monetário em centavos deve ser número inteiro ou string inteira.')
  }

  if (!allowNegative && parsed < 0) {
    throw new RangeError(`Valor monetário não pode ser negativo neste campo (recebido: ${parsed}).`)
  }

  return parsed as MoneyCents
}

/**
 * Preserva explicitamente a diferença entre ausente/desconhecido (null) e zero declarado (0).
 */
export function parseOptionalMoneyCents(
  raw: number | string | null | undefined,
  options: ParseMoneyCentsOptions = {},
): MoneyCents | null {
  if (raw === null || raw === undefined) {
    return null
  }
  return parseMoneyCents(raw, options)
}

/**
 * Converte totais agregados serializados pelo banco (string decimal inteira exata,
 * bigint ou inteiro seguro) em `AggregateMoneyCents` (`bigint`) sem limite de
 * `Number.MAX_SAFE_INTEGER` e sem perda de precisão por ponto flutuante.
 */
export function parseAggregateMoneyCents(
  raw: bigint | number | string,
  options: ParseMoneyCentsOptions = {},
): AggregateMoneyCents {
  const allowNegative = options.allowNegative ?? false
  let parsed: bigint

  if (typeof raw === 'bigint') {
    parsed = raw
  } else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      throw new RangeError(
        `Total monetário agregado numérico deve ser inteiro seguro (recebido: ${String(raw)}).`,
      )
    }
    parsed = BigInt(Object.is(raw, -0) ? 0 : raw)
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!EXACT_INTEGER_REGEX.test(trimmed)) {
      throw new RangeError(
        `Total monetário agregado serializado deve conter apenas dígitos inteiros exatos (recebido: "${raw}").`,
      )
    }
    parsed = BigInt(trimmed)
  } else {
    throw new TypeError(
      'Total monetário agregado em centavos deve ser bigint, número inteiro seguro ou string inteira.',
    )
  }

  if (!allowNegative && parsed < 0n) {
    throw new RangeError(
      `Total monetário agregado não pode ser negativo neste campo (recebido: ${parsed.toString()}).`,
    )
  }

  return parsed
}

function isValidIsoCalendarDate(value: string): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_REGEX.exec(value)
  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null
  }

  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }

  return { year, month, day }
}

export interface LegacyBusinessDateInput {
  readonly precision: LegacyDatePrecision
  readonly businessDate?: string | null
  readonly competenceYear?: number | null
  readonly competenceMonth?: number | null
}

/**
 * Valida os três estados mutuamente exclusivos de data no contrato do histórico legado:
 * - exact_date: exige data ISO real e competência coerente.
 * - month_only: exige ano/mês válidos e PROÍBE preencher dia fictício em businessDate.
 * - unknown: exige ausência de data e de competência.
 */
export function parseLegacyBusinessDate(input: LegacyBusinessDateInput): LegacyBusinessDate {
  if (input.precision === 'unknown') {
    if (
      input.businessDate !== undefined &&
      input.businessDate !== null
    ) {
      throw new RangeError('Estado temporal "unknown" não pode informar businessDate.')
    }
    if (
      (input.competenceYear !== undefined && input.competenceYear !== null) ||
      (input.competenceMonth !== undefined && input.competenceMonth !== null)
    ) {
      throw new RangeError('Estado temporal "unknown" não pode informar ano ou mês de competência.')
    }
    return {
      precision: 'unknown',
      businessDate: null,
      competenceYear: null,
      competenceMonth: null,
    }
  }

  if (input.precision === 'month_only') {
    if (input.businessDate !== undefined && input.businessDate !== null) {
      throw new RangeError(
        'Estado temporal "month_only" não pode preencher dia fictício em businessDate.',
      )
    }
    const year = input.competenceYear
    const month = input.competenceMonth
    if (
      typeof year !== 'number' ||
      !Number.isInteger(year) ||
      year < 1970 ||
      year > 2100 ||
      typeof month !== 'number' ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      throw new RangeError(
        'Estado temporal "month_only" exige competenceYear (1970-2100) e competenceMonth (1-12).',
      )
    }

    return {
      precision: 'month_only',
      businessDate: null,
      competenceYear: year,
      competenceMonth: month,
    }
  }

  // exact_date
  if (typeof input.businessDate !== 'string') {
    throw new RangeError('Estado temporal "exact_date" exige businessDate no formato YYYY-MM-DD.')
  }
  const calendar = isValidIsoCalendarDate(input.businessDate)
  if (!calendar) {
    throw new RangeError(`Data de negócio inválida para "exact_date": "${input.businessDate}".`)
  }

  if (
    input.competenceYear !== undefined &&
    input.competenceYear !== null &&
    input.competenceYear !== calendar.year
  ) {
    throw new RangeError(
      `competenceYear (${input.competenceYear}) diverge do ano de businessDate (${calendar.year}).`,
    )
  }

  if (
    input.competenceMonth !== undefined &&
    input.competenceMonth !== null &&
    input.competenceMonth !== calendar.month
  ) {
    throw new RangeError(
      `competenceMonth (${input.competenceMonth}) diverge do mês de businessDate (${calendar.month}).`,
    )
  }

  return {
    precision: 'exact_date',
    businessDate: input.businessDate,
    competenceYear: calendar.year,
    competenceMonth: calendar.month,
  }
}

export function validateLegacyRowProvenance(provenance: LegacyRowProvenance): LegacyRowProvenance {
  if (provenance.fileName.trim().length === 0) {
    throw new RangeError('Proveniência legada exige fileName não vazio.')
  }
  if (!SHA256_HEX_REGEX.test(provenance.contentSha256)) {
    throw new RangeError('Proveniência legada exige contentSha256 hexadecimal de 64 caracteres.')
  }
  if (provenance.sheetName.trim().length === 0) {
    throw new RangeError('Proveniência legada exige sheetName não vazio.')
  }
  if (!Number.isInteger(provenance.rowNumber) || provenance.rowNumber < 1) {
    throw new RangeError('Proveniência legada exige rowNumber inteiro positivo (>= 1).')
  }
  if (provenance.mappingVersion.trim().length === 0) {
    throw new RangeError('Proveniência legada exige mappingVersion não vazio.')
  }
  if (Number.isNaN(Date.parse(provenance.importedAt))) {
    throw new RangeError('Proveniência legada exige importedAt em timestamp ISO válido.')
  }
  return provenance
}
