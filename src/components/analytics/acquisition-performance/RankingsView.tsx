/**
 * Rankings definitivos: ordem, posições, empates, base e exclusões vêm de `report.rankings`.
 * Cada posição mostra lucro, ROI, prazos e capital juntos e abre a ficha da aquisição.
 */
import { useId, type MouseEvent } from 'react'
import type { Bi03PerformanceReport, Bi03RankingMetric } from '../../../analytics'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { describeMoney, describePercent } from '../analyticsModel'
import { EmptyNote } from '../analyticsUi'
import {
  RANKING_DEFINITIONS,
  RANKING_ORDER,
  describeAmount,
  describeDayCount,
  describeKnownAmount,
  exclusionLabel,
  formatRankingValue,
  lotsById,
  plural,
} from './performanceModel'
import { Figure, TabList } from './performanceUi'

export type OpenLot = (acquisitionId: string, event: MouseEvent<HTMLButtonElement>) => void

export interface RankingsViewProps {
  readonly report: Bi03PerformanceReport
  readonly metric: Bi03RankingMetric
  readonly onMetricChange: (metric: Bi03RankingMetric) => void
  readonly onOpenLot: OpenLot
}

export function RankingsView({ report, metric, onMetricChange, onOpenLot }: RankingsViewProps) {
  const idBase = useId()
  const lots = lotsById(report)
  const ranking = report.rankings[metric]
  const definition = RANKING_DEFINITIONS[metric]
  const titleOf = (id: string) => lots.get(id)?.title ?? id

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TabList
        idBase={idBase}
        label="Métrica do ranking"
        options={RANKING_ORDER.map((value) => ({ value, label: RANKING_DEFINITIONS[value].tab }))}
        value={metric}
        onChange={onMetricChange}
      />
      <div id={`${idBase}-panel`} role="tabpanel" aria-labelledby={`${idBase}-tab-${metric}`} className="flex min-w-0 flex-col gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-bold break-words text-[var(--hm-text)]">{definition.title}</h2>
          <p className="mt-0.5 text-xs break-words text-[var(--hm-text-secondary)]">
            {definition.order} Base: {ranking.basis}. Amostra: {plural(ranking.ranked.length, 'aquisição comparável', 'aquisições comparáveis')},{' '}
            {plural(ranking.excluded.length, 'fora da comparação', 'fora da comparação')}. Empates dividem a posição.
          </p>
        </div>

        {ranking.ranked.length === 0 ? (
          <EmptyNote>Nenhuma aquisição tem evidência suficiente para este ranking. Os motivos aparecem abaixo.</EmptyNote>
        ) : (
          <div className="hm-bi-table-wrap">
            <table className="hm-bi-table text-sm" data-ranking={metric}>
              <caption className="sr-only">Ranking: {definition.title}</caption>
              <thead>
                <tr>
                  <th scope="col">Posição</th>
                  <th scope="col">Aquisição</th>
                  <th scope="col" data-numeric="true">{definition.valueLabel}</th>
                  {metric !== 'realizedProfit' ? <th scope="col" data-numeric="true">Lucro realizado</th> : null}
                  {metric !== 'knownRoi' ? <th scope="col" data-numeric="true">ROI conhecido</th> : null}
                  {metric !== 'recoveryDays' ? <th scope="col" data-numeric="true">Dias até cobrir o contratado</th> : null}
                  {metric !== 'closureDays' ? <th scope="col" data-numeric="true">Dias até o encerramento</th> : null}
                  <th scope="col" data-numeric="true">Valor contratado</th>
                  <th scope="col" data-numeric="true">Principal pago</th>
                  <th scope="col"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody>
                {ranking.ranked.map((entry) => {
                  const lot = lots.get(entry.acquisitionId)
                  return (
                    <tr key={entry.acquisitionId} data-ranked={entry.acquisitionId}>
                      <th scope="row" className="font-bold text-[var(--hm-text)]">
                        <span className="tabular-nums">{entry.rank}º</span>
                      </th>
                      <td data-label="Aquisição" className="text-left">
                        <span className="block min-w-0 font-bold break-words text-[var(--hm-text)]">{titleOf(entry.acquisitionId)}</span>
                        {entry.isTied ? (
                          <span className="block text-xs break-words text-[var(--hm-text-secondary)]">
                            Empate com {entry.tiedAcquisitionIds.map(titleOf).join(', ')}
                          </span>
                        ) : null}
                      </td>
                      <td data-label={definition.valueLabel} data-numeric="true" className="font-semibold tabular-nums">
                        {formatRankingValue(metric, entry.value)}
                      </td>
                      {lot && metric !== 'realizedProfit' ? (
                        <td data-label="Lucro realizado" data-numeric="true"><Figure display={describeMoney(lot.realized.accumulatedRealizedProfit)} /></td>
                      ) : null}
                      {lot && metric !== 'knownRoi' ? (
                        <td data-label="ROI conhecido" data-numeric="true"><Figure display={describePercent(lot.realized.roiPercent)} /></td>
                      ) : null}
                      {lot && metric !== 'recoveryDays' ? (
                        <td data-label="Dias até cobrir o contratado" data-numeric="true"><Figure display={describeDayCount(lot.recovery.recoveryDays)} /></td>
                      ) : null}
                      {lot && metric !== 'closureDays' ? (
                        <td data-label="Dias até o encerramento" data-numeric="true"><Figure display={describeDayCount(lot.closureDays)} /></td>
                      ) : null}
                      {lot ? (
                        <>
                          <td data-label="Valor contratado" data-numeric="true"><Figure display={describeAmount(lot.recovery.contractedComparableCents)} /></td>
                          <td data-label="Principal pago" data-numeric="true">
                            <Figure display={describeKnownAmount(lot.recovery.principalPaidCents, lot.recovery.principalIncompleteReason)} />
                          </td>
                        </>
                      ) : null}
                      <td data-label="">
                        <button
                          type="button"
                          onClick={(event) => onOpenLot(entry.detailRef, event)}
                          data-open-lot={entry.detailRef}
                          className={`${SECONDARY_BUTTON} w-full sm:w-auto`}
                          aria-label={`Ver ficha de ${titleOf(entry.acquisitionId)}`}
                        >
                          Ver ficha
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {ranking.excluded.length > 0 ? (
          <section aria-label="Fora deste ranking" className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-bold text-[var(--hm-text)]">Fora deste ranking</h3>
            <ul className="flex min-w-0 flex-col gap-2">
              {ranking.excluded.map((exclusion) => (
                <li
                  key={exclusion.acquisitionId}
                  data-excluded={exclusion.acquisitionId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--hm-border-strong)] p-3"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold break-words text-[var(--hm-text)]">{titleOf(exclusion.acquisitionId)}</span>
                    <span className="block text-xs break-words text-[var(--hm-text-secondary)]">{exclusionLabel(exclusion.reason)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(event) => onOpenLot(exclusion.acquisitionId, event)}
                    data-open-lot={exclusion.acquisitionId}
                    className={SECONDARY_BUTTON}
                    aria-label={`Ver ficha de ${titleOf(exclusion.acquisitionId)}`}
                  >
                    Ver ficha
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
