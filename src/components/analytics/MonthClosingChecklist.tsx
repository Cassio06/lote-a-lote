import type { ClosingChecklistItem, ClosingChecklistTarget, CompetenceMonthKey } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { gapMessages, type IncomeStatementGaps } from '../../finance/incomeStatement'
import { SECONDARY_BUTTON } from '../finance/financeStyles'

export type OpenClosingChecklistTarget = (target: ClosingChecklistTarget, month: CompetenceMonthKey) => void

const GROUPS = [
  { status: 'block', label: 'Precisa resolver' },
  { status: 'attention', label: 'Vale conferir' },
  { status: 'ok', label: 'Tudo certo' },
] as const

const LABELS: Record<string, string> = {
  sales_cost: 'Vendas sem custo',
  purchase_allocation: 'Compras com custo a distribuir',
  purchase_cost: 'Compras sem custo definido',
  payables: 'Contas a pagar vencidas ou em aberto',
  das: 'DAS do mês',
  receivables: 'Contas a receber em aberto',
  expense_category: 'Despesas sem categoria',
  sale_invoice: 'Vendas sem situação da nota fiscal',
  expense_receipt: 'Despesas pagas sem comprovante',
  purchase_document: 'Compras sem nota ou comprovante',
  tax_reserve: 'Reserva de imposto',
  mei_revenue: 'Faturamento e limite do MEI',
  long_testing: 'Unidades em teste há mais de 30 dias',
  income_statement: 'Resultado do mês',
  opening_payables: 'Contas a pagar do saldo inicial',
  opening_receivables: 'Contas a receber do saldo inicial',
}

const TARGET_LABELS: Record<ClosingChecklistTarget, string> = {
  sales: 'Abrir Vendas',
  purchases: 'Abrir Aquisições',
  payables: 'Ver contas a pagar',
  das: 'Ver obrigações do MEI',
  receivables: 'Ver contas a receber',
  expenses: 'Ver despesas',
  expense_receipts: 'Ver comprovantes das despesas',
  tax_reserve: 'Ver reserva de imposto',
  mei_revenue: 'Ver limite do MEI',
  inventory: 'Abrir Estoque',
  income_statement: 'Abrir resultado do mês',
  opening: 'Ver saldos de abertura',
}

function amount(value: unknown) {
  return typeof value === 'string' && /^-?\d+$/.test(value) ? formatBrlCents(BigInt(value)) : null
}

function Details({ item }: { item: ClosingChecklistItem }) {
  const detail = item.detail
  if (!detail) return null
  if (item.key === 'das' && item.count > 0) {
    return <p>{detail.missing ? 'DAS ainda não cadastrado.' : 'DAS com pagamento pendente.'}</p>
  }
  if (item.key === 'tax_reserve' && item.count > 0) {
    return <p>Faltam {amount(detail.missingCents)} na reserva acumulada até o mês.</p>
  }
  if (item.key === 'mei_revenue') {
    const limit = amount(detail.limitCents)
    return <p>No mês {amount(detail.monthCents)} · No ano até o mês {amount(detail.yearCents)} · {limit ? `Limite ${limit}` : 'Limite do MEI indisponível'}</p>
  }
  if (item.key === 'income_statement') {
    const gaps = detail.gaps as IncomeStatementGaps
    const messages = gapMessages({ gaps })
    return (
      <>
        <p>{amount(detail.resultCents)}</p>
        {messages.length > 0 && <ul className="list-disc space-y-1 pl-4">
          {messages.map(message => <li key={message}>{message}</li>)}
        </ul>}
      </>
    )
  }
  return null
}

export function MonthClosingChecklist({ items, month, onOpenTarget }: {
  items: readonly ClosingChecklistItem[]
  month: CompetenceMonthKey
  onOpenTarget?: OpenClosingChecklistTarget
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {GROUPS.map(({ status, label }) => {
        const rows = items.filter(item => item.status === status)
        if (rows.length === 0) return null
        return (
          <section key={status} aria-label={label} className="hm-surface min-w-0 rounded-xl p-3">
            <h4 className={status === 'ok' ? 'font-semibold' : 'font-semibold text-[var(--hm-attention)]'}>{label}</h4>
            <ul className="mt-2 divide-y divide-[var(--hm-border)]">
              {rows.map(item => (
                <li key={item.key} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0 flex-1 basis-40 break-words">
                    <p className="text-sm font-semibold">{LABELS[item.key] ?? item.key} <span className="tabular-nums">· {item.count}</span></p>
                    <div className="text-xs text-[var(--hm-text-secondary)]"><Details item={item} /></div>
                  </div>
                  {onOpenTarget && <button type="button" className={`${SECONDARY_BUTTON} min-h-11 max-w-full whitespace-normal`}
                    onClick={() => onOpenTarget(item.target, month)}>
                    {TARGET_LABELS[item.target]}
                  </button>}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
