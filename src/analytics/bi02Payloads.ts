import {
  parseMoneyCents,
  type ItemCondition,
  type LegacyDatePrecision,
  type MoneyCents,
} from '../domain/contracts'
import type {
  Bi02CohortAptState,
  Bi02CohortEvent,
  Bi02CohortEvidence,
  Bi02EntryBasis,
  Bi02LegacyDataset,
  Bi02NonSaleMovementFact,
  Bi02NonSaleMovementKind,
  Bi02OperationalDataset,
  Bi02OperationalSaleFact,
  Bi02TaxonomyFacts,
  Bi02UnresolvedCohortCycle,
} from './bi02Types'
import {
  normalizeLegacySaleRow,
  normalizeOperationalAdjustment,
  normalizeOperationalSaleUnit,
  type RawLegacySaleRow,
  type RawOperationalAdjustmentRow,
  type RawOperationalSaleUnitRow,
} from './supabaseAnalyticsService'
import type { Bi02CoverageEvidence } from './bi02Types'

/**
 * Normalização das páginas de fatos da BI-02 (`query_bi02_fact_page`) para os fatos tipados do
 * domínio. Nada aqui calcula dinheiro, ranking ou cobertura: só converte, valida o vínculo com a
 * empresa consultada e preserva o que o servidor não pôde provar como lacuna explícita.
 */

export interface RawBi02SaleFactRow extends RawOperationalSaleUnitRow {
  readonly item_brand: string | null
  readonly item_model: string | null
  readonly entry_date: string | null
  readonly entry_basis: Bi02EntryBasis
  readonly cash_received_cents: string | number | null
}

export interface RawBi02MovementRow {
  readonly event_id: string
  readonly kind: Bi02NonSaleMovementKind
  readonly item_id: string
  readonly item_cycle_number: number | string
  readonly date: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly brand: string | null
  readonly model: string | null
  readonly condition: ItemCondition
}

export interface RawBi02CohortRow {
  readonly kind: 'apt_at_start' | 'became_apt' | 'unresolved'
  readonly item_id: string
  readonly item_cycle_number: number | string
  readonly event_id: string | null
  readonly date: string | null
  readonly state_at_event: string | null
  readonly note: string | null
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly brand: string | null
  readonly model: string | null
  readonly condition: ItemCondition
}

export interface RawBi02CohortEvidence {
  readonly earliest_event_date?: string | null
  readonly opening_recorded_in_window?: boolean
}

export interface RawBi02Page<Row> {
  readonly company_id: string
  readonly section: string
  readonly business_date: string
  readonly timezone: string
  readonly limit: number | string
  readonly row_count: number | string
  readonly has_more: boolean
  readonly next_after: string | null
  readonly evidence?: RawBi02CohortEvidence
  readonly rows: readonly Row[]
}

function taxonomy(row: {
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly brand: string | null
  readonly model: string | null
  readonly condition: ItemCondition
}): Bi02TaxonomyFacts {
  return {
    category: row.category,
    brand: row.brand,
    model: row.model,
    condition: row.condition,
    // Capacidade, VRAM e revisão não existem como campos estruturados no cadastro: ficam ausentes,
    // nunca inferidas do texto. A descrição original segue preservada.
    capacity: null,
    vram: null,
    revision: null,
    originalTitle: row.title,
    // Não há tabela de alias oficial: o modelo agrupa pela descrição original exata.
    alias: null,
    originalFields: { sku: row.sku, brand: row.brand, model: row.model },
  }
}

export function normalizeBi02SaleFact(
  companyId: string,
  row: RawBi02SaleFactRow,
): Bi02OperationalSaleFact {
  const unit = normalizeOperationalSaleUnit(row)
  const entryDate = row.entry_date
  return {
    companyId,
    unit,
    taxonomy: taxonomy({
      sku: row.sku,
      title: row.title,
      category: row.category,
      brand: row.item_brand,
      model: row.item_model,
      condition: row.condition,
    }),
    entry: {
      date: entryDate,
      precision: (entryDate === null ? 'unknown' : 'exact_date') satisfies LegacyDatePrecision,
      basis: entryDate === null ? 'unknown' : row.entry_basis,
    },
    cashReceivedCents:
      row.cash_received_cents === null || row.cash_received_cents === undefined
        ? null
        : (parseMoneyCents(row.cash_received_cents, { allowNegative: true }) as MoneyCents),
  }
}

export function normalizeBi02Movement(
  companyId: string,
  row: RawBi02MovementRow,
): Bi02NonSaleMovementFact {
  return {
    companyId,
    eventId: row.event_id,
    kind: row.kind,
    itemId: row.item_id,
    itemCycleNumber: Number(row.item_cycle_number),
    date: row.date,
    taxonomy: taxonomy(row),
  }
}

/** Deriva a evidência de coorte sem imputar o estado inicial nem emprestar cobertura de fechamento. */
export function buildBi02CohortEvidence(params: {
  readonly companyId: string
  readonly startDate: string
  readonly rows: readonly RawBi02CohortRow[]
  readonly evidence: RawBi02CohortEvidence | undefined
  readonly truncated: boolean
}): Bi02CohortEvidence {
  const { companyId, rows } = params
  const events: Bi02CohortEvent[] = []
  const unresolvedCycles: Bi02UnresolvedCohortCycle[] = []
  for (const row of rows) {
    if (row.kind === 'unresolved') {
      unresolvedCycles.push({
        companyId,
        itemId: row.item_id,
        itemCycleNumber: Number(row.item_cycle_number),
        taxonomy: taxonomy(row),
        note: row.note ?? 'unresolved',
      })
      continue
    }
    if (
      row.event_id === null ||
      row.date === null ||
      (row.state_at_event !== 'available' && row.state_at_event !== 'reserved')
    ) {
      // Linha de coorte sem evento ou estado apto comprovado: não vira apta, vira lacuna.
      unresolvedCycles.push({
        companyId,
        itemId: row.item_id,
        itemCycleNumber: Number(row.item_cycle_number),
        taxonomy: taxonomy(row),
        note: 'cohort_row_without_event_evidence',
      })
      continue
    }
    events.push({
      companyId,
      eventId: row.event_id,
      kind: row.kind,
      itemId: row.item_id,
      itemCycleNumber: Number(row.item_cycle_number),
      date: row.date,
      stateAtEvent: row.state_at_event as Bi02CohortAptState,
      taxonomy: taxonomy(row),
    })
  }

  const earliest = params.evidence?.earliest_event_date ?? null
  const openingInWindow = params.evidence?.opening_recorded_in_window === true
  // Estoque apto no início só se prova com histórico anterior ao recorte. Sem eventos antes do início
  // (ou com abertura registrada dentro do recorte) o estado inicial não é imputado.
  const startProven =
    !params.truncated && earliest !== null && earliest < params.startDate && !openingInWindow
  const entriesProven = !params.truncated && earliest !== null && !openingInWindow
  const statesProven = !params.truncated
  return {
    start: startProven ? 'proven' : 'missing',
    entries: entriesProven ? 'proven' : 'missing',
    states: statesProven ? 'proven' : 'missing',
    events,
    unresolvedCycles,
  }
}

export interface BuildBi02OperationalDatasetParams {
  readonly companyId: string
  readonly timezone: string
  readonly startDate: string
  readonly saleRows: readonly RawBi02SaleFactRow[]
  readonly adjustmentRows: readonly RawOperationalAdjustmentRow[]
  readonly movementRows: readonly RawBi02MovementRow[]
  readonly cohortRows: readonly RawBi02CohortRow[]
  readonly cohortEvidence: RawBi02CohortEvidence | undefined
  readonly cohortTruncated: boolean
  readonly coverage: Bi02CoverageEvidence
}

export function buildBi02OperationalDataset(
  params: BuildBi02OperationalDatasetParams,
): Bi02OperationalDataset {
  return {
    companyId: params.companyId,
    timezone: params.timezone,
    saleFacts: params.saleRows.map((row) => normalizeBi02SaleFact(params.companyId, row)),
    adjustments: params.adjustmentRows.map(normalizeOperationalAdjustment),
    movements: params.movementRows.map((row) => normalizeBi02Movement(params.companyId, row)),
    cohort: buildBi02CohortEvidence({
      companyId: params.companyId,
      startDate: params.startDate,
      rows: params.cohortRows,
      evidence: params.cohortEvidence,
      truncated: params.cohortTruncated,
    }),
    coverage: params.coverage,
  }
}

export function buildBi02LegacyDataset(params: {
  readonly companyId: string
  readonly timezone: string
  readonly saleRows: readonly RawLegacySaleRow[]
  readonly coverage: Bi02CoverageEvidence
}): Bi02LegacyDataset {
  return {
    companyId: params.companyId,
    timezone: params.timezone,
    // Sem tabela de alias oficial confirmado: o legado permanece no grupo de classificação pendente.
    sales: params.saleRows.map((row) => ({ record: normalizeLegacySaleRow(row), alias: null })),
    coverage: params.coverage,
  }
}
