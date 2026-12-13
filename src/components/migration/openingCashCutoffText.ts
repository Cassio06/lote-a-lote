import { formatBrlCents } from '../../domain/acquisitions'
import type { OpeningCashCutoffContext } from '../../migration'

function entriesLabel(count: number): string {
  return count === 1 ? '1 lançamento' : `${count} lançamentos`
}

/** Resumo em uma frase, para a ciência da confirmação. Zero aparece explícito. */
export function describeCashCutoff(
  context: Pick<OpeningCashCutoffContext, 'entryCount' | 'inflowsCents' | 'outflowsCents'>,
): string {
  return `${entriesLabel(context.entryCount)} de caixa, entradas ${formatBrlCents(context.inflowsCents)} e saídas ${formatBrlCents(context.outflowsCents)}`
}
