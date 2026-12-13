import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { AdjustmentReviewPanel } from './AdjustmentReviewPanel'
import { BUSINESS_DATE, makeAdjustmentDraft, makeAdjustmentLines, makeAdjustmentReview } from './adjustmentTestFixtures'
import type { AdjustmentDraftView, AdjustmentKindView, AdjustmentReviewView, OperationView, ReviewView } from './adjustmentTypes'

interface HarnessProps {
  readonly kind?: AdjustmentKindView
  readonly review?: ReviewView<AdjustmentReviewView>
  readonly operation?: OperationView
  readonly initialDraft?: AdjustmentDraftView
  readonly onRequestReview?: (draft: AdjustmentDraftView) => void
  readonly onConfirm?: (review: AdjustmentReviewView) => void
  readonly onCancel?: () => void
  readonly onReloadSale?: () => void
}

function Harness({
  kind = 'physical_return',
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
      saleLabel="Venda de 10/03/2026"
      kind={kind}
      lines={makeAdjustmentLines()}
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

const ready = (overrides: Partial<AdjustmentReviewView> = {}): ReviewView<AdjustmentReviewView> => ({
  status: 'ready',
  result: makeAdjustmentReview(overrides),
})
const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!

describe('AdjustmentReviewPanel · campos e tipos de ajuste', () => {
  it('separa data efetiva, contra-receita por linha, saldo a cancelar e motivo', () => {
    render(<Harness />)
    expect(screen.getByRole('heading', { name: 'Devolução física com ajuste gerencial · Venda de 10/03/2026' })).toBeInTheDocument()
    expect(screen.getByLabelText('Data efetiva do ajuste')).toHaveValue('2026-04-20')
    expect(screen.getByLabelText('Contra-receita · GPU RTX 4070 Teste (R$)')).toHaveValue('1.200,01')
    expect(screen.getByLabelText('Contra-receita · Placa-mãe B650 Teste (R$)')).toHaveValue('800,00')
    expect(screen.getByLabelText('Saldo a receber a cancelar (R$, opcional)')).toHaveValue('')
    expect(screen.getByLabelText('Motivo do ajuste')).toHaveValue('Cliente devolveu a placa')
    expect(screen.getByText('Ainda ajustável nesta linha: R$ 1.200,01')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Unidades devolvidas' })).toHaveTextContent('GPU RTX 4070 Teste')
  })

  it.each([
    ['post_sale_discount', 'Desconto ou abatimento posterior', 'Linhas ajustadas'],
    ['receivable_cancellation', 'Cancelamento de saldo a receber', 'Linhas ajustadas'],
  ] as const)('em %s usa o texto e a lista próprios, sem falar de retorno físico', (kind, title, list) => {
    render(<Harness kind={kind} />)
    expect(screen.getByRole('heading', { level: 2, name: new RegExp(title) })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: list })).toBeInTheDocument()
    expect(screen.queryByText(/Unidades devolvidas/)).toBeNull()
  })
})

describe('AdjustmentReviewPanel · validação de formato', () => {
  it('recusa data futura e foca o campo, sem pedir revisão', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeAdjustmentDraft({ effectiveDate: '2026-12-12' })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe a data efetiva do ajuste, sem datas futuras.')
    const field = screen.getByLabelText('Data efetiva do ajuste')
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(/sem datas futuras/)
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('recusa valor de linha inválido ou vazio e identifica a linha', async () => {
    const user = userEvent.setup()
    render(<Harness initialDraft={makeAdjustmentDraft({ lineRevenue: { 'linha-1': 'abc', 'linha-2': '800,00' } })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/GPU RTX 4070 Teste: Formato inválido/)
    expect(screen.getByLabelText('Contra-receita · GPU RTX 4070 Teste (R$)')).toHaveFocus()

    const second = screen.getByLabelText('Contra-receita · Placa-mãe B650 Teste (R$)')
    await user.clear(second)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/GPU RTX 4070 Teste/)
  })

  it('aceita 0,00 explícito na linha, mas não campo em branco', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeAdjustmentDraft({ lineRevenue: { 'linha-1': '0,00', 'linha-2': '' } })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Placa-mãe B650 Teste: informe a contra-receita/)
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('recusa saldo a cancelar inválido e motivo vazio', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Harness initialDraft={makeAdjustmentDraft({ cancelReceivable: '12x' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Saldo a cancelar: Formato inválido/)
    expect(screen.getByLabelText('Saldo a receber a cancelar (R$, opcional)')).toHaveFocus()
    unmount()

    render(<Harness initialDraft={makeAdjustmentDraft({ reason: '  ' })} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o motivo do ajuste.')
    expect(screen.getByLabelText('Motivo do ajuste')).toHaveFocus()
  })

  it('pede a revisão com o rascunho válido', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeAdjustmentDraft())
  })
})

describe('AdjustmentReviewPanel · revisão separa os fatos', () => {
  it('mostra receita, retorno físico e saldo cancelado em fatos distintos, cada um com data e competência', () => {
    render(<Harness review={ready()} />)
    expect(fact('Contra-receita do ajuste')).toHaveTextContent('R$ 2.000,01')
    expect(fact('Saldo a cancelar')).toHaveTextContent('R$ 500,00')
    expect(fact('Saldo a cancelar')).toHaveTextContent('Sem movimento de caixa')
    expect(screen.getByText('Calculada sobre a versão 7 da venda.')).toBeInTheDocument()

    const items = within(screen.getByRole('table', { name: /Efeitos: Revisão do ajuste/ })).getAllByRole('row').slice(1)
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Ajuste de receita (contra-receita)')
    expect(items[0]).toHaveTextContent('abril de 2026')
    expect(items[1]).toHaveTextContent('Retorno físico ao estoque · 2 unidades')
    expect(items[2]).toHaveTextContent('Cancelamento de saldo a receber')
    expect(items[2]).toHaveTextContent('Sem mês de referência')
    for (const item of items) expect(item).toHaveTextContent('Sem movimento de caixa')
  })

  it('custo e lucro indisponíveis aparecem como tal, nunca como R$ 0,00', () => {
    render(<Harness review={ready()} />)
    expect(fact('Custo reintegrado')).toHaveTextContent('Custo desconhecido')
    expect(fact('Impacto no lucro')).toHaveTextContent('Indisponível')
    expect(fact('Custo reintegrado')).not.toHaveTextContent('R$')
    const physical = within(screen.getByRole('table', { name: /Efeitos/ })).getAllByRole('row').slice(1)[1]!
    expect(physical).toHaveTextContent('Não apurado')
  })

  it('anuncia o cálculo, mostra erro com nova tentativa e leva o foco ao resultado', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    const { rerender } = render(<Harness review={{ status: 'loading' }} onRequestReview={onRequestReview} />)
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain('Calculando os efeitos do ajuste…')
    expect(screen.getByRole('button', { name: 'Calculando efeitos…' })).toBeDisabled()

    rerender(<Harness review={{ status: 'error', message: 'Servidor indisponível.' }} onRequestReview={onRequestReview} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Servidor indisponível.')
    await user.click(screen.getByRole('button', { name: 'Tentar revisar de novo' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeAdjustmentDraft())

    rerender(<Harness review={ready()} onRequestReview={onRequestReview} />)
    expect(screen.getByRole('heading', { name: 'Resultado da revisão' })).toHaveFocus()
  })

  it('confirma entregando a revisão exata, com rótulo do tipo de ajuste', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const review = ready()
    render(<Harness review={review} onConfirm={onConfirm} />)
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))
    expect(onConfirm).toHaveBeenCalledWith(review.status === 'ready' ? review.result : null)
  })

  it('marca revisão desatualizada ao mudar qualquer campo e bloqueia a confirmação', async () => {
    const user = userEvent.setup()
    render(<Harness review={ready()} />)
    const amount = screen.getByLabelText('Contra-receita · GPU RTX 4070 Teste (R$)')
    await user.clear(amount)
    await user.type(amount, '1.000,00')
    expect(screen.getByRole('alert')).toHaveTextContent('Revisão desatualizada.')
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Revisar de novo' })).toBeEnabled()
  })

  it('ignora espaços ao redor do texto ao decidir se a revisão está desatualizada', async () => {
    const user = userEvent.setup()
    render(<Harness review={ready()} />)
    await user.type(screen.getByLabelText('Saldo a receber a cancelar (R$, opcional)'), '  ')
    expect(screen.queryByText('Revisão desatualizada.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeEnabled()
  })

  it('lista bloqueios e avisos e impede a confirmação com bloqueio', () => {
    render(<Harness review={ready({ blockers: ['A unidade da linha 1 já foi devolvida anteriormente.'], warnings: ['Taxa efetiva fica como encargo.'] })} />)
    expect(screen.getByRole('list', { name: 'Bloqueios da revisão' })).toHaveTextContent('já foi devolvida')
    expect(screen.getByRole('list', { name: 'Avisos da revisão' })).toHaveTextContent('Taxa efetiva fica como encargo.')
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
  })

  it('formata valores no limite seguro sem perder centavos', () => {
    render(
      <Harness
        review={ready({ facts: [{ key: 'big', label: 'Contra-receita do ajuste', cents: parseMoneyCents(9007199254740991) }] })}
      />,
    )
    expect(fact('Contra-receita do ajuste')).toHaveTextContent('R$ 90.071.992.547.409,91')
  })
})

describe('AdjustmentReviewPanel · gravação', () => {
  it('trava campos e botões enquanto grava', () => {
    render(<Harness review={ready()} operation={{ status: 'saving' }} />)
    expect(screen.getByText('Gravando… aguarde a resposta do servidor.')).toBeInTheDocument()
    expect(screen.getByLabelText('Data efetiva do ajuste')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Gravando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeDisabled()
  })

  it('falha definitiva mostra o motivo e permite confirmar de novo', () => {
    render(<Harness review={ready()} operation={{ status: 'failed', message: 'Venda sem saldo para cancelar.' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Venda sem saldo para cancelar.')
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeEnabled()
  })

  it('conflito de versão bloqueia a confirmação e oferece carregar a versão atual', async () => {
    const user = userEvent.setup()
    const onReloadSale = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'version_conflict' }} onReloadSale={onReloadSale} />)
    expect(screen.getByRole('alert')).toHaveTextContent('A venda mudou depois desta revisão.')
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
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
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
    expect(screen.getByLabelText('Data efetiva do ajuste')).toBeDisabled()
  })

  it('após gravar, mostra sucesso e só oferece concluir', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<Harness review={ready()} operation={{ status: 'done', message: 'Ajuste gravado.' }} onCancel={onCancel} />)
    expect(screen.getByText('Ajuste gravado.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('Voltar chama o cancelamento', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(<Harness onCancel={onCancel} />)
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
