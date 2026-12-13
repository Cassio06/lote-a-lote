import { WizardEditor, WizardSteps } from '../reservations/WizardLayout'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { formatBrlCents, generateIdempotencyKey } from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import { evaluateReservationConversionDeposit, type SalePreviewBreakdown } from '../../domain/sales'
import type { ConfirmSaleInput, EligibleSaleReservationDetail } from '../../sales/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Notice } from '../reservations/reservationUi'
import type { PendingSaleController, PendingSaleSnapshot, SaleAttempt } from './pendingSaleController'
import {
  EMPTY_SALE_DRAFT,
  previewSale,
  validateSaleDraft,
  type ReviewedSale,
  type SaleDraft,
  type SaleUnit,
} from './saleDraft'
import { formatProfit } from './saleFormat'
import { SaleReviewSummary } from './SaleReviewSummary'
import { SALE_FORM_ID, SaleTermsForm } from './SaleTermsForm'
import { SaleReviewStep, SummaryItem } from './saleUi'

interface SaleReview {
  readonly attempt: Extract<SaleAttempt, { commandType: 'confirm_sale' }>
  readonly sale: ReviewedSale
  readonly preview: SalePreviewBreakdown
  readonly units: readonly SaleUnit[]
  readonly receivableAfterCents: MoneyCents
}

interface SaleComposerProps {
  readonly companyId: string
  readonly controller: PendingSaleController
  readonly snapshot: PendingSaleSnapshot
  readonly units: readonly SaleUnit[]
  readonly businessDate: string | null
  /** Preenchido somente na conversão de reserva. */
  readonly reservation: EligibleSaleReservationDetail | null
  /** Dados em releitura ou com falha: não revisar nem confirmar sobre eles. */
  readonly outdated: boolean
  /** Seleção das unidades ou resumo da reserva, exibido acima das condições. */
  readonly children: ReactNode
  readonly onRemoveUnit?: (itemId: string) => void
}

/** A revisão vale para as versões e o sinal conferidos; qualquer divergência a invalida. */
function isStale(
  review: SaleReview,
  units: readonly SaleUnit[],
  reservation: EligibleSaleReservationDetail | null,
): boolean {
  const { payload } = review.attempt
  const sameUnits =
    payload.items.length === units.length &&
    payload.items.every((item) =>
      units.some((unit) => unit.itemId === item.itemId && unit.version === item.expectedVersion),
    )
  if (!sameUnits) return true
  if (payload.originKind !== 'reservation_conversion') return false
  return (
    reservation === null ||
    reservation.reservation.version !== payload.expectedReservationVersion ||
    reservation.reservation.netReceivedCents !== payload.expectedNetDepositCents
  )
}

export function SaleComposer({
  companyId,
  controller,
  snapshot,
  units,
  businessDate,
  reservation,
  outdated,
  children,
  onRemoveUnit,
}: SaleComposerProps) {
  const [draft, setDraft] = useState<SaleDraft>(EMPTY_SALE_DRAFT)
  const [error, setError] = useState<{ fieldId: string; message: string } | null>(null)
  const [review, setReview] = useState<SaleReview | null>(null)
  const [seenRevision, setSeenRevision] = useState(snapshot.revision)
  const installmentKey = useRef(0)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const restoreFormFocus = useRef(false)

  // Um resultado definitivo encerra a revisão; o rascunho permanece.
  if (seenRevision !== snapshot.revision) {
    setSeenRevision(snapshot.revision)
    setReview(null)
  }

  useEffect(() => {
    if (review) {
      reviewHeadingRef.current?.focus()
    } else if (restoreFormFocus.current) {
      restoreFormFocus.current = false
      document.getElementById('sale-delivery-date')?.focus()
    }
  }, [review])

  const locked = snapshot.marker !== null
  const netDeposit = reservation?.reservation.netReceivedCents ?? parseMoneyCents(0)
  const livePreview = previewSale(draft, units)
  const liveDeposit = livePreview
    ? evaluateReservationConversionDeposit(livePreview.chargedAmountCents, netDeposit)
    : null

  function update(patch: Partial<SaleDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }))
    setError(null)
  }

  function addInstallment() {
    installmentKey.current += 1
    update({
      installments: [
        ...draft.installments,
        { key: installmentKey.current, amount: '', dueDate: '', label: '' },
      ],
    })
  }

  function reject(fieldId: string, message: string) {
    setError({ fieldId, message })
    document.getElementById(fieldId)?.focus()
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated || !businessDate) return
    controller.dismissResolution()
    if (units.length === 0) {
      reject('sale-item-search', 'Selecione ao menos uma unidade.')
      return
    }
    const validation = validateSaleDraft(draft, units, {
      businessDate,
      netDepositCents: netDeposit,
      defaultCustomerName: reservation?.reservation.customerName ?? null,
      defaultCustomerContact: reservation?.reservation.customerContact ?? null,
    })
    if (!validation.ok) {
      reject(validation.fieldId, validation.message)
      return
    }
    setError(null)
    const base = {
      companyId,
      idempotencyKey: generateIdempotencyKey('neg02-sale'),
      ...validation.sale,
    }
    const payload: ConfirmSaleInput = reservation
      ? {
          ...base,
          originKind: 'reservation_conversion',
          reservationId: reservation.reservation.id,
          expectedReservationVersion: reservation.reservation.version,
          expectedNetDepositCents: netDeposit,
        }
      : { ...base, originKind: 'direct' }
    setReview({
      attempt: {
        commandType: 'confirm_sale',
        payload,
        unitLabels: units.map((unit) => unit.sku),
        chargedAmountCents: validation.preview.chargedAmountCents,
      },
      sale: validation.sale,
      preview: validation.preview,
      units,
      receivableAfterCents: validation.receivableAfterCents,
    })
  }

  function handleEdit() {
    restoreFormFocus.current = true
    setReview(null)
  }

  if (locked) {
    return (
      <Notice>
        Há uma confirmação pendente nesta empresa. Resolva-a no painel acima para registrar outra
        venda. O preenchimento fica guardado nesta tela.
      </Notice>
    )
  }

  if (review) {
    return (
      <>
        <WizardSteps review />
          <section
          aria-labelledby="titulo-revisao-venda"
          className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
        >
          <h2 id="titulo-revisao-venda" className="text-lg font-bold text-[var(--hm-text)]">
            {reservation ? 'Conversão de reserva em venda' : 'Venda direta'}
          </h2>
          <SaleReviewStep
            headingRef={reviewHeadingRef}
            stale={isStale(review, units, reservation)}
            disabled={outdated}
            confirmLabel="Confirmar venda"
            onEdit={handleEdit}
            // A revisão permanece: se o armazenamento recusar, confirmar de novo usa a mesma chave.
            onConfirm={() => controller.submit(review.attempt)}
          >
            <SaleReviewSummary
              sale={review.sale}
              preview={review.preview}
              units={review.units}
              receivableAfterCents={review.receivableAfterCents}
              netDepositCents={netDeposit}
              carriedPayments={reservation?.carriedPayments ?? []}
            />
          </SaleReviewStep>
        </section>
      </>
    )
  }

  const exceeds = liveDeposit?.exceedsSaleCharged ?? false

  return (
    <>
      <WizardSteps review={false} />
      <WizardEditor
        issue={error}
        alert={
          !error && exceeds && liveDeposit ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              O sinal supera o valor cobrado em {formatBrlCents(liveDeposit.excessDepositCents)}.
              Trate o excedente na reserva antes de converter.
            </p>
          ) : null
        }
        summary={
          <>
            <SummaryItem
              label="Valor cobrado"
              value={formatBrlCents(livePreview?.chargedAmountCents, '—')}
            />
            <SummaryItem
              label={netDeposit > 0 ? 'A receber após sinal' : 'A receber'}
              value={formatBrlCents(liveDeposit?.receivableRemainingAfterDepositCents, '—')}
            />
            <SummaryItem
              label="Lucro previsto"
              value={livePreview ? formatProfit(livePreview.profitCents) : '—'}
            />
          </>
        }
        actions={<>
          {error ? (
            <button
              type="button"
              onClick={() => document.getElementById(error.fieldId)?.focus()}
              className={SECONDARY_BUTTON}
            >
              Ir ao campo
            </button>
          ) : null}
          <button
            type="submit"
            form={SALE_FORM_ID}
            disabled={!businessDate || outdated}
            className={PRIMARY_BUTTON}
          >
            Revisar venda
          </button>
        </>}
      >
        {children}

        <SaleTermsForm
          draft={draft}
          onChange={update}
          units={units}
          businessDate={businessDate}
          reservation={reservation?.reservation ?? null}
          errorFieldId={error?.fieldId ?? null}
          onSubmit={handleReview}
          onAddInstallment={addInstallment}
          onRemoveUnit={onRemoveUnit}
        />
      </WizardEditor>
    </>
  )
}
