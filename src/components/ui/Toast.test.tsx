import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './Toast'

function ToastActions() {
  const { show } = useToast()
  return (
    <>
      <button onClick={() => {
        show('Primeiro')
        show('Salvo', 'success')
        show('Falha ao salvar', 'error')
        show('Último')
      }}>Exibir avisos</button>
    </>
  )
}

it('anuncia, empilha até três, fecha manualmente e expira após quatro segundos', () => {
  vi.useFakeTimers()
  try {
    const { container, unmount } = render(<ToastProvider><ToastActions /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Exibir avisos' }))
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!
    expect(within(region).queryByText('Primeiro')).not.toBeInTheDocument()
    expect(within(region).getAllByRole('button', { name: 'Fechar aviso' })).toHaveLength(3)
    expect(within(region).getByRole('alert')).toHaveTextContent('Falha ao salvar')
    fireEvent.click(within(region).getAllByRole('button', { name: 'Fechar aviso' })[0]!)
    expect(within(region).queryByText('Salvo')).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(3999))
    expect(within(region).getByText('Último')).toBeVisible()
    act(() => vi.advanceTimersByTime(1))
    expect(region).toBeEmptyDOMElement()
    unmount()
  } finally {
    vi.useRealTimers()
  }
})
