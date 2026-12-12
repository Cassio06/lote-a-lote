/** Classes e utilitários de exibição compartilhados pelos painéis da BI-01. */
export const ROW_CLASS = 'hm-surface-subtle flex min-w-0 flex-col gap-1.5 rounded-xl p-3.5'
export const SMALL_TEXT = 'text-xs break-words text-[var(--hm-text-secondary)]'

/** Identificadores longos aparecem abreviados; o completo fica no `title` e no rótulo falado. */
export function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…` : id
}
