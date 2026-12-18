import { useEffect, useState } from 'react'
import { homeMeiItems, periodLabel, type MeiObligations } from '../../finance/meiObligations'
import type { FinanceService } from '../../finance/types'

export function MeiItemBadge({ reminder, overdue }: { reminder: boolean; overdue: boolean }) {
  return <span className={'rounded-md px-2 py-1 text-xs font-bold ' +
    (reminder ? 'hm-badge-action' : overdue ? 'hm-badge-attention text-[var(--hm-risk)]' : 'hm-badge-attention')}>
    {reminder ? 'Lembrete' : 'Obrigação'}
  </span>
}

export function MeiHomeNotice({ companyId, query, onOpen, onSessionExpired }: {
  companyId: string
  query: NonNullable<FinanceService['queryMeiObligations']>
  onOpen: () => void
  onSessionExpired: () => void
}) {
  const [data, setData] = useState<MeiObligations | null>(null)
  useEffect(() => {
    let active = true
    void query(companyId, { home: true }).then(result => {
      if (!active) return
      setData(result.ok ? result.data : null)
      if (!result.ok && result.code === 'session_expired') onSessionExpired()
    })
    return () => { active = false }
  }, [companyId, query, onSessionExpired])
  if (data?.companyId !== companyId || !data.items.length) return null
  return <section className="hm-surface mb-4 grid min-w-0 gap-2 rounded-2xl p-4 text-sm" aria-label="Pendências do MEI">
    <ul className="grid gap-2">
      {homeMeiItems(data.items, data.businessDate).map(item => <li
        key={JSON.stringify([item.kind, item.period, item.referenceId])} className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
        <MeiItemBadge reminder={item.kind === 'reminder'} overdue={item.dueOn < data.businessDate} />
        <span>{item.title} · {periodLabel(item.period)}</span>
      </li>)}
    </ul>
    <a href="#mei-obligations" className="flex min-h-11 w-fit items-center font-semibold underline"
      onClick={event => { event.preventDefault(); onOpen() }}>Abrir central de obrigações</a>
  </section>
}
