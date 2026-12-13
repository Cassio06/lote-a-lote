import type { ReactNode } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type PreparedProvenance,
  type PreparedSalesRow,
  type PreparedStockRow,
} from '../../migration'
import { describeMoney, describeQuantity, shortHash, sourceLabel } from './migrationLabels'
import { RECORD_CELL, RECORD_ROW, IssueList } from './migrationUi'

function original(raw: string | null): string {
  return raw === null || raw.trim() === '' ? 'original: vazio' : `original: “${raw}”`
}

function Field({
  label,
  monetary = false,
  value,
  note,
  wide = false,
}: {
  readonly label: string
  readonly monetary?: boolean
  readonly value: ReactNode
  readonly note?: ReactNode
  readonly wide?: boolean
}) {
  return (
    <div className={`min-w-0 ${wide ? 'col-span-2 lg:col-span-1' : ''} ${monetary ? 'sm:text-right' : ''}`}>
      <dt className="text-[11px] text-[var(--hm-text-muted)]">{label}</dt>
      <dd className="break-words text-sm font-semibold tabular-nums text-[var(--hm-text)]">{value}</dd>
      {note ? <dd className="break-words text-[11px] font-normal text-[var(--hm-text-muted)]">{note}</dd> : null}
    </div>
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

function RowShell({
  idBase,
  title,
  subtitle,
  badges,
  checked,
  pending,
  rowNumber,
  provenance,
  issues,
  onToggle,
  children,
}: {
  readonly idBase: string
  readonly title: string
  readonly subtitle: string
  readonly badges: ReactNode
  readonly checked: boolean
  readonly pending: boolean
  readonly rowNumber: number
  readonly provenance: PreparedProvenance
  readonly issues: PreparedSalesRow['issues']
  readonly onToggle: () => void
  readonly children: ReactNode
}) {
  const hintId = `${idBase}-hint`
  return (
    <tr role="row" className={RECORD_ROW}>
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 items-start gap-3">
          <input
            id={`${idBase}-check`}
            type="checkbox"
            checked={checked}
            onChange={onToggle}
            aria-describedby={hintId}
            aria-label={`Incluir na revisão: linha ${rowNumber} · ${title}${pending ? ' (pendente)' : ''}`}
            className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
          />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{title}</p>
            <p className="text-[11px] text-[var(--hm-text-muted)]">{subtitle}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {pending ? (
                <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">
                  Pendente de confirmação
                </span>
              ) : (
                <span className="hm-badge-gain rounded-full px-2 py-0.5 text-[11px] font-semibold">Pronta</span>
              )}
              {checked ? (
                <span className="hm-badge-action rounded-full px-2 py-0.5 text-[11px] font-semibold">
                  {pending ? 'Incluída por você' : 'Incluída'}
                </span>
              ) : null}
              {badges}
            </div>
            <p id={hintId} className="mt-1 text-[11px] text-[var(--hm-text-muted)]">
              {pending
                ? 'Marcar confirma que você revisou as pendências desta linha. Segue só como revisão local.'
                : 'Marcar mantém a linha na revisão local.'}
            </p>
          </div>
        </div>
      </td>
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 flex-col gap-3">
          <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 lg:grid-cols-3">{children}</dl>
          <Provenance provenance={provenance} />
          <IssueList issues={issues} label={`Pendências da linha ${rowNumber}`} />
        </div>
      </td>
    </tr>
  )
}

export function SalesRowItem({
  row,
  checked,
  onToggle,
}: {
  readonly row: PreparedSalesRow
  readonly checked: boolean
  readonly onToggle: () => void
}) {
  const costDiff = row.totalCostDifferenceCents
  const revenueDiff = row.totalRevenueDifferenceCents
  return (
    <RowShell
      idBase={`row-${row.id}`}
      title={row.rawProductName ?? 'Produto ausente'}
      subtitle={`Linha ${row.provenance.rowNumber} · aba ${row.provenance.sheetName}`}
      badges={
        <>
          {row.isNumericProductName ? (
            <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">
              Nome numérico preservado
            </span>
          ) : null}
        </>
      }
      checked={checked}
      pending={row.hasPendingReview}
      rowNumber={row.provenance.rowNumber}
      provenance={row.provenance}
      issues={row.issues}
      onToggle={onToggle}
    >
      <Field label="Quantidade" value={describeQuantity(row.quantity)} note={original(row.rawQuantity)} />
      <Field monetary
        label="Custo unitário"
        value={describeMoney(row.unitCostCents, row.isExplicitZeroCost)}
        note={original(row.rawUnitCost)}
      />
      <Field monetary
        label="Custo total calculado"
        value={row.calculatedTotalCostCents === null ? 'Indisponível' : formatBrlCents(row.calculatedTotalCostCents)}
        note={
          <>
            informado:{' '}
            {row.informedTotalCostCents === null
              ? 'ausente'
              : `${formatBrlCents(row.informedTotalCostCents)} (${sourceLabel(row.informedTotalCostSource)})`}
            {costDiff !== null && costDiff !== 0 ? ` · diferença ${formatBrlCents(costDiff)}` : ''}
          </>
        }
        wide
      />
      <Field monetary
        label="Preço unitário"
        value={describeMoney(row.unitSalePriceCents, row.isExplicitZeroSalePrice)}
        note={original(row.rawUnitSalePrice)}
      />
      <Field monetary
        label="Receita total calculada"
        value={
          row.calculatedTotalRevenueCents === null ? 'Indisponível' : formatBrlCents(row.calculatedTotalRevenueCents)
        }
        note={
          <>
            informada:{' '}
            {row.informedTotalRevenueCents === null
              ? 'ausente'
              : `${formatBrlCents(row.informedTotalRevenueCents)} (${sourceLabel(row.informedTotalRevenueSource)})`}
            {revenueDiff !== null && revenueDiff !== 0 ? ` · diferença ${formatBrlCents(revenueDiff)}` : ''}
          </>
        }
        wide
      />
      <Field label="Competência" value={formatCompetencePeriod(row.suggestedCompetence)} />
    </RowShell>
  )
}

function describeEntryDate(row: PreparedStockRow): string {
  if (row.entryDate.precision === 'unknown') {
    return 'Sem dado'
  }
  return formatCompetencePeriod(row.entryDate)
}

export function StockRowItem({
  row,
  checked,
  onToggle,
}: {
  readonly row: PreparedStockRow
  readonly checked: boolean
  readonly onToggle: () => void
}) {
  return (
    <RowShell
      idBase={`row-${row.id}`}
      title={row.rawProductName ?? 'Produto ausente'}
      subtitle={`Linha ${row.provenance.rowNumber} · aba ${row.provenance.sheetName}${row.category ? ` · ${row.category}` : ''}`}
      badges={
        row.isNumericProductName ? (
          <span className="hm-badge-attention rounded-full px-2 py-0.5 text-[11px] font-semibold">
            Nome numérico preservado
          </span>
        ) : null
      }
      checked={checked}
      pending={row.hasPendingReview}
      rowNumber={row.provenance.rowNumber}
      provenance={row.provenance}
      issues={row.issues}
      onToggle={onToggle}
    >
      <Field label="Quantidade" value={describeQuantity(row.quantity)} note={original(row.rawQuantity)} />
      <Field monetary
        label="Custo unitário"
        value={describeMoney(row.unitCostCents, row.isExplicitZeroCost)}
        note={original(row.rawUnitCost)}
      />
      <Field monetary
        label="Preço anunciado"
        value={describeMoney(row.listedPriceCents, row.isExplicitZeroListedPrice)}
        note={original(row.rawListedPrice)}
      />
      <Field label="Data de entrada" value={describeEntryDate(row)} note={original(row.rawEntryDate)} />
      <Field
        label="Condição · situação"
        value={[row.condition, row.operationalStatus].filter(Boolean).join(' · ') || 'Não informadas'}
        wide
      />
      <Field label="Observações" value={row.notes ?? 'Sem observações'} wide />
    </RowShell>
  )
}
