import { useEffect, useRef, useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
  formatTimestampPtBr,
} from '../../domain/acquisitions'
import { RECONCILIATION_STATUS_LABELS } from '../../domain/finance'
import {
  RESERVATION_CLOSE_ACTION_LABELS,
  RESERVATION_DEPOSIT_HANDLING_LABELS,
  RESERVATION_INSTALLMENT_STATUS_LABELS,
  RESERVATION_PAYMENT_KIND_LABELS,
} from '../../domain/reservations'
import type {
  ReservationDetail,
  ReservationPaymentItem,
  ReservationsService,
} from '../../reservations/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ArrowLeftIcon, RefreshIcon } from '../Icons'
import { InventoryStatusBadge } from '../inventory/InventoryStatusBadge'
import type {
  PendingReservationController,
  PendingReservationSnapshot,
} from './pendingReservationController'
import { ReservationCloseForm } from './ReservationCloseForm'
import { describeMethod, plural } from './reservationFormat'
import { ReservationPaymentForm } from './ReservationPaymentForm'
import { ReservationRefundForm } from './ReservationRefundForm'
import { FACTS_GRID, Fact, Notice, Panel, ReservationStateBadge } from './reservationUi'

interface ReservationDetailViewProps {
  readonly companyId: string
  readonly reservationId: string
  readonly service: ReservationsService
  readonly controller: PendingReservationController
  readonly snapshot: PendingReservationSnapshot
  readonly backLabel: string
  readonly onBack: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenFinance?: () => void
  readonly onConvertToSale?: (reservationId: string) => void
  readonly onOpenSale?: (saleId: string) => void
}

interface DetailLoad {
  readonly requestKey: string
  readonly detail: ReservationDetail | null
  readonly error: string | null
}

type ActionMode =
  | { readonly kind: 'payment' }
  | { readonly kind: 'refund'; readonly paymentId: string }
  | { readonly kind: 'close' }

export function ReservationDetailView({
  companyId,
  reservationId,
  service,
  controller,
  snapshot,
  backLabel,
  onBack,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenFinance,
  onConvertToSale,
  onOpenSale,
}: ReservationDetailViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<DetailLoad | null>(null)
  const [mode, setMode] = useState<ActionMode | null>(null)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusedHeading = useRef(false)
  const actionTrigger = useRef<HTMLElement | null>(null)
  const requestKey = `${reloadToken}:${snapshot.revision}`

  // Uma gravação confirmada fecha a ação; recusas e cancelamentos preservam o rascunho.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    setMode(null)
  }

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.getReservationDetail(companyId, reservationId)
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
  }, [companyId, controller, requestKey, reservationId, service])

  const detail = load?.detail ?? null
  const reloading = load === null || load.requestKey !== requestKey
  const loadError = reloading ? null : load.error
  const outdated = reloading || loadError !== null
  const locked = snapshot.marker !== null

  useEffect(() => {
    if (detail && !focusedHeading.current) {
      focusedHeading.current = true
      headingRef.current?.focus()
    }
  }, [detail])

  const reload = () => setReloadToken((previous) => previous + 1)

  function openAction(next: ActionMode, trigger: HTMLElement) {
    controller.dismissResolution()
    actionTrigger.current = trigger
    setMode(next)
  }

  function closeAction() {
    setMode(null)
    actionTrigger.current?.focus()
  }

  const reservation = detail?.reservation ?? null
  const isOpen = reservation?.status === 'open'
  const refundPayment =
    mode?.kind === 'refund'
      ? (detail?.payments.find((payment) => payment.id === mode.paymentId) ?? null)
      : null

  function paymentLabel(payment: ReservationPaymentItem | undefined): string {
    return payment
      ? `${RESERVATION_PAYMENT_KIND_LABELS[payment.paymentKind]} de ${formatBrlCents(payment.amountCents)} em ${formatIsoDatePtBr(payment.effectiveDate)}`
      : 'recebimento não identificado'
  }

  const formProps = detail ? { companyId, detail, controller, snapshot, outdated } : null

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>{backLabel}</span>
        </button>
        <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{reloading && detail ? 'Atualizando...' : 'Atualizar'}</span>
        </button>
      </div>

      {!detail && !loadError ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando a reserva...
        </p>
      ) : null}

      {loadError ? (
        <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            {detail
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar a reserva'}
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">{loadError}</p>
          <button type="button" onClick={reload} className={PRIMARY_BUTTON}>
            Tentar novamente
          </button>
        </section>
      ) : null}

      {detail && reservation ? (
        <>
          <section
            aria-labelledby="titulo-detalhe-reserva"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <ReservationStateBadge state={reservation.displayState} />
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    reservation.depositHandlingStatus === 'pending_settlement'
                      ? 'hm-badge-attention'
                      : 'hm-surface-subtle text-[var(--hm-text-secondary)]'
                  }`}
                >
                  {RESERVATION_DEPOSIT_HANDLING_LABELS[reservation.depositHandlingStatus]}
                </span>
              </div>
              <h1
                id="titulo-detalhe-reserva"
                ref={headingRef}
                tabIndex={-1}
                className="mt-2 text-xl font-bold tracking-tight break-words text-[var(--hm-text)] sm:text-2xl"
              >
                Reserva de {reservation.customerName ?? 'cliente não informado'}
              </h1>
              {reservation.customerContact ? (
                <p className="mt-0.5 text-sm break-words text-[var(--hm-text-secondary)]">
                  {reservation.customerContact}
                </p>
              ) : null}
              <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
                Válida até {formatIsoDatePtBr(reservation.expiresOn)}, inclusive.
              </p>
              <p className="mt-0.5 text-xs text-[var(--hm-text-muted)]">
                Data da empresa: {formatIsoDatePtBr(detail.businessDate)} ({detail.timezone})
              </p>
              {reservation.notes ? (
                <p className="mt-1 text-sm break-words text-[var(--hm-text-secondary)]">
                  {reservation.notes}
                </p>
              ) : null}
            </div>

            {reservation.isExpiredPending ? (
              <p className="hm-badge-attention rounded-xl p-3 text-sm">
                O prazo passou e a reserva ainda não foi tratada. As unidades continuam reservadas até o
                encerramento, e não é possível registrar novo recebimento.
              </p>
            ) : null}

            <dl className={FACTS_GRID}>
              <Fact label="Valor combinado" value={formatBrlCents(reservation.agreedAmountCents)} />
              <Fact
                label="Entrou no caixa"
                value={formatBrlCents(reservation.totalReceivedCents)}
                note="Total de recebimentos"
              />
              <Fact
                label="Devolvido (saiu do caixa)"
                value={formatBrlCents(reservation.totalRefundedCents)}
              />
              <Fact
                label="Líquido que ficou no caixa"
                value={formatBrlCents(reservation.netReceivedCents)}
              />
              <Fact
                label={isOpen ? 'Saldo da reserva' : 'Saldo não recebido'}
                value={formatBrlCents(reservation.remainingAgreedCents)}
                note={isOpen ? 'Ainda não entrou no caixa' : 'Reserva encerrada: não há cobrança'}
              />
              <Fact
                label="Sinal sem tratamento"
                value={formatBrlCents(detail.depositResolution.unsettledBalanceCents)}
              />
              <Fact
                label="Retido com confirmação"
                value={formatBrlCents(detail.depositResolution.retainedAmountCents)}
                note={detail.depositResolution.retentionReason ?? undefined}
              />
            </dl>

            {reservation.closedAt ? (
              <div className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
                <p className="font-semibold text-[var(--hm-text)]">
                  {reservation.closedAction
                    ? RESERVATION_CLOSE_ACTION_LABELS[reservation.closedAction]
                    : 'Encerramento'}{' '}
                  · {formatTimestampPtBr(reservation.closedAt)}
                </p>
                <p className="break-words">
                  Motivo: {reservation.closedReason ?? 'não informado'}
                </p>
                {detail.depositResolution.retentionConfirmedAt ? (
                  <p className="break-words">
                    Retenção confirmada em{' '}
                    {formatTimestampPtBr(detail.depositResolution.retentionConfirmedAt)}.
                  </p>
                ) : null}
              </div>
            ) : null}

            {reservation.status === 'converted' && reservation.convertedSaleId ? (
              <div className="hm-surface-subtle flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
                <div>
                  <p className="font-semibold text-[var(--hm-text)]">
                    Convertida em venda
                    {reservation.convertedAt
                      ? ` · ${formatTimestampPtBr(reservation.convertedAt)}`
                      : ''}
                  </p>
                  <p>
                    Os recibos de sinal registrados nesta reserva permanecem preservados na data
                    original de caixa e vinculados à venda.
                  </p>
                </div>
                {onOpenSale ? (
                  <button
                    type="button"
                    onClick={() => onOpenSale(reservation.convertedSaleId!)}
                    className={SECONDARY_BUTTON}
                  >
                    Abrir venda
                  </button>
                ) : null}
              </div>
            ) : null}

            {isOpen ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {!reservation.isExpiredPending && onConvertToSale ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onConvertToSale(reservation.id)}
                    className={PRIMARY_BUTTON}
                  >
                    Converter em venda
                  </button>
                ) : null}
                {!reservation.isExpiredPending && reservation.remainingAgreedCents > 0 ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={(event) => openAction({ kind: 'payment' }, event.currentTarget)}
                    className={onConvertToSale ? SECONDARY_BUTTON : PRIMARY_BUTTON}
                  >
                    Registrar recebimento
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={locked}
                  onClick={(event) => openAction({ kind: 'close' }, event.currentTarget)}
                  className={SECONDARY_BUTTON}
                >
                  {RESERVATION_CLOSE_ACTION_LABELS[reservation.isExpiredPending ? 'expire' : 'cancel']}
                </button>
              </div>
            ) : null}
          </section>

          {isOpen && !reservation.isExpiredPending && formProps && mode?.kind === 'payment' ? (
            <ReservationPaymentForm key="payment" {...formProps} onClose={closeAction} />
          ) : null}
          {isOpen && formProps && refundPayment ? (
            <ReservationRefundForm
              key={refundPayment.id}
              {...formProps}
              payment={refundPayment}
              onClose={closeAction}
            />
          ) : null}
          {isOpen && formProps && mode?.kind === 'close' ? (
            <ReservationCloseForm key="close" {...formProps} onClose={closeAction} />
          ) : null}

          <Panel
            id="titulo-unidades"
            title={`Unidades (${detail.items.length})`}
            note={
              isOpen
                ? 'Reservadas: continuam no estoque físico e fora do disponível. Origem e custo preservados.'
                : 'Histórico das unidades desta reserva, com origem e custo preservados.'
            }
          >
            <ul className="flex flex-col gap-2.5">
              {detail.items.map((item) => (
                <li
                  key={item.reservationItemId}
                  className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                        {item.sku} · {item.title}
                      </p>
                      <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                        {item.category} · {ITEM_CONDITION_LABELS[item.condition]}
                      </p>
                    </div>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-[var(--hm-text-muted)]">Situação atual:</span>
                      <InventoryStatusBadge status={item.operationalStatus} />
                    </span>
                  </div>
                  <dl className={FACTS_GRID}>
                    <Fact
                      label="Custo total"
                      value={formatBrlCents(item.totalCostCents, 'Não informado')}
                    />
                    <Fact
                      label="Preço anunciado"
                      value={formatBrlCents(item.listedPriceCents, 'Não informado')}
                    />
                    <Fact label="Reservada em" value={formatTimestampPtBr(item.reservedAt)} />
                    <Fact
                      label="Liberada em"
                      value={item.releasedAt ? formatTimestampPtBr(item.releasedAt) : 'Não liberada'}
                    />
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    {onOpenInventoryItem ? (
                      <button
                        type="button"
                        onClick={() => onOpenInventoryItem(item.itemId)}
                        aria-label={`Ver no estoque: ${item.sku}`}
                        className={SECONDARY_BUTTON}
                      >
                        Ver no estoque
                      </button>
                    ) : null}
                    {item.originAcquisitionId && onOpenAcquisition ? (
                      <button
                        type="button"
                        onClick={() => onOpenAcquisition(item.originAcquisitionId!)}
                        className={`${SECONDARY_BUTTON} text-left break-words`}
                      >
                        Ver compra: {item.originAcquisitionTitle ?? 'origem'}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel
            id="titulo-recebimentos"
            title={`Sinais e complementos (${detail.payments.length})`}
            note="Cada recebimento tem uma única entrada no caixa."
          >
            {detail.payments.length === 0 ? (
              <Notice>Nenhum valor recebido: esta reserva não movimentou o caixa.</Notice>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {detail.payments.map((payment) => (
                  <li
                    key={payment.id}
                    className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5 tabular-nums sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                        {paymentLabel(payment)}
                      </p>
                      <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                        {describeMethod(payment.paymentMethod)} ·{' '}
                        {RECONCILIATION_STATUS_LABELS[payment.reconciliationStatus]}
                        {payment.notes ? ` · ${payment.notes}` : ''}
                      </p>
                      <p className="text-xs text-[var(--hm-text-secondary)]">
                        Devolvido: {formatBrlCents(payment.refundedAmountCents)} · Ainda devolvível:{' '}
                        {formatBrlCents(payment.refundableRemainingCents)}
                      </p>
                      <p className="font-mono text-[11px] break-all text-[var(--hm-text-muted)]">
                        Entrada de caixa: {payment.cashEntryId}
                      </p>
                    </div>
                    {isOpen && payment.refundableRemainingCents > 0 ? (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={(event) =>
                          openAction({ kind: 'refund', paymentId: payment.id }, event.currentTarget)
                        }
                        aria-label={`Registrar devolução: ${paymentLabel(payment)}`}
                        className={`${SECONDARY_BUTTON} shrink-0`}
                      >
                        Registrar devolução
                      </button>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
            {onOpenFinance ? (
              <button type="button" onClick={onOpenFinance} className={`${SECONDARY_BUTTON} self-start`}>
                Ver caixa no Financeiro
              </button>
            ) : null}
          </Panel>

          {detail.refunds.length > 0 ? (
            <Panel
              id="titulo-devolucoes"
              title={`Devoluções (${detail.refunds.length})`}
              note="Cada devolução é uma saída real de caixa, vinculada ao recebimento."
            >
              <ol className="flex flex-col gap-2.5">
                {detail.refunds.map((refund) => (
                  <li
                    key={refund.id}
                    className="hm-surface-subtle min-w-0 rounded-xl p-3.5 tabular-nums"
                  >
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                      {formatBrlCents(refund.amountCents)} em {formatIsoDatePtBr(refund.effectiveDate)}
                    </p>
                    <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                      Referente a{' '}
                      {paymentLabel(detail.payments.find((item) => item.id === refund.paymentId))} ·{' '}
                      {describeMethod(refund.paymentMethod)}
                      {refund.reason ? ` · ${refund.reason}` : ''}
                    </p>
                    <p className="font-mono text-[11px] break-all text-[var(--hm-text-muted)]">
                      Saída de caixa: {refund.cashEntryId}
                    </p>
                  </li>
                ))}
              </ol>
            </Panel>
          ) : null}

          <Panel
            id="titulo-previsoes"
            title={`Previsões (${detail.installments.length})`}
            note="Planejamento e vencimentos. Não movimentam o caixa."
          >
            {detail.installments.length === 0 ? (
              <Notice>Nenhuma previsão informada.</Notice>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {detail.installments.map((installment) => (
                  <li
                    key={installment.id}
                    className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm font-bold break-words text-[var(--hm-text)]">
                        {installment.sequenceNumber}. {installment.label ?? 'Previsão'} · vence em{' '}
                        {formatIsoDatePtBr(installment.dueDate)}
                      </p>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          installment.isOverdue
                            ? 'hm-badge-attention'
                            : installment.status === 'received'
                              ? 'hm-badge-gain'
                              : 'hm-badge-action'
                        }`}
                      >
                        {RESERVATION_INSTALLMENT_STATUS_LABELS[installment.status]}
                        {installment.isOverdue && installment.status !== 'overdue'
                          ? ' · Vencida'
                          : ''}
                      </span>
                    </div>
                    <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
                      <Fact
                        label="Previsto"
                        value={formatBrlCents(installment.expectedAmountCents)}
                      />
                      <Fact
                        label="Recebido"
                        value={formatBrlCents(installment.receivedAmountCents)}
                      />
                      <Fact label="Falta" value={formatBrlCents(installment.remainingAmountCents)} />
                    </dl>
                  </li>
                ))}
              </ol>
            )}
            {detail.reservation.overdueInstallmentCount > 0 ? (
              <p className="text-xs font-semibold text-[var(--hm-attention)]">
                {plural(
                  detail.reservation.overdueInstallmentCount,
                  'previsão vencida',
                  'previsões vencidas',
                )}
              </p>
            ) : null}
          </Panel>
        </>
      ) : null}
    </div>
  )
}
