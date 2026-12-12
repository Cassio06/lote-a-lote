import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { AdjustmentReviewPanel } from './AdjustmentReviewPanel'
import { BUSINESS_DATE, makeAdjustmentDraft, makeAdjustmentReview } from './adjustmentTestFixtures'
import type { AdjustmentDraftView, AdjustmentReviewView, OperationView, ReviewView } from './adjustmentTypes'

interface HarnessProps {
  readonly review?: ReviewView<AdjustmentReviewView>
  readonly operation?: OperationView
  readonly initialDraft?: AdjustmentDraftView
  readonly onRequestReview?: (draft: AdjustmentDraftView) => void
  readonly onConfirm?: (review: AdjustmentReviewView) => void
  readonly onCancel?: () => void
  readonly onReloadSale?: () => void
}

function Harness({
  review = { status: 'idle' },
  operation = { status: 'idle' },
  initialDraft = makeAdjustmentDraft(),
  onRequestReview = vi.fn(),
  onConfirm = vi.fn(),
  onCancel = vi.fn(),
  onReloadSale,
}: HarnessProps) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <AdjustmentReviewPanel
      saleCode="V-0001"
      lineLabels={['GPU RTX 4070 Teste']}
      businessDate={BUSINESS_DATE}
      draft={draft}
      onDraftChange={setDraft}
      review={review}
      operation={operation}
      onRequestReview={onRequestReview}
      onConfirm={onConfirm}
      onCancel={onCancel}
      onReloadSale={onReloadSale}
    />
  )
}

const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!

const ready = (overrides: Partial<AdjustmentReviewView> = {}): ReviewView<AdjustmentReviewView> => ({
  status: 'ready',
  result: makeAdjustmentReview(overrides),
})

describe('AdjustmentReviewPanel · campos separados', () => {
  it('separa a data do estorno, a data do reembolso e o valor devolvido', () => {
    render(<Harness />)
    expect(screen.getByLabelText('Data efetiva do estorno')).toHaveValue('2026-04-20')
    expect(screen.getByLabelText('Data em que o dinheiro saiu')).toHaveValue('2026-05-02')
    expect(screen.getByLabelText('Valor devolvido ao cliente (R$)')).toHaveValue('500,00')
    expect(screen.getByRole('list', { name: 'Unidades devolvidas' })).toHaveTextContent('GPU RTX 4070 Teste')
  })

  it('esconde os campos de reembolso quando não houve reembolso e explica que o caixa não muda', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('checkbox', { name: 'Houve reembolso efetivo ao cliente' }))
    expect(screen.queryByLabelText('Valor devolvido ao cliente (R$)')).toBeNull()
    expect(screen.getByText(/Sem reembolso, o estorno só cancela o saldo a receber/)).toBeInTheDocument()
  })
})

describe('AdjustmentReviewPanel · validação de formato', () => {
  it('recusa data futura, mantém o foco no campo e não pede revisão', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeAdjustmentDraft({ reversalDate: '2026-12-12' })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Informe a data efetiva do estorno, sem datas futuras.')
    const field = screen.getByLabelText('Data efetiva do estorno')
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(/sem datas futuras/)
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('recusa valor inválido ou zero no reembolso', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeAdjustmentDraft({ refundAmount: 'abc' })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Formato inválido/)
    expect(screen.getByLabelText('Valor devolvido ao cliente (R$)')).toHaveFocus()

    const amount = screen.getByLabelText('Valor devolvido ao cliente (R$)')
    await user.clear(amount)
    await user.type(amount, '0,00')
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/valor positivo/)
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('recusa data inexistente no reembolso', async () => {
    const user = userEvent.setup()
    render(<Harness initialDraft={makeAdjustmentDraft({ refundDate: '2026-02-31' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe a data em que o dinheiro saiu, sem datas futuras.')
    expect(screen.getByLabelText('Data em que o dinheiro saiu')).toHaveFocus()
  })

  it('pede a revisão com o rascunho válido e sem reembolso quando desligado', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeAdjustmentDraft())
  })
})

describe('AdjustmentReviewPanel · resultado da revisão', () => {
  it('anuncia o cálculo em andamento e desabilita o botão', () => {
    render(<Harness review={{ status: 'loading' }} />)
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain('Calculando os efeitos do estorno…')
    expect(screen.getByRole('button', { name: 'Calculando efeitos…' })).toBeDisabled()
  })

  it('mostra erro de revisão e permite tentar de novo com o mesmo rascunho', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness review={{ status: 'error', message: 'Servidor indisponível.' }} onRequestReview={onRequestReview} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Servidor indisponível.')
    await user.click(screen.getByRole('button', { name: 'Tentar revisar de novo' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeAdjustmentDraft())
  })

  it('exibe saldo, reembolso, teto e encargos como valores distintos, com data e competência por fato', () => {
    render(<Harness review={ready()} />)
    const facts = (label: string) => fact(label)
    expect(facts('Saldo a cancelar')).toHaveTextContent('R$ 500,00')
    expect(facts('Saldo a cancelar')).toHaveTextContent('Sem movimento de caixa')
    expect(facts('Reembolso efetivo')).toHaveTextContent('R$ 500,00')
    expect(facts('Reembolso efetivo')).toHaveTextContent('Saída real de caixa')
    expect(facts('Taxas e fretes efetivos')).toHaveTextContent('R$ 50,00')

    const effects = screen.getByRole('list', { name: 'Efeitos do estorno' })
    const items = within(effects).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('20/04/2026')
    expect(items[0]).toHaveTextContent('abril de 2026')
    expect(items[0]).toHaveTextContent('-R$ 400,00')
    expect(items[0]).toHaveTextContent('Sem movimento de caixa')
    expect(items[1]).toHaveTextContent('Sem competência')
    expect(items[2]).toHaveTextContent('02/05/2026')
    expect(items[2]).toHaveTextContent('maio de 2026')
    expect(items[2]).toHaveTextContent('Saída de caixa')
    expect(screen.getByText('Calculada sobre a versão 7 da venda.')).toBeInTheDocument()
  })

  it('mostra "Não apurado" em vez de zero e "Sem reembolso" quando não houve', () => {
    render(
      <Harness
        review={ready({
          forDraft: makeAdjustmentDraft({ includeRefund: false }),
          effectiveRefundCents: null,
          retainedChargesCents: null,
          refundCeilingCents: null,
        })}
        initialDraft={makeAdjustmentDraft({ includeRefund: false })}
      />,
    )
    expect(fact('Reembolso efetivo')).toHaveTextContent('Sem reembolso')
    expect(fact('Taxas e fretes efetivos')).toHaveTextContent('Não apurado')
    expect(fact('Teto de reembolso')).toHaveTextContent('Não apurado')
    expect(fact('Taxas e fretes efetivos')).not.toHaveTextContent('R$ 0,00')
  })

  it('leva o foco ao resultado e confirma entregando a revisão exata', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const review = ready()
    render(<Harness review={review} onConfirm={onConfirm} />)
    expect(screen.getByRole('heading', { name: 'Resultado da revisão' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Confirmar estorno gerencial' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith(review.status === 'ready' ? review.result : null)
  })

  it('marca a revisão como desatualizada quando o rascunho muda e bloqueia a confirmação', async () => {
    const user = userEvent.setup()
    render(<Harness review={ready()} />)
    const amount = screen.getByLabelText('Valor devolvido ao cliente (R$)')
    await user.clear(amount)
    await user.type(amount, '300,00')

    expect(screen.getByRole('alert')).toHaveTextContent('Revisão desatualizada.')
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Revisar de novo' })).toBeEnabled()
  })

  it('não trata espaços ao redor do valor como mudança', async () => {
    const user = userEvent.setup()
    render(<Harness review={ready()} />)
    await user.type(screen.getByLabelText('Valor devolvido ao cliente (R$)'), ' ')
    expect(screen.queryByText('Revisão desatualizada.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeEnabled()
  })

  it('lista bloqueios e avisos e impede a confirmação com bloqueio', () => {
    render(
      <Harness
        review={ready({
          blockers: ['O valor excede o teto de reembolso.'],
          warnings: ['Taxa efetiva fica como encargo.'],
        })}
      />,
    )
    expect(screen.getByRole('list', { name: 'Bloqueios da revisão' })).toHaveTextContent('O valor excede o teto de reembolso.')
    expect(screen.getByRole('list', { name: 'Avisos da revisão' })).toHaveTextContent('Taxa efetiva fica como encargo.')
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeDisabled()
  })

  it('formata valores grandes sem perder centavos', () => {
    render(<Harness review={ready({ balanceToCancelCents: parseMoneyCents(9007199254740991) })} />)
    expect(fact('Saldo a cancelar')).toHaveTextContent('R$ 90.071.992.547.409,91')
  })
})

describe('AdjustmentReviewPanel · gravação', () => {
  it('trava campos e botões enquanto grava e anuncia o estado', () => {
    render(<Harness review={ready()} operation={{ status: 'saving' }} />)
    expect(screen.getByText('Gravando… aguarde a resposta do servidor.')).toBeInTheDocument()
    expect(screen.getByLabelText('Data efetiva do estorno')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Gravando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeDisabled()
  })

  it('mostra falha definitiva e permite confirmar de novo', () => {
    render(<Harness review={ready()} operation={{ status: 'failed', message: 'Venda sem saldo para cancelar.' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Venda sem saldo para cancelar.')
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeEnabled()
  })

  it('trata conflito de versão: bloqueia a confirmação e oferece carregar a versão atual', async () => {
    const user = userEvent.setup()
    const onReloadSale = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'version_conflict' }} onReloadSale={onReloadSale} />)
    expect(screen.getByRole('alert')).toHaveTextContent('A venda mudou depois desta revisão.')
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Carregar versão atual' }))
    expect(onReloadSale).toHaveBeenCalledTimes(1)
  })

  it('mostra o conflito de versão também sem revisão na tela', () => {
    render(<Harness operation={{ status: 'version_conflict' }} onReloadSale={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Carregar versão atual' })).toBeInTheDocument()
  })

  it('resultado incerto bloqueia nova confirmação e manda consultar em vez de repetir', () => {
    render(<Harness review={ready()} operation={{ status: 'uncertain' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Resultado incerto.')
    expect(screen.getByRole('alert')).toHaveTextContent('Não repita a gravação')
    expect(screen.getByRole('button', { name: 'Confirmar estorno gerencial' })).toBeDisabled()
    expect(screen.getByLabelText('Data efetiva do estorno')).toBeDisabled()
  })

  it('após gravar, mostra sucesso e só oferece concluir', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'done', message: 'Estorno gravado.' }} onCancel={onCancel} />)
    expect(screen.getByText('Estorno gravado.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar estorno gerencial' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('o botão Voltar chama o cancelamento', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<Harness onCancel={onCancel} />)
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
