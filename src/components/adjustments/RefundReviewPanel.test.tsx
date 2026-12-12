import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { RefundReviewPanel } from './RefundReviewPanel'
import { BUSINESS_DATE, makeRefundDraft, makeRefundReview, makeRefundSources } from './adjustmentTestFixtures'
import type { OperationView, RefundDraftView, RefundReviewView, ReviewView } from './adjustmentTypes'

function Harness({
  review = { status: 'idle' },
  operation = { status: 'idle' },
  initialDraft = makeRefundDraft(),
  onRequestReview = vi.fn(),
  onConfirm = vi.fn(),
}: {
  readonly review?: ReviewView<RefundReviewView>
  readonly operation?: OperationView
  readonly initialDraft?: RefundDraftView
  readonly onRequestReview?: (draft: RefundDraftView) => void
  readonly onConfirm?: (review: RefundReviewView) => void
}) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <RefundReviewPanel
      saleLabel="Venda de 10/03/2026"
      sources={makeRefundSources()}
      businessDate={BUSINESS_DATE}
      draft={draft}
      onDraftChange={setDraft}
      review={review}
      operation={operation}
      onRequestReview={onRequestReview}
      onConfirm={onConfirm}
      onCancel={vi.fn()}
    />
  )
}

describe('RefundReviewPanel', () => {
  it('liga o reembolso à origem do dinheiro e mostra o que ainda é reembolsável nela', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const source = screen.getByLabelText('Origem do dinheiro devolvido')
    expect(source).toHaveAccessibleDescription(/Ainda reembolsável nesta origem: R\$\s300,00/)
    await user.selectOptions(source, 'carried_reservation_payment:car-1')
    expect(source).toHaveAccessibleDescription(/Ainda reembolsável nesta origem: R\$\s200,00/)
    expect(screen.getByLabelText('Data em que o dinheiro saiu')).toHaveValue('2026-05-02')
    expect(screen.getByLabelText('Valor devolvido (R$)')).toHaveValue('300,00')
  })

  it('valida origem, valor, data e motivo antes de pedir a revisão', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    const { unmount } = render(<Harness initialDraft={makeRefundDraft({ sourceKey: '' })} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar reembolso' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha a origem do dinheiro que foi devolvido.')
    expect(screen.getByLabelText('Origem do dinheiro devolvido')).toHaveFocus()
    unmount()

    const cases: [Partial<RefundDraftView>, RegExp, string][] = [
      [{ amount: '0,00' }, /valor positivo/, 'Valor devolvido (R$)'],
      [{ amount: '' }, /valor positivo/, 'Valor devolvido (R$)'],
      [{ effectiveDate: '2026-12-12' }, /sem datas futuras/, 'Data em que o dinheiro saiu'],
      [{ reason: ' ' }, /motivo do reembolso/, 'Motivo do reembolso'],
    ]
    for (const [patch, message, field] of cases) {
      const view = render(<Harness initialDraft={makeRefundDraft(patch)} onRequestReview={onRequestReview} />)
      await user.click(screen.getByRole('button', { name: 'Revisar reembolso' }))
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      expect(screen.getByLabelText(field)).toHaveFocus()
      view.unmount()
    }
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('pede a revisão e exibe saída de caixa na data real, sem competência', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    const { rerender } = render(<Harness onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar reembolso' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeRefundDraft())

    rerender(<Harness review={{ status: 'ready', result: makeRefundReview() }} />)
    expect(screen.getByText('Valor do reembolso', { selector: 'dt' }).parentElement).toHaveTextContent('Saída real de caixa')
    const effect = screen.getByRole('list', { name: /Efeitos: Revisão do reembolso/ })
    expect(effect).toHaveTextContent('02/05/2026')
    expect(effect).toHaveTextContent('Sem competência')
    expect(effect).toHaveTextContent('Saída de caixa')
    expect(screen.getByRole('list', { name: 'Avisos da revisão' })).toHaveTextContent('Taxas e fretes já efetivos continuam como encargo')
  })

  it('confirma, trava ao gravar e bloqueia quando a revisão ficou desatualizada', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const result = makeRefundReview()
    const { rerender } = render(<Harness review={{ status: 'ready', result }} onConfirm={onConfirm} />)
    await user.click(screen.getByRole('button', { name: 'Confirmar reembolso efetivo' }))
    expect(onConfirm).toHaveBeenCalledWith(result)

    await user.type(screen.getByLabelText('Motivo do reembolso'), ' extra')
    expect(screen.getByRole('alert')).toHaveTextContent('Revisão desatualizada.')
    expect(screen.getByRole('button', { name: 'Confirmar reembolso efetivo' })).toBeDisabled()

    rerender(<Harness review={{ status: 'ready', result }} operation={{ status: 'uncertain' }} />)
    expect(screen.getByRole('button', { name: 'Confirmar reembolso efetivo' })).toBeDisabled()
    expect(screen.getByLabelText('Valor devolvido (R$)')).toBeDisabled()
  })

  it('o teto da origem aparece como bloqueio da revisão, vindo do domínio', () => {
    render(<Harness review={{ status: 'ready', result: makeRefundReview({ blockers: ['O reembolso supera o saldo ainda reembolsável desta origem de pagamento.'] }) }} />)
    expect(screen.getByRole('list', { name: 'Bloqueios da revisão' })).toHaveTextContent('supera o saldo ainda reembolsável')
    expect(screen.getByRole('button', { name: 'Confirmar reembolso efetivo' })).toBeDisabled()
  })
})
