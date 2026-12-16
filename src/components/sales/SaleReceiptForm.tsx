import { useState, type FormEvent } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  generateIdempotencyKey,
} from '../../domain/acquisitions'
import { parseMoneyCents } from '../../domain/contracts'
import type { PaymentMethod } from '../../domain/finance'
import { computeSaleReceiptBreakdown } from '../../domain/sales'
import type { SaleDetail } from '../../sales/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ActionShell } from '../reservations/ActionShell'
import { describeMethod, isIsoDate } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact, FormError, PaymentMethodField, TextField } from '../reservations/reservationUi'
import { useReview } from '../reservations/useReview'
import type { PendingSaleController, PendingSaleSnapshot, SaleAttempt } from './pendingSaleController'
import { readCents } from './saleDraft'
import { SaleReviewStep } from './saleUi'

type ReceiptAttempt = Extract<SaleAttempt, { commandType: 'record_sale_receipt' }>

export interface SaleActionProps {
  readonly companyId: string
  readonly detail: SaleDetail
  readonly controller: PendingSaleController
  readonly snapshot: PendingSaleSnapshot
  /** Dados em releitura ou com falha: não confirmar sobre eles. */
  readonly outdated: boolean
  readonly onClose: () => void
}

type ErrorField = 'amount' | 'date' | 'fee' | 'freight' | 'installment'

export function SaleReceiptForm({
  companyId,
  detail,
  controller,
  snapshot,
  outdated,
  onClose,
}: SaleActionProps) {
  const { sale, businessDate, installments, charges } = detail
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | ''>('pix')
  const [withheldFee, setWithheldFee] = useState('')
  const [withheldFreight, setWithheldFreight] = useState('')
  const [installmentId, setInstallmentId] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<{ field: ErrorField; message: string } | null>(null)
  const { review, setReview, headingRef, edit } = useReview<ReceiptAttempt>(
    snapshot.revision,
    'receipt-amount',
  )

  const locked = snapshot.marker !== null
  const zero = parseMoneyCents(0)
  const feeRemaining =
    charges.find((charge) => charge.chargeKind === 'sale_fee')?.remainingAmountCents ?? zero
  const freightRemaining =
    charges.find((charge) => charge.chargeKind === 'seller_freight')?.remainingAmountCents ?? zero
  const openInstallments = installments.filter((item) => item.remainingAmountCents > 0)
  const scheduledRemaining = openInstallments.reduce((sum, item) => sum + item.remainingAmountCents, 0)
  const unscheduledRemaining = Math.max(0, sale.receivableRemainingCents - scheduledRemaining)

  function reject(field: ErrorField, message: string) {
    setError({ field, message })
    document.getElementById(`receipt-${field}`)?.focus()
  }

  function change(setter: (value: string) => void) {
    return (value: string) => {
      setter(value)
      setError(null)
    }
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated) return
    controller.dismissResolution()
    setError(null)

    const gross = readCents(amount)
    if (gross === null || gross <= 0) {
      reject('amount', 'Informe um valor positivo em reais (ex.: 500,00).')
      return
    }
    if (gross > sale.receivableRemainingCents) {
      reject('amount', `O valor excede o saldo a receber (${formatBrlCents(sale.receivableRemainingCents)}).`)
      return
    }
    const fee = readCents(withheldFee, 0)
    if (fee === null || fee > feeRemaining) {
      reject('fee', `A taxa descontada do pagamento pode ser de até ${formatBrlCents(feeRemaining)}.`)
      return
    }
    const freight = readCents(withheldFreight, 0)
    if (freight === null || freight > freightRemaining) {
      reject('freight', `O frete descontado do pagamento pode ser de até ${formatBrlCents(freightRemaining)}.`)
      return
    }
    if (fee + freight > gross) {
      reject('amount', 'A soma das retenções não pode superar o valor deste recebimento.')
      return
    }
    const linked = openInstallments.find((item) => item.id === installmentId)
    if (linked && gross > linked.remainingAmountCents) {
      reject(
        'amount',
        `O valor excede o saldo da previsão ${linked.sequenceNumber} (${formatBrlCents(linked.remainingAmountCents)}). Ajuste o valor ou o vínculo.`,
      )
      return
    }
    if (!linked && openInstallments.length > 0 && gross > unscheduledRemaining) {
      reject(
        'installment',
        unscheduledRemaining <= 0
          ? 'Todo o saldo a receber já tem data prevista. Escolha a parcela que o cliente pagou.'
          : `Sem vínculo, este recebimento vai até ${formatBrlCents(parseMoneyCents(unscheduledRemaining))} (saldo fora das previsões). Acima disso, selecione uma previsão em aberto.`,
      )
      return
    }
    const effectiveDate = date ?? businessDate
    if (!isIsoDate(effectiveDate) || effectiveDate > businessDate) {
      reject('date', `Informe a data em que o valor entrou, até ${formatIsoDatePtBr(businessDate)}.`)
      return
    }

    setReview({
      commandType: 'record_sale_receipt',
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg02-receipt'),
        saleId: sale.id,
        expectedVersion: sale.version,
        grossAmountCents: gross,
        effectiveDate,
        withheldFeeCents: fee,
        withheldFreightCents: freight,
        paymentMethod: method || null,
        installmentId: linked?.id ?? null,
        notes: notes.trim() || null,
      },
    })
  }

  const reviewed = review?.payload ?? null
  const reviewedInstallment = installments.find((item) => item.id === reviewed?.installmentId)
  const stale = reviewed !== null && sale.version !== reviewed.expectedVersion
  // Recalcula sobre os saldos da revisão; se mudaram, a revisão já está marcada como vencida.
  const breakdown =
    reviewed && !stale
      ? computeSaleReceiptBreakdown({
          grossAmountCents: reviewed.grossAmountCents,
          receivableRemainingCents: sale.receivableRemainingCents,
          withheldFeeCents: reviewed.withheldFeeCents,
          feeRemainingCents: feeRemaining,
          withheldFreightCents: reviewed.withheldFreightCents,
          freightRemainingCents: freightRemaining,
        })
      : null

  return (
    <ActionShell
      id="titulo-recebimento"
      title="Registrar recebimento"
      note="O pagamento reduz o saldo do cliente. O valor que entra no caixa já vem descontado da taxa e do frete descontados do pagamento."
      locked={locked}
      onClose={onClose}
    >
      {review && reviewed ? (
        <SaleReviewStep
          headingRef={headingRef}
          stale={stale}
          disabled={outdated}
          confirmLabel="Confirmar recebimento"
          onEdit={edit}
          onConfirm={() => controller.submit(review)}
        >
          <dl className={FACTS_GRID}>
            <Fact label="Pago pelo cliente" value={formatBrlCents(reviewed.grossAmountCents)} />
            <Fact label="Taxa descontada do pagamento" value={formatBrlCents(reviewed.withheldFeeCents)} />
            <Fact label="Frete descontado do pagamento" value={formatBrlCents(reviewed.withheldFreightCents)} />
            <Fact
              label="Entra no caixa (prévia)"
              value={formatBrlCents(breakdown?.netCashInflowCents, '—')}
              note={
                breakdown && !breakdown.createsCashEntry
                  ? 'Todo o valor foi descontado do pagamento: nenhuma entrada'
                  : undefined
              }
            />
            <Fact
              label="Data e forma de pagamento"
              value={formatIsoDatePtBr(reviewed.effectiveDate)}
              note={describeMethod(reviewed.paymentMethod)}
            />
            <Fact
              label="Previsão"
              value={
                reviewedInstallment
                  ? `Vinculado à previsão ${reviewedInstallment.sequenceNumber}`
                  : 'Sem vínculo'
              }
            />
            <Fact
              label="Saldo a receber hoje"
              value={formatBrlCents(sale.receivableRemainingCents)}
              note="O novo saldo é calculado ao confirmar"
            />
            <Fact label="Observações" value={reviewed.notes ?? 'Nenhuma'} />
          </dl>
        </SaleReviewStep>
      ) : (
        <form noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 basis-40">
                <TextField
                  id="receipt-amount"
                  label="Valor pago pelo cliente (R$)"
                  inputMode="decimal"
                  value={amount}
                  onChange={change(setAmount)}
                  invalid={error?.field === 'amount'}
                  describedBy="receipt-error"
                />
              </div>
              <button
                type="button"
                onClick={() => change(setAmount)(formatCentsForInput(sale.receivableRemainingCents))}
                className={`${SECONDARY_BUTTON} shrink-0`}
              >
                Saldo total
              </button>
            </div>
            <TextField
              id="receipt-date"
              label="Data em que entrou"
              type="date"
              max={businessDate}
              value={date ?? businessDate}
              onChange={change(setDate)}
              invalid={error?.field === 'date'}
              describedBy="receipt-error"
            />
            <PaymentMethodField id="receipt-method" value={method} onChange={setMethod} />
            {feeRemaining > 0 ? (
              <TextField
                id="receipt-fee"
                label="Taxa descontada do pagamento (R$)"
                inputMode="decimal"
                value={withheldFee}
                onChange={change(setWithheldFee)}
                invalid={error?.field === 'fee'}
                describedBy="receipt-error"
              />
            ) : null}
            {freightRemaining > 0 ? (
              <TextField
                id="receipt-freight"
                label="Frete descontado do pagamento (R$)"
                inputMode="decimal"
                value={withheldFreight}
                onChange={change(setWithheldFreight)}
                invalid={error?.field === 'freight'}
                describedBy="receipt-error"
              />
            ) : null}
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="receipt-installment" className={FIELD_LABEL}>
                Vincular a uma previsão
              </label>
              <select
                id="receipt-installment"
                value={installmentId}
                onChange={(event) => {
                  setInstallmentId(event.target.value)
                  setError(null)
                }}
                aria-invalid={error?.field === 'installment' || undefined}
                aria-describedby={error?.field === 'installment' ? 'receipt-error' : undefined}
                className={FIELD}
              >
                <option value="">Não vincular</option>
                {openInstallments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.sequenceNumber}. {formatIsoDatePtBr(item.dueDate)} · falta{' '}
                    {formatBrlCents(item.remainingAmountCents)}
                  </option>
                ))}
              </select>
            </div>
            <TextField
              id="receipt-notes"
              label="Observações (opcional)"
              maxLength={240}
              value={notes}
              onChange={setNotes}
            />
          </div>
          <FormError id="receipt-error" message={error?.message ?? null} />
          <div className="flex justify-end">
            <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
              Revisar recebimento
            </button>
          </div>
        </form>
      )}
    </ActionShell>
  )
}
