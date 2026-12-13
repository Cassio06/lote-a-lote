import { useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatPtBrPercent,
  type ExpenseConferenceRow,
  type PreparedSheetPreview,
  type RowClassificationKind,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { ROW_KIND_LABELS, sourceLabel } from './migrationLabels'
import { IssueList, Notice } from './migrationUi'

const EXCLUDED_PAGE = 40

function ReconciliationLine({
  label,
  calculated,
  informed,
  source,
  difference,
}: {
  readonly label: string
  readonly calculated: Parameters<typeof formatBrlCents>[0]
  readonly informed: Parameters<typeof formatBrlCents>[0]
  readonly source: Parameters<typeof sourceLabel>[0]
  readonly difference: Parameters<typeof formatBrlCents>[0]
}) {
  return (
    <div className="hm-surface rounded-lg p-3">
      <dt className="text-[11px] font-semibold text-[var(--hm-text-muted)]">{label}</dt>
      <dd className="mt-1 grid grid-cols-1 gap-1 text-xs tabular-nums text-[var(--hm-text)] sm:grid-cols-3">
        <span>Recalculado das linhas: {formatBrlCents(calculated, 'Indisponível')}</span>
        <span>
          TOTAL da planilha: {formatBrlCents(informed, 'Sem dado')} ({sourceLabel(source)})
        </span>
        <span>
          Diferença:{' '}
          {difference === null ? 'não calculável' : difference === 0 ? 'sem diferença' : formatBrlCents(difference)}
        </span>
      </dd>
    </div>
  )
}

function ExpenseItem({ expense }: { readonly expense: ExpenseConferenceRow }) {
  return (
    <li className="hm-surface flex min-w-0 flex-col gap-2 rounded-xl p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{expense.label}</p>
          <p className="text-[11px] text-[var(--hm-text-muted)]">
            Fonte: {expense.provenance.fileName} · aba “{expense.provenance.sheetName}” · linha{' '}
            {expense.provenance.rowNumber}
          </p>
        </div>
        {expense.divergenceCents !== null && expense.divergenceCents !== 0 ? (
          <span className="hm-badge-attention rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums">
            Divergência: {formatBrlCents(expense.divergenceCents)}
          </span>
        ) : (
          <span className="hm-badge-gain rounded-full px-2.5 py-0.5 text-[11px] font-semibold">Sem divergência</span>
        )}
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Percentual informado</dt>
          <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
            {expense.percentBasisPoints === null ? 'Não informado' : formatPtBrPercent(expense.percentBasisPoints)}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Base de cálculo</dt>
          <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
            {expense.baseCents === null
              ? 'Indisponível'
              : `${formatBrlCents(expense.baseCents)} (${expense.baseKind === 'calculated_revenue' ? 'receita recalculada' : 'TOTAL da planilha'})`}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Calculado pela base</dt>
          <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
            {expense.calculatedAmountCents === null ? 'Não aplicável' : formatBrlCents(expense.calculatedAmountCents)}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Valor informado</dt>
          <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
            {expense.informedAmountCents === null
              ? 'Sem dado'
              : `${formatBrlCents(expense.informedAmountCents)} (${sourceLabel(expense.informedAmountSource)})`}
          </dd>
        </div>
      </dl>
      <p className="break-words text-[11px] text-[var(--hm-text-secondary)]">{expense.note}</p>
      {expense.issues.length > 0 ? (
        <IssueList issues={expense.issues} label={`Avisos da despesa ${expense.label}`} />
      ) : null}
    </li>
  )
}

/**
 * Cobertura da leitura: o que virou registro, o que ficou de fora e por quê, totais de controle
 * da planilha comparados ao recálculo, e despesas em linha única de conferência (CA-24, CA-30).
 */
export function SheetCoverage({ preview }: { readonly preview: PreparedSheetPreview }) {
  const [visibleExcluded, setVisibleExcluded] = useState(EXCLUDED_PAGE)
  const { ledger, totals } = preview
  const counts = (Object.entries(ledger.countsByKind) as [RowClassificationKind, number][]).filter(
    ([, count]) => count > 0,
  )
  const excluded = ledger.excludedRows

  return (
    <section aria-label="Cobertura da leitura da aba" className="flex min-w-0 flex-col gap-3">
      <h4 className="text-sm font-bold text-[var(--hm-text)]">Cobertura da leitura</h4>

      <p className="text-xs text-[var(--hm-text-secondary)]">
        {ledger.totalRowsRead} linha(s) lida(s) na aba. Cada uma está em exatamente uma categoria abaixo.
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {counts.map(([kind, count]) => (
          <div key={kind} className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
            <dt className="text-[11px] text-[var(--hm-text-muted)]">{ROW_KIND_LABELS[kind]}</dt>
            <dd className="text-base font-bold tabular-nums text-[var(--hm-text)]">{count}</dd>
          </div>
        ))}
      </dl>

      {ledger.substantiveIgnoredAfterTotalCount > 0 ? (
        <Notice severity="warning">
          {ledger.substantiveIgnoredAfterTotalCount} linha(s) com conteúdo relevante aparecem depois do TOTAL e não
          entraram como registro. Confira na lista de linhas excluídas.
        </Notice>
      ) : null}

      {excluded.length > 0 ? (
        <details className="hm-surface-subtle rounded-xl p-3 text-xs">
          <summary className="cursor-pointer font-semibold text-[var(--hm-text)]">
            Linhas excluídas da lista de registros ({excluded.length})
          </summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            {excluded.slice(0, visibleExcluded).map((row) => (
              <li key={row.rowNumber} className="hm-surface min-w-0 rounded-lg px-3 py-2">
                <p className="break-words font-semibold text-[var(--hm-text)]">
                  Linha {row.rowNumber} · {ROW_KIND_LABELS[row.kind]}
                  {row.hasSubstantiveData ? ' · tem conteúdo relevante' : ''}
                </p>
                <p className="break-words text-[var(--hm-text-secondary)]">Motivo: {row.reason}</p>
                {row.previewText ? (
                  <p className="break-words text-[11px] text-[var(--hm-text-muted)]">Conteúdo: {row.previewText}</p>
                ) : null}
              </li>
            ))}
          </ul>
          {excluded.length > visibleExcluded ? (
            <button
              type="button"
              onClick={() => setVisibleExcluded((value) => value + EXCLUDED_PAGE)}
              className={`${SECONDARY_BUTTON} mt-2`}
            >
              Mostrar mais linhas excluídas ({excluded.length - visibleExcluded} restantes)
            </button>
          ) : null}
        </details>
      ) : null}

      {preview.controlRows.length > 0 ? (
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3 text-xs">
          <h5 className="text-sm font-semibold text-[var(--hm-text)]">
            Controles da planilha (fora da lista de registros)
          </h5>
          <ul className="flex flex-col gap-1.5">
            {preview.controlRows.map((control) => (
              <li key={control.id} className="hm-surface flex min-w-0 flex-wrap justify-between gap-2 rounded-lg px-3 py-2">
                <span className="min-w-0 break-words font-semibold text-[var(--hm-text)]">
                  Linha {control.rowNumber} · {control.label} (
                  {control.kind === 'final_report'
                    ? 'relatório final'
                    : control.kind === 'subtotal'
                      ? 'subtotal'
                      : control.kind === 'section_header'
                        ? 'título de seção'
                        : 'TOTAL'}
                  )
                </span>
                <span className="tabular-nums text-[var(--hm-text-secondary)]">
                  {control.informedTotalCostCents !== null ? `Custo ${formatBrlCents(control.informedTotalCostCents)} ` : ''}
                  {control.informedTotalRevenueCents !== null
                    ? `Receita ${formatBrlCents(control.informedTotalRevenueCents)} `
                    : ''}
                  {control.hasFormula ? '(fórmula, valor a conferir)' : ''}
                </span>
              </li>
            ))}
          </ul>
          {preview.targetMode === 'historical_sales' ? (
            <dl className="flex flex-col gap-2">
              <ReconciliationLine
                label="Custo total"
                calculated={totals.calculatedTotalCostCents}
                informed={totals.sheetControlTotalCostCents}
                source={totals.sheetControlTotalCostSource}
                difference={totals.totalCostReconciliationDiffCents}
              />
              <ReconciliationLine
                label="Receita total"
                calculated={totals.calculatedTotalRevenueCents}
                informed={totals.sheetControlTotalRevenueCents}
                source={totals.sheetControlTotalRevenueSource}
                difference={totals.totalRevenueReconciliationDiffCents}
              />
            </dl>
          ) : null}
          {totals.excludedFromRecalculationCount > 0 ? (
            <Notice severity="info">
              {totals.excludedFromRecalculationCount} linha(s) ficaram fora do recálculo por não terem valor
              calculável; os totais acima não as incluem.
            </Notice>
          ) : null}
          {totals.reconciliationOverflow ? (
            <Notice severity="warning">
              Algum total passou do limite exibível. A conferência numérica não é confiável nesta aba.
            </Notice>
          ) : null}
        </div>
      ) : null}

      {preview.expenseRows.length > 0 ? (
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3">
          <h5 className="text-sm font-semibold text-[var(--hm-text)]">
            Despesas e custos variáveis ({preview.expenseRows.length}) em linha única de conferência
          </h5>
          <p className="text-[11px] text-[var(--hm-text-secondary)]">
            Percentual e valor aparecem juntos, sem duplicar nem gerar lançamento. O relatório final não entra como
            despesa. Nada é efetivado nesta etapa.
          </p>
          <ul className="flex flex-col gap-2.5">
            {preview.expenseRows.map((expense) => (
              <ExpenseItem key={expense.id} expense={expense} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
