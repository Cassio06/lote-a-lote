/**
 * Conferência em andamento, por empresa e mês, enquanto a sessão durar: seguir um atalho da lista
 * e voltar não pode perder a justificativa já digitada. As atestações não são guardadas.
 */
const PREFIX = 'lote-a-lote:closing-draft:'

export interface ClosingDraft {
  readonly open: boolean
  readonly note: string
}

const EMPTY: ClosingDraft = { open: false, note: '' }

export function readClosingDraft(key: string): ClosingDraft {
  try {
    const raw = JSON.parse(window.sessionStorage.getItem(PREFIX + key) ?? 'null') as Partial<ClosingDraft> | null
    return raw ? { open: raw.open === true, note: typeof raw.note === 'string' ? raw.note : '' } : EMPTY
  } catch {
    return EMPTY
  }
}

export function saveClosingDraft(key: string, patch: Partial<ClosingDraft>): void {
  try {
    window.sessionStorage.setItem(PREFIX + key, JSON.stringify({ ...readClosingDraft(key), ...patch }))
  } catch {
    // Sem armazenamento, o rascunho vale só enquanto a tela estiver aberta.
  }
}

export function removeClosingDraft(key: string): void {
  try {
    window.sessionStorage.removeItem(PREFIX + key)
  } catch {
    // Nada a remover sem armazenamento.
  }
}

export function clearClosingDrafts(): void {
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(PREFIX)) window.sessionStorage.removeItem(key)
    }
  } catch {
    // Nada a limpar sem armazenamento.
  }
}
