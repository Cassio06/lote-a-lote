import { useEffect, useRef, type ReactNode, type Ref } from 'react'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Notice } from './reservationUi'

interface ActionShellProps {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly locked: boolean
  readonly onClose: () => void
  readonly children: ReactNode
}

/** Área de uma ação aberta no detalhe. Continua montada durante a pendência para manter o rascunho. */
export function ActionShell({ id, title, note, locked, onClose, children }: ActionShellProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  return (
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2
            id={id}
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
          >
            {title}
          </h2>
          <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">{note}</p>
        </div>
        <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
          Fechar
        </button>
      </div>
      {locked ? (
        <Notice>
          Há uma confirmação pendente nesta empresa. Resolva-a no painel acima para registrar outra
          operação.
        </Notice>
      ) : (
        children
      )}
    </section>
  )
}

interface ReviewStepProps {
  readonly headingRef: Ref<HTMLHeadingElement>
  /** Os dados mudaram desde a revisão. */
  readonly stale: boolean
  readonly disabled: boolean
  readonly confirmLabel: string
  readonly onEdit: () => void
  readonly onConfirm: () => void
  readonly children: ReactNode
}

export function ReviewStep({
  headingRef,
  stale,
  disabled,
  confirmLabel,
  onEdit,
  onConfirm,
  children,
}: ReviewStepProps) {
  return (
    <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
      <h3 ref={headingRef} tabIndex={-1} className="text-sm font-bold text-[var(--hm-text)]">
        Revise antes de confirmar
      </h3>
      {stale ? (
        <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          Esta reserva mudou em outra operação. Volte, confira os valores e revise novamente.
        </p>
      ) : null}
      {children}
      <div className="flex flex-col-reverse gap-2 border-t border-[var(--hm-border)] pt-3 sm:flex-row sm:justify-end">
        <button type="button" onClick={onEdit} className={SECONDARY_BUTTON}>
          Editar dados
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={disabled || stale}
          className={PRIMARY_BUTTON}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}
