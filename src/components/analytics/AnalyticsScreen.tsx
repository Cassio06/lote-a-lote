/**
 * Entrada da tela de Inteligência no App: resolve o dia de negócio no fuso cadastrado da empresa
 * (com o fallback `America/Sao_Paulo` do backend), nunca no fuso do computador, e repassa o resto
 * ao `AnalyticsSection`. O dia é fixado na montagem: a janela inicial não muda enquanto a tela
 * está aberta e uma consulta restaurada (`initialQuery`) tem prioridade sobre ela.
 */
import { useState } from 'react'
import type { Bi02AnalyticsService } from '../../analytics'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'
import { Bi02RankingsPanel } from './rankings'

export interface AnalyticsScreenProps extends Omit<AnalyticsSectionProps, 'businessDate'> {
  /** Fuso cadastrado da empresa (`companies.timezone`). */
  readonly timezone: string
  readonly rankingsService?: Bi02AnalyticsService | null
}

export function AnalyticsScreen({ timezone, rankingsService, ...props }: AnalyticsScreenProps) {
  const [businessDate] = useState(() => resolveCompanyBusinessDate(timezone))
  const [view, setView] = useState<'monthly' | 'rankings'>('monthly')
  const [rankingsVisited, setRankingsVisited] = useState(false)

  if (!rankingsService) return <AnalyticsSection {...props} businessDate={businessDate} />

  const rankingsOpen = view === 'rankings'
  const navButton =
    'min-h-11 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--hm-text-secondary)] aria-pressed:bg-[var(--hm-action-soft)] aria-pressed:text-[var(--hm-action-soft-text)]'

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <nav aria-label="Seções da Inteligência" className="mx-auto flex w-full max-w-6xl flex-wrap gap-2">
        <button type="button" className={navButton} aria-pressed={!rankingsOpen} onClick={() => setView('monthly')}>
          Visão mensal
        </button>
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
      </nav>
      <div hidden={rankingsOpen}>
        <AnalyticsSection {...props} businessDate={businessDate} />
      </div>
      {rankingsVisited ? (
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
    </div>
  )
}
