/**
 * O que ficou fora ou sem atribuição na leitura (`report.dataQuality`, `report.cashEntries`) e os
 * critérios em vigor (`report.pendingPolicies`). Vale para a empresa inteira, não só para o recorte.
 */
import type { Bi03PerformanceReport } from '../../../analytics'
import { CASH_ENTRY_ORIGIN_LABELS } from '../../../domain/finance'
import { shortId, SMALL_TEXT } from '../analyticsStyles'
import { Card, EmptyNote, ShortList } from '../analyticsUi'
import { cashStatusLabel, formatDate, formatMoney, plural, readGapLabel, readGaps } from './performanceModel'

function IdList({ label, ids }: { readonly label: string; readonly ids: readonly string[] }) {
  if (ids.length === 0) return null
  return (
    <li className={SMALL_TEXT}>
      {label}:{' '}
      {ids.map((id, index) => (
        <span key={id} title={id} className="break-all">
          {index > 0 ? ', ' : ''}
          {shortId(id)}
        </span>
      ))}
    </li>
  )
}

export function DataQualityPanel({ report }: { readonly report: Bi03PerformanceReport }) {
  const { dataQuality } = report
  const outside = report.cashEntries.filter(
    (entry) => entry.status === 'unattributed' || (entry.status === 'excluded' && entry.reason !== 'general_expense_not_attributable' && entry.reason !== 'opening_balance_not_attributable' && entry.reason !== 'owner_transfer_not_attributable'),
  )
  const generalExpenses = report.cashEntries.filter((entry) => entry.reason === 'general_expense_not_attributable').length
  const unattributed = dataQuality.unattributedCash
  const gaps = readGaps(report)
  const nothing =
    gaps.length === 0 &&
    outside.length === 0 &&
    generalExpenses === 0 &&
    dataQuality.duplicateCashEntryRows === 0 &&
    dataQuality.conflictingCashEntryIds.length === 0 &&
    dataQuality.futureDatedCashEntryIds.length === 0 &&
    dataQuality.principalCashWithoutSettlementIds.length === 0 &&
    dataQuality.cashEntriesForUnlistedAcquisitionIds.length === 0 &&
    dataQuality.principalObligationsDifferFromContractedIds.length === 0 &&
    dataQuality.saleUnitsWithoutOriginAcquisition === 0

  return (
    <Card
      id="titulo-bi03-exclusoes"
      title="Excluídos e sem atribuição"
      description="Registros da empresa inteira que não entraram, inteiros ou em parte, nos números por aquisição."
    >
      {nothing ? <EmptyNote>Nenhum registro excluído ou sem atribuição nesta leitura.</EmptyNote> : null}

      {gaps.length > 0 ? (
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-[var(--hm-text)]">Provas que não fecham na leitura</h3>
          <ul aria-label="Dados indisponíveis" className="flex min-w-0 flex-col gap-1">
            {gaps.map((gap) => (
              <li key={gap.code} className={SMALL_TEXT}>
                {readGapLabel(gap.code)}: {plural(gap.count, 'registro', 'registros')}
                {gap.sampleIds.length > 0 ? (
                  <>
                    {' '}
                    (amostra:{' '}
                    {gap.sampleIds.map((id, index) => (
                      <span key={id} title={id} className="break-all">
                        {index > 0 ? ', ' : ''}
                        {shortId(id)}
                      </span>
                    ))}
                    )
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {unattributed.cashEntryIds.length > 0 ? (
        <p className="text-sm text-[var(--hm-text)]">
          Caixa sem atribuição comprovada: entradas <strong className="tabular-nums">{formatMoney(unattributed.inflowsCents)}</strong> e
          saídas <strong className="tabular-nums">{formatMoney(unattributed.outflowsCents)}</strong>, em{' '}
          {plural(unattributed.cashEntryIds.length, 'lançamento', 'lançamentos')}. Nada é rateado.
        </p>
      ) : null}

      {outside.length > 0 ? (
        <ShortList
          items={outside}
          label="Lançamentos fora da atribuição"
          render={(entry) => (
            <li key={entry.cashEntryId} className="hm-surface-subtle rounded-lg p-2.5 text-xs break-words text-[var(--hm-text-secondary)]">
              <strong className="text-[var(--hm-text)]">{formatDate(entry.effectiveDate)}</strong> ·{' '}
              {CASH_ENTRY_ORIGIN_LABELS[entry.origin] ?? entry.origin} · {entry.direction === 'inflow' ? 'entrada' : 'saída'}{' '}
              {formatMoney(entry.amountCents)} · {cashStatusLabel(entry)} ·{' '}
              <span title={entry.cashEntryId}>{shortId(entry.cashEntryId)}</span>
            </li>
          )}
        />
      ) : null}

      <ul aria-label="Outras exclusões" className="flex min-w-0 flex-col gap-1">
        {generalExpenses > 0 ? (
          <li className={SMALL_TEXT}>
            {plural(generalExpenses, 'despesa geral da empresa', 'despesas gerais da empresa')} fora das aquisições.
          </li>
        ) : null}
        {dataQuality.duplicateCashEntryRows > 0 ? (
          <li className={SMALL_TEXT}>
            {plural(dataQuality.duplicateCashEntryRows, 'linha de caixa repetida contada', 'linhas de caixa repetidas contadas')} uma só vez.
          </li>
        ) : null}
        {dataQuality.saleUnitsWithoutOriginAcquisition > 0 ? (
          <li className={SMALL_TEXT}>
            {plural(dataQuality.saleUnitsWithoutOriginAcquisition, 'unidade vendida', 'unidades vendidas')} sem aquisição de origem.
          </li>
        ) : null}
        <IdList label="Lançamentos duplicados com conteúdo divergente (ignorados)" ids={dataQuality.conflictingCashEntryIds} />
        <IdList label="Lançamentos com data futura (fora da leitura)" ids={dataQuality.futureDatedCashEntryIds} />
        <IdList label="Pagamentos de principal sem baixa" ids={dataQuality.principalCashWithoutSettlementIds} />
        <IdList label="Lançamentos de aquisições que não vieram na leitura" ids={dataQuality.cashEntriesForUnlistedAcquisitionIds} />
        <IdList label="Aquisições com obrigação diferente do contratado" ids={dataQuality.principalObligationsDifferFromContractedIds} />
      </ul>

      {report.pendingPolicies.length > 0 ? (
        <details className="min-w-0">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-[var(--hm-text)]">
            Critérios em vigor ({report.pendingPolicies.length})
          </summary>
          <ul className="flex flex-col gap-1.5">
            {report.pendingPolicies.map((policy) => (
              <li key={policy.decisionId} className={SMALL_TEXT}>
                {policy.summary}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  )
}
