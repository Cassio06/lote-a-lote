import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import './ui.css'

type Tone = 'success' | 'error' | 'info'
type ToastMessage = { id: number; message: string; tone: Tone }
type ToastActions = { show: (message: string, tone?: Tone) => void }

const ToastContext = createContext<ToastActions | null>(null)

// O provedor e o hook compartilham este contexto privado.
// eslint-disable-next-line react-refresh/only-export-components
export function useToast(): ToastActions {
  const toast = useContext(ToastContext)
  if (!toast) throw new Error('useToast requer ToastProvider.')
  return toast
}

function ToastItem({ item, dismiss }: { item: ToastMessage; dismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(item.id), 4000)
    return () => window.clearTimeout(timer)
  }, [dismiss, item.id])

  return (
    <div className="hm-toast" data-tone={item.tone}>
      <span role={item.tone === 'error' ? 'alert' : undefined}>{item.message}</span>
      <button type="button" aria-label="Fechar aviso" onClick={() => dismiss(item.id)}>×</button>
    </div>
  )
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastMessage[]>([])
  const nextId = useRef(0)
  const show = useCallback((message: string, tone: Tone = 'info') => {
    const id = nextId.current++
    setItems((current) => [...current.slice(-2), { id, message, tone }])
  }, [])
  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])
  const actions = useMemo(() => ({ show }), [show])

  return (
    <ToastContext.Provider value={actions}>
      {children}
      <div className="hm-toast-stack" aria-live="polite" aria-relevant="additions text">
        {items.map((item) => <ToastItem key={item.id} item={item} dismiss={dismiss} />)}
      </div>
    </ToastContext.Provider>
  )
}
