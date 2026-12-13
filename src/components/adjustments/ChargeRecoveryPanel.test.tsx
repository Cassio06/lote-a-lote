import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ChargeRecoveryPanel } from './ChargeRecoveryPanel'
import { BUSINESS_DATE, makeRecoverableCharges, makeRecoveryDraft, makeRecoveryReview } from './adjustmentTestFixtures'
import type { ChargeRecoveryDraftView, ChargeRecoveryReviewView, OperationView, ReviewView } from './adjustmentTypes'

function Harness({
  review = { status: 'idle' },
  operation = { status: 'idle' },
  initialDraft = makeRecoveryDraft(),
  onRequestReview = vi.fn(),
  onConfirm = vi.fn(),
}: {
  readonly review?: ReviewView<ChargeRecoveryReviewView>
  readonly operation?: OperationView
  readonly initialDraft?: ChargeRecoveryDraftView
  readonly onRequestReview?: (draft: ChargeRecoveryDraftView) => void
  readonly onConfirm?: (review: ChargeRecoveryReviewView) => void
}) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <ChargeRecoveryPanel
      saleLabel="Venda de 10/03/2026"
      charges={makeRecoverableCharges()}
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

describe('ChargeRecoveryPanel', () => {
  it('explica que a recuperação nunca é presumida e mostra o que ainda é recuperável', () => {
    render(<Harness />)
    expect(screen.getByText(/O sistema nunca presume essa devolução/)).toBeInTheDocument()
    expect(screen.getByText('Ainda recuperável neste encargo: R$ 50,00')).toBeInTheDocument()
    expect(screen.getByLabelText('Referência do crédito (opcional)')).toHaveValue('CRED-123')
  })

  it.each([
    [{ chargeId: '' }, /Escolha o encargo/, 'Encargo recuperado'],
    [{ amount: 'x' }, /Formato inválido/, 'Valor recuperado (R$)'],
    [{ amount: '0,00' }, /valor positivo/, 'Valor recuperado (R$)'],
    [{ effectiveDate: '2027-01-01' }, /sem datas futuras/, 'Data do crédito recebido'],
    [{ reason: '' }, /motivo da recuperação/, 'Motivo da recuperação'],
  ] as const)('recusa %j e foca o campo', async (patch, message, field) => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    render(<Harness initialDraft={makeRecoveryDraft(patch)} onRequestReview={onRequestReview} />)
    await user.click(screen.getByRole('button', { name: 'Revisar recuperação' }))
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText(field)).toHaveFocus()
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('revisa, mostra entrada de caixa com competência e confirma', async () => {
    const user = userEvent.setup()
    const onRequestReview = vi.fn()
    const onConfirm = vi.fn()
    const result = makeRecoveryReview()
    const { rerender } = render(<Harness onRequestReview={onRequestReview} onConfirm={onConfirm} />)
    await user.click(screen.getByRole('button', { name: 'Revisar recuperação' }))
    expect(onRequestReview).toHaveBeenCalledWith(makeRecoveryDraft())

    rerender(<Harness review={{ status: 'ready', result }} onConfirm={onConfirm} />)
    const effect = screen.getByRole('table', { name: /Efeitos: Revisão da recuperação/ })
    expect(effect).toHaveTextContent('Entrada de caixa')
    expect(effect).toHaveTextContent('maio de 2026')
    expect(effect).toHaveTextContent('10/05/2026')
    await user.click(screen.getByRole('button', { name: 'Confirmar recuperação de encargo' }))
    expect(onConfirm).toHaveBeenCalledWith(result)
  })

  it('conflito de versão e erro de revisão têm tratamento próprio', () => {
    const { rerender } = render(<Harness review={{ status: 'error', message: 'Falha de rede.' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Falha de rede.')
    rerender(<Harness review={{ status: 'ready', result: makeRecoveryReview() }} operation={{ status: 'version_conflict' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('A venda mudou depois desta revisão.')
    expect(screen.getByRole('button', { name: 'Confirmar recuperação de encargo' })).toBeDisabled()
  })
})
