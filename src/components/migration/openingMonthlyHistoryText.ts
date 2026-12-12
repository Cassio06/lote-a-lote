import type { OpeningMonthlyHistoryProof } from '../../migration'

/** `2025-01` → `01/2025`. A entrada já foi validada pelo contrato; o resto passa sem alteração. */
export function formatCompetenceMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  return match ? `${match[2]}/${match[1]}` : month
}

/** `11 meses a partir de 01/2025`, no singular quando for um só. */
export function describeMonthlyHistoryWindow(
  proof: Extract<OpeningMonthlyHistoryProof, { status: 'available' }>,
): string {
  const months = proof.monthCount === 1 ? '1 mês' : `${proof.monthCount} meses`
  return `${months} a partir de ${formatCompetenceMonth(proof.windowFromMonth)}`
}
