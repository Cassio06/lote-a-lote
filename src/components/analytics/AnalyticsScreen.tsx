/**
 * Entrada da tela de Inteligência no App: resolve o dia de negócio no fuso cadastrado da empresa
 * (com o fallback `America/Sao_Paulo` do backend), nunca no fuso do computador, e repassa o resto
 * ao `AnalyticsSection`. O dia é fixado na montagem: a janela inicial não muda enquanto a tela
 * está aberta e uma consulta restaurada (`initialQuery`) tem prioridade sobre ela.
 */
import { useState } from 'react'
import type {
  Bi02AnalyticsService,
  Bi02RankingMetric,
  Bi02RankingQuery,
  Bi03AnalyticsService,
  CompetenceMonthKey,
} from '../../analytics'
import { loadPendingPeriodClosingCommandMarker } from '../../analytics/pendingPeriodClosingCommandStorage'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'
import { Bi03AcquisitionPerformancePanel, type Bi03PerformanceViewState } from './acquisition-performance'
import { hasPeriodClosingWriteSupport } from './pendingPeriodClosingController'
import { Bi02RankingsPanel } from './rankings'
import { GrowthSimulatorPanel } from './simulator/GrowthSimulatorPanel'
import type { RecentMonthsSummary } from './simulator/recentMonths'
import type { WarrantyCostReportReader } from '../../sales/warrantyCosts'
import { WarrantyCostReportPanel } from './WarrantyCostReportPanel'
import type { IncomeStatementReader } from '../../finance/incomeStatement'
import { IncomeStatementPanel } from './IncomeStatementPanel'
import type { MonthlyEquityReader } from '../../finance/monthlyEquity'
import { MonthlyEquityPanel } from './MonthlyEquityPanel'

const FALLBACK_SESSION_USER_SCOPE = '__session__'

function hasPendingMonthlyClosingFlow(
  service: AnalyticsSectionProps['service'],
  userId: string | undefined,
  companyId: string,
): boolean {
  if (!service || !hasPeriodClosingWriteSupport(service)) return false
  const effectiveUserId = userId?.trim() || FALLBACK_SESSION_USER_SCOPE
  return loadPendingPeriodClosingCommandMarker(effectiveUserId, companyId) !== null
}

export interface AnalyticsScreenProps extends Omit<AnalyticsSectionProps, 'businessDate'> {
  /** Fuso cadastrado da empresa (`companies.timezone`). */
  readonly timezone: string
  readonly rankingsService?: Bi02AnalyticsService | null
  readonly performanceService?: Bi03AnalyticsService | null
  readonly queryWarrantyCostReport?: WarrantyCostReportReader
  readonly queryIncomeStatement?: IncomeStatementReader
  readonly queryMonthlyEquity?: MonthlyEquityReader
  readonly initialRankingsQuery?: Bi02RankingQuery
  readonly initialRankingMetric?: Bi02RankingMetric
  readonly initialPerformanceView?: Bi03PerformanceViewState
  readonly openPerformanceOnMount?: boolean
  readonly onPerformanceViewChange?: (view: Bi03PerformanceViewState) => void
  readonly onOpenAcquisitionFromPerformance?: (acquisitionId: string) => void
}

export function AnalyticsScreen({
  timezone,
  rankingsService,
  performanceService,
  queryWarrantyCostReport,
  queryIncomeStatement,
  queryMonthlyEquity,
  initialRankingsQuery,
  initialRankingMetric,
  initialPerformanceView,
  openPerformanceOnMount = false,
  onPerformanceViewChange,
  onOpenAcquisitionFromPerformance,
  ...props
}: AnalyticsScreenProps) {
  const [businessDate] = useState(() => resolveCompanyBusinessDate(timezone))
  const performanceUserId = performanceService ? props.userId : undefined
  const initialView: 'monthly' | 'rankings' | 'performance' = hasPendingMonthlyClosingFlow(
    props.service,
    props.userId,
    props.companyId,
  )
    ? 'monthly'
    : openPerformanceOnMount && performanceUserId !== undefined
      ? 'performance'
      : initialRankingsQuery !== undefined && rankingsService != null
        ? 'rankings'
        : 'monthly'
  const [view, setView] = useState<'monthly' | 'income' | 'equity' | 'rankings' | 'performance' | 'simulator' | 'warranties'>(initialView)
  const [rankingsVisited, setRankingsVisited] = useState(initialView === 'rankings')
  const [performanceVisited, setPerformanceVisited] = useState(initialView === 'performance')
  const [simulatorVisited, setSimulatorVisited] = useState(false)
  const [warrantiesVisited, setWarrantiesVisited] = useState(false)
  const [incomeVisited, setIncomeVisited] = useState(false)
  const [incomeMonth, setIncomeMonth] = useState<CompetenceMonthKey | undefined>()
  const [equityVisited, setEquityVisited] = useState(false)
  const [recentSummary, setRecentSummary] = useState<RecentMonthsSummary | null>(null)

  const rankingsOpen = view === 'rankings' && rankingsService != null
  const performanceOpen = view === 'performance' && performanceUserId !== undefined
  const simulatorOpen = view === 'simulator'
  const warrantiesOpen = view === 'warranties' && queryWarrantyCostReport !== undefined
  const incomeOpen = view === 'income' && queryIncomeStatement !== undefined
  const equityOpen = view === 'equity' && queryMonthlyEquity !== undefined
  const monthlyOpen = !incomeOpen && !equityOpen && !rankingsOpen && !performanceOpen && !simulatorOpen && !warrantiesOpen
  const navButton =
    'min-h-11 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--hm-text-secondary)] aria-pressed:bg-[var(--hm-action-soft)] aria-pressed:text-[var(--hm-action-soft-text)]'

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <nav aria-label="Seções da Inteligência" className="mx-auto flex w-full flex-wrap gap-2">
        <button type="button" className={navButton} aria-pressed={monthlyOpen} onClick={() => setView('monthly')}>
          Visão mensal
        </button>
        {queryIncomeStatement && <button type="button" className={navButton} aria-pressed={incomeOpen}
          onClick={() => { setIncomeVisited(true); setView('income') }}>Resultado do mês</button>}
        {queryMonthlyEquity && <button type="button" className={navButton} aria-pressed={equityOpen}
          onClick={() => { setEquityVisited(true); setView('equity') }}>Patrimônio</button>}
        {rankingsService ? (
          <button
            type="button"
            className={navButton}
            aria-pressed={rankingsOpen}
            onClick={() => {
              setRankingsVisited(true)
              setView('rankings')
            }}
          >
            Rankings
          </button>
        ) : null}
        {performanceUserId ? (
          <button
            type="button"
            className={navButton}
            aria-pressed={performanceOpen}
            onClick={() => {
              setPerformanceVisited(true)
              setView('performance')
            }}
          >
            Desempenho das aquisições
          </button>
        ) : null}
        <button
          type="button"
          className={navButton}
          aria-pressed={simulatorOpen}
          onClick={() => {
            setSimulatorVisited(true)
            setView('simulator')
          }}
        >
          Simulador
        </button>
        {queryWarrantyCostReport && <button type="button" className={navButton} aria-pressed={warrantiesOpen}
          onClick={() => { setWarrantiesVisited(true); setView('warranties') }}>Garantias</button>}
      </nav>
      <div hidden={!monthlyOpen}>
        <AnalyticsSection {...props} businessDate={businessDate} onRecentMonthsChange={setRecentSummary}
          onOpenChecklistTarget={(target, month) => {
            if (target === 'income_statement' && queryIncomeStatement) {
              setIncomeMonth(month)
              setIncomeVisited(true)
              setView('income')
            } else {
              props.onOpenChecklistTarget?.(target, month)
            }
          }} />
      </div>
      {incomeVisited && queryIncomeStatement && <div hidden={!incomeOpen}>
        <IncomeStatementPanel key={incomeMonth} companyId={props.companyId} today={businessDate} initialMonth={incomeMonth}
          query={queryIncomeStatement} onSessionExpired={props.onSessionExpired} />
      </div>}
      {equityVisited && queryMonthlyEquity && <div hidden={!equityOpen}>
        <MonthlyEquityPanel companyId={props.companyId} today={businessDate}
          query={queryMonthlyEquity} onSessionExpired={props.onSessionExpired} />
      </div>}
      {rankingsVisited && rankingsService ? (
        <div hidden={!rankingsOpen}>
          <Bi02RankingsPanel
            userId={props.userId}
            companyId={props.companyId}
            service={rankingsService}
            businessDate={businessDate}
            initialQuery={initialRankingsQuery}
            initialMetric={initialRankingMetric}
            categoryOptions={props.categoryOptions}
            onSessionExpired={props.onSessionExpired}
          />
        </div>
      ) : null}
      {performanceVisited && performanceUserId && performanceService ? (
        <div hidden={!performanceOpen}>
          <Bi03AcquisitionPerformancePanel
            userId={performanceUserId}
            companyId={props.companyId}
            service={performanceService}
            initialView={initialPerformanceView}
            onViewChange={onPerformanceViewChange}
            onSessionExpired={props.onSessionExpired}
            onOpenAcquisition={onOpenAcquisitionFromPerformance}
          />
        </div>
      ) : null}
      {simulatorVisited ? (
        <div hidden={!simulatorOpen}>
          <GrowthSimulatorPanel recentSummary={recentSummary} />
        </div>
      ) : null}
      {warrantiesVisited && queryWarrantyCostReport && <div hidden={!warrantiesOpen}>
        <WarrantyCostReportPanel companyId={props.companyId} today={businessDate}
          query={queryWarrantyCostReport} onSessionExpired={props.onSessionExpired} />
      </div>}
    </div>
  )
}
