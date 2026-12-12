/**
 * Tabela de um ranking. A ordem, as posições e os empates vêm do contrato (`Bi02Ranking`); a tela só
 * lê o valor de cada grupo. A partir de `lg` é uma tabela; abaixo disso cada grupo vira um cartão
 * com o rótulo de cada valor. Grupos fora do ranking ficam numa lista própria, com o motivo.
 */
import { formatBrlCents } from '../../../domain/acquisitions'
import type { Bi02GroupAnalytics, Bi02Ranking, Bi02RankingMetric } from '../../../analytics'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { SMALL_TEXT } from '../analyticsStyles'
import type { MetricDisplay } from '../analyticsModel'
import { EmptyNote, MetricText, ShortList, StateBadge } from '../analyticsUi'
import {
  RANKING_DEFINITIONS,
  classificationTag,
  describeBi02Days,
  describeBi02Money,
  formatCount,
  rankingSampleText,
  rankingValueDisplay,
  tiebreakerLabel,
  unrankedReasonLabels,
} from './rankingsModel'

interface Column {
  readonly header: string
  readonly numeric: boolean
  readonly render: (group: Bi02GroupAnalytics) => MetricDisplay | string
}

function plain(text: string): MetricDisplay {
  return { tone: 'value', text, note: '', spoken: text }
}

const COLUMNS: Record<Bi02RankingMetric, readonly Column[]> = {
  volume: [
    { header: 'Brutas', numeric: true, render: (g) => `${formatCount(g.volume.grossUnits)} un.` },
    { header: 'Devolvidas', numeric: true, render: (g) => `${formatCount(g.volume.returnedUnits)} un.` },
    { header: 'Revendas (ciclo 2+)', numeric: true, render: (g) => `${formatCount(g.volume.resaleNetUnits)} un.` },
    { header: 'Negociações', numeric: true, render: (g) => formatCount(g.volume.distinctSales) },
  ],
  turnover: [
    { header: 'Média', numeric: true, render: (g) => describeBi02Days(g.turnover.meanDays) },
    { header: 'Observações', numeric: true, render: (g) => formatCount(g.turnover.observedDays.length) },
    { header: 'Excluídas do giro', numeric: true, render: (g) => formatCount(g.turnover.evidence.eligibility.excluded) },
  ],
  sell_through: [
    {
      header: 'Vendidas da coorte',
      numeric: true,
      render: (g) => `${formatCount(g.sellThrough.soldFromCohort)} de ${formatCount(g.sellThrough.cohortSize)}`,
    },
    { header: 'Aptas no início', numeric: true, render: (g) => formatCount(g.sellThrough.aptAtStart) },
    { header: 'Entradas aptas', numeric: true, render: (g) => formatCount(g.sellThrough.enteredDuringWindow) },
  ],
  total_profit: [
    {
      header: 'Da coorte de vendas',
      numeric: true,
      render: (g) => describeBi02Money(g.profitability.salesCohortProfitCents),
    },
    {
      header: 'Ajustes de vendas anteriores',
      numeric: true,
      render: (g) => describeBi02Money(g.profitability.priorSaleAdjustments.profitImpactCents),
    },
  ],
  average_profit_per_unit: [],
  margin: [
    {
      header: 'Receita líquida (base)',
      numeric: true,
      render: (g) => describeBi02Money(g.profitability.recognizedRevenueCents),
    },
  ],
  roi: [
    {
      header: 'Custo conhecido (base)',
      numeric: true,
      render: (g) => plain(formatBrlCents(g.profitability.knownCostCents)),
    },
  ],
}

function CellValue({ value }: { readonly value: MetricDisplay | string }) {
  return typeof value === 'string' ? <span className="tabular-nums">{value}</span> : <MetricText display={value} />
}

function GroupName({ group }: { readonly group: Bi02GroupAnalytics }) {
  const tag = classificationTag(group.classification)
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <span className="font-bold break-words text-[var(--hm-text)]">{group.groupLabel}</span>
      {tag ? <StateBadge tag={tag} compact /> : null}
    </span>
  )
}

export interface RankingTableProps {
  readonly ranking: Bi02Ranking
  readonly groups: ReadonlyMap<string, Bi02GroupAnalytics>
  readonly selectedKey: string | null
  readonly onSelect: (groupKey: string) => void
}

export function RankingTable({ ranking, groups, selectedKey, onSelect }: RankingTableProps) {
  const definition = RANKING_DEFINITIONS[ranking.metric]
  const columns = COLUMNS[ranking.metric]
  const anyTie = ranking.ranked.some((entry) => entry.isTied)
  const labelOf = (key: string) => groups.get(key)?.groupLabel ?? key

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {ranking.ranked.length === 0 ? (
        <EmptyNote>
          Nenhum grupo tem resultado comparável para este ranking. Os grupos abaixo mostram o motivo de cada um.
        </EmptyNote>
      ) : (
        <div className="hm-bi-table-wrap">
          <table className="hm-bi-table text-sm" data-ranking={ranking.metric}>
            <caption className="sr-only">
              {definition.tabLabel}, ordem {ranking.direction === 'descending' ? 'decrescente' : 'crescente'}, por {definition.unit}.
              Empates dividem a mesma posição.
            </caption>
            <thead>
              <tr>
                <th scope="col">Posição</th>
                <th scope="col">Grupo</th>
                <th scope="col" data-numeric="true">{definition.tabLabel}</th>
                {columns.map((column) => (
                  <th key={column.header} scope="col" data-numeric={column.numeric}>
                    {column.header}
                  </th>
                ))}
                <th scope="col" data-numeric="true">Amostra</th>
                <th scope="col">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {ranking.ranked.map((entry) => {
                const group = groups.get(entry.groupKey)
                if (!group) return null
                const selected = entry.groupKey === selectedKey
                return (
                  <tr key={entry.groupKey} data-selected={selected} data-group-key={entry.groupKey} data-rank={entry.rank}>
                    <th scope="row" className="font-bold text-[var(--hm-text)]">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span aria-label={`Posição ${entry.rank}`}>{entry.rank}º</span>
                        {entry.isTied ? (
                          <span
                            className="hm-badge-attention rounded-full px-2 py-0.5 text-xs font-bold"
                            title={`Empata com ${entry.tiedGroupKeys.map(labelOf).join(', ')}`}
                          >
                            Empate
                          </span>
                        ) : null}
                      </span>
                      {entry.isTied ? (
                        <span className="mt-0.5 block text-xs font-normal text-[var(--hm-text-secondary)]">
                          Empata com {entry.tiedGroupKeys.map(labelOf).join(', ')}
                        </span>
                      ) : null}
                    </th>
                    <td data-label="Grupo">
                      <GroupName group={group} />
                    </td>
                    <td data-label={definition.tabLabel} data-numeric="true" className="font-semibold">
                      <MetricText display={rankingValueDisplay(group, ranking.metric)} />
                    </td>
                    {columns.map((column) => (
                      <td key={column.header} data-label={column.header} data-numeric={column.numeric}>
                        <CellValue value={column.render(group)} />
                      </td>
                    ))}
                    <td data-label="Amostra" data-numeric="true" className="text-xs text-[var(--hm-text-secondary)]">
                      {rankingSampleText(group, ranking.metric)}
                    </td>
                    <td data-label="">
                      <button
                        type="button"
                        onClick={() => onSelect(entry.groupKey)}
                        aria-pressed={selected}
                        aria-label={`Ver cálculo de ${group.groupLabel}`}
                        className={`${SECONDARY_BUTTON} w-full lg:w-auto`}
                      >
                        {selected ? 'Aberto' : 'Cálculo'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className={SMALL_TEXT}>
        Ordem {ranking.direction === 'descending' ? 'decrescente' : 'crescente'}.{' '}
        {anyTie
          ? 'Grupos empatados dividem a mesma posição e a seguinte salta (1º, 1º, 3º). '
          : 'Posições seguem o valor de ordenação. '}
        Desempate na ordem de leitura: {ranking.tiebreakers.map(tiebreakerLabel).join(', depois ')}.
      </p>

      {ranking.unranked.length > 0 ? (
        <section aria-label={`Fora do ranking: ${definition.tabLabel}`} className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-bold text-[var(--hm-text)]">Fora do ranking ({ranking.unranked.length})</h3>
          <p className={SMALL_TEXT}>
            Estes grupos existem no recorte, mas não têm valor comparável para este ranking. Nenhum vira zero.
          </p>
          <ShortList
            items={ranking.unranked}
            label={`Grupos fora do ranking: ${definition.tabLabel}`}
            render={(item) => {
              const group = groups.get(item.groupKey)
              const reason = unrankedReasonLabels(item.reason)
              return (
                <li
                  key={item.groupKey}
                  data-unranked-key={item.groupKey}
                  className="hm-surface-subtle flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl p-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">{group?.groupLabel ?? item.groupKey}</p>
                    <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                      <strong>{reason.short}.</strong> {reason.full}
                    </p>
                  </div>
                  {group ? (
                    <button
                      type="button"
                      onClick={() => onSelect(item.groupKey)}
                      aria-label={`Ver cálculo de ${group.groupLabel}`}
                      className={SECONDARY_BUTTON}
                    >
                      Cálculo
                    </button>
                  ) : null}
                </li>
              )
            }}
          />
        </section>
      ) : null}
    </div>
  )
}
