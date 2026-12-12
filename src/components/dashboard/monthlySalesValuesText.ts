import {
  BI04_SOURCE_UNAVAILABLE_LABELS,
  type Bi04MonthlySalesValues,
} from '../../analytics'
import { plural } from './dashboardModel'

export const MONTHLY_SALES_VALUES_TITLE = 'Apuração mensal de vendas'
export const MONTHLY_SALES_VALUES_SCOPE_BADGE = 'Só vendas · antes do corte'

/** Vale para todo estado: a apuração é por mês, só de vendas, e nunca entra em total. */
export const MONTHLY_SALES_VALUES_SCOPE_NOTE =
  'Cada mês é apurado sozinho, só com vendas inteiras anteriores ao corte. Não inclui despesas, patrimônio nem caixa, não soma meses e não altera os totais do consolidado.'

export interface MonthlySalesValuesStatusText {
  readonly tone: 'neutral' | 'attention'
  readonly headline: string
  readonly detail: string
}

export function monthlySalesValuesStatusText(values: Bi04MonthlySalesValues): MonthlySalesValuesStatusText {
  switch (values.status) {
    case 'ready': {
      if (values.months.length === 0) {
        return {
          tone: 'neutral',
          headline: 'Nenhum mês inteiro anterior ao corte neste período.',
          detail: 'Escolha um período que inclua meses antes do corte para ver a apuração.',
        }
      }
      const parts = [
        plural(values.candidateMonthCount, 'mês apurado', 'meses apurados'),
        `${values.noDataMonthCount} sem registros`,
        plural(values.blockedMonthCount, 'bloqueado', 'bloqueados'),
      ]
      return {
        tone: 'neutral',
        headline: `${parts.join(' · ')}.`,
        detail: 'Só aparece valor onde as duas fontes não deixam ambiguidade.',
      }
    }
    case 'proof_unverified':
      return {
        tone: 'attention',
        headline: 'A prova da base mensal não está verificada.',
        detail: 'Sem ela, nenhum valor mensal de vendas é mostrado.',
      }
    case 'read_unavailable': {
      const reason = values.unreadableReason
      const label =
        reason === null
          ? null
          : reason === 'inconsistent_response'
            ? 'resposta incoerente do servidor'
            : BI04_SOURCE_UNAVAILABLE_LABELS[reason].toLowerCase()
      return {
        tone: 'attention',
        headline: 'Não foi possível apurar as vendas mensais agora.',
        detail: label ? `Motivo: ${label}.` : 'Tente novamente mais tarde.',
      }
    }
  }
}
