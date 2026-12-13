import type { Bi04MonthlyHistoryIntegrity } from '../../analytics'
import { monthLabel } from '../analytics/analyticsModel'
import { Notice } from '../analytics/analyticsUi'
import { MUTED, TILE } from './dashboardUi'
import {
  MONTHLY_HISTORY_NO_EFFECT_NOTE,
  MONTHLY_HISTORY_TITLE,
  describeMonthlyHistoryMonth,
  monthlyHistoryStatusText,
} from './monthlyHistoryIntegrityText'

const TITLE_ID = 'hm-dash-monthly-history-title'

/**
 * Diagnóstico compacto da base mensal gravada na abertura. Mostra se ela confere, mudou, está ausente
 * ou não pôde ser lida; nunca marca mês como conciliado e nunca mostra valor.
 */
export function MonthlyHistoryIntegrityPanel({ integrity }: { readonly integrity: Bi04MonthlyHistoryIntegrity }) {
  const text = monthlyHistoryStatusText(integrity)
  return (
    <section aria-labelledby={TITLE_ID} className="flex min-w-0 flex-col gap-2" data-integrity={integrity.status}>
      <h3 id={TITLE_ID} className="text-sm font-bold text-[var(--hm-text)]">
        {MONTHLY_HISTORY_TITLE}
      </h3>
      {text.tone === 'attention' ? (
        <Notice tone="attention" role="note">
          <strong>{text.headline}</strong> {text.detail}
        </Notice>
      ) : (
        <p className={`${TILE} text-sm text-[var(--hm-text)]`}>
          <strong>{text.headline}</strong> <span className={MUTED}>{text.detail}</span>
        </p>
      )}
      {integrity.months.length > 0 ? (
        <ul aria-label="Meses da base com mudança ou vínculo pendente" className="flex flex-col gap-1.5">
          {integrity.months.map((month) => (
            <li key={month.competenceKey} className={`${TILE} !flex-row flex-wrap items-baseline justify-between gap-x-3`}>
              <span className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</span>
              <span className={MUTED}>{describeMonthlyHistoryMonth(month)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className={MUTED}>{MONTHLY_HISTORY_NO_EFFECT_NOTE}</p>
    </section>
  )
}
