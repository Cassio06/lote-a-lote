import { useState, type FormEvent } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  generateIdempotencyKey,
} from '../../domain/acquisitions'
import type { PaymentMethod } from '../../domain/finance'
import { SALE_CHARGE_KIND_LABELS } from '../../domain/sales'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ActionShell } from '../reservations/ActionShell'
import { describeMethod, isIsoDate } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact, FormError, PaymentMethodField, TextField } from '../reservations/reservationUi'
import { useReview } from '../reservations/useReview'
import type { SaleAttempt } from './pendingSaleController'
import { readCents } from './saleDraft'
import type { SaleActionProps } from './SaleReceiptForm'
import { SaleReviewStep } from './saleUi'

type SettlementAttempt = Extract<SaleAttempt, { commandType: 'record_sale_charge_settlement' }>

export function SaleChargeForm({
  companyId,
  detail,
  controller,
  snapshot,
  outdated,
  onClose,
  initialChargeId,
}: SaleActionProps & { readonly initialChargeId: string }) {
  const { sale, businessDate, charges } = detail
  const [chargeId, setChargeId] = useState(initialChargeId)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | ''>('pix')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<{ field: 'amount' | 'date'; message: string } | null>(null)
  const { review, setReview, headingRef, edit } = useReview<SettlementAttempt>(
    snapshot.revision,
    'settlement-amount',
  )

  const locked = snapshot.marker !== null
  const openCharges = charges.filter((charge) => charge.remainingAmountCents > 0)
  const charge = openCharges.find((item) => item.id === chargeId) ?? openCharges[0]

  function reject(field: 'amount' | 'date', message: string) {
    setError({ field, message })
    document.getElementById(`settlement-${field}`)?.focus()
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated || !charge) return
    controller.dismissResolution()
    setError(null)

    const value = readCents(amount)
    if (value === null || value <= 0) {
      reject('amount', 'Informe um valor positivo em reais (ex.: 30,00).')
      return
    }
    if (value > charge.remainingAmountCents) {
      reject('amount', `O valor excede o valor que falta pagar (${formatBrlCents(charge.remainingAmountCents)}).`)
      return
    }
    const effectiveDate = date ?? businessDate
    if (!isIsoDate(effectiveDate) || effectiveDate > businessDate) {
      reject('date', `Informe a data do pagamento, até ${formatIsoDatePtBr(businessDate)}.`)
      return
    }
    setReview({
      commandType: 'record_sale_charge_settlement',
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg02-charge'),
        saleId: sale.id,
        expectedVersion: sale.version,
        chargeId: charge.id,
        amountCents: value,
        effectiveDate,
        paymentMethod: method || null,
        notes: notes.trim() || null,
      },
    })
  }

  const reviewed = review?.payload ?? null
  const reviewedCharge = charges.find((item) => item.id === reviewed?.chargeId)

  return (
    <ActionShell
      id="titulo-liquidacao"
      title="Registrar pagamento de taxa ou frete"
      note="Gera uma única saída no caixa. O que já foi descontado do pagamento não é pago de novo."
      locked={locked}
      onClose={onClose}
    >
      {review && reviewed ? (
        <SaleReviewStep
          headingRef={headingRef}
          stale={sale.version !== reviewed.expectedVersion}
          disabled={outdated}
          confirmLabel="Confirmar pagamento"
          onEdit={edit}
          onConfirm={() => controller.submit(review)}
        >
          <dl className={FACTS_GRID}>
            <Fact
              label="Despesa"
              value={reviewedCharge ? SALE_CHARGE_KIND_LABELS[reviewedCharge.chargeKind] : 'Não identificado'}
              note={reviewedCharge?.counterpartyName ?? undefined}
            />
            <Fact label="Sai do caixa" value={formatBrlCents(reviewed.amountCents)} />
            <Fact
              label="Data efetiva / meio"
              value={formatIsoDatePtBr(reviewed.effectiveDate)}
              note={describeMethod(reviewed.paymentMethod)}
            />
            <Fact
              label="Falta pagar hoje"
              value={formatBrlCents(reviewedCharge?.remainingAmountCents)}
              note="O novo saldo é calculado ao confirmar"
            />
            <Fact label="Observações" value={reviewed.notes ?? 'Nenhuma'} />
          </dl>
        </SaleReviewStep>
      ) : !charge ? (
        <p className="text-sm text-[var(--hm-text-secondary)]">Não há taxa nem frete a pagar nesta venda.</p>
      ) : (
        <form noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="settlement-charge" className={FIELD_LABEL}>
                Despesa
              </label>
              <select
                id="settlement-charge"
                value={charge.id}
                onChange={(event) => {
                  setChargeId(event.target.value)
                  setError(null)
                }}
                className={FIELD}
              >
                {openCharges.map((item) => (
                  <option key={item.id} value={item.id}>
                    {SALE_CHARGE_KIND_LABELS[item.chargeKind]} · falta{' '}
                    {formatBrlCents(item.remainingAmountCents)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 basis-40">
                <TextField
                  id="settlement-amount"
                  label="Valor pago (R$)"
                  inputMode="decimal"
                  value={amount}
                  onChange={(value) => {
                    setAmount(value)
                    setError(null)
                  }}
                  invalid={error?.field === 'amount'}
                  describedBy="settlement-error"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setAmount(formatCentsForInput(charge.remainingAmountCents))
                  setError(null)
                }}
                className={`${SECONDARY_BUTTON} shrink-0`}
              >
                Saldo total
              </button>
            </div>
            <TextField
              id="settlement-date"
              label="Data do pagamento"
              type="date"
              max={businessDate}
              value={date ?? businessDate}
              onChange={(value) => {
                setDate(value)
                setError(null)
              }}
              invalid={error?.field === 'date'}
              describedBy="settlement-error"
            />
            <PaymentMethodField id="settlement-method" value={method} onChange={setMethod} />
            <TextField
              id="settlement-notes"
              label="Observações (opcional)"
              maxLength={240}
              value={notes}
              onChange={setNotes}
            />
          </div>
          <FormError id="settlement-error" message={error?.message ?? null} />
          <div className="flex justify-end">
            <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
              Revisar pagamento
            </button>
          </div>
        </form>
      )}
    </ActionShell>
  )
}
