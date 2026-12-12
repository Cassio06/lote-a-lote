import {
  BI04_SOURCE_UNAVAILABLE_LABELS,
  type Bi04MonthlyHistoryChange,
  type Bi04MonthlyHistoryIntegrity,
  type Bi04MonthlyHistoryLinkNote,
  type Bi04MonthlyHistoryMonthDiagnostic,
} from '../../analytics'
import { monthLabel } from '../analytics/analyticsModel'
import { plural } from './dashboardModel'

export const MONTHLY_HISTORY_TITLE = 'Base mensal da abertura'

/** Vale para todo estado: o diagnóstico nunca concilia mês nem mexe em total. */
export const MONTHLY_HISTORY_NO_EFFECT_NOTE =
  'Esta verificação não concilia nenhum mês e não altera os totais do consolidado.'

const CHANGE_LABELS: Record<Bi04MonthlyHistoryChange, string> = {
  operational_changed: 'operações do aplicativo mudaram',
  legacy_changed: 'histórico legado mudou',
  links_changed: 'vínculos mudaram',
  month_added: 'mês novo na leitura atual',
  month_missing: 'mês ausente na leitura atual',
}

const LINK_NOTE_LABELS: Record<Bi04MonthlyHistoryLinkNote, string> = {
  pending_links: 'registros legados sem vínculo resolvido',
  ambiguous_review: 'revisão ambígua',
  coverage_incomplete: 'cobertura incompleta',
  cross_month_links: 'vínculo cruzando meses',
}

export function describeMonthlyHistoryMonth(month: Bi04MonthlyHistoryMonthDiagnostic): string {
  const parts = [
    ...month.changes.map((change) => CHANGE_LABELS[change]),
    ...month.linkNotes.map((note) =>
      note === 'pending_links'
        ? `${plural(month.unresolvedLegacyCount, 'registro legado', 'registros legados')} sem vínculo resolvido`
        : LINK_NOTE_LABELS[note],
    ),
  ]
  return parts.join('; ')
}

export function changedMonthsLabel(integrity: Bi04MonthlyHistoryIntegrity): string {
  return integrity.months
    .filter((month) => month.changes.length > 0)
    .map((month) => monthLabel(month.competenceKey))
    .join(', ')
}

function liveReadDetail(integrity: Bi04MonthlyHistoryIntegrity): string {
  const live = integrity.liveRead
  if (live?.reason === 'month_unreadable' && live.competenceKey) {
    return `O mês ${monthLabel(live.competenceKey)} não pôde ser lido agora.`
  }
  if (live?.reason === 'rows_before_attested_window') {
    return 'Há registros anteriores à janela gravada na confirmação.'
  }
  if (live?.status === 'empty') return 'A leitura atual não encontrou histórico mensal.'
  return 'A leitura atual não terminou.'
}

export interface MonthlyHistoryStatusText {
  readonly tone: 'neutral' | 'attention'
  readonly headline: string
  readonly detail: string
}

/** Texto de cada estado. Nada aqui diz "conciliado": só se a base gravada confere, mudou ou não pôde ser lida. */
export function monthlyHistoryStatusText(integrity: Bi04MonthlyHistoryIntegrity): MonthlyHistoryStatusText {
  switch (integrity.status) {
    case 'proof_unchanged': {
      const months = integrity.attestedMonthCount ?? 0
      const from = integrity.windowFromMonth ? ` a partir de ${monthLabel(integrity.windowFromMonth)}` : ''
      return {
        tone: 'neutral',
        headline: 'A base gravada na confirmação confere com a leitura atual.',
        detail: `${plural(months, 'mês', 'meses')}${from}. Só mostra que a base não mudou desde a abertura.`,
      }
    }
    case 'proof_changed': {
      const affected = changedMonthsLabel(integrity)
      const window = integrity.rowsBeforeWindowChanged ? ' A janela de meses também mudou.' : ''
      return {
        tone: 'attention',
        headline: 'O conteúdo da base mensal mudou depois da confirmação.',
        detail: `${affected ? `Meses afetados: ${affected}.` : 'Nenhum mês isolado explica a mudança.'}${window} Nenhum mês é liberado por esta verificação.`,
      }
    }
    case 'no_proof':
      return {
        tone: 'attention',
        headline: 'Esta abertura não tem prova mensal gravada.',
        detail: 'Aberturas anteriores à prova mensal, ou confirmadas sem histórico mensal, não a têm. Sem ela, nenhum mês é liberado.',
      }
    case 'opening_unavailable':
      return {
        tone: 'attention',
        headline: 'A leitura da prova mensal não encontrou a abertura.',
        detail: 'Não há base mensal para conferir agora.',
      }
    case 'digest_mismatch':
      return {
        tone: 'attention',
        headline: 'A prova mensal gravada não confere com o próprio resumo.',
        detail: 'Ela não pode ser usada como prova.',
      }
    case 'live_read_unavailable':
      return {
        tone: 'attention',
        headline: 'Não foi possível reler a base mensal atual.',
        detail: liveReadDetail(integrity),
      }
    case 'read_unavailable': {
      const reason = integrity.unreadableReason
      const label =
        reason === null
          ? null
          : reason === 'inconsistent_response'
            ? 'resposta incoerente do servidor'
            : BI04_SOURCE_UNAVAILABLE_LABELS[reason].toLowerCase()
      return {
        tone: 'attention',
        headline: 'Não foi possível verificar a base mensal agora.',
        detail: label ? `Motivo: ${label}.` : 'Tente novamente mais tarde.',
      }
    }
  }
}
