import {
  BI02_RANKING_METRIC_LABELS,
  type Bi03Metric,
  type Bi03RankingMetric,
  type Bi04Bi02PanelSection,
  type Bi04Bi03PanelSection,
  type Bi04InProgressLotHighlight,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { formatPercent } from '../analytics/analyticsModel'
import { Card, EmptyNote, Notice } from '../analytics/analyticsUi'
import { moneyFigure, plural, reasonText, unavailableFigure, formatDay, type Figure } from './dashboardModel'
import { BADGE, DrillLink, Fact, MUTED, ScopeNote, TILE, type Navigate } from './dashboardUi'

const TOP = 3
const DAYS = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const formatDays = (value: number) => `${DAYS.format(value)} ${value === 1 ? 'dia' : 'dias'}`

/** Formata o valor de ordenação que o contrato entregou, na unidade da métrica escolhida. */
function formatGroupValue(section: Bi04Bi02PanelSection, sortValue: string): string {
  switch (section.selectedMetric) {
    case 'total_profit':
    case 'average_profit_per_unit':
      return formatBrlCents(BigInt(sortValue))
    case 'margin':
    case 'roi':
    case 'sell_through':
      return formatPercent(Number(sortValue))
    case 'turnover':
      return formatDays(Number(sortValue))
    default:
      return plural(Number(sortValue), 'unidade', 'unidades')
  }
}

export function RankingPanel({
  section,
  onNavigate,
}: {
  readonly section: Bi04Bi02PanelSection
  readonly onNavigate: Navigate
}) {
  const { ranking, turnoverHighlight } = section
  const median = turnoverHighlight?.medianDays
  return (
    <Card
      id="hm-dash-ranking"
      title="Giro e desempenho"
      description={`${BI02_RANKING_METRIC_LABELS[section.selectedMetric]} por grupo${section.window ? `, vendas de ${formatDay(section.window.startDate)} a ${formatDay(section.window.endDate)}` : ''}.`}
    >
      <ScopeNote scope={section.filterScope} />
      {!ranking ? (
        <EmptyNote>Ranking indisponível: {reasonText(section.unavailableReason)}.</EmptyNote>
      ) : (
        <>
          {!section.isComparable ? (
            <Notice tone="attention" role="note">
              Cobertura não verificada{section.truncated ? ' e leitura incompleta' : ''}: as posições abaixo não são comparáveis.
            </Notice>
          ) : null}
          {ranking.ranked.length === 0 ? (
            <EmptyNote>Nenhum grupo com amostra suficiente para este ranking.</EmptyNote>
          ) : (
            <ul aria-label="Primeiros grupos" className="flex flex-col gap-2">
              {ranking.ranked.slice(0, TOP).map((entry) => (
                <li key={entry.groupKey} className={`${TILE} !flex-row items-baseline justify-between gap-3`}>
                  <span className="min-w-0 text-sm font-semibold break-words text-[var(--hm-text)]">
                    {section.isComparable ? `${entry.rank}º ` : ''}
                    {section.groupMetaByKey[entry.groupKey]?.label ?? entry.groupKey}
                    {entry.isTied && section.isComparable ? <span className={`${BADGE} hm-badge-action ml-2`}>empate</span> : null}
                  </span>
                  <span className="shrink-0 text-sm font-bold tabular-nums text-[var(--hm-text)]">{formatGroupValue(section, entry.sortValue)}</span>
                </li>
              ))}
            </ul>
          )}
          {ranking.unranked.length > 0 ? (
            <p className={MUTED}>{plural(ranking.unranked.length, 'grupo fora do ranking', 'grupos fora do ranking')} (amostra ou dados insuficientes).</p>
          ) : null}
          {median && turnoverHighlight?.groupLabel ? (
            <p className="text-sm break-words text-[var(--hm-text)]">
              Giro de {turnoverHighlight.groupLabel}, da entrada à venda:{' '}
              <strong>
                {median.status === 'available'
                  ? `mediana de ${formatDays(median.value)}`
                  : median.status === 'partial'
                    ? `mediana parcial de ${formatDays(median.knownValue)}`
                    : `indisponível (${reasonText(median.reason)})`}
              </strong>
            </p>
          ) : null}
        </>
      )}
      <DrillLink link={section.drillDown} onNavigate={onNavigate} />
    </Card>
  )
}

function lotPercent(metric: Bi03Metric<number>): Figure {
  if (metric.status === 'unavailable') return unavailableFigure(metric.reason)
  const value = metric.status === 'available' ? metric.value : metric.knownValue
  return {
    state: metric.status === 'available' ? 'value' : 'partial',
    text: formatPercent(value),
    note: metric.status === 'partial' ? reasonText(metric.reason) : null,
    negative: value < 0,
  }
}

const BI03_METRIC_LABELS: Record<Bi03RankingMetric, string> = {
  realizedProfit: 'lucro realizado',
  knownRoi: 'Retorno sobre o custo',
  recoveryDays: 'prazo de recuperação',
  closureDays: 'prazo de encerramento',
}

function formatLotValue(metric: Bi03RankingMetric, value: bigint | number): string {
  if (typeof value === 'bigint') return formatBrlCents(value)
  return metric === 'knownRoi' ? formatPercent(value) : formatDays(value)
}

function InProgressLot({ lot, onNavigate }: { readonly lot: Bi04InProgressLotHighlight; readonly onNavigate: Navigate }) {
  return (
    <li className={TILE}>
      <span className="text-sm font-bold break-words text-[var(--hm-text)]">{lot.title}</span>
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
        <Fact
          label="Recuperação do principal pago"
          figure={lotPercent(lot.recoveryOverPrincipalPaidPercent)}
          hint={`Pago: ${formatBrlCents(lot.principalPaidCents)}`}
        />
        <Fact
          label="Cobertura do contratado"
          figure={lotPercent(lot.progressOverContractedPercent)}
          hint={
            lot.contractedComparableCents.status === 'available'
              ? `Contratado: ${moneyFigure(lot.contractedComparableCents.value).text}`
              : null
          }
        />
      </dl>
      <DrillLink link={lot.drillDown} onNavigate={onNavigate} describeOmitted={false} />
    </li>
  )
}

export function AcquisitionPanel({
  section,
  onNavigate,
}: {
  readonly section: Bi04Bi03PanelSection
  readonly onNavigate: Navigate
}) {
  const ranked = section.ranking?.ranked.slice(0, TOP) ?? []
  return (
    <Card
      id="hm-dash-lots"
      title="Desempenho das aquisições"
      description={`Histórico completo de cada lote${section.businessDate ? `, até ${formatDay(section.businessDate)}` : ''}.`}
    >
      <ScopeNote scope={section.filterScope} />
      {section.status === 'unavailable' ? (
        <EmptyNote>Desempenho das aquisições indisponível: {reasonText(section.unavailableReason)}.</EmptyNote>
      ) : (
        <>
          {!section.isComparable ? (
            <Notice tone="attention" role="note">
              A leitura não comprova que todos os registros vieram: os lotes abaixo mostram só o que é conhecido.
            </Notice>
          ) : null}
          <p className="text-sm text-[var(--hm-text)]">
            {plural(section.closedCount, 'lote encerrado', 'lotes encerrados')} · {section.inProgressCount} em andamento
          </p>
          {ranked.length > 0 && section.isComparable ? (
            <ul aria-label={`Lotes encerrados por ${BI03_METRIC_LABELS[section.selectedMetric]}`} className="flex flex-col gap-2">
              {ranked.map((entry) => (
                <li key={entry.acquisitionId} className={`${TILE} !flex-row items-baseline justify-between gap-3`}>
                  <span className="min-w-0 text-sm font-semibold break-words text-[var(--hm-text)]">
                    {entry.rank}º {section.lotTitlesById[entry.acquisitionId] ?? entry.acquisitionId}
                  </span>
                  <span className="shrink-0 text-sm font-bold tabular-nums text-[var(--hm-text)]">
                    {formatLotValue(section.selectedMetric, entry.value)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {section.inProgressHighlights.length > 0 ? (
            <>
              <h3 className="text-sm font-bold text-[var(--hm-text)]">Em andamento</h3>
              <ul aria-label="Lotes em andamento" className="flex flex-col gap-2">
                {section.inProgressHighlights.slice(0, TOP).map((lot) => (
                  <InProgressLot key={lot.acquisitionId} lot={lot} onNavigate={onNavigate} />
                ))}
              </ul>
              {section.inProgressHighlights.length > TOP ? (
                <p className={MUTED}>Mais {section.inProgressHighlights.length - TOP} em andamento no detalhe.</p>
              ) : null}
            </>
          ) : null}
        </>
      )}
      <DrillLink link={section.drillDown} onNavigate={onNavigate} />
    </Card>
  )
}
