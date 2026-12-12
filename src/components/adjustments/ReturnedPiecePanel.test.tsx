import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { makeReturnedPiece } from './adjustmentTestFixtures'
import type { LoadView, OperationView, ReturnedPieceView } from './adjustmentTypes'
import { ReturnedPiecePanel } from './ReturnedPiecePanel'

function setup(
  piece: LoadView<ReturnedPieceView>,
  operation: OperationView = { status: 'idle' },
  extra: Partial<React.ComponentProps<typeof ReturnedPiecePanel>> = {},
) {
  const handlers = {
    onRetry: vi.fn(),
    onOpenInspection: vi.fn(),
    onReturnToAvailable: vi.fn(),
    onStartDisposal: vi.fn(),
    onReloadPiece: vi.fn(),
  }
  render(<ReturnedPiecePanel piece={piece} operation={operation} {...handlers} {...extra} />)
  return handlers
}

const ready = (overrides: Partial<ReturnedPieceView> = {}): LoadView<ReturnedPieceView> => ({
  status: 'ready',
  data: makeReturnedPiece(overrides),
})

describe('ReturnedPiecePanel · leitura', () => {
  it('anuncia carregamento, vazio e erro com nova tentativa', async () => {
    const { rerender } = render(
      <ReturnedPiecePanel piece={{ status: 'loading' }} operation={{ status: 'idle' }} onRetry={vi.fn()} onReturnToAvailable={vi.fn()} />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Carregando a peça devolvida…')

    rerender(<ReturnedPiecePanel piece={{ status: 'empty' }} operation={{ status: 'idle' }} onRetry={vi.fn()} onReturnToAvailable={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('Nenhuma peça devolvida em avaliação.')

    const onRetry = vi.fn()
    rerender(
      <ReturnedPiecePanel piece={{ status: 'error', message: 'Falha de rede.' }} operation={{ status: 'idle' }} onRetry={onRetry} onReturnToAvailable={vi.fn()} />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Falha de rede.')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('mostra a peça em avaliação com ciclo, inspeção e custo do ciclo', () => {
    setup(ready())
    expect(screen.getByRole('heading', { name: 'GPU RTX 4070 Teste' })).toBeInTheDocument()
    expect(screen.getByText('Devolvido p/ inspeção')).toBeInTheDocument()
    expect(screen.getByText('Avaliação registrada')).toBeInTheDocument()
    expect(screen.getByText('Ciclo 2')).toBeInTheDocument()
    expect(screen.getByText('Venda original V-0001')).toBeInTheDocument()
    expect(screen.getByText('Base herdada da venda').nextElementSibling).toHaveTextContent('R$ 650,00')
    expect(screen.getByText('Gastos diretos do ciclo').nextElementSibling).toHaveTextContent('R$ 40,00')
    expect(screen.getByText('Custo total').nextElementSibling).toHaveTextContent('R$ 690,00')
  })

  it('mantém custo desconhecido como não apurado, nunca como R$ 0,00', () => {
    setup(ready({ baseCostCents: null, totalCostCents: null }))
    expect(screen.getByText('Base herdada da venda').nextElementSibling).toHaveTextContent('Custo não apurado')
    expect(screen.getByText('Custo total').nextElementSibling).toHaveTextContent('Custo não apurado')
    expect(screen.getByText('Custo total').nextElementSibling).not.toHaveTextContent('R$')
    expect(screen.getByText(/custo do novo ciclo continua desconhecido/)).toBeInTheDocument()
  })

  it('distingue zero confirmado de ausência', () => {
    setup(ready({ cycleDirectCostCents: parseMoneyCents(0) }))
    expect(screen.getByText('Gastos diretos do ciclo').nextElementSibling).toHaveTextContent('R$ 0,00 · zero confirmado')
  })
})

describe('ReturnedPiecePanel · retorno ao disponível', () => {
  it('exige uma confirmação explícita e leva o foco a ela', async () => {
    const user = userEvent.setup()
    const handlers = setup(ready())
    await user.click(screen.getByRole('button', { name: 'Voltar ao disponível' }))

    expect(handlers.onReturnToAvailable).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Liberar GPU RTX 4070 Teste para venda?' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Voltar ao disponível' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Confirmar retorno ao disponível' }))
    expect(handlers.onReturnToAvailable).toHaveBeenCalledWith(makeReturnedPiece())
  })

  it('permite desistir da confirmação', async () => {
    const user = userEvent.setup()
    const handlers = setup(ready())
    await user.click(screen.getByRole('button', { name: 'Voltar ao disponível' }))
    await user.click(screen.getByRole('button', { name: 'Ainda não' }))
    expect(screen.queryByRole('button', { name: 'Confirmar retorno ao disponível' })).toBeNull()
    expect(handlers.onReturnToAvailable).not.toHaveBeenCalled()
  })

  it('bloqueia o retorno quando a avaliação não permite e mostra o motivo', () => {
    setup(
      ready({
        canReturnToAvailable: false,
        blockedReason: 'A avaliação ainda está em andamento.',
        inspection: { status: 'in_progress' },
      }),
    )
    const button = screen.getByRole('button', { name: 'Voltar ao disponível' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(/avaliação ainda está em andamento/)
    expect(screen.getByText('Avaliação em andamento')).toBeInTheDocument()
  })

  it('aciona avaliação e descarte pelos callbacks injetados', async () => {
    const user = userEvent.setup()
    const handlers = setup(ready({ inspection: { status: 'not_started' }, canReturnToAvailable: false }))
    await user.click(screen.getByRole('button', { name: 'Iniciar avaliação' }))
    await user.click(screen.getByRole('button', { name: 'Descartar peça' }))
    expect(handlers.onOpenInspection).toHaveBeenCalledTimes(1)
    expect(handlers.onStartDisposal).toHaveBeenCalledTimes(1)
  })

  it('omite botões cujos callbacks não foram fornecidos', () => {
    render(<ReturnedPiecePanel piece={ready()} operation={{ status: 'idle' }} onRetry={vi.fn()} onReturnToAvailable={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /avaliação/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Descartar peça' })).toBeNull()
  })

  it('não oferece ações quando a peça já está disponível', () => {
    setup(ready({ status: 'available' }))
    expect(screen.getByText('Disponível')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Voltar ao disponível' })).toBeNull()
  })
})

describe('ReturnedPiecePanel · gravação', () => {
  it('trava as ações enquanto grava', () => {
    setup(ready(), { status: 'saving' })
    expect(screen.getByText('Gravando… aguarde a resposta do servidor.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Gravando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar peça' })).toBeDisabled()
  })

  it('conflito de versão oferece recarregar e impede nova confirmação', async () => {
    const user = userEvent.setup()
    const handlers = setup(ready(), { status: 'version_conflict' })
    expect(screen.getByRole('alert')).toHaveTextContent('A peça mudou depois desta revisão.')
    expect(screen.getByRole('button', { name: 'Voltar ao disponível' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Carregar versão atual' }))
    expect(handlers.onReloadPiece).toHaveBeenCalledTimes(1)
  })

  it('resultado incerto bloqueia repetir e falha definitiva mostra o motivo', () => {
    const { unmount } = render(
      <ReturnedPiecePanel piece={ready()} operation={{ status: 'uncertain' }} onRetry={vi.fn()} onReturnToAvailable={vi.fn()} />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Resultado incerto.')
    expect(screen.getByRole('button', { name: 'Voltar ao disponível' })).toBeDisabled()
    unmount()

    setup(ready(), { status: 'failed', message: 'A peça já foi liberada.' })
    expect(within(screen.getByRole('alert')).getByText('A peça já foi liberada.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Voltar ao disponível' })).toBeEnabled()
  })

  it('mostra o sucesso e esconde as ações', () => {
    setup(ready(), { status: 'done', message: 'Peça disponível para venda.' })
    expect(screen.getByText('Peça disponível para venda.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Voltar ao disponível' })).toBeNull()
  })
})

describe('ReturnedPiecePanel · sem retorno direto ao disponível', () => {
  it('omite o botão de retorno e promove a avaliação a ação principal', async () => {
    const handlers = setup(ready({ canReturnToAvailable: false }), { status: 'idle' }, { onReturnToAvailable: undefined })
    expect(screen.queryByRole('button', { name: 'Voltar ao disponível' })).not.toBeInTheDocument()
    const inspect = screen.getByRole('button', { name: /avaliação/i })
    await userEvent.setup().click(inspect)
    expect(handlers.onOpenInspection).toHaveBeenCalledTimes(1)
    expect(handlers.onReturnToAvailable).not.toHaveBeenCalled()
  })
})
