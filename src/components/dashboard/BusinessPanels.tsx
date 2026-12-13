import { openingLines } from '../../analytics/openingEffects'
import { CHECK_CONFLICTS, PROVISIONAL_REASON, type MonthPart } from '../../analytics/bi04ReconciledMonths'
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
import { formatDay, metricFigure, moneyFigure, optionalMoneyFigure, plural, positionFigure } from './dashboardModel'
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
  single_snapshot: 'Posição líquida',
}

/** Posição empresarial D-23: uma única base de estoque e lacunas sempre à vista. */
export function BusinessPositionPanel({ position }: { readonly position: Bi04BusinessPositionSection }) {
  const net = position.netBusinessPosition
  const { receivables, payables, note } = position.separateOpeningSnapshots
  return (
    <Card
      id="hm-dash-position"
      title="Posição empresarial"
      description={`Em ${formatDay(position.positionDate)}: estoque a custo, sem bens pessoais.`}
      actions={net.status !== 'available' && <span className={`${BADGE} hm-badge-attention`}>Total incompleto</span>}
    >
      {net.status === 'available' ? (
        <div>
          <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Posição líquida</p>
          <FigureValue figure={positionFigure(net)} size="large" />
        </div>
      ) : (
        <ul aria-label="Motivos do total incompleto" className="flex list-disc flex-col gap-1 pl-5">
          {position.coverageGaps.map((gap) => (
            <li key={gap.component} className={MUTED}>
              <strong>{GAP_LABELS[gap.component]}</strong> — {gap.message}
            </li>
          ))}
        </ul>
      )}
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 lg:grid-cols-3">
        {COMPONENT_LABELS.map(([key, label]) => (
          <Fact key={key} label={label} figure={positionFigure(position.components[key])} />
        ))}
        {position.openingRemaining && <>
          <Fact label="Abertura ainda a receber" figure={optionalMoneyFigure(position.openingRemaining.receivable, 'incomplete_position_components')} />
          <Fact label="Abertura ainda a pagar" figure={optionalMoneyFigure(position.openingRemaining.payable, 'incomplete_position_components')} />
        </>}
      </dl>
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
        <Fact label="Ativos conhecidos" figure={optionalMoneyFigure(position.knownGrossAssetsSubtotalCents, 'incomplete_position_components')} />
        <Fact label="Obrigações conhecidas" figure={optionalMoneyFigure(position.knownLiabilitiesSubtotalCents, 'incomplete_position_components')} />
      </dl>
      {receivables || payables ? (
        <div className={TILE}>
          <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">Valores originais da abertura</p>
          <p className="text-sm break-words text-[var(--hm-text)] tabular-nums">
            {receivables ? `A receber em ${formatDay(receivables.referenceDate)}: ${formatBrlCents(receivables.amountCents)}` : 'Sem saldo a receber de abertura'}
            {' · '}
            {payables ? `A pagar em ${formatDay(payables.referenceDate)}: ${formatBrlCents(payables.amountCents)}` : 'Sem saldo a pagar de abertura'}
          </p>
          <p className={MUTED}>{note}</p>
        </div>
      ) : null}
      <p className={MUTED}>Fotografias patrimoniais históricas após o MVP.</p>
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
  history: 'Histórico',
  transition: 'Mês de transição',
  blocked_by_overlap_or_coverage: 'Bloqueado por sobreposição ou cobertura',
  blocked_no_confirmed_opening: 'Sem abertura confirmada',
}

function Part({ title, data }: { title: string; data: MonthPart | null }) {
  return (
    <div className="min-w-0 space-y-1 rounded-xl border border-[var(--hm-border)] p-3 text-sm">
      <h4 className="font-semibold">{title}</h4>
      {!data ? <p className={MUTED}>Sem registros</p> : (
        <>
          <p className={MUTED}>{data.count} fatos · {data.expenseCount} despesas</p>
          {([['Receita', data.revenue], ['Custo', data.cost], ['Lucro', data.profit], ['Despesas gerais', data.expenses]] as const)
            .map(([name, value]) => (
              <p className="flex flex-wrap justify-between gap-x-2" key={name}>
                <span>{name}</span>
                <span className="break-all tabular-nums">
                  {value === null ? 'Sem dados' : formatBrlCents(value)}
                  {data.missing && value !== null && (name === 'Lucro' || name === 'Custo') ? ' parcial' : ''}
                </span>
              </p>
            ))}
        </>
      )}
    </div>
  )
}

export function StraddlingNotice({ straddling }: { readonly straddling: Bi04StraddlingCompetenceHighlight }) {
  return (
    <Notice tone="attention" role="note">
      {monthLabel(straddling.competenceKey)} é o mês de transição. O consolidado combina o histórico até
      {' '}{formatDay(straddling.referenceDate)} e a operação posterior ao corte.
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
      {reconciled.blockingGaps.map((gap) => <Notice key={gap.code} tone="attention" role="note">{gap.message}</Notice>)}
      {reconciled.persistedProof ? <p className={MUTED}>Histórico até {formatDay(reconciled.persistedProof.referenceDate)} inclusive. Depois do corte, apenas lançamentos do aplicativo.</p> : null}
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
          <p className={MUTED}>Caixa, giro e venda da coorte usam apenas dados operacionais.</p>
        </>
      ) : (
        <EmptyNote>Nenhum valor consolidado pode ser calculado com as provas atuais.</EmptyNote>
      )}
      {reconciled.snapshotFreshness === 'live' ? (
        <>
          <p className={MUTED}>Melhor mês por lucro entre meses fechados e completos — {reconciled.bestMonths.map((key) => monthLabel(key)).join(', ') || 'Sem mês elegível'}</p>
          <ul aria-label="Situação de cada competência no consolidado" className="flex flex-col gap-4">
            {reconciled.months.map((month) => (
              <li key={month.competenceKey} data-competence={month.competenceKey} className={`${TILE} gap-3 [overflow-wrap:anywhere]`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</h3>
                  {month.isStraddlingCompetence ? <span className={`${BADGE} hm-badge-action`}>Mês de transição</span> : null}
                  {month.status !== 'transition' && <span className={MUTED}>{MONTH_STATUS_LABELS[month.status]}</span>}
                </div>
                <div className={month.isStraddlingCompetence ? 'grid gap-2 sm:grid-cols-2' : ''}>
                  {month.zone !== 'after_cutoff' && <Part title="Histórico" data={month.history} />}
                  {month.zone !== 'before_cutoff' && <Part title="Operação" data={month.operation} />}
                </div>
                {month.deduplicatedLinkedCount > 0 && <p className={MUTED}>Vendas vinculadas contadas uma vez — {month.deduplicatedLinkedCount}</p>}
                {month.events.map((message, i) => <p key={i} className={MUTED}>{message}</p>)}
                {month.missing > 0 && <Notice tone="attention" role="note">Lucro parcial. Fatos sem custo conhecido — {month.missing}.</Notice>}
                {month.conflicts.length ? (
                  <Notice tone="attention" role="note">
                    <strong>{plural(month.conflicts.length, 'conflito', 'conflitos')} em {monthLabel(month.competenceKey)}. Total bloqueado.</strong>
                    {month.conflicts.map((message) => <p key={message}>{message}</p>)}
                    <p>{CHECK_CONFLICTS}</p>
                  </Notice>
                ) : (
                  <>
                    <dl className="grid min-w-0 grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-4">
                      <Fact label="Receita do mês" figure={metricFigure(month.netRevenue)} />
                      <Fact label="Custo do mês" figure={metricFigure(month.recognizedCost)} />
                      <Fact label="Lucro do mês" figure={metricFigure(month.realizedProfit)} />
                      {openingLines(month.openingEffects).map(line => (
                        <Fact key={line.key} label={line.label} figure={moneyFigure(line.amount)} />
                      ))}
                      <Fact label={month.provisional ? 'Resultado provisório' : 'Resultado após despesas gerais'} figure={metricFigure(month.result)} />
                    </dl>
                    {month.provisional && <p className={MUTED}>{PROVISIONAL_REASON}</p>}
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <ul aria-label="Situação de cada competência no consolidado" className={MUTED}>
          {reconciled.months.map((month) => (
            <li key={month.competenceKey}><span>{monthLabel(month.competenceKey)}</span> · {MONTH_STATUS_LABELS[month.status]}</li>
          ))}
        </ul>
      )}
      {reconciled.hasConfirmedOpening
        ? <h3 className="font-semibold">Auditoria da abertura, separada do cálculo mensal</h3> : null}
      {reconciled.monthlyHistoryIntegrity ? <MonthlyHistoryIntegrityPanel integrity={reconciled.monthlyHistoryIntegrity} /> : null}
      {reconciled.monthlySalesValues ? <MonthlySalesValuesPanel values={reconciled.monthlySalesValues} /> : null}
      {reconciled.precutoffExpenses ? <PrecutoffExpensesPanel review={reconciled.precutoffExpenses} /> : null}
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
