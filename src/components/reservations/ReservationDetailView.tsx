import { DataTable } from '../ui/DataTable'
import { RecordValue } from './RecordValue'
import { StatStrip } from '../ui/StatStrip'
import { PageHeader } from '../layout/PageHeader'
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
import { Panel, ReservationStateBadge } from './reservationUi'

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
      if (headingRef.current) {
        headingRef.current.id = 'titulo-detalhe-reserva'
        headingRef.current.focus()
      }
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

  const navigationActions = (
    <>
      <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
        <ArrowLeftIcon className="h-4 w-4 shrink-0" />
        <span>{backLabel}</span>
      </button>
      <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
        <RefreshIcon className="h-4 w-4 shrink-0" />
        <span>{reloading && detail ? 'Atualizando...' : 'Atualizar'}</span>
      </button>
    </>
  )

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {detail && reservation ? (
        <PageHeader
          title={`Reserva de ${reservation.customerName ?? 'cliente não informado'}`}
          headingRef={headingRef}
          context={<>Válida até {formatIsoDatePtBr(reservation.expiresOn)}, inclusive.</>}
          actions={navigationActions}
        />
      ) : <div className="flex flex-wrap gap-2">{navigationActions}</div>}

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
          <button type="button" onClick={reload} className={SECONDARY_BUTTON}>
            Tentar novamente
          </button>
        </section>
      ) : null}

      {detail && reservation ? (
        <>
          <section
            aria-label={`Reserva de ${reservation.customerName ?? 'cliente não informado'}`}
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

              {reservation.customerContact ? (
                <p className="mt-0.5 text-sm break-words text-[var(--hm-text-secondary)]">
                  {reservation.customerContact}
                </p>
              ) : null}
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

            <StatStrip items={[
              { label: 'Valor combinado', value: formatBrlCents(reservation.agreedAmountCents, 'Sem dado') },
              { label: 'Entrou no caixa', value: formatBrlCents(reservation.totalReceivedCents, 'Sem dado'), note: 'Total de recebimentos' },
              { label: 'Devolvido (saiu do caixa)', value: formatBrlCents(reservation.totalRefundedCents, 'Sem dado') },
              { label: 'Sinal no caixa após devoluções', value: formatBrlCents(reservation.netReceivedCents, 'Sem dado') },
            ]} />
            <StatStrip items={[
              { label: isOpen ? 'Saldo da reserva' : 'Saldo não recebido', value: formatBrlCents(reservation.remainingAgreedCents, 'Sem dado'), note: isOpen ? 'Ainda não entrou no caixa' : 'Reserva encerrada: não há cobrança' },
              { label: 'Sinal sem tratamento', value: formatBrlCents(detail.depositResolution.unsettledBalanceCents, 'Sem dado') },
              { label: 'Retido com confirmação', value: formatBrlCents(detail.depositResolution.retainedAmountCents, 'Sem dado'), note: detail.depositResolution.retentionReason ?? undefined },
            ]} />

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
                    Valor mantido pela loja em{' '}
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
                    className={mode === null ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  >
                    Converter em venda
                  </button>
                ) : null}
                {!reservation.isExpiredPending && reservation.remainingAgreedCents > 0 ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={(event) => openAction({ kind: 'payment' }, event.currentTarget)}
                    className={!onConvertToSale && mode === null ? PRIMARY_BUTTON : SECONDARY_BUTTON}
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

          <Panel compact
            id="titulo-unidades"
            title={`Unidades (${detail.items.length})`}
            note={
              isOpen
                ? 'Reservadas: continuam no estoque físico e fora do disponível. Origem e custo preservados.'
                : 'Histórico das unidades desta reserva, com origem e custo preservados.'
            }
          >
            <DataTable label="Unidades da reserva" rows={detail.items} rowKey={(item) => item.reservationItemId}
              openRow={onOpenInventoryItem ? (item) => ({
                label: `Ver no estoque: ${item.sku}`,
                onClick: () => onOpenInventoryItem(item.itemId),
              }) : undefined}
              rowActions={onOpenAcquisition && detail.items.some((item) => item.originAcquisitionId) ? (item) => (
                item.originAcquisitionId ? (
                  <button type="button" onClick={() => onOpenAcquisition(item.originAcquisitionId!)}
                    className={SECONDARY_BUTTON + ' text-left break-words'}>
                    Ver compra: {item.originAcquisitionTitle ?? 'origem'}
                  </button>
                ) : null
              ) : undefined}
              columns={[
                { label: 'Unidade', cell: (item) => (
                  <RecordValue note={`${item.category} · ${ITEM_CONDITION_LABELS[item.condition]}`}>
                    {item.sku} · {item.title}
                  </RecordValue>
                ) },
                { label: 'Situação atual', cell: (item) => <InventoryStatusBadge status={item.operationalStatus} /> },
                { label: 'Custo total', numeric: true, cell: (item) => formatBrlCents(item.totalCostCents, 'Sem dado') },
                { label: 'Preço anunciado', numeric: true, cell: (item) => formatBrlCents(item.listedPriceCents, 'Sem dado') },
                { label: 'Reservada em', cell: (item) => formatTimestampPtBr(item.reservedAt) },
                { label: 'Liberada em', cell: (item) => item.releasedAt ? formatTimestampPtBr(item.releasedAt) : 'Não liberada' },
              ]}
            />
          </Panel>

          <Panel compact
            id="titulo-recebimentos"
            title={`Sinais e complementos (${detail.payments.length})`}
            note="Cada recebimento tem uma única entrada no caixa."
          >
            <DataTable label="Sinais e complementos" rows={detail.payments} rowKey={(payment) => payment.id}
              empty="Nenhum valor recebido: esta reserva não movimentou o caixa."
              columns={[
                { label: 'Recebimento', cell: (payment) => (
                  <RecordValue note={payment.notes ?? undefined}>{paymentLabel(payment)}</RecordValue>
                ) },
                { label: 'Pagamento', cell: (payment) => (
                  <RecordValue note={RECONCILIATION_STATUS_LABELS[payment.reconciliationStatus]}>
                    {describeMethod(payment.paymentMethod)}
                  </RecordValue>
                ) },
                { label: 'Devolvido', numeric: true, cell: (payment) => formatBrlCents(payment.refundedAmountCents, 'Sem dado') },
                { label: 'Ainda devolvível', numeric: true, cell: (payment) => formatBrlCents(payment.refundableRemainingCents, 'Sem dado') },
                { label: 'Entrada de caixa', cell: (payment) => (
                  <span className="font-mono text-[11px] break-all text-[var(--hm-text-muted)]">{payment.cashEntryId}</span>
                ) },
              ]}
              rowActions={isOpen && detail.payments.some((payment) => payment.refundableRemainingCents > 0) ? (payment) => (
                payment.refundableRemainingCents > 0 ? (
                  <button type="button" disabled={locked} className={SECONDARY_BUTTON}
                    aria-label={`Registrar devolução: ${paymentLabel(payment)}`}
                    onClick={(event) => openAction({ kind: 'refund', paymentId: payment.id }, event.currentTarget)}>
                    Registrar devolução
                  </button>
                ) : null
              ) : undefined}
            />
            {onOpenFinance ? (
              <button type="button" onClick={onOpenFinance} className={`${SECONDARY_BUTTON} self-start`}>
                Ver caixa no Financeiro
              </button>
            ) : null}
          </Panel>

          {detail.refunds.length > 0 ? (
            <Panel compact
              id="titulo-devolucoes"
              title={`Devoluções (${detail.refunds.length})`}
              note="Cada devolução é uma saída real de caixa, vinculada ao recebimento."
            >
              <DataTable label="Devoluções" rows={detail.refunds} rowKey={(refund) => refund.id}
                columns={[
                  { label: 'Data efetiva', cell: (refund) => formatIsoDatePtBr(refund.effectiveDate) },
                  { label: 'Referente a', cell: (refund) => (
                    <RecordValue note={refund.reason ?? undefined}>
                      {paymentLabel(detail.payments.find((payment) => payment.id === refund.paymentId))}
                    </RecordValue>
                  ) },
                  { label: 'Pagamento', cell: (refund) => describeMethod(refund.paymentMethod) },
                  { label: 'Valor', numeric: true, cell: (refund) => formatBrlCents(refund.amountCents, 'Sem dado') },
                  { label: 'Saída de caixa', cell: (refund) => (
                    <span className="font-mono text-[11px] break-all text-[var(--hm-text-muted)]">{refund.cashEntryId}</span>
                  ) },
                ]}
              />
            </Panel>
          ) : null}

          <Panel compact
            id="titulo-previsoes"
            title={`Previsões (${detail.installments.length})`}
            note="Planejamento e vencimentos. Não movimentam o caixa."
          >
            <DataTable label="Previsões" rows={detail.installments} rowKey={(item) => item.id}
              empty="Nenhuma previsão informada."
              columns={[
                { label: 'Previsão', cell: (item) => <strong>{item.sequenceNumber}. {item.label ?? 'Previsão'}</strong> },
                { label: 'Vencimento', cell: (item) => formatIsoDatePtBr(item.dueDate) },
                { label: 'Situação', cell: (item) => (
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    item.isOverdue ? 'hm-badge-attention' : item.status === 'received' ? 'hm-badge-gain' : 'hm-badge-action'
                  }`}>
                    {RESERVATION_INSTALLMENT_STATUS_LABELS[item.status]}
                    {item.isOverdue && item.status !== 'overdue' ? ' · Vencida' : ''}
                  </span>
                ) },
                { label: 'Previsto', numeric: true, cell: (item) => formatBrlCents(item.expectedAmountCents, 'Sem dado') },
                { label: 'Recebido', numeric: true, cell: (item) => formatBrlCents(item.receivedAmountCents, 'Sem dado') },
                { label: 'Falta', numeric: true, cell: (item) => formatBrlCents(item.remainingAmountCents, 'Sem dado') },
              ]}
            />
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
