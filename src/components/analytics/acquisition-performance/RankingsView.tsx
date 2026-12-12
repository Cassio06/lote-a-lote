/**
 * Rankings definitivos: ordem, posições, empates, base e exclusões vêm de `report.rankings`.
 * Cada posição mostra lucro, ROI, prazos e capital juntos e abre a ficha da aquisição.
 */
import { useId, type MouseEvent } from 'react'
import type { Bi03LotPerformance, Bi03PerformanceReport, Bi03RankingMetric } from '../../../analytics'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { describeMoney, describePercent } from '../analyticsModel'
import { EmptyNote, Stat } from '../analyticsUi'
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

function Comparison({ lot, ranked }: { readonly lot: Bi03LotPerformance; readonly ranked: Bi03RankingMetric }) {
  return (
    <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2 lg:grid-cols-3">
      {ranked !== 'realizedProfit' ? (
        <Stat label="Lucro realizado">
          <Figure display={describeMoney(lot.realized.accumulatedRealizedProfit)} />
        </Stat>
      ) : null}
      {ranked !== 'knownRoi' ? (
        <Stat label="ROI conhecido">
          <Figure display={describePercent(lot.realized.roiPercent)} />
        </Stat>
      ) : null}
      {ranked !== 'recoveryDays' ? (
        <Stat label="Dias até cobrir o contratado">
          <Figure display={describeDayCount(lot.recovery.recoveryDays)} />
        </Stat>
      ) : null}
      {ranked !== 'closureDays' ? (
        <Stat label="Dias até o encerramento">
          <Figure display={describeDayCount(lot.closureDays)} />
        </Stat>
      ) : null}
      <Stat label="Valor contratado">
        <Figure display={describeAmount(lot.recovery.contractedComparableCents)} />
      </Stat>
      <Stat label="Principal pago">
        <Figure display={describeKnownAmount(lot.recovery.principalPaidCents, lot.recovery.principalIncompleteReason)} />
      </Stat>
    </dl>
  )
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
          <ol aria-label={`Ranking: ${definition.title}`} className="flex min-w-0 flex-col gap-3">
            {ranking.ranked.map((entry) => {
              const lot = lots.get(entry.acquisitionId)
              return (
                <li key={entry.acquisitionId} data-ranked={entry.acquisitionId} className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                        <span className="tabular-nums">{entry.rank}º</span> · {titleOf(entry.acquisitionId)}
                      </p>
                      {entry.isTied ? (
                        <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                          Empate com {entry.tiedAcquisitionIds.map(titleOf).join(', ')}
                        </p>
                      ) : null}
                    </div>
                    <p className="min-w-0 text-right">
                      <span className="block text-xs text-[var(--hm-text-secondary)]">{definition.valueLabel}</span>
                      <span className="block text-lg font-bold break-words text-[var(--hm-text)] tabular-nums">
                        {formatRankingValue(metric, entry.value)}
                      </span>
                    </p>
                  </div>
                  {lot ? <Comparison lot={lot} ranked={metric} /> : null}
                  <button
                    type="button"
                    onClick={(event) => onOpenLot(entry.detailRef, event)}
                    data-open-lot={entry.detailRef}
                    className={`${SECONDARY_BUTTON} self-start`}
                    aria-label={`Ver ficha de ${titleOf(entry.acquisitionId)}`}
                  >
                    Ver ficha
                  </button>
                </li>
              )
            })}
          </ol>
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
