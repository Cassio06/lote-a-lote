import { addDaysToBusinessDate } from '../alerts/alertsModel'
import type { OpenPayables } from '../../finance/payables'

/** Contas em aberto vencidas ou que vencem em até 7 dias, com o DAS à parte. */
export function countPayables({ businessDate, items }: OpenPayables) {
  const through = addDaysToBusinessDate(businessDate, 7)
  const counts = { dasOverdue: 0, dasDue: 0, otherOverdue: 0, otherDue: 0 }
  for (const { dueDate, category } of items) {
    if (!dueDate || dueDate > through) continue
    const overdue = dueDate < businessDate
    if (category === 'das_mei') counts[overdue ? 'dasOverdue' : 'dasDue'] += 1
    else counts[overdue ? 'otherOverdue' : 'otherDue'] += 1
  }
  return counts
}
