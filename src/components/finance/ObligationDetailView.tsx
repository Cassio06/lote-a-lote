import { DocumentsBlock } from '../documents/Documents'
import { DataTable } from '../ui/DataTable'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  formatTimestampPtBr,
  generateIdempotencyKey,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import { parseMoneyCents } from '../../domain/contracts'
import {
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  RECONCILIATION_STATUS_LABELS,
  type PaymentMethod,
} from '../../domain/finance'
import type {
  FinanceService,
  FinancialObligationDetail,
  FinancialSettlementItem,
} from '../../finance/types'
import { ArrowLeftIcon, RefreshIcon } from '../Icons'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON, dueTone } from './financeStyles'
import type {
  PendingFinanceController,
  PendingFinanceSnapshot,
  SettlementAttempt,
} from './pendingFinanceController'

const MIN_REVERSAL_REASON_LENGTH = 5

function formatDayMonthPtBr(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  return match ? `${match[3]}/${match[2]}` : isoDate
}

interface ObligationDetailViewProps {
  readonly companyId: string
  readonly obligationId: string
  readonly service: FinanceService
  readonly controller: PendingFinanceController
  readonly snapshot: PendingFinanceSnapshot
  readonly onBack: () => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
}

interface DetailLoad {
  readonly requestKey: string
  readonly detail: FinancialObligationDetail | null
  readonly error: string | null
}

type FieldError = { readonly field: 'amount' | 'date'; readonly message: string }

export function ObligationDetailView({
  companyId,
  obligationId,
  service,
  controller,
  snapshot,
  onBack,
  onOpenAcquisition,
  onOpenInventoryItem,
}: ObligationDetailViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<DetailLoad | null>(null)
  const requestKey = `${reloadToken}:${snapshot.revision}`

  const [amountInput, setAmountInput] = useState('')
  const [dateInput, setDateInput] = useState<string | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | ''>('pix')
  const [notesInput, setNotesInput] = useState('')
  const [fieldError, setFieldError] = useState<FieldError | null>(null)
  const [review, setReview] = useState<SettlementAttempt | null>(null)
  const [reversalTarget, setReversalTarget] = useState<FinancialSettlementItem | null>(null)
  const [reversalReason, setReversalReason] = useState('')
  const [reversalError, setReversalError] = useState<string | null>(null)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)

  // Uma gravação confirmada encerra o rascunho; recusas e cancelamentos o preservam.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    setAmountInput('')
    setDateInput(null)
    setNotesInput('')
    setReview(null)
    setReversalTarget(null)
    setReversalReason('')
    setReversalError(null)
  }

  const headingRef = useRef<HTMLHeadingElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const reversalHeadingRef = useRef<HTMLHeadingElement>(null)
  const reversalReasonRef = useRef<HTMLTextAreaElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const restoreAmountFocus = useRef(false)
  const focusedHeading = useRef(false)

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.getObligationDetail(companyId, obligationId)
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      setLoad((previous) => ({
        requestKey,
        detail: res.ok ? res.data : (previous?.detail ?? null),
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, obligationId, requestKey, service])

  const detail = load?.detail ?? null
  const obligation = detail?.obligation ?? null
  const dueKind = obligation && detail ? dueTone(obligation, detail.businessDate) : null
  const dueClass =
    dueKind === 'overdue' ? 'text-[var(--hm-risk)]' : dueKind === 'soon' ? 'text-[var(--hm-attention)]' : 'text-[var(--hm-text)]'
  const reloading = load === null || load.requestKey !== requestKey
  const loadError = reloading ? null : load.error
  const outdated = reloading || loadError !== null
  const locked = snapshot.marker !== null
  const isReviewStale =
    review !== null && obligation !== null && obligation.version !== review.payload.expectedVersion

  useEffect(() => {
    if (detail && !focusedHeading.current) {
      focusedHeading.current = true
      headingRef.current?.focus()
    }
  }, [detail])

  useEffect(() => {
    if (review) {
      reviewHeadingRef.current?.focus()
    } else if (restoreAmountFocus.current) {
      restoreAmountFocus.current = false
      amountRef.current?.focus()
    }
  }, [review])

  useEffect(() => {
    if (reversalTarget) {
      reversalHeadingRef.current?.focus()
    }
  }, [reversalTarget])

  function handleOpenReversal(settlement: FinancialSettlementItem) {
    if (locked || outdated) return
    controller.dismissResolution()
    setReversalTarget(settlement)
    setReversalReason('')
    setReversalError(null)
  }

  function handleCancelReversal() {
    setReversalTarget(null)
    setReversalReason('')
    setReversalError(null)
  }

  function handleConfirmReversal(event: FormEvent) {
    event.preventDefault()
    if (!detail || !obligation || !reversalTarget || locked || outdated) return
    const trimmed = reversalReason.trim()
    if (trimmed.length < MIN_REVERSAL_REASON_LENGTH) {
      setReversalError('Informe um motivo com pelo menos 5 caracteres.')
      reversalReasonRef.current?.focus()
      return
    }
    setReversalError(null)
    const target = reversalTarget
    setReversalTarget(null)
    setReversalReason('')
    void controller.submitReversal({
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('fin05-rev'),
        settlementId: target.id,
        obligationId: obligation.id,
        reason: trimmed,
        expectedVersion: obligation.version,
      },
      amountCents: target.amountCents,
      settlementDate: target.settlementDate,
      balanceBeforeCents: obligation.remainingAmountCents,
      balanceAfterCents: parseMoneyCents(obligation.remainingAmountCents + target.amountCents),
    })
  }

  function rejectField(error: FieldError) {
    setFieldError(error)
    const target = error.field === 'amount' ? amountRef : dateRef
    target.current?.focus()
  }

  function handlePrepareReview(event: FormEvent) {
    event.preventDefault()
    if (!detail || !obligation || locked || outdated) return
    controller.dismissResolution()
    setFieldError(null)

    const parsed = parseBrlInputToCents(amountInput)
    if (!parsed.ok || parsed.value === null || parsed.value <= 0) {
      rejectField({
        field: 'amount',
        message: 'Informe um valor positivo em reais para o pagamento (ex.: 400,00).',
      })
      return
    }
    if (parsed.value > obligation.remainingAmountCents) {
      rejectField({
        field: 'amount',
        message: `O valor informado (${formatBrlCents(parsed.value)}) excede o saldo em aberto (${formatBrlCents(obligation.remainingAmountCents)}).`,
      })
      return
    }
    const settlementDate = dateInput ?? detail.businessDate
    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate) || settlementDate < '1970-01-01') {
      rejectField({ field: 'date', message: 'Informe a data efetiva do pagamento.' })
      return
    }
    if (settlementDate > detail.businessDate) {
      rejectField({
        field: 'date',
        message: `A data efetiva não pode ser posterior a ${formatIsoDatePtBr(detail.businessDate)}, data atual da empresa.`,
      })
      return
    }

    setReview({
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('fin01-pay'),
        obligationId: obligation.id,
        amountCents: parsed.value,
        settlementDate,
        expectedVersion: obligation.version,
        paymentMethod: paymentMethod || null,
        notes: notesInput.trim() || null,
      },
      balanceBeforeCents: obligation.remainingAmountCents,
      balanceAfterCents: parseMoneyCents(obligation.remainingAmountCents - parsed.value),
    })
  }

  function handleEdit() {
    restoreAmountFocus.current = true
    setReview(null)
  }

  function handleConfirm() {
    if (!review || locked || outdated || isReviewStale) return
    setReview(null)
    void controller.submit(review)
  }

  const reviewMethod = review?.payload.paymentMethod

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>Voltar ao financeiro</span>
        </button>
        <button
          type="button"
          onClick={() => setReloadToken((previous) => previous + 1)}
          disabled={reloading}
          className={SECONDARY_BUTTON}
        >
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{reloading && detail ? 'Atualizando...' : 'Atualizar'}</span>
        </button>
      </div>

      {!detail && !loadError ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando a obrigação financeira...
        </p>
      ) : null}

      {loadError ? (
        <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            {detail
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar a obrigação'}
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">{loadError}</p>
          <button
            type="button"
            onClick={() => setReloadToken((previous) => previous + 1)}
            className={PRIMARY_BUTTON}
          >
            Tentar novamente
          </button>
        </section>
      ) : null}

      {detail && obligation ? (
        <>
          <section
            aria-labelledby="titulo-detalhe-obrigacao"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="hm-badge-action rounded-full px-2.5 py-0.5 text-xs font-semibold">
                    {OBLIGATION_ORIGIN_LABELS[obligation.obligationOrigin]}
                  </span>
                  <span
                    className={[
                      'rounded-full px-2.5 py-0.5 text-xs font-semibold',
                      obligation.status === 'paid' ? 'hm-badge-gain' : 'hm-badge-attention',
                    ].join(' ')}
                  >
                    {OBLIGATION_STATUS_LABELS[obligation.status]}
                  </span>
                  {obligation.isOverdue ? (
                    <span className="rounded-full bg-[var(--hm-risk)] px-2.5 py-0.5 text-xs font-bold text-white">
                      Vencida
                    </span>
                  ) : null}
                </div>
                <h1
                  id="titulo-detalhe-obrigacao"
                  ref={headingRef}
                  tabIndex={-1}
                  className="mt-2 font-title text-xl leading-tight font-semibold break-words text-[var(--hm-text)] sm:text-[28px]"
                >
                  {obligation.description}
                </h1>
                {obligation.counterpartyName ? (
                  <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
                    Destinatário:{' '}
                    <strong className="text-[var(--hm-text)]">{obligation.counterpartyName}</strong>
                  </p>
                ) : null}
                <p className="mt-0.5 text-xs text-[var(--hm-text-muted)]">
                  Data da empresa: {formatIsoDatePtBr(detail.businessDate)} ({detail.timezone})
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {obligation.originAcquisitionId && onOpenAcquisition ? (
                  <button
                    type="button"
                    onClick={() => onOpenAcquisition(obligation.originAcquisitionId!)}
                    className={`${SECONDARY_BUTTON} text-left break-words`}
                  >
                    Ver compra: {obligation.acquisitionTitle ?? 'origem'}
                  </button>
                ) : null}
                {obligation.originItemId && onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(obligation.originItemId!)}
                    className={`${SECONDARY_BUTTON} text-left break-words`}
                  >
                    Ver peça: {obligation.itemSku ?? obligation.itemTitle ?? 'item'}
                  </button>
                ) : null}
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 tabular-nums sm:grid-cols-2 lg:grid-cols-4">
              <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
                <dt className="text-sm text-[var(--hm-text-secondary)]">Valor devido</dt>
                <dd className="mt-1 text-xl font-semibold break-words text-[var(--hm-text)]">
                  {formatBrlCents(obligation.originalAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
                <dt className="text-sm text-[var(--hm-text-secondary)]">
                  Pago (saiu do caixa)
                </dt>
                <dd className="mt-1 text-xl font-semibold break-words text-[var(--hm-text)]">
                  {formatBrlCents(obligation.paidAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
                <dt className="text-sm text-[var(--hm-text-secondary)]">
                  Saldo previsto em aberto
                </dt>
                <dd className="mt-1 text-xl font-semibold break-words text-[var(--hm-text)]">
                  {formatBrlCents(obligation.remainingAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
                <dt className="text-sm text-[var(--hm-text-secondary)]">Vencimento</dt>
                <dd className={`mt-1 text-xl font-semibold ${dueClass}`}>
                  {obligation.dueDate
                    ? formatIsoDatePtBr(obligation.dueDate)
                    : 'Sem vencimento informado'}
                </dd>
                <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  Mês de referência: {formatIsoDatePtBr(obligation.competenceDate)}
                </dd>
              </div>
            </dl>
          </section>

          {obligation.remainingAmountCents > 0 && obligation.status !== 'cancelled' ? (
            <section
              aria-labelledby="titulo-registrar-pagamento"
              className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
            >
              <div>
                <h2
                  id="titulo-registrar-pagamento"
                  className="text-xl leading-tight font-semibold text-[var(--hm-text)]"
                >
                  Registrar pagamento (total ou parcial)
                </h2>
                <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                  Registra o pagamento e a saída de caixa juntos. Valor contratado, frete e custos
                  das peças não mudam.
                </p>
              </div>

              {locked ? (
                <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                  Há uma confirmação pendente nesta empresa. Resolva-a no painel acima para registrar
                  outro pagamento.
                </p>
              ) : review ? (
                <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
                  <h3
                    ref={reviewHeadingRef}
                    tabIndex={-1}
                    className="text-sm font-bold text-[var(--hm-text)]"
                  >
                    Revise antes de confirmar
                  </h3>

                  {isReviewStale ? (
                    <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
                      O saldo desta obrigação mudou em outra operação. Volte, confira e revise
                      novamente.
                    </p>
                  ) : null}

                  <dl className="grid grid-cols-1 gap-3 tabular-nums sm:grid-cols-2 lg:grid-cols-3">
                    <div className="min-w-0">
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saída no caixa</dt>
                      <dd className="text-lg font-bold break-words text-[var(--hm-text)]">
                        {formatBrlCents(review.payload.amountCents)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saldo atual</dt>
                      <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
                        {formatBrlCents(review.balanceBeforeCents)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saldo após (prévia)</dt>
                      <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
                        {formatBrlCents(review.balanceAfterCents)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Data efetiva</dt>
                      <dd className="text-sm font-bold text-[var(--hm-text)]">
                        {formatIsoDatePtBr(review.payload.settlementDate)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Meio</dt>
                      <dd className="text-sm font-bold text-[var(--hm-text)]">
                        {reviewMethod ? PAYMENT_METHOD_LABELS[reviewMethod] : 'Não informado'}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-[var(--hm-text-muted)]">Observações</dt>
                      <dd className="text-sm break-words text-[var(--hm-text)]">
                        {review.payload.notes ?? 'Nenhuma'}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-col-reverse gap-2 border-t border-[var(--hm-border)] pt-3 sm:flex-row sm:justify-end">
                    <button type="button" onClick={handleEdit} className={SECONDARY_BUTTON}>
                      Editar dados
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirm}
                      disabled={outdated || isReviewStale}
                      className={PRIMARY_BUTTON}
                    >
                      Confirmar pagamento
                    </button>
                  </div>
                </div>
              ) : (
                <form noValidate onSubmit={handlePrepareReview} className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <label htmlFor="settlement-amount" className={FIELD_LABEL}>
                        Valor do pagamento (R$)
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="settlement-amount"
                          ref={amountRef}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          value={amountInput}
                          onChange={(event) => {
                            setAmountInput(event.target.value)
                            setFieldError(null)
                          }}
                          placeholder={`Máx. ${formatCentsForInput(obligation.remainingAmountCents)}`}
                          aria-invalid={fieldError?.field === 'amount'}
                          aria-describedby={
                            fieldError?.field === 'amount' ? 'settlement-error' : undefined
                          }
                          className={`${FIELD} flex-1`}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setAmountInput(formatCentsForInput(obligation.remainingAmountCents))
                            setFieldError(null)
                          }}
                          className={`${SECONDARY_BUTTON} shrink-0`}
                        >
                          Saldo total
                        </button>
                      </div>
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5">
                      <label htmlFor="settlement-date" className={FIELD_LABEL}>
                        Data efetiva do pagamento
                      </label>
                      <input
                        id="settlement-date"
                        ref={dateRef}
                        type="date"
                        max={detail.businessDate}
                        value={dateInput ?? detail.businessDate}
                        onChange={(event) => {
                          setDateInput(event.target.value)
                          setFieldError(null)
                        }}
                        aria-invalid={fieldError?.field === 'date'}
                        aria-describedby={
                          fieldError?.field === 'date' ? 'settlement-error' : undefined
                        }
                        className={FIELD}
                      />
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5">
                      <label htmlFor="settlement-method" className={FIELD_LABEL}>
                        Meio de pagamento (opcional)
                      </label>
                      <select
                        id="settlement-method"
                        value={paymentMethod}
                        onChange={(event) =>
                          setPaymentMethod(event.target.value as PaymentMethod | '')
                        }
                        className={FIELD}
                      >
                        <option value="">Não informado</option>
                        {PAYMENT_METHOD_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="settlement-notes" className={FIELD_LABEL}>
                      Observações do pagamento (opcional)
                    </label>
                    <input
                      id="settlement-notes"
                      type="text"
                      maxLength={240}
                      value={notesInput}
                      onChange={(event) => setNotesInput(event.target.value)}
                      placeholder="Ex.: parcela 1 de 2"
                      className={FIELD}
                    />
                  </div>

                  {fieldError ? (
                    <p
                      id="settlement-error"
                      role="alert"
                      className="hm-badge-attention rounded-xl p-3 text-sm"
                    >
                      {fieldError.message}
                    </p>
                  ) : null}

                  <div className="flex justify-end">
                    <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
                      Revisar pagamento
                    </button>
                  </div>
                </form>
              )}
            </section>
          ) : (
            <p className="hm-surface rounded-2xl p-4 text-sm text-[var(--hm-text-secondary)] sm:p-6">
              {obligation.status === 'cancelled'
                ? 'Obrigação cancelada: não recebe pagamentos.'
                : 'Obrigação quitada: não há saldo em aberto.'}
            </p>
          )}

          <section
            aria-labelledby="titulo-pagamentos-registrados"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div>
              <h2
                id="titulo-pagamentos-registrados"
                className="text-xl leading-tight font-semibold text-[var(--hm-text)]"
              >
                Pagamentos registrados ({detail.settlements.length})
              </h2>
              <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                Cada pagamento ou estorno tem um único lançamento no caixa.
              </p>
            </div>

            {detail.settlements.length === 0 ? (
              <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                Nenhum pagamento registrado para esta obrigação.
              </p>
            ) : (() => {
              const reversalByOriginalId = new Map<string, FinancialSettlementItem>()
              for (const item of detail.settlements) {
                if (item.reversalOf) {
                  reversalByOriginalId.set(item.reversalOf, item)
                }
              }
              const canReverseObligation =
                obligation.obligationOrigin === 'general_expense' && Boolean(service.reverseSettlement)
              const hasReversibleRow =
                canReverseObligation &&
                detail.settlements.some(
                  (item) => !item.reversalOf && !reversalByOriginalId.has(item.id),
                )
              return (
                <>
                  {reversalTarget ? (
                    <form
                      noValidate
                      onSubmit={handleConfirmReversal}
                      aria-labelledby="titulo-desfazer-pagamento"
                      className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--hm-attention-border)] p-4"
                    >
                      <h3
                        id="titulo-desfazer-pagamento"
                        ref={reversalHeadingRef}
                        tabIndex={-1}
                        className="text-sm font-bold text-[var(--hm-text)]"
                      >
                        Confirmar estorno do pagamento
                      </h3>
                      <p className="text-xs leading-relaxed break-words text-[var(--hm-text-secondary)] sm:text-sm">
                        O valor de{' '}
                        <strong className="text-[var(--hm-text)]">
                          {formatBrlCents(reversalTarget.amountCents)}
                        </strong>{' '}
                        (pago em {formatIsoDatePtBr(reversalTarget.settlementDate)}) volta para o
                        caixa em {formatIsoDatePtBr(detail.businessDate)} e a despesa volta a ficar
                        a pagar com saldo de{' '}
                        <strong className="text-[var(--hm-text)]">
                          {formatBrlCents(
                            parseMoneyCents(
                              obligation.remainingAmountCents + reversalTarget.amountCents,
                            ),
                          )}
                        </strong>
                        . O histórico fica preservado.
                      </p>
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor="reversal-reason" className={FIELD_LABEL}>
                          Motivo (mínimo 5 caracteres)
                        </label>
                        <textarea
                          id="reversal-reason"
                          ref={reversalReasonRef}
                          rows={2}
                          minLength={MIN_REVERSAL_REASON_LENGTH}
                          maxLength={500}
                          value={reversalReason}
                          onChange={(event) => {
                            setReversalReason(event.target.value)
                            setReversalError(null)
                          }}
                          placeholder="Ex.: marcado como pago por engano"
                          aria-invalid={reversalError !== null}
                          aria-describedby={reversalError ? 'reversal-error' : undefined}
                          className={FIELD}
                        />
                      </div>
                      {reversalError ? (
                        <p
                          id="reversal-error"
                          role="alert"
                          className="hm-badge-attention rounded-xl p-3 text-sm"
                        >
                          {reversalError}
                        </p>
                      ) : null}
                      <div className="flex flex-col-reverse gap-2 border-t border-[var(--hm-border)] pt-3 sm:flex-row sm:justify-end">
                        <button
                          type="button"
                          onClick={handleCancelReversal}
                          disabled={locked}
                          className={SECONDARY_BUTTON}
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          disabled={locked || outdated}
                          className={PRIMARY_BUTTON}
                        >
                          Confirmar estorno
                        </button>
                      </div>
                    </form>
                  ) : null}

                  <DataTable
                    label="Pagamentos registrados"
                    rows={detail.settlements}
                    rowKey={(settlement) => settlement.id}
                    columns={[
                      { label: "Data efetiva", cell: (settlement) => (
                        <>
                          <span className="sm:sr-only">Data efetiva </span>
                          {formatIsoDatePtBr(settlement.settlementDate)}
                        </>
                      ) },
                      { label: "Meio e situação", cell: (settlement) => {
                        const isReversal = Boolean(settlement.reversalOf)
                        const reversal = reversalByOriginalId.get(settlement.id) ?? null
                        return (
                          <>
                            <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                              {isReversal ? (
                                <>
                                  <strong className="text-[var(--hm-text)]">Estorno de pagamento</strong>
                                  {settlement.reason ? ` · Motivo: ${settlement.reason}` : ''}
                                </>
                              ) : (
                                <>
                                  {settlement.paymentMethod
                                    ? PAYMENT_METHOD_LABELS[settlement.paymentMethod]
                                    : 'Meio não informado'}{' '}
                                  · {RECONCILIATION_STATUS_LABELS[settlement.reconciliationStatus]}
                                  {settlement.notes ? ` · ${settlement.notes}` : ''}
                                </>
                              )}
                            </p>
                            {reversal ? (
                              <p className="mt-1 text-xs font-semibold break-words text-[var(--hm-attention)]">
                                Pagamento desfeito em {formatDayMonthPtBr(reversal.settlementDate)}:{' '}
                                {reversal.reason ?? ''}
                              </p>
                            ) : null}
                            <p className="mt-0.5 font-mono text-[11px] text-[var(--hm-text-muted)]">
                              {isReversal ? 'Entrada no caixa' : 'Saída de caixa'}:{' '}
                              <span className="break-all">{settlement.cashEntryId}</span>
                            </p>
                          </>
                        )
                      } },
                      { label: "Valor", numeric: true, cell: (settlement) => (
                        <span className={settlement.reversalOf ? 'font-semibold text-[var(--hm-gain)]' : undefined}>
                          {settlement.reversalOf ? '+' : ''}
                          {formatBrlCents(settlement.amountCents)}
                        </span>
                      ) },
                      { label: "Gravado em", cell: (settlement) => formatTimestampPtBr(settlement.recordedAt) },
                    ]}
                    rowActions={
                      hasReversibleRow
                        ? (settlement) => {
                            const isReversal = Boolean(settlement.reversalOf)
                            const alreadyReversed = reversalByOriginalId.has(settlement.id)
                            if (isReversal || alreadyReversed) return null
                            return (
                              <button
                                type="button"
                                disabled={locked || outdated || reversalTarget?.id === settlement.id}
                                onClick={() => handleOpenReversal(settlement)}
                                className={SECONDARY_BUTTON}
                              >
                                Desfazer pagamento
                              </button>
                            )
                          }
                        : undefined
                    }
                  />
                </>
              )
            })()}
          </section>
          <DocumentsBlock companyId={companyId} link={{ type: 'obligation', id: obligationId }}
            initialMonth={obligation.competenceDate} />
        </>
      ) : null}
    </div>
  )
}
