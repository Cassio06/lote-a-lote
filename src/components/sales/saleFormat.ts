import { formatBrlCents } from '../../domain/acquisitions'
import type { SaleCostCompleteness, SignedMoneyCents } from '../../domain/sales'

/** Competência gerencial no formato mês/ano; vem sempre da data de entrega. */
export function formatCompetence(year: number, month: number): string {
  return `${String(month).padStart(2, '0')}/${year}`
}

/** Lucro ausente nunca vira zero. */
export function formatProfit(profitCents: SignedMoneyCents | null): string {
  return formatBrlCents(profitCents, 'Indisponível')
}

export function describeProfitGap(
  completeness: SaleCostCompleteness,
  unknownCount: number,
  itemCount: number,
): string | undefined {
  if (completeness === 'complete') return undefined
  return `${unknownCount} de ${itemCount} ${itemCount === 1 ? 'unidade' : 'unidades'} sem custo conhecido`
}
