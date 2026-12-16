import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'

it('abre com foco em Cancelar, trata Esc e confirma apenas enquanto disponível', () => {
  const onCancel = vi.fn()
  const onConfirm = vi.fn()
  const props = {
    title: 'Excluir lançamento?',
    description: 'A exclusão é permanente.',
    confirmLabel: 'Excluir',
    cancelLabel: 'Cancelar',
    tone: 'danger' as const,
    onCancel,
    onConfirm,
  }
  const view = (open: boolean, busy = false) => (
    <>
      <button type="button">Abrir confirmação</button>
      <ConfirmDialog {...props} open={open} busy={busy} />
    </>
  )
  const { container, rerender } = render(view(false))
  const dialog = container.querySelector('dialog')!
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false }
  const trigger = screen.getByRole('button', { name: 'Abrir confirmação' })
  trigger.focus()
  rerender(view(true))
  expect(screen.getByRole('alertdialog', { name: props.title, description: props.description })).toBe(dialog)
  const cancel = screen.getByRole('button', { name: 'Cancelar' })
  const confirm = screen.getByRole('button', { name: 'Excluir' })
  expect(cancel).toHaveFocus()
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(onCancel).toHaveBeenCalledOnce()
  fireEvent.click(confirm)
  expect(onConfirm).toHaveBeenCalledOnce()
  rerender(view(true, true))
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  fireEvent.click(cancel)
  expect(confirm).toBeDisabled()
  expect(onCancel).toHaveBeenCalledOnce()
  rerender(view(false))
  expect(trigger).toHaveFocus()
})
