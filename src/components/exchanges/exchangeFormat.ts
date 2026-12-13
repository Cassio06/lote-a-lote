import { formatBrlCents } from '../../domain/acquisitions'
import type { AggregateMoneyCents, MoneyCents } from '../../domain/contracts'
import type {
  EXCHANGE_SCOPE_GUARD_LABELS,
  ExchangeBootKind,
  ExchangePendingDecisionId,
  ExchangeScopeGuardIssue,
} from '../../domain/exchanges'
import type { SignedMoneyCents } from '../../domain/sales'

/** Competência gerencial no formato mês/ano; vem sempre da entrega da revenda. */
export function formatCompetence(year: number, month: number): string {
  return `${String(month).padStart(2, '0')}/${year}`
}

/** Participação em basis points (`10000` = 100,00%), sem ponto flutuante. */
export function formatBasisPoints(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100)
  const frac = String(Math.abs(basisPoints % 100)).padStart(2, '0')
  return `${whole},${frac}%`
}

/** Diferença com sinal explícito: o zero nunca ganha sinal. */
export function formatDifference(cents: SignedMoneyCents | AggregateMoneyCents): string {
  const formatted = formatBrlCents(cents)
  return cents > 0 ? `+${formatted}` : formatted
}

/** Lucro ausente nunca vira zero. */
export function formatProfit(profit: SignedMoneyCents | MoneyCents | AggregateMoneyCents | null): string {
  return formatBrlCents(profit, 'Indisponível')
}

export function describeBoot(kind: ExchangeBootKind, amount: MoneyCents): string {
  return kind === 'received_now' ? `Volta de ${formatBrlCents(amount)}` : 'Sem volta'
}

/** Decisões pendentes citadas por uma lista de bloqueios, sem repetição. */
export function pendingDecisionsOf(issues: readonly ExchangeScopeGuardIssue[]): readonly string[] {
  return [
    ...new Set(
      issues.flatMap((issue) => (issue.pendingDecisionId ? [issue.pendingDecisionId] : [])),
    ),
  ]
}

/**
 * Fluxos fora do recorte aprovado, listados sem ação: servem de orientação e não de atalho.
 */
export const PENDING_FLOWS: readonly {
  readonly reason: keyof typeof EXCHANGE_SCOPE_GUARD_LABELS
  readonly decision: ExchangePendingDecisionId
  readonly title: string
}[] = [
  {
    reason: 'boot_paid_pending_decision',
    decision: 'D-22',
    title: 'Volta paga pelo negócio',
  },
  {
    reason: 'boot_deferred_pending_d07',
    decision: 'D-07',
    title: 'Volta a receber depois',
  },
  {
    reason: 'multi_origin_pending_d07',
    decision: 'D-07',
    title: 'Unidades de aquisições distintas',
  },
  {
    reason: 'unknown_origin_acquisition_for_multi_exchange_pending_d07',
    decision: 'D-07',
    title: 'Várias unidades sem aquisição vinculada',
  },
  {
    reason: 'unknown_origin_cost_pending_decision',
    decision: 'D-07',
    title: 'Unidade com custo de origem pendente',
  },
  {
    reason: 'boot_exceeds_origin_cost_pending_d07',
    decision: 'D-07',
    title: 'Volta maior que o custo de origem',
  },
  {
    reason: 'shared_exchange_expense_pending_d05_d07',
    decision: 'D-07',
    title: 'Despesas compartilhadas na troca',
  },
  {
    reason: 'post_confirmation_adjustment_pending_d07',
    decision: 'D-07',
    title: 'Correção depois de confirmar a troca',
  },
]

export function describeExchangeRestriction(message: string): string {
  return message
    .replace(/ \(aguarda complementos de D-\d{2}\)/g, '')
    .replace(/ aguarda definição de composição de capital e tratamento em D-07\/D-22\./g, ' ainda depende de definição de como registrar o valor pago.')
    .replace(/ aguard(?:a|am) [^.]*\bD-\d{2}[^.]*\./g, ' ainda depende de definição.')
    .replace(/ não está fechada no recorte aprovado\./g, ' ainda está indisponível.')
}
