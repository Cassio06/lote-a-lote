import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DisposalPanel } from './DisposalPanel'
import {
  BUSINESS_DATE,
  makeDisposalDraft,
  makeDisposalPiece,
  makeDisposalReview,
} from './adjustmentTestFixtures'
import type {
  DisposalDraftView,
  DisposalPieceView,
  DisposalReviewView,
  LoadView,
  OperationView,
  ReviewView,
} from './adjustmentTypes'

interface HarnessProps {
  readonly piece?: LoadView<DisposalPieceView>
  readonly review?: ReviewView<DisposalReviewView>
  readonly operation?: OperationView
  readonly initialDraft?: DisposalDraftView
  readonly onRequestReview?: (draft: DisposalDraftView) => void
  readonly onConfirm?: (review: DisposalReviewView) => void
  readonly onCancel?: () => void
  readonly onRetry?: () => void
  readonly onReloadPiece?: () => void
}

function Harness({
  piece = { status: 'ready', data: makeDisposalPiece() },
  review = { status: 'idle' },
  operation = { status: 'idle' },
  initialDraft = makeDisposalDraft(),
  onRequestReview = vi.fn(),
  onConfirm = vi.fn(),
  onCancel = vi.fn(),
  onRetry = vi.fn(),
  onReloadPiece,
}: HarnessProps) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <DisposalPanel
      piece={piece}
      businessDate={BUSINESS_DATE}
      draft={draft}
      onDraftChange={setDraft}
      review={review}
      operation={operation}
      onRetry={onRetry}
      onRequestReview={onRequestReview}
      onConfirm={onConfirm}
      onCancel={onCancel}
      onReloadPiece={onReloadPiece}
    />
  )
}

const ready = (overrides: Partial<DisposalReviewView> = {}): ReviewView<DisposalReviewView> => ({
  status: 'ready',
  result: makeDisposalReview(overrides),
})

const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!

describe('DisposalPanel · leitura da peça', () => {
  it('anuncia carregamento, vazio e erro de leitura', async () => {
    const onRetry = vi.fn()
    const { rerender } = render(<Harness piece={{ status: 'loading' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Carregando a peça…')

    rerender(<Harness piece={{ status: 'empty' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Nenhuma peça selecionada para descarte.')

    rerender(<Harness piece={{ status: 'error', message: 'Sem resposta.' }} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Sem resposta.')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('mostra a peça, o ciclo e o custo conhecido, e deixa claro que o caixa não muda', () => {
    render(<Harness />)
    expect(screen.getByRole('heading', { name: 'Descartar GPU RTX 4070 Teste' })).toBeInTheDocument()
    expect(screen.getByText('Ciclo 2')).toBeInTheDocument()
    expect(fact('Custo remanescente')).toHaveTextContent('R$ 650,00')
    expect(screen.getByText(/não cria saída nem entrada de caixa/)).toBeInTheDocument()
  })

  it('apresenta custo desconhecido como tal, sem R$ 0,00', () => {
    render(<Harness piece={{ status: 'ready', data: makeDisposalPiece({ remainingCostCents: null }) }} />)
    expect(fact('Custo remanescente')).toHaveTextContent('Custo desconhecido')
    expect(fact('Custo remanescente')).not.toHaveTextContent('R$')
    expect(screen.getByText(/perda fica sem valor apurado/)).toBeInTheDocument()
  })
})

describe('DisposalPanel · validação e pedido de revisão', () => {
  it('exige o motivo codificado e foca o campo', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeDisposalDraft({ reasonCode: '' })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Escolha o motivo do descarte.')
    const reason = screen.getByLabelText('Motivo do descarte')
    expect(reason).toHaveFocus()
    expect(reason).toHaveAttribute('aria-invalid', 'true')
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('exige descrição em "outro motivo" e respeita o limite da observação', async () => {
    const user = userEvent.setup()
    render(<Harness initialDraft={makeDisposalDraft({ reasonCode: 'other', reasonNote: '  ' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Descreva o motivo/)
    expect(screen.getByLabelText('Descreva o motivo')).toHaveFocus()
    expect(screen.getByLabelText('Descreva o motivo')).toHaveAttribute('maxlength', '240')
  })

  it('recusa data futura e data anterior à entrada do ciclo', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Harness initialDraft={makeDisposalDraft({ date: '2027-01-01' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
    expect(screen.getByRole('alert')).toHaveTextContent('A data do descarte não pode estar no futuro.')
    expect(screen.getByLabelText('Data do descarte')).toHaveFocus()
    unmount()

    render(<Harness initialDraft={makeDisposalDraft({ date: '2026-04-01' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/anterior à entrada do ciclo atual/)
  })

  it('pede a revisão com data e motivo codificado', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeDisposalDraft())
  })

  it('mostra cálculo em andamento e erro de revisão com nova tentativa', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    const { rerender } = render(<Harness review={{ status: 'loading' }} />)
    expect(screen.getByRole('button', { name: 'Calculando efeitos…' })).toBeDisabled()

    rerender(<Harness review={{ status: 'error', message: 'Falha ao calcular.' }} onRequestReview={onRequestReview} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Falha ao calcular.')
    await user.click(screen.getByRole('button', { name: 'Tentar revisar de novo' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeDisposalDraft())
  })
})

describe('DisposalPanel · efeito gerencial', () => {
  it('mostra perda gerencial conhecida, cobertura completa e permite confirmar', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const review = ready()
    render(<Harness review={review} onConfirm={onConfirm} />)

    expect(screen.getByRole('heading', { name: 'Resultado da revisão' })).toHaveFocus()
    expect(fact('Perda gerencial')).toHaveTextContent('R$ 650,00')
    expect(fact('Perda gerencial')).toHaveTextContent('Sem movimento de caixa')
    expect(fact('Cobertura do resultado')).toHaveTextContent('Completa')
    const effect = screen.getByRole('list', { name: /Efeitos: Revisão do descarte/ })
    expect(effect).toHaveTextContent('10/06/2026')
    expect(effect).toHaveTextContent('junho de 2026')
    expect(effect).toHaveTextContent('R$ 650,00')
    expect(effect).toHaveTextContent('Sem movimento de caixa')
    expect(screen.queryByRole('checkbox')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    expect(onConfirm).toHaveBeenCalledWith(review.status === 'ready' ? review.result : null)
  })

  it('com custo desconhecido exige ciência da perda sem valor e da cobertura parcial', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <Harness
        piece={{ status: 'ready', data: makeDisposalPiece({ remainingCostCents: null }) }}
        review={ready({
          remainingCostCents: null,
          coverage: 'partial',
          facts: [
            { key: 'loss', label: 'Perda gerencial', cents: null, emptyLabel: 'Perda sem valor apurado', note: 'Sem movimento de caixa' },
            { key: 'coverage', label: 'Cobertura do resultado', cents: null, text: 'Parcial' },
          ],
          effects: [
            {
              key: 'd1',
              kind: 'disposal_loss',
              label: 'Perda gerencial por descarte',
              effectiveDate: '2026-06-10',
              competenceMonth: '2026-06',
              amountCents: null,
              cashMovement: 'none',
            },
          ],
        })}
        onConfirm={onConfirm}
      />,
    )

    expect(fact('Perda gerencial')).toHaveTextContent('Perda sem valor apurado')
    expect(fact('Perda gerencial')).not.toHaveTextContent('R$ 0,00')
    expect(fact('Cobertura do resultado')).toHaveTextContent('Parcial')
    expect(screen.getByRole('list', { name: /Efeitos: Revisão do descarte/ })).toHaveTextContent('Não apurado')

    const confirm = screen.getByRole('button', { name: 'Confirmar descarte' })
    expect(confirm).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: /perda ficará sem valor apurado/ }))
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('custo zero confirmado aparece como zero e não exige ciência de custo desconhecido', () => {
    render(
      <Harness
        piece={{ status: 'ready', data: makeDisposalPiece({ remainingCostCents: parseMoneyCents(0) }) }}
        review={ready({
          remainingCostCents: parseMoneyCents(0),
          facts: [{ key: 'loss', label: 'Perda gerencial', cents: parseMoneyCents(0), note: 'Sem movimento de caixa' }],
        })}
      />,
    )
    expect(fact('Custo remanescente')).toHaveTextContent('R$ 0,00 · zero confirmado')
    expect(fact('Perda gerencial')).toHaveTextContent('R$ 0,00')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeEnabled()
  })

  it('invalida a ciência quando uma nova revisão chega', async () => {
    const user = userEvent.setup()
    const first = makeDisposalReview({ remainingCostCents: null, coverage: 'partial' })
    const second = makeDisposalReview({ remainingCostCents: null, coverage: 'partial' })
    const { rerender } = render(<Harness review={{ status: 'ready', result: first }} />)
    await user.click(screen.getByRole('checkbox', { name: /perda ficará sem valor apurado/ }))
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeEnabled()

    rerender(<Harness review={{ status: 'ready', result: second }} />)
    expect(screen.getByRole('checkbox', { name: /perda ficará sem valor apurado/ })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()
  })

  it('marca revisão desatualizada ao mudar a observação', async () => {
    const user = userEvent.setup()
    render(<Harness review={ready()} />)
    await user.type(screen.getByLabelText('Observação (opcional)'), 'nova informação')
    expect(screen.getByRole('alert')).toHaveTextContent('Revisão desatualizada.')
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()
  })

  it('bloqueios da revisão impedem a confirmação, como descarte incompatível', () => {
    render(<Harness review={ready({ blockers: ['A peça tem reserva ativa e não pode ser descartada.'] })} />)
    expect(screen.getByRole('list', { name: 'Bloqueios da revisão' })).toHaveTextContent('reserva ativa')
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()
  })
})

describe('DisposalPanel · gravação', () => {
  it('trava tudo enquanto grava', () => {
    render(<Harness review={ready()} operation={{ status: 'saving' }} />)
    expect(screen.getByLabelText('Observação (opcional)')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Gravando…' })).toBeDisabled()
  })

  it('conflito de versão pede recarga da peça e bloqueia a confirmação', async () => {
    const user = userEvent.setup()
    const onReloadPiece = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'version_conflict' }} onReloadPiece={onReloadPiece} />)
    expect(screen.getByRole('alert')).toHaveTextContent('A peça mudou depois desta revisão.')
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Carregar versão atual' }))
    expect(onReloadPiece).toHaveBeenCalledTimes(1)
  })

  it('resultado incerto não permite repetir; falha definitiva permite nova tentativa', () => {
    const { rerender } = render(<Harness review={ready()} operation={{ status: 'uncertain' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Resultado incerto.')
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()

    rerender(<Harness review={ready()} operation={{ status: 'failed', message: 'Peça já descartada.' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Peça já descartada.')
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeEnabled()
  })

  it('após gravar mostra o sucesso e oferece concluir', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'done', message: 'Descarte registrado.' }} onCancel={onCancel} />)
    expect(screen.getByText('Descarte registrado.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
    expect(onCancel).toHaveBeenCalled()
  })
})
