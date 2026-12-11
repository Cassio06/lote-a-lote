import { useCallback, useEffect, useState } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  formatTimestampPtBr,
  generateIdempotencyKey,
  getTodayIsoDate,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import {
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  RECONCILIATION_STATUS_LABELS,
  type PaymentMethod,
} from '../../domain/finance'
import {
  clearAllPendingFinanceCommandMarkers,
  clearPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
} from '../../finance/pendingFinanceCommandStorage'
import {
  isUncertainFinanceOutcome,
  type FinanceService,
  type FinancialObligationDetail,
  type RecordSettlementInput,
} from '../../finance/types'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  RefreshIcon,
} from '../Icons'

interface ObligationDetailViewProps {
  readonly userId: string
  readonly companyId: string
  readonly obligationId: string
  readonly service: FinanceService
  readonly initialBanner?: string | null
  readonly onBack: () => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onSettlementRecorded?: () => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'loaded'; readonly detail: FinancialObligationDetail; readonly reloading: boolean }

interface ReviewSnapshot {
  readonly expectedVersion: number
  readonly balanceBeforeCents: MoneyCents
  readonly amountCents: MoneyCents
  readonly balanceAfterCents: MoneyCents
  readonly settlementDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly notes: string | null
  readonly idempotencyKey: string
}

interface LockedUncertainSettlement {
  readonly payload: RecordSettlementInput
  readonly errorMessage: string
}

export function ObligationDetailView({
  userId,
  companyId,
  obligationId,
  service,
  initialBanner = null,
  onBack,
  onOpenAcquisition,
  onOpenInventoryItem,
  onSettlementRecorded,
  onSessionExpired,
  onPendingMarkerChanged,
}: ObligationDetailViewProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const [banner, setBanner] = useState<string | null>(initialBanner)

  // Formulário e revisão explícita de pagamento
  const [amountInput, setAmountInput] = useState('')
  const [settlementDate, setSettlementDate] = useState(() => getTodayIsoDate())
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | ''>('pix')
  const [notesInput, setNotesInput] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reviewSnapshot, setReviewSnapshot] = useState<ReviewSnapshot | null>(null)
  const [lockedSubmission, setLockedSubmission] = useState<LockedUncertainSettlement | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [abandoning, setAbandoning] = useState(false)

  const isBusy = submitting || checking || abandoning

  const triggerReload = useCallback(() => {
    setState((prev) =>
      prev.status === 'loaded' ? { ...prev, reloading: true } : { status: 'loading' },
    )
    setReloadToken((prev) => prev + 1)
  }, [])

  useEffect(() => {
    let active = true
    async function loadDetail() {
      const res = await service.getObligationDetail(companyId, obligationId)
      if (!active) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          clearAllPendingFinanceCommandMarkers()
          onSessionExpired()
          return
        }
        setState({ status: 'error', message: res.message })
        return
      }
      setState({ status: 'loaded', detail: res.data, reloading: false })
    }
    void loadDetail()
    return () => {
      active = false
    }
  }, [companyId, obligationId, onSessionExpired, reloadToken, service])

  const detail = state.status === 'loaded' ? state.detail : null
  const obligation = detail?.obligation ?? null
  const isReviewStale =
    reviewSnapshot !== null &&
    lockedSubmission === null &&
    obligation !== null &&
    obligation.version !== reviewSnapshot.expectedVersion

  function handlePrepareReview() {
    if (!obligation || lockedSubmission) return
    setFormError(null)
    setNotice(null)

    const parsed = parseBrlInputToCents(amountInput)
    if (!parsed.ok || parsed.value === null || parsed.value <= 0) {
      setFormError('Informe um valor positivo em reais para o pagamento (ex.: 400,00).')
      return
    }
    if (parsed.value > obligation.remainingAmountCents) {
      setFormError(
        `O valor informado (${formatBrlCents(parsed.value)}) excede o saldo em aberto (${formatBrlCents(obligation.remainingAmountCents)}).`,
      )
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate)) {
      setFormError('Informe a data efetiva do pagamento.')
      return
    }

    const balanceAfter = parseMoneyCents(obligation.remainingAmountCents - parsed.value)
    setReviewSnapshot({
      expectedVersion: obligation.version,
      balanceBeforeCents: obligation.remainingAmountCents,
      amountCents: parsed.value,
      balanceAfterCents: balanceAfter,
      settlementDate,
      paymentMethod: paymentMethod || null,
      notes: notesInput.trim() || null,
      idempotencyKey: generateIdempotencyKey('fin01-pay'),
    })
  }

  async function submitSettlement(payload: RecordSettlementInput) {
    setSubmitting(true)
    setFormError(null)
    setNotice(null)

    savePendingFinanceCommandMarker(userId, companyId, {
      commandType: 'record_financial_settlement',
      idempotencyKey: payload.idempotencyKey,
      obligationId: payload.obligationId,
      startedAt: new Date().toISOString(),
    })
    onPendingMarkerChanged?.()

    const res = await service.recordSettlement(payload)
    setSubmitting(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      if (isUncertainFinanceOutcome(res.code)) {
        setLockedSubmission({ payload, errorMessage: res.message })
        setFormError(res.message)
        return
      }

      clearPendingFinanceCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setFormError(res.message)
      if (res.code === 'version_conflict') {
        triggerReload()
      }
      return
    }

    clearPendingFinanceCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)
    setReviewSnapshot(null)
    setAmountInput('')
    setNotesInput('')
    setBanner(
      res.data.replayed
        ? `Pagamento de ${formatBrlCents(res.data.amountCents)} já estava confirmado para esta chave (sem duplicação no caixa).`
        : `Pagamento de ${formatBrlCents(res.data.amountCents)} confirmado em ${formatIsoDatePtBr(res.data.settlementDate)} com saída vinculada no caixa. Saldo restante: ${formatBrlCents(res.data.remainingAmountCents)}.`,
    )
    onSettlementRecorded?.()
    triggerReload()
  }

  async function handleConfirmSettlement() {
    if (lockedSubmission) {
      await submitSettlement(lockedSubmission.payload)
      return
    }
    if (!reviewSnapshot || !obligation || isReviewStale) {
      return
    }
    await submitSettlement({
      companyId,
      idempotencyKey: reviewSnapshot.idempotencyKey,
      obligationId: obligation.id,
      amountCents: reviewSnapshot.amountCents,
      settlementDate: reviewSnapshot.settlementDate,
      expectedVersion: reviewSnapshot.expectedVersion,
      paymentMethod: reviewSnapshot.paymentMethod,
      notes: reviewSnapshot.notes,
    })
  }

  async function handleCheckOnServer() {
    if (!lockedSubmission) return
    setChecking(true)
    setFormError(null)
    setNotice(null)

    const res = await service.checkCommandResult(
      companyId,
      'record_financial_settlement',
      lockedSubmission.payload.idempotencyKey,
    )
    setChecking(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setFormError(res.message)
      return
    }

    if (res.data.status === 'completed' && res.data.commandType === 'record_financial_settlement') {
      clearPendingFinanceCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setReviewSnapshot(null)
      setAmountInput('')
      setBanner(
        `Pagamento anterior de ${formatBrlCents(res.data.result.amountCents)} recuperado com segurança (sem duplicar saída no caixa).`,
      )
      onSettlementRecorded?.()
      triggerReload()
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingFinanceCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setReviewSnapshot(null)
      setNotice(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode revisar e enviar um novo pagamento.',
      )
      return
    }

    setFormError(
      res.data.status === 'in_progress'
        ? 'O pagamento anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
        : 'Nenhum recibo confirmado até o momento — a tentativa original pode estar em trânsito. Verifique novamente, reenvie exatamente o mesmo pagamento ou cancele definitivamente a tentativa anterior no servidor.',
    )
  }

  async function handleAbandonOnServer() {
    if (!lockedSubmission) return
    setAbandoning(true)
    setFormError(null)
    setNotice(null)

    const res = await service.abandonCommand(
      companyId,
      'record_financial_settlement',
      lockedSubmission.payload.idempotencyKey,
    )
    setAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setFormError(res.message)
      return
    }

    clearPendingFinanceCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)
    setReviewSnapshot(null)

    if (res.data.outcome === 'completed' && res.data.commandType === 'record_financial_settlement') {
      setAmountInput('')
      setBanner(
        `Pagamento original de ${formatBrlCents(res.data.result.amountCents)} concluiu antes do cancelamento e foi recuperado sem duplicação.`,
      )
      onSettlementRecorded?.()
      triggerReload()
      return
    }

    setNotice(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Edição liberada.',
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
        >
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>Voltar ao financeiro</span>
        </button>

        <button
          type="button"
          onClick={triggerReload}
          disabled={state.status === 'loading' || (state.status === 'loaded' && state.reloading)}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
        >
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>Recarregar</span>
        </button>
      </div>

      {banner ? (
        <div
          role="status"
          className="hm-badge-gain flex items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{banner}</span>
        </div>
      ) : null}

      {state.status === 'loading' ? (
        <section className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando detalhes da obrigação financeira...
        </section>
      ) : null}

      {state.status === 'error' ? (
        <section role="alert" className="hm-surface flex flex-col gap-3 rounded-2xl p-6">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            Não foi possível carregar a obrigação
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">{state.message}</p>
          <div>
            <button
              type="button"
              onClick={triggerReload}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2 text-sm font-semibold text-[var(--hm-action-text)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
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
                    <span className="hm-badge-attention rounded-full px-2.5 py-0.5 text-xs font-bold">
                      Vencida
                    </span>
                  ) : null}
                </div>

                <h1
                  id="titulo-detalhe-obrigacao"
                  className="mt-2 break-words text-xl font-bold tracking-tight text-[var(--hm-text)] sm:text-2xl"
                >
                  {obligation.description}
                </h1>
                {obligation.counterpartyName ? (
                  <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
                    Destinatário: <strong className="text-[var(--hm-text)]">{obligation.counterpartyName}</strong>
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2">
                {obligation.originAcquisitionId && onOpenAcquisition ? (
                  <button
                    type="button"
                    onClick={() => onOpenAcquisition(obligation.originAcquisitionId!)}
                    className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                  >
                    Ver compra: {obligation.acquisitionTitle ?? 'origem'}
                  </button>
                ) : null}
                {obligation.originItemId && onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(obligation.originItemId!)}
                    className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                  >
                    Ver peça: {obligation.itemSku ?? obligation.itemTitle ?? 'item'}
                  </button>
                ) : null}
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Valor devido</dt>
                <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                  {formatBrlCents(obligation.originalAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Total pago</dt>
                <dd className="mt-1 text-base font-bold text-[var(--hm-gain)]">
                  {formatBrlCents(obligation.paidAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Saldo em aberto</dt>
                <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                  {formatBrlCents(obligation.remainingAmountCents)}
                </dd>
              </div>
              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Competência / vencimento
                </dt>
                <dd className="mt-1 text-sm font-bold text-[var(--hm-text)]">
                  {formatIsoDatePtBr(obligation.competenceDate)}
                </dd>
                <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  Venc.: {obligation.dueDate ? formatIsoDatePtBr(obligation.dueDate) : 'Sem vencimento informado'}
                </dd>
              </div>
            </dl>
          </section>

          {/* Registro de pagamento efetivo (total ou parcial) com revisão explícita */}
          {obligation.remainingAmountCents > 0 && obligation.status !== 'cancelled' ? (
            <section
              aria-labelledby="titulo-registrar-pagamento"
              className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
            >
              <div>
                <h2
                  id="titulo-registrar-pagamento"
                  className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                >
                  Registrar pagamento efetivo (total ou parcial)
                </h2>
                <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                  Grava a liquidação e a saída de caixa na mesma transação atômica, sem alterar valor
                  contratado, frete nem custos de peças.
                </p>
              </div>

              {notice ? (
                <div role="status" className="hm-badge-action rounded-xl p-3 text-sm">
                  {notice}
                </div>
              ) : null}

              {formError ? (
                <div
                  role="alert"
                  className="hm-badge-attention flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
                >
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              ) : null}

              {!reviewSnapshot && !lockedSubmission ? (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="settlement-amount"
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Valor do pagamento (R$)
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="settlement-amount"
                          type="text"
                          inputMode="decimal"
                          value={amountInput}
                          onChange={(e) => {
                            setAmountInput(e.target.value)
                            setFormError(null)
                          }}
                          placeholder={`Máx. ${formatCentsForInput(obligation.remainingAmountCents)}`}
                          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setAmountInput(formatCentsForInput(obligation.remainingAmountCents))
                            setFormError(null)
                          }}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          Saldo total
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="settlement-date"
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Data efetiva do pagamento
                      </label>
                      <input
                        id="settlement-date"
                        type="date"
                        value={settlementDate}
                        onChange={(e) => {
                          setSettlementDate(e.target.value)
                          setFormError(null)
                        }}
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="settlement-method"
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Meio de pagamento (opcional)
                      </label>
                      <select
                        id="settlement-method"
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod | '')}
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      >
                        <option value="">Não informado</option>
                        {PAYMENT_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="settlement-notes"
                      className="text-xs font-semibold text-[var(--hm-text)]"
                    >
                      Observações do pagamento (opcional)
                    </label>
                    <input
                      id="settlement-notes"
                      type="text"
                      maxLength={240}
                      value={notesInput}
                      onChange={(e) => setNotesInput(e.target.value)}
                      placeholder="Ex.: Comprovante Pix, parcela 1 de 2"
                      className="min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handlePrepareReview}
                      className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                    >
                      Revisar pagamento
                    </button>
                  </div>
                </div>
              ) : (
                <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
                  <p className="text-sm font-bold text-[var(--hm-text)]">
                    Revisão do pagamento antes de confirmar
                  </p>

                  {isReviewStale ? (
                    <div role="alert" className="hm-badge-attention rounded-xl p-3 text-xs sm:text-sm">
                      O saldo desta obrigação mudou em outra operação (versão atual {obligation.version}).
                      Volte e faça uma nova revisão antes de confirmar.
                    </div>
                  ) : null}

                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saldo atual</dt>
                      <dd className="text-sm font-bold text-[var(--hm-text)]">
                        {formatBrlCents(
                          reviewSnapshot?.balanceBeforeCents ?? obligation.remainingAmountCents,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saída no caixa</dt>
                      <dd className="text-sm font-bold text-[var(--hm-text)]">
                        {formatBrlCents(
                          lockedSubmission?.payload.amountCents ?? reviewSnapshot!.amountCents,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Saldo após pagamento</dt>
                      <dd className="text-sm font-bold text-[var(--hm-gain)]">
                        {formatBrlCents(
                          reviewSnapshot?.balanceAfterCents ??
                            parseMoneyCents(
                              Math.max(
                                0,
                                obligation.remainingAmountCents -
                                  (lockedSubmission?.payload.amountCents ?? 0),
                              ),
                            ),
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[var(--hm-text-muted)]">Data efetiva / meio</dt>
                      <dd className="text-sm font-bold text-[var(--hm-text)]">
                        {formatIsoDatePtBr(
                          lockedSubmission?.payload.settlementDate ?? reviewSnapshot!.settlementDate,
                        )}
                      </dd>
                      <dd className="text-xs text-[var(--hm-text-secondary)]">
                        {(() => {
                          const m =
                            lockedSubmission?.payload.paymentMethod ?? reviewSnapshot?.paymentMethod
                          return m ? PAYMENT_METHOD_LABELS[m] : 'Meio não informado'
                        })()}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--hm-border)] pt-3">
                    {!lockedSubmission ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setReviewSnapshot(null)
                          setFormError(null)
                        }}
                        className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] cursor-pointer"
                      >
                        Editar dados
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleCheckOnServer()}
                          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] sm:text-sm cursor-pointer"
                        >
                          <RefreshIcon className="h-4 w-4 shrink-0" />
                          <span>{checking ? 'Verificando...' : 'Verificar no servidor'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAbandonOnServer()}
                          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-attention)] sm:text-sm cursor-pointer"
                        >
                          {abandoning
                            ? 'Cancelando...'
                            : 'Cancelar tentativa anterior e liberar edição'}
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      disabled={isBusy || isReviewStale}
                      onClick={() => void handleConfirmSettlement()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircleIcon className="h-4 w-4 shrink-0" />
                      <span>
                        {submitting
                          ? 'Confirmando pagamento...'
                          : lockedSubmission
                            ? 'Reenviar mesmo pagamento'
                            : 'Confirmar pagamento'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          {/* Histórico imutável de liquidações + saídas de caixa */}
          <section
            aria-labelledby="titulo-pagamentos-registrados"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div>
              <h2
                id="titulo-pagamentos-registrados"
                className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
              >
                Pagamentos efetivos registrados ({detail.settlements.length})
              </h2>
              <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                Cada pagamento possui vínculo único (1:1) com uma saída efetiva no caixa.
              </p>
            </div>

            {detail.settlements.length === 0 ? (
              <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                Nenhum pagamento efetivo registrado ainda para esta obrigação.
              </p>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {detail.settlements.map((st) => (
                  <li
                    key={st.id}
                    className="hm-surface-subtle flex flex-col gap-1.5 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[var(--hm-text)]">
                        {formatBrlCents(st.amountCents)} · Data efetiva{' '}
                        {formatIsoDatePtBr(st.settlementDate)}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        {st.paymentMethod ? PAYMENT_METHOD_LABELS[st.paymentMethod] : 'Meio não informado'}{' '}
                        · {RECONCILIATION_STATUS_LABELS[st.reconciliationStatus]}
                        {st.notes ? ` · ${st.notes}` : ''}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] break-all text-[var(--hm-text-muted)]">
                        Saída de caixa: {st.cashEntryId}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-[var(--hm-text-muted)]">
                      Gravado em {formatTimestampPtBr(st.recordedAt)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
