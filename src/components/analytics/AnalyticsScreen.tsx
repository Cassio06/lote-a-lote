/**
 * Entrada da tela de Inteligência no App: resolve o dia de negócio no fuso cadastrado da empresa
 * (com o fallback `America/Sao_Paulo` do backend), nunca no fuso do computador, e repassa o resto
 * ao `AnalyticsSection`. O dia é fixado na montagem: a janela inicial não muda enquanto a tela
 * está aberta e uma consulta restaurada (`initialQuery`) tem prioridade sobre ela.
 */
import { useState } from 'react'
import type { Bi02AnalyticsService, Bi03AnalyticsService } from '../../analytics'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'
import { Bi03AcquisitionPerformancePanel, type Bi03PerformanceViewState } from './acquisition-performance'
import { Bi02RankingsPanel } from './rankings'

export interface AnalyticsScreenProps extends Omit<AnalyticsSectionProps, 'businessDate'> {
  /** Fuso cadastrado da empresa (`companies.timezone`). */
  readonly timezone: string
  readonly rankingsService?: Bi02AnalyticsService | null
  readonly performanceService?: Bi03AnalyticsService | null
  readonly initialPerformanceView?: Bi03PerformanceViewState
  readonly openPerformanceOnMount?: boolean
  readonly onPerformanceViewChange?: (view: Bi03PerformanceViewState) => void
  readonly onOpenAcquisitionFromPerformance?: (acquisitionId: string) => void
}

export function AnalyticsScreen({
  timezone,
  rankingsService,
  performanceService,
  initialPerformanceView,
  openPerformanceOnMount = false,
  onPerformanceViewChange,
  onOpenAcquisitionFromPerformance,
  ...props
}: AnalyticsScreenProps) {
  const [businessDate] = useState(() => resolveCompanyBusinessDate(timezone))
  const [view, setView] = useState<'monthly' | 'rankings' | 'performance'>(
    openPerformanceOnMount ? 'performance' : 'monthly',
  )
  const [rankingsVisited, setRankingsVisited] = useState(false)
  const [performanceVisited, setPerformanceVisited] = useState(openPerformanceOnMount)

  const performanceUserId = performanceService ? props.userId : undefined
  if (!rankingsService && !performanceUserId) return <AnalyticsSection {...props} businessDate={businessDate} />

  const rankingsOpen = view === 'rankings' && rankingsService != null
  const performanceOpen = view === 'performance' && performanceUserId !== undefined
  const monthlyOpen = !rankingsOpen && !performanceOpen
  const navButton =
    'min-h-11 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--hm-text-secondary)] aria-pressed:bg-[var(--hm-action-soft)] aria-pressed:text-[var(--hm-action-soft-text)]'

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <nav aria-label="Seções da Inteligência" className="mx-auto flex w-full max-w-6xl flex-wrap gap-2">
        <button type="button" className={navButton} aria-pressed={monthlyOpen} onClick={() => setView('monthly')}>
          Visão mensal
        </button>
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
      </nav>
      <div hidden={!monthlyOpen}>
        <AnalyticsSection {...props} businessDate={businessDate} />
      </div>
      {rankingsVisited && rankingsService ? (
        <div hidden={!rankingsOpen}>
          <Bi02RankingsPanel
            userId={props.userId}
            companyId={props.companyId}
            service={rankingsService}
            businessDate={businessDate}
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
    </div>
  )
}
