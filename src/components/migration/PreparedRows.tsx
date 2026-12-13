import type { ReactNode } from 'react'
import { DataTable, type DataColumn } from '../ui/DataTable'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type PreparedProvenance,
  type PreparedSalesRow,
  type PreparedStockRow,
} from '../../migration'
import { describeMoney, describeQuantity, shortHash, sourceLabel } from './migrationLabels'
import { IssueList } from './migrationUi'

function original(raw: string | null): string {
  return raw === null || raw.trim() === '' ? 'original: vazio' : `original: “${raw}”`
}

function Value({ value, note }: { readonly value: ReactNode; readonly note?: ReactNode }) {
  return (
    <>
      <span className="block break-words font-semibold tabular-nums text-[var(--hm-text)]">{value}</span>
      {note ? <span className="block break-words text-[11px] font-normal text-[var(--hm-text-muted)]">{note}</span> : null}
    </>
  )
}

function Provenance({ provenance }: { readonly provenance: PreparedProvenance }) {
  return (
    <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
      Fonte: {provenance.fileName} · aba “{provenance.sheetName}” · linha {provenance.rowNumber} · SHA-256{' '}
      <span className="font-mono">{shortHash(provenance.contentSha256)}</span> · mapeamento {provenance.mappingVersion}
    </p>
  )
}

function pendingBadge(pending: boolean, checked: boolean) {
  return (
    <>
      {pending ? (
        <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">Pendente de confirmação</span>
      ) : (
        <span className="hm-badge-gain rounded-full px-2 py-0.5 text-[11px] font-semibold">Pronta</span>
      )}
      {checked ? (
        <span className="hm-badge-action rounded-full px-2 py-0.5 text-[11px] font-semibold">
          {pending ? 'Incluída por você' : 'Incluída'}
        </span>
      ) : null}
    </>
  )
}

interface RecordInfo {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly badges: ReactNode
  readonly pending: boolean
  readonly rowNumber: number
}

function RecordCell({ info, checked, onToggle }: { readonly info: RecordInfo; readonly checked: boolean; readonly onToggle: () => void }) {
  const idBase = `row-${info.id}`
  const hintId = `${idBase}-hint`
  return (
    <div className="flex min-w-0 items-start gap-3 min-[641px]:min-w-[13rem]">
      <input
        id={`${idBase}-check`}
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-describedby={hintId}
        aria-label={`Incluir na revisão: linha ${info.rowNumber} · ${info.title}${info.pending ? ' (pendente)' : ''}`}
        className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
      />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{info.title}</p>
        <p className="text-[11px] text-[var(--hm-text-muted)]">{info.subtitle}</p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {pendingBadge(info.pending, checked)}
          {info.badges}
        </div>
        <p id={hintId} className="sr-only">
          {info.pending
            ? 'Marcar confirma que você revisou as pendências desta linha. Segue só como revisão local.'
            : 'Marcar mantém a linha na revisão local.'}
        </p>
      </div>
    </div>
  )
}

const NUMERIC_BADGE = (
  <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">Nome numérico preservado</span>
)

function issuesCell(row: PreparedSalesRow | PreparedStockRow) {
  return (
    <div className="flex min-w-0 flex-col gap-2 min-[641px]:min-w-[14rem]">
      <IssueList issues={row.issues} label={`Pendências da linha ${row.provenance.rowNumber}`} />
      <Provenance provenance={row.provenance} />
    </div>
  )
}

function salesColumns(isChecked: (id: string) => boolean, toggle: (id: string) => void): readonly DataColumn<PreparedSalesRow>[] {
  return [
    {
      label: 'Registro',
      cell: (row) => (
        <RecordCell
          info={{
            id: row.id,
            title: row.rawProductName ?? 'Produto ausente',
            subtitle: `Linha ${row.provenance.rowNumber} · aba ${row.provenance.sheetName}`,
            badges: row.isNumericProductName ? NUMERIC_BADGE : null,
            pending: row.hasPendingReview,
            rowNumber: row.provenance.rowNumber,
          }}
          checked={isChecked(row.id)}
          onToggle={() => toggle(row.id)}
        />
      ),
    },
    { label: 'Quantidade', cell: (row) => <Value value={describeQuantity(row.quantity)} note={original(row.rawQuantity)} /> },
    {
      label: 'Custo unitário',
      numeric: true,
      cell: (row) => <Value value={describeMoney(row.unitCostCents, row.isExplicitZeroCost)} note={original(row.rawUnitCost)} />,
    },
    {
      label: 'Custo total calculado',
      numeric: true,
      cell: (row) => (
        <Value
          value={row.calculatedTotalCostCents === null ? 'Indisponível' : formatBrlCents(row.calculatedTotalCostCents)}
          note={
            <>
              informado:{' '}
              {row.informedTotalCostCents === null
                ? 'ausente'
                : `${formatBrlCents(row.informedTotalCostCents)} (${sourceLabel(row.informedTotalCostSource)})`}
              {row.totalCostDifferenceCents !== null && row.totalCostDifferenceCents !== 0
                ? ` · diferença ${formatBrlCents(row.totalCostDifferenceCents)}`
                : ''}
            </>
          }
        />
      ),
    },
    {
      label: 'Preço unitário',
      numeric: true,
      cell: (row) => (
        <Value value={describeMoney(row.unitSalePriceCents, row.isExplicitZeroSalePrice)} note={original(row.rawUnitSalePrice)} />
      ),
    },
    {
      label: 'Receita total calculada',
      numeric: true,
      cell: (row) => (
        <Value
          value={row.calculatedTotalRevenueCents === null ? 'Indisponível' : formatBrlCents(row.calculatedTotalRevenueCents)}
          note={
            <>
              informada:{' '}
              {row.informedTotalRevenueCents === null
                ? 'ausente'
                : `${formatBrlCents(row.informedTotalRevenueCents)} (${sourceLabel(row.informedTotalRevenueSource)})`}
              {row.totalRevenueDifferenceCents !== null && row.totalRevenueDifferenceCents !== 0
                ? ` · diferença ${formatBrlCents(row.totalRevenueDifferenceCents)}`
                : ''}
            </>
          }
        />
      ),
    },
    { label: 'Competência', cell: (row) => <Value value={formatCompetencePeriod(row.suggestedCompetence)} /> },
    { label: 'Pendências', cell: issuesCell },
  ]
}

function describeEntryDate(row: PreparedStockRow): string {
  if (row.entryDate.precision === 'unknown') {
    return 'Sem dado'
  }
  return formatCompetencePeriod(row.entryDate)
}

function stockColumns(isChecked: (id: string) => boolean, toggle: (id: string) => void): readonly DataColumn<PreparedStockRow>[] {
  return [
    {
      label: 'Registro',
      cell: (row) => (
        <RecordCell
          info={{
            id: row.id,
            title: row.rawProductName ?? 'Produto ausente',
            subtitle: `Linha ${row.provenance.rowNumber} · aba ${row.provenance.sheetName}${row.category ? ` · ${row.category}` : ''}`,
            badges: row.isNumericProductName ? NUMERIC_BADGE : null,
            pending: row.hasPendingReview,
            rowNumber: row.provenance.rowNumber,
          }}
          checked={isChecked(row.id)}
          onToggle={() => toggle(row.id)}
        />
      ),
    },
    { label: 'Quantidade', cell: (row) => <Value value={describeQuantity(row.quantity)} note={original(row.rawQuantity)} /> },
    {
      label: 'Custo unitário',
      numeric: true,
      cell: (row) => <Value value={describeMoney(row.unitCostCents, row.isExplicitZeroCost)} note={original(row.rawUnitCost)} />,
    },
    {
      label: 'Preço anunciado',
      numeric: true,
      cell: (row) => (
        <Value value={describeMoney(row.listedPriceCents, row.isExplicitZeroListedPrice)} note={original(row.rawListedPrice)} />
      ),
    },
    { label: 'Data de entrada', cell: (row) => <Value value={describeEntryDate(row)} note={original(row.rawEntryDate)} /> },
    {
      label: 'Condição · situação',
      cell: (row) => <Value value={[row.condition, row.operationalStatus].filter(Boolean).join(' · ') || 'Não informadas'} />,
    },
    { label: 'Observações', cell: (row) => <Value value={row.notes ?? 'Sem observações'} /> },
    { label: 'Pendências', cell: issuesCell },
  ]
}

export function PreparedRowsTable({ isStock, rows, selectedIds, onToggle }: {
  readonly isStock: boolean
  readonly rows: readonly (PreparedSalesRow | PreparedStockRow)[]
  readonly selectedIds: ReadonlySet<string>
  readonly onToggle: (id: string) => void
}) {
  const isChecked = (id: string) => selectedIds.has(id)
  return isStock ? (
    <DataTable label="Linhas da prévia" columns={stockColumns(isChecked, onToggle)}
      rows={rows as readonly PreparedStockRow[]} rowKey={(row) => row.id} />
  ) : (
    <DataTable label="Linhas da prévia" columns={salesColumns(isChecked, onToggle)}
      rows={rows as readonly PreparedSalesRow[]} rowKey={(row) => row.id} />
  )
}
