import type {
  MigrationCompetenceSummary,
  MigrationConflictKind,
  MigrationExpenseRowDisposition,
  MigrationExpenseRowOutcomeStatus,
  MigrationRowReviewState,
  MigrationSalesRowDisposition,
  MigrationSalesRowOutcomeStatus,
  LegacyExpenseBaseKind,
  LegacyExpenseInputMode,
} from '../../migration'

export type ReviewTone = 'gain' | 'attention' | 'action' | 'neutral'

export const REVIEW_STATE_LABELS: Readonly<Record<MigrationRowReviewState, { label: string; tone: ReviewTone }>> = {
  ready_to_confirm: { label: 'Pronta para confirmar', tone: 'gain' },
  revised_ready: { label: 'Revisada e pronta', tone: 'gain' },
  zero_confirmation_required: { label: 'Falta confirmar o zero', tone: 'attention' },
  pending_review: { label: 'Fica em revisão', tone: 'action' },
  validation_error: { label: 'Corrigir antes de confirmar', tone: 'attention' },
  conflict_unresolved: { label: 'Decidir o conflito', tone: 'attention' },
  already_existing_same_origin: { label: 'Origem já importada', tone: 'action' },
  excluded_from_selection: { label: 'Fora da seleção', tone: 'neutral' },
  ignored: { label: 'Será ignorada', tone: 'neutral' },
  pending_decision_blocked: { label: 'Operação indisponível', tone: 'attention' },
}

export const SALES_OUTCOME_LABELS: Readonly<Record<MigrationSalesRowOutcomeStatus, string>> = {
  confirmed_legacy_sale: 'Gravada no histórico legado',
  already_processed_same_origin: 'Origem já importada: nada duplicado',
  kept_in_review: 'Mantida em revisão',
  ignored: 'Ignorada',
  not_selected: 'Fora da seleção',
  blocked_conflict: 'Bloqueada por conflito',
  blocked_validation: 'Bloqueada por validação',
  blocked_pending_decision: 'Bloqueada: decisão pendente',
}

export const EXPENSE_OUTCOME_LABELS: Readonly<Record<MigrationExpenseRowOutcomeStatus, string>> = {
  confirmed_legacy_expense: 'Gravada no histórico legado',
  already_processed_same_origin: 'Origem já importada: nada duplicado',
  kept_in_review: 'Mantida em revisão',
  ignored: 'Ignorada',
  not_selected: 'Fora da seleção',
  blocked_conflict: 'Bloqueada por conflito',
  blocked_validation: 'Bloqueada por validação',
  blocked_pending_decision: 'Bloqueada: decisão pendente',
}

export const SALES_DISPOSITION_LABELS: Readonly<
  Record<Exclude<MigrationSalesRowDisposition, 'ongoing_operation_link_pending_decision'>, string>
> = {
  confirm_legacy_sale: 'Confirmar no histórico legado',
  keep_in_review: 'Manter em revisão (sem efeito)',
  ignore: 'Ignorar esta linha',
}

export const EXPENSE_DISPOSITION_LABELS: Readonly<Record<MigrationExpenseRowDisposition, string>> = {
  confirm_legacy_expense: 'Confirmar no histórico legado',
  keep_in_review: 'Manter em revisão (sem efeito)',
  ignore: 'Ignorar esta despesa',
}

export const EXPENSE_MODE_LABELS: Readonly<Record<LegacyExpenseInputMode, string>> = {
  fixed_amount: 'Valor fixo em R$',
  percentage_of_base: 'Percentual sobre uma base',
  percentage_with_confirmed_override: 'Percentual, com o valor em R$ confirmado por mim',
}

export const EXPENSE_BASE_LABELS: Readonly<Record<LegacyExpenseBaseKind, string>> = {
  selected_sales_revenue: 'Receita das vendas selecionadas',
  sheet_calculated_revenue: 'Receita recalculada da aba',
  sheet_control_revenue: 'Receita do TOTAL da planilha',
  manual_confirmed_base: 'Valor-base digitado por mim',
}

/** Bases oferecidas na interface. A receita das vendas selecionadas muda a cada edição e não é oferecida. */
export const OFFERED_EXPENSE_BASES: readonly LegacyExpenseBaseKind[] = [
  'sheet_calculated_revenue',
  'sheet_control_revenue',
  'manual_confirmed_base',
]

export const CONFLICT_KIND_LABELS: Readonly<Record<MigrationConflictKind, string>> = {
  exact_origin_already_confirmed: 'Mesma origem já importada',
  similar_cross_file_record: 'Registro parecido em outro arquivo',
  concurrent_session_conflict: 'Alteração concorrente no servidor',
}

export const CONFLICT_SCOPE_LABELS = {
  existing_record: 'Registro já confirmado na empresa',
  intra_batch_cross_file: 'Outro arquivo selecionado neste lote',
  existing_and_intra_batch: 'Registro confirmado e outro arquivo deste lote',
} as const

export function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}

export function competenceSummaryLabel(item: MigrationCompetenceSummary): string {
  if (item.precision === 'unknown' || item.competenceYear === null) {
    return 'Sem mês de referência'
  }
  const month = String(item.competenceMonth ?? 1).padStart(2, '0')
  return `${month}/${item.competenceYear}${item.precision === 'month_only' ? ' · mês, sem dia' : ''}`
}
