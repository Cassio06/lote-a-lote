import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { makeKitSale, makeSaleLine } from './adjustmentTestFixtures'
import type { LoadView, OriginalSaleView } from './adjustmentTypes'
import { OriginalSaleHistoryPanel } from './OriginalSaleHistoryPanel'

function Harness({
  sale,
  initial = [],
  onContinue = vi.fn(),
  onRetry = vi.fn(),
  lockedReason,
}: {
  readonly sale: LoadView<OriginalSaleView>
  readonly initial?: readonly string[]
  readonly onContinue?: (ids: readonly string[]) => void
  readonly onRetry?: () => void
  readonly lockedReason?: string
}) {
  const [selected, setSelected] = useState<readonly string[]>(initial)
  return (
    <OriginalSaleHistoryPanel
      sale={sale}
      selectedLineIds={selected}
      onSelectionChange={setSelected}
      onRetry={onRetry}
      onContinue={onContinue}
      lockedReason={lockedReason}
    />
  )
}

const ready = (data: OriginalSaleView = makeKitSale()): LoadView<OriginalSaleView> => ({ status: 'ready', data })

describe('OriginalSaleHistoryPanel · estados de leitura', () => {
  it('anuncia o carregamento sem mostrar dados parciais', () => {
    render(<Harness sale={{ status: 'loading' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Carregando a venda original…')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('mostra o estado vazio com texto próprio', () => {
    render(<Harness sale={{ status: 'empty', message: 'Venda não encontrada.' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Venda não encontrada.')
  })

  it('mostra erro de leitura e oferece nova tentativa', async () => {
    const onRetry = vi.fn()
    render(<Harness sale={{ status: 'error', message: 'Sem conexão com o servidor.' }} onRetry={onRetry} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Sem conexão com o servidor.')
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe('OriginalSaleHistoryPanel · venda original e kit', () => {
  it('preserva a venda original e mostra histórico, centavos rateados e custo sem inventar zero', () => {
    render(<Harness sale={ready()} />)

    expect(screen.getByRole('heading', { name: 'Venda original V-0001' })).toBeInTheDocument()
    expect(screen.getByText(/A venda original fica como está/)).toBeInTheDocument()
    expect(screen.getByText('Valor cobrado').nextElementSibling).toHaveTextContent('R$ 2.500,01')

    const history = screen.getByRole('list', { name: 'Histórico da venda original' })
    expect(within(history).getAllByRole('listitem')).toHaveLength(3)
    expect(within(history).getByText('Reaproveitado da reserva')).toBeInTheDocument()

    const first = screen.getByRole('checkbox', { name: /GPU RTX 4070 Teste/ }).closest('label')!
    expect(within(first).getByText('R$ 1.200,01')).toBeInTheDocument()

    const second = screen.getByRole('checkbox', { name: /Placa-mãe B650 Teste/ }).closest('label')!
    expect(within(second).getByText('Não apurado')).toBeInTheDocument()
    expect(within(second).queryByText(/R\$ 0,00/)).toBeNull()

    const third = screen.getByRole('checkbox', { name: /Memória 32 GB Teste/ }).closest('label')!
    expect(third).toHaveTextContent('zero confirmado')
  })

  it('bloqueia linhas já devolvidas e explica o motivo', () => {
    render(<Harness sale={ready()} />)
    const returned = screen.getByRole('checkbox', { name: /Memória 32 GB Teste/ })
    expect(returned).toBeDisabled()
    expect(returned).toHaveAccessibleDescription('Esta unidade já foi devolvida e está em avaliação.')
  })

  it('seleciona linhas pelo teclado e informa a contagem', async () => {
    const user = userEvent.setup()
    const onContinue = vi.fn()
    render(<Harness sale={ready()} onContinue={onContinue} />)

    expect(screen.getByText('Nenhuma unidade selecionada.')).toBeInTheDocument()
    const review = screen.getByRole('button', { name: 'Revisar devolução' })
    expect(review).toBeDisabled()

    screen.getByRole('checkbox', { name: /GPU RTX 4070 Teste/ }).focus()
    await user.keyboard(' ')
    expect(screen.getByText('1 de 3 unidades selecionadas.')).toBeInTheDocument()

    await user.click(review)
    expect(onContinue).toHaveBeenCalledWith(['linha-1'])
  })

  it('seleciona todas as disponíveis sem incluir a linha bloqueada e permite limpar', async () => {
    const user = userEvent.setup()
    const onContinue = vi.fn()
    render(<Harness sale={ready()} onContinue={onContinue} />)

    await user.click(screen.getByRole('button', { name: 'Selecionar todas as disponíveis' }))
    expect(screen.getByRole('checkbox', { name: /GPU/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Placa-mãe/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Memória/ })).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Revisar devolução' }))
    expect(onContinue).toHaveBeenCalledWith(['linha-1', 'linha-2'])

    await user.click(screen.getByRole('button', { name: 'Limpar seleção' }))
    expect(screen.getByText('Nenhuma unidade selecionada.')).toBeInTheDocument()
  })

  it('ignora ids selecionados que deixaram de ser elegíveis', () => {
    render(<Harness sale={ready()} initial={['linha-3']} />)
    expect(screen.getByText('Nenhuma unidade selecionada.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisar devolução' })).toBeDisabled()
  })

  it('trava a seleção quando há uma confirmação pendente', () => {
    render(<Harness sale={ready()} initial={['linha-1']} lockedReason="Há um estorno com resultado incerto." />)
    expect(screen.getByText('Há um estorno com resultado incerto.')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /GPU/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Revisar devolução' })).toBeDisabled()
  })

  it('não oferece "selecionar todas" para venda de uma só linha', () => {
    const single = makeKitSale({ isKit: false, lines: [makeSaleLine()] })
    render(<Harness sale={ready(single)} />)
    expect(screen.queryByRole('button', { name: /Selecionar todas/ })).toBeNull()
    expect(screen.getByText('Unidade da venda')).toBeInTheDocument()
  })

  it('mostra aviso quando a venda não tem linhas nem histórico', () => {
    render(<Harness sale={ready(makeKitSale({ lines: [], history: [] }))} />)
    expect(screen.getByText('Esta venda não tem linhas para devolver.')).toBeInTheDocument()
    expect(screen.getByText('Ainda não há outros fatos registrados além da venda.')).toBeInTheDocument()
  })
})
