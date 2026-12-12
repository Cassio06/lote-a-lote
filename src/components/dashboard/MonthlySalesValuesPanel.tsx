import {
  BI04_MONTHLY_SALES_BLOCK_LABELS,
  BI04_MONTHLY_SALES_NO_DATA_LABEL,
  type Bi04MonthlySalesValues,
  type Bi04MonthlySalesValuesMonthRead,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { monthLabel } from '../analytics/analyticsModel'
import { Notice } from '../analytics/analyticsUi'
import { BADGE, MUTED, TILE } from './dashboardUi'
import {
  MONTHLY_SALES_VALUES_SCOPE_BADGE,
  MONTHLY_SALES_VALUES_SCOPE_NOTE,
  MONTHLY_SALES_VALUES_TITLE,
  monthlySalesValuesStatusText,
} from './monthlySalesValuesText'

const TITLE_ID = 'hm-dash-monthly-sales-values-title'

function MonthFigures({ month }: { readonly month: Extract<Bi04MonthlySalesValuesMonthRead, { status: 'candidate' }> }) {
  const figures = [
    ['Receita líquida', month.netRevenueCents],
    ['Custo reconhecido', month.recognizedCostCents],
    ['Lucro de vendas', month.salesProfitCents],
  ] as const
  return (
    <dl className="grid min-w-0 grow grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-3">
      {figures.map(([label, cents]) => (
        <div key={label} className="flex min-w-0 flex-col">
          <dt className={MUTED}>{label}</dt>{' '}
          <dd className="text-sm font-bold tabular-nums text-[var(--hm-text)]">{formatBrlCents(cents)}</dd>
        </div>
      ))}
    </dl>
  )
}

function MonthRow({ month }: { readonly month: Bi04MonthlySalesValuesMonthRead }) {
  return (
    <li className={`${TILE} !flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1`} data-month-status={month.status}>
      <span className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</span>
      {month.status === 'candidate' ? (
        <MonthFigures month={month} />
      ) : (
        <span className={MUTED}>
          {month.status === 'no_data' ? BI04_MONTHLY_SALES_NO_DATA_LABEL : BI04_MONTHLY_SALES_BLOCK_LABELS[month.reason]}
        </span>
      )}
    </li>
  )
}

/**
 * Apuração de vendas dos meses pré-corte sem ambiguidade. Cada mês aparece sozinho, com o valor que o
 * servidor apurou ou com o motivo de não haver valor; nunca soma meses nem vira total do consolidado.
 */
export function MonthlySalesValuesPanel({ values }: { readonly values: Bi04MonthlySalesValues }) {
  const text = monthlySalesValuesStatusText(values)
  return (
    <section id="hm-dash-monthly-sales-values" aria-labelledby={TITLE_ID} className="flex min-w-0 flex-col gap-2" data-sales-values={values.status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={TITLE_ID} className="text-sm font-bold text-[var(--hm-text)]">
          {MONTHLY_SALES_VALUES_TITLE}
        </h3>
        <span className={`${BADGE} hm-badge-neutral`}>{MONTHLY_SALES_VALUES_SCOPE_BADGE}</span>
      </div>
      {text.tone === 'attention' ? (
        <Notice tone="attention" role="note">
          <strong>{text.headline}</strong> {text.detail}
        </Notice>
      ) : (
        <p className={`${TILE} text-sm text-[var(--hm-text)]`}>
          <strong>{text.headline}</strong> <span className={MUTED}>{text.detail}</span>
        </p>
      )}
      {values.status === 'ready' && values.months.length > 0 ? (
        <ul aria-label="Apuração de vendas por mês" className="flex flex-col gap-1.5">
          {values.months.map((month) => (
            <MonthRow key={month.competenceKey} month={month} />
          ))}
        </ul>
      ) : null}
      <p className={MUTED}>{MONTHLY_SALES_VALUES_SCOPE_NOTE}</p>
    </section>
  )
}
