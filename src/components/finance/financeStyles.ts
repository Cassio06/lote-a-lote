const BUTTON_BASE =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold cursor-pointer disabled:cursor-default disabled:opacity-50'

export const PRIMARY_BUTTON = `${BUTTON_BASE} bg-[var(--hm-action)] text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)]`

export const SECONDARY_BUTTON = `${BUTTON_BASE} border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]`

export const ATTENTION_BUTTON = `${BUTTON_BASE} border border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)] text-[var(--hm-attention)]`

export const FIELD =
  'min-h-11 w-full min-w-0 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] aria-[invalid=true]:border-[var(--hm-attention)]'

export const FIELD_LABEL = 'text-xs font-semibold text-[var(--hm-text)]'
