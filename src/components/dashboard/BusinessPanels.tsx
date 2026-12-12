import type {
  Bi04BusinessPositionGap,
  Bi04BusinessPositionSection,
  Bi04PendingDecisionNote,
  Bi04ReconciledMonthStatus,
  Bi04ReconciledSection,
  Bi04StraddlingCompetenceHighlight,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { monthLabel } from '../analytics/analyticsModel'
import { Card, EmptyNote, Notice } from '../analytics/analyticsUi'
import { formatDay, metricFigure, optionalMoneyFigure, plural, positionFigure } from './dashboardModel'
import { BADGE, DrillLink, Fact, FigureValue, MUTED, TILE, type Navigate } from './dashboardUi'
import { MonthlyHistoryIntegrityPanel } from './MonthlyHistoryIntegrityPanel'
import { MonthlySalesValuesPanel } from './MonthlySalesValuesPanel'
import { PrecutoffExpensesPanel } from './PrecutoffExpensesPanel'

const SUMMARY = 'flex min-h-11 cursor-pointer items-center text-sm font-semibold text-[var(--hm-text)]'

const COMPONENT_LABELS = [
  ['cash', 'Caixa'],
  ['stockAtCost', 'Estoque a custo'],
  ['operationalReceivables', 'Recebíveis de vendas'],
  ['operationalPayables', 'Contas a pagar'],
  ['openSaleCharges', 'Encargos de venda em aberto'],
  ['refundableReservationDeposits', 'Sinais devolvíveis'],
] as const

const GAP_LABELS: Record<Bi04BusinessPositionGap['component'], string> = {
  cash: 'Caixa',
  stock_at_cost: 'Estoque a custo',
  operational_receivables: 'Recebíveis de vendas',
  operational_payables: 'Contas a pagar',
  open_sale_charges: 'Encargos de venda em aberto',
  refundable_reservation_deposits: 'Sinais devolvíveis',
  opening_receivables_payables_link: 'Saldos de abertura',
  liquidation_estimate: 'Estimativa de liquidação',
}

/** Posição empresarial D-23: proposta, uma única base de estoque e lacunas sempre à vista. */
export function BusinessPositionPanel({ position }: { readonly position: Bi04BusinessPositionSection }) {
  const net = positionFigure(position.netBusinessPosition)
  const { receivables, payables, note } = position.separateOpeningSnapshots
  const history = position.historicalSnapshots
  return (
    <Card
      id="hm-dash-position"
      title="Posição empresarial"
      description={`Em ${formatDay(position.positionDate)}: estoque a custo, sem bens pessoais.`}
      actions={<span className={`${BADGE} hm-badge-attention`}>Proposta D-23, aguarda aprovação</span>}
    >
      <div>
        <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Posição líquida</p>
        <FigureValue figure={net} size="large" />
      </div>
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 lg:grid-cols-3">
        {COMPONENT_LABELS.map(([key, label]) => (
          <Fact key={key} label={label} figure={positionFigure(position.components[key])} />
        ))}
      </dl>
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
        <Fact label="Ativos conhecidos" figure={optionalMoneyFigure(position.knownGrossAssetsSubtotalCents, 'incomplete_position_components')} />
        <Fact label="Obrigações conhecidas" figure={optionalMoneyFigure(position.knownLiabilitiesSubtotalCents, 'incomplete_position_components')} />
      </dl>
      {receivables || payables ? (
        <div className={TILE}>
          <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Saldos de abertura, fora da soma</p>
          <p className="text-sm break-words text-[var(--hm-text)] tabular-nums">
            {receivables ? `A receber em ${formatDay(receivables.referenceDate)}: ${formatBrlCents(receivables.amountCents)}` : 'Sem saldo a receber de abertura'}
            {' · '}
            {payables ? `A pagar em ${formatDay(payables.referenceDate)}: ${formatBrlCents(payables.amountCents)}` : 'Sem saldo a pagar de abertura'}
          </p>
          <p className={MUTED}>{note}</p>
        </div>
      ) : null}
      {position.coverageGaps.length > 0 ? (
        <details>
          <summary className={SUMMARY}>O que falta comprovar ({position.coverageGaps.length})</summary>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {position.coverageGaps.map((gap) => (
              <li key={`${gap.component}-${gap.reason}`} className={MUTED}>
                <strong>{GAP_LABELS[gap.component]}:</strong> {gap.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {history.status === 'available' && history.snapshots.length > 0 ? (
        <ul aria-label="Fotografias históricas, separadas da posição atual" className="flex flex-col gap-2">
          {history.snapshots.map((snapshot) => (
            <li key={snapshot.snapshotId} className={TILE}>
              <span className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Fotografia de {formatDay(snapshot.snapshotDate)} · {snapshot.basis}
              </span>
              <span className="text-sm font-bold tabular-nums text-[var(--hm-text)]">{formatBrlCents(snapshot.businessSubtotalCents)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={MUTED}>
          {history.status === 'unavailable' ? 'Fotografias históricas indisponíveis nesta consulta.' : 'Fotografias patrimoniais históricas ainda não adotadas.'}
        </p>
      )}
    </Card>
  )
}

const INTERSECTION_LABELS: Record<Bi04ReconciledSection['intersectionStatus'], string> = {
  proven_complete: 'Interseção comprovada em todo o período',
  proven_partial: 'Interseção comprovada em parte do período',
  post_cutoff_operational_only: 'Só há meses operacionais depois do corte',
  blocked: 'Consolidado bloqueado: faltam provas',
}

const MONTH_STATUS_LABELS: Record<Bi04ReconciledMonthStatus, string> = {
  operational_post_cutoff: 'Operacional, depois do corte',
  proven_intersection_calculable: 'Conciliado com prova',
  excluded_straddling_month: 'Atravessado pelo corte, fora do total',
  blocked_by_overlap_or_coverage: 'Bloqueado por sobreposição ou cobertura',
  blocked_no_confirmed_opening: 'Sem abertura confirmada',
}

const STRADDLING_LABELS: Record<Bi04StraddlingCompetenceHighlight['status'], string> = {
  pending_reconciliation: 'aguarda conciliação',
  explicitly_reconciled: 'conferido fora do consolidado',
  detected_by_mid_month_cutoff: 'corte no meio do mês',
}

export function StraddlingNotice({ straddling }: { readonly straddling: Bi04StraddlingCompetenceHighlight }) {
  return (
    <Notice tone="attention" role="note">
      {monthLabel(straddling.competenceKey)} é atravessado pelo corte de {formatDay(straddling.referenceDate)} ({STRADDLING_LABELS[straddling.status]}) e não
      entra em total consolidado.
    </Notice>
  )
}

/** Consolidado só onde o contrato provou a interseção; o resto aparece como motivo, sem número. */
export function ReconciledPanel({
  reconciled,
  onNavigate,
}: {
  readonly reconciled: Bi04ReconciledSection
  readonly onNavigate: Navigate
}) {
  const totals = reconciled.periodTotals
  return (
    <Card id="hm-dash-reconciled" title="Consolidado conciliado" description={INTERSECTION_LABELS[reconciled.intersectionStatus]}>
      {reconciled.straddlingCompetence ? <StraddlingNotice straddling={reconciled.straddlingCompetence} /> : null}
      {totals ? (
        <>
          <p className={MUTED}>
            {plural(reconciled.calculableMonthCount, 'mês no total', 'meses no total')} · {reconciled.excludedMonthCount} fora do total.
          </p>
          <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <Fact label="Lucro de vendas conciliado" figure={metricFigure(totals.realizedProfit)} />
            <Fact label="Receita conciliada" figure={metricFigure(totals.netRevenue)} />
            <Fact label="Custo conciliado" figure={metricFigure(totals.recognizedCost)} />
          </dl>
          <p className={MUTED}>O consolidado não inclui caixa, giro nem resultado após despesas gerais.</p>
        </>
      ) : (
        <EmptyNote>Nenhum valor consolidado pode ser calculado com as provas atuais.</EmptyNote>
      )}
      {reconciled.months.length > 0 ? (
        <ul aria-label="Situação de cada competência no consolidado" className="flex flex-col gap-1.5">
          {reconciled.months.map((month) => (
            <li key={month.competenceKey} className={`${TILE} !flex-row flex-wrap items-baseline justify-between gap-x-3`}>
              <span className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</span>
              <span className={MUTED}>{MONTH_STATUS_LABELS[month.status]}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {reconciled.monthlyHistoryIntegrity ? <MonthlyHistoryIntegrityPanel integrity={reconciled.monthlyHistoryIntegrity} /> : null}
      {reconciled.monthlySalesValues ? <MonthlySalesValuesPanel values={reconciled.monthlySalesValues} /> : null}
      {reconciled.precutoffExpenses ? <PrecutoffExpensesPanel review={reconciled.precutoffExpenses} /> : null}
      {reconciled.blockingGaps.length > 0 ? (
        <details>
          <summary className={SUMMARY}>Lacunas do consolidado ({reconciled.blockingGaps.length})</summary>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {reconciled.blockingGaps.map((gap) => (
              <li key={gap.code} className={MUTED}>
                {gap.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <DrillLink link={reconciled.drillDown} onNavigate={onNavigate} />
    </Card>
  )
}

export function PendingDecisions({ decisions }: { readonly decisions: readonly Bi04PendingDecisionNote[] }) {
  if (decisions.length === 0) return null
  return (
    <details className="hm-surface rounded-2xl px-4 py-1">
      <summary className={SUMMARY}>Decisões em aberto que afetam os números ({decisions.length})</summary>
      <ul className="flex flex-col gap-2 pb-3">
        {decisions.map((decision) => (
          <li key={decision.decisionId} className={MUTED}>
            <strong>{decision.decisionId}</strong> · {decision.scope}: {decision.summary}
          </li>
        ))}
      </ul>
    </details>
  )
}
