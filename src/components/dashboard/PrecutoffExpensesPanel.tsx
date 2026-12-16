import { useState } from 'react'
import {
  BI04_SOURCE_UNAVAILABLE_LABELS,
  type Bi04ExpenseReviewMonth,
  type Bi04LegacyExpenseRecord,
  type Bi04OperationalExpenseRecord,
  type Bi04PrecutoffExpensesRead,
  type Bi04SourceInput,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { monthLabel } from '../analytics/analyticsModel'
import { Notice } from '../analytics/analyticsUi'
import { formatDay } from './dashboardModel'
import { MUTED, TILE } from './dashboardUi'

type ReviewedExpense = Bi04LegacyExpenseRecord | Bi04OperationalExpenseRecord
type ExpenseSource = Bi04ExpenseReviewMonth['legacy'] | Bi04ExpenseReviewMonth['operational']

function expenseDate(expense: ReviewedExpense): string {
  if ('competenceDate' in expense) return formatDay(expense.competenceDate)
  return expense.businessDate ? formatDay(expense.businessDate) : 'Somente o mês informado'
}

function ExpenseSourceList({ title, source }: { readonly title: string; readonly source: ExpenseSource }) {
  return (
    <div className={TILE}>
      <h4 className="text-sm font-semibold text-[var(--hm-text)]">{title}</h4>
      {source.subtotalCents === null ? (
        <p className={MUTED}>Sem despesas nesta fonte</p>
      ) : (
        <p className="text-sm text-[var(--hm-text)] tabular-nums">
          {source.count} {source.count === 1 ? 'despesa' : 'despesas'} · {formatBrlCents(source.subtotalCents)}
        </p>
      )}
      {source.records.length ? (
        <ul aria-label={title} className="divide-y divide-[var(--hm-border)]">
          {source.records.map((expense) => (
            <li key={expense.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 break-words text-sm text-[var(--hm-text)]">{expense.label}</span>
              <span className="font-semibold text-[var(--hm-text)] tabular-nums">{formatBrlCents(expense.amountCents)}</span>
              <span className={`${MUTED} basis-full`}>
                {expenseDate(expense)}
                {'counterpartyName' in expense && expense.counterpartyName ? ` · ${expense.counterpartyName}` : ''}
                {expense.recordedAfterOpening ? ' · Registrada depois da abertura' : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {source.omittedRecordCount > 0 ? (
        <p className={MUTED}>Exibindo {source.records.length} de {source.count}. O subtotal inclui todas as despesas da fonte.</p>
      ) : null}
    </div>
  )
}

function ExpenseCandidates({ month }: { readonly month: Bi04ExpenseReviewMonth }) {
  const { candidates } = month
  if (candidates.totalCount === 0) return <p className={MUTED}>Nenhuma correspondência sugerida neste mês.</p>

  return (
    <div className={TILE}>
      <h4 className="text-sm font-semibold text-[var(--hm-text)]">Possíveis correspondências</h4>
      <ul aria-label="Correspondências pendentes" className="divide-y divide-[var(--hm-border)]">
        {candidates.items.map((candidate) => {
          const legacy = month.legacy.records.find((record) => record.id === candidate.legacyExpenseId)
          const operational = month.operational.records.find((record) => record.id === candidate.obligationId)
          return (
            <li key={`${candidate.legacyExpenseId}:${candidate.obligationId}`} className="flex min-w-0 flex-col gap-1 py-2">
              <p className="break-words text-sm text-[var(--hm-text)]">
                Planilha: {legacy ? `${legacy.label} · ${expenseDate(legacy)}` : 'despesa fora da lista de detalhes'}
              </p>
              <p className="break-words text-sm text-[var(--hm-text)]">
                Aplicativo: {operational ? `${operational.label} · ${expenseDate(operational)}` : 'despesa fora da lista de detalhes'}
              </p>
              <p className={MUTED}>
                {candidate.reasons.map((reason) => reason === 'same_amount' ? 'Mesmo valor' : 'Mesmo rótulo').join(' · ')}
                {' · Pendente de conferência'}
              </p>
            </li>
          )
        })}
      </ul>
      {candidates.omittedCount > 0 ? (
        <p className={MUTED}>Exibindo {candidates.items.length} de {candidates.totalCount} correspondências sugeridas.</p>
      ) : null}
    </div>
  )
}

export function PrecutoffExpensesPanel({ review }: { readonly review: Bi04SourceInput<Bi04PrecutoffExpensesRead> }) {
  const [selectedMonth, setSelectedMonth] = useState('')
  const data = review.status === 'loaded' ? review.data : null
  const month = data?.months.find(({ competenceKey }) => competenceKey === selectedMonth)
    ?? data?.months.findLast((item) => item.legacy.count > 0 || item.operational.count > 0)
    ?? data?.months.at(-1)
  return (
    <section aria-labelledby="hm-dash-precutoff-expenses" className="flex min-w-0 flex-col gap-2">
      <h3 id="hm-dash-precutoff-expenses" className="text-sm font-bold text-[var(--hm-text)]">Conferência de despesas antes do corte</h3>
      <p className={MUTED}>Registros atuais de cada fonte. As sugestões exigem conferência e os subtotais ficam fora do lucro.</p>
      {review.status === 'unavailable' ? (
        <Notice tone="attention" role="note">{BI04_SOURCE_UNAVAILABLE_LABELS[review.reason]}</Notice>
      ) : null}
      {data?.status === 'no_opening' ? <p className={MUTED}>Aguardando a confirmação da abertura.</p> : null}
      {data?.status === 'no_eligible_months' ? <p className={MUTED}>Nenhum mês inteiro anterior ao corte neste período.</p> : null}
      {data?.straddlingMonth?.withinRequestedWindow ? (
        <p className={MUTED}>{monthLabel(data.straddlingMonth.competenceKey)} fica fora da conferência porque contém a data de corte.</p>
      ) : null}
      {month && data ? (
        <>
          <label className="flex grow flex-col gap-1 text-sm font-semibold text-[var(--hm-text)]">
            Mês a que as despesas pertencem
            <select
              className="min-h-11 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3"
              value={month.competenceKey}
              onChange={(event) => setSelectedMonth(event.target.value)}
            >
              {data.months.map(({ competenceKey }) => <option key={competenceKey} value={competenceKey}>{monthLabel(competenceKey)}</option>)}
            </select>
          </label>
          <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
            <ExpenseSourceList title="Despesas das planilhas" source={month.legacy} />
            <ExpenseSourceList title="Despesas do aplicativo" source={month.operational} />
          </div>
          <ExpenseCandidates month={month} />
        </>
      ) : null}
    </section>
  )
}
