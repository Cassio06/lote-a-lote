import './dialogTestSetup'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ReconciliationPanel, type ReconciliationPanelProps } from './ReconciliationPanel'

function setup(props: Partial<ReconciliationPanelProps> = {}) {
  const handlers = { onCheck: vi.fn(), onResend: vi.fn(), onAbandon: vi.fn() }
  render(
    <ReconciliationPanel
      operationLabel="Estorno gerencial"
      startedAt="2026-12-11T15:30:00Z"
      activity="idle"
      facts={[
        { label: 'Saldo a cancelar', value: 'R$ 500,00' },
        { label: 'Reembolso', value: 'R$ 500,00', note: '02/05/2026' },
      ]}
      {...handlers}
      {...props}
    />,
  )
  return handlers
}

describe('ReconciliationPanel', () => {
  it('leva o foco ao título e mostra a tentativa e a prévia', () => {
    setup()
    expect(screen.getByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    expect(screen.getByText(/Estorno gerencial · tentativa de/)).toBeInTheDocument()
    expect(screen.getByText('Saldo a cancelar').nextElementSibling).toHaveTextContent('R$ 500,00')
    expect(screen.getByRole('status')).toHaveTextContent('Ainda não há resultado definitivo desta tentativa.')
  })

  it('aciona verificar, reenviar e cancelar pelos callbacks injetados', async () => {
    const user = userEvent.setup()
    const handlers = setup()
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    await user.click(screen.getByRole('button', { name: 'Reenviar mesma tentativa' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    const dialog = within(screen.getByRole('alertdialog'))
    expect(handlers.onAbandon).not.toHaveBeenCalled()
    expect(dialog.getByRole('button', { name: 'Voltar' })).toHaveFocus()
    await user.click(dialog.getByRole('button', { name: 'Voltar' }))
    expect(handlers.onAbandon).not.toHaveBeenCalled()
    const trigger = screen.getByRole('button', { name: 'Cancelar tentativa anterior' })
    expect(trigger).toHaveFocus()
    await user.click(trigger)
    await user.click(dialog.getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(handlers.onCheck).toHaveBeenCalledTimes(1)
    expect(handlers.onResend).toHaveBeenCalledTimes(1)
    expect(handlers.onAbandon).toHaveBeenCalledTimes(1)
  })

  it('sem prévia não oferece reenvio e explica o motivo', () => {
    setup({ facts: undefined, onResend: undefined })
    expect(screen.getByText('Prévia indisponível.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reenviar mesma tentativa' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Verificar no servidor' })).toBeEnabled()
  })

  it.each([
    ['checking', 'Consultando o servidor…'],
    ['resending', 'Reenviando a mesma tentativa…'],
    ['abandoning', 'Cancelando a tentativa…'],
  ] as const)('em %s trava as três ações e anuncia o andamento', (activity, text) => {
    setup({ activity })
    expect(screen.getByRole('status')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Verificar no servidor' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reenviar mesma tentativa' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar tentativa anterior' })).toBeDisabled()
  })

  it('mostra o resultado da última consulta quando ainda sem desfecho', () => {
    setup({ detail: 'O servidor ainda não registrou esta tentativa.' })
    expect(screen.getByRole('status')).toHaveTextContent('O servidor ainda não registrou esta tentativa.')
  })
})
