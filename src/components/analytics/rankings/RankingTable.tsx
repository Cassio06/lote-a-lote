/**
 * Tabela de um ranking. A ordem, as posições e os empates vêm do contrato (`Bi02Ranking`); a tela só
 * lê o valor de cada grupo. A partir de `lg` é uma tabela; abaixo disso cada grupo vira um cartão
 * com o rótulo de cada valor. Grupos fora do ranking ficam numa lista própria, com o motivo.
 */
import { DataTable } from '../../ui/DataTable'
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
  const rows = ranking.ranked.flatMap((entry) => {
    const group = groups.get(entry.groupKey)
    return group ? [{ entry, group }] : []
  })
  const anyTie = ranking.ranked.some((entry) => entry.isTied)
  const labelOf = (key: string) => groups.get(key)?.groupLabel ?? key

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {ranking.ranked.length === 0 ? (
        <EmptyNote>
          Nenhum grupo tem resultado comparável para este ranking. Os grupos abaixo mostram o motivo de cada um.
        </EmptyNote>
      ) : (
        <div data-ranking={ranking.metric}>
          <DataTable
            label={`${definition.tabLabel}, ordem ${ranking.direction === 'descending' ? 'decrescente' : 'crescente'}, por ${definition.unit}. Empates dividem a mesma posição.`}
            rows={rows}
            rowKey={({ entry }) => entry.groupKey}
            openRow={({ entry, group }) => ({
              label: `Ver cálculo de ${group.groupLabel}`,
              onClick: () => onSelect(entry.groupKey),
            })}
            columns={[
              { label: 'Posição', cell: ({ entry }) => (
                <div data-group-key={entry.groupKey} data-rank={entry.rank} data-selected={entry.groupKey === selectedKey}>
                  <strong aria-label={`Posição ${entry.rank}`}>{entry.rank}º</strong>
                  {entry.isTied && (
                    <>
                      <span className="hm-badge-attention ml-1 rounded-full px-2 py-0.5 text-xs font-bold">Empate</span>
                      <span className="block text-xs text-[var(--hm-text-secondary)]">
                        Empata com {entry.tiedGroupKeys.map(labelOf).join(', ')}
                      </span>
                    </>
                  )}
                </div>
              ) },
              { label: 'Grupo', cell: ({ group }) => <GroupName group={group} /> },
              { label: definition.tabLabel, numeric: true, cell: ({ group }) => (
                <MetricText display={rankingValueDisplay(group, ranking.metric)} />
              ) },
              ...columns.map(({ header, numeric, render }) => ({
                label: header, numeric, cell: ({ group }: (typeof rows)[number]) => <CellValue value={render(group)} />,
              })),
              { label: 'Amostra', numeric: true, cell: ({ group }) => rankingSampleText(group, ranking.metric) },
            ]}
          />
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
