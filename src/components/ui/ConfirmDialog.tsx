import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import './ui.css'

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  tone: 'danger' | 'default'
  onConfirm: () => void
  onCancel: () => void
  busy?: boolean
  confirmDisabled?: boolean
}

export function ConfirmDialog({
  open, title, description, confirmLabel, cancelLabel, tone, onConfirm, onCancel, busy = false, confirmDisabled = false,
}: ConfirmDialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (!open) return
    const dialog = dialogRef.current!
    const trigger = document.activeElement
    dialog.showModal()
    cancelRef.current?.focus()
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy || undefined}
      className="hm-confirm-dialog"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id={titleId}>{title}</h2>
      <p id={descriptionId}>{description}</p>
      <div className="hm-confirm-actions">
        <button ref={cancelRef} type="button" aria-disabled={busy || undefined} onClick={() => { if (!busy) onCancel() }}>
          {cancelLabel}
        </button>
        <button type="button" data-tone={tone} disabled={busy || confirmDisabled} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  )
}

interface CancelAttemptButtonProps {
  readonly children: ReactNode
  readonly className: string
  readonly disabled: boolean
  readonly onConfirm: () => void
}

export function CancelAttemptButton({ children, className, disabled, onConfirm }: CancelAttemptButtonProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open ? (
        <ConfirmDialog
          open
          title="Cancelar a tentativa anterior?"
          description="Se a alteração ainda estiver pendente, ela será cancelada. Se já tiver sido gravada, o registro será mantido."
          confirmLabel="Confirmar cancelamento"
          cancelLabel="Voltar"
          tone="danger"
          confirmDisabled={disabled}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            if (disabled) return
            setOpen(false)
            onConfirm()
          }}
        />
      ) : null}
    </>
  )
}
