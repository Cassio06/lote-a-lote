const BUTTON_BASE =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold cursor-pointer disabled:cursor-default disabled:opacity-50'

export const PRIMARY_BUTTON = `${BUTTON_BASE} bg-[var(--hm-action)] text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)]`

export const SECONDARY_BUTTON = `${BUTTON_BASE} border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]`

export const ATTENTION_BUTTON = `${BUTTON_BASE} border border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)] text-[var(--hm-attention)]`

export const FIELD =
  'min-h-11 w-full min-w-0 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] aria-[invalid=true]:border-[var(--hm-attention)]'

export const FIELD_LABEL = 'text-xs font-semibold text-[var(--hm-text)]'

/** Tabela no desktop; cada linha vira cartão empilhado até 640 px. */
export const TABLE = 'w-full min-w-0 border-collapse text-left'
export const THEAD = 'sr-only sm:not-sr-only sm:table-header-group'
export const TH = 'px-3 py-2 text-xs font-medium text-[var(--hm-text-muted)] sm:border-b sm:border-[var(--hm-border)]'
export const TBODY = 'flex flex-col gap-3 sm:table-row-group'
export const TR = 'hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-4 sm:table-row sm:rounded-none sm:bg-transparent sm:p-0 sm:[&>td]:border-b sm:[&>td]:border-[var(--hm-border)]'
export const TD = 'min-w-0 sm:table-cell sm:px-3 sm:py-3 sm:align-top'

/** Vencimento destacado: vermelho quando vencida; âmbar quando vence em até 7 dias. Só apresentação. */
export function dueTone(
  obligation: { readonly isOverdue: boolean; readonly dueDate: string | null; readonly status: string },
  businessDate: string,
): 'overdue' | 'soon' | null {
  if (obligation.status === 'paid') return null
  if (obligation.isOverdue) return 'overdue'
  if (!obligation.dueDate) return null
  const days = (Date.parse(`${obligation.dueDate}T00:00:00Z`) - Date.parse(`${businessDate}T00:00:00Z`)) / 86_400_000
  return days >= 0 && days <= 7 ? 'soon' : null
}
