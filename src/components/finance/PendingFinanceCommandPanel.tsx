import { useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { OBLIGATION_ORIGIN_LABELS, PAYMENT_METHOD_LABELS } from '../../domain/finance'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import { ATTENTION_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController, PendingFinanceSnapshot } from './pendingFinanceController'

interface PendingFinanceCommandPanelProps {
  readonly snapshot: PendingFinanceSnapshot
  readonly controller: PendingFinanceController
  readonly viewedObligationId: string | null
  readonly onOpenObligation: (obligationId: string) => void
}

export function PendingFinanceCommandPanel({
  snapshot,
  controller,
  viewedObligationId,
  onOpenObligation,
}: PendingFinanceCommandPanelProps) {
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const { marker, attempt, reversalAttempt, obligationAttempt, activity, detail, attention } = snapshot
  const headingRef = useRef<HTMLHeadingElement>(null)
  const seenAttention = useRef(attention)
  const hasMarker = marker !== null
  const sendingFirstTime = activity === 'submitting'

  // Leva o foco ao painel quando a pessoa acabou de confirmar ou recebeu um resultado sem desfecho.
  useEffect(() => {
    if (hasMarker && sendingFirstTime) {
      headingRef.current?.focus()
    }
  }, [hasMarker, sendingFirstTime])

  useEffect(() => {
    if (seenAttention.current !== attention) {
      seenAttention.current = attention
      headingRef.current?.focus()
    }
  }, [attention])

  if (!marker) {
    return null
  }

  const busy = activity !== 'idle'
  const isFiscal = marker.commandType === 'manage_fiscal_settings'
  const isMei = marker.commandType === 'manage_mei_obligations'
  const isBox = marker.commandType === 'manage_cash_boxes'
  const isExpense = marker.commandType === 'manage_expense'
  const isTransfer = marker.commandType === 'record_owner_transfer'
  const isOpening = marker.commandType === 'record_opening_settlement'
  const isSettlement = marker.commandType === 'record_financial_settlement'
  const isReversal = marker.commandType === 'reverse_financial_settlement'
  const targetId = marker.obligationId ?? null
  const isOtherObligation = viewedObligationId !== null && targetId !== viewedObligationId
  const method = attempt?.payload.paymentMethod
  const obligationMethod = obligationAttempt?.payload.paymentMethod
  const canResend = attempt !== null || reversalAttempt !== null || obligationAttempt !== null

  return (
    <section
      aria-labelledby="titulo-confirmacao-pendente"
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
        <div className="min-w-0">
          <h2
            id="titulo-confirmacao-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime
              ? isSettlement
                ? 'Enviando pagamento'
                : isReversal
                  ? 'Desfazendo pagamento'
                  : isMei ? 'Atualizando central de obrigações' : isFiscal ? 'Enviando configuração fiscal' : isBox ? 'Atualizando caixinhas' : isExpense ? 'Enviando despesa' : isTransfer ? 'Enviando movimento do titular' : isOpening ? 'Enviando movimento de abertura' : 'Enviando obrigação'
              : 'Confirmação pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            {isMei ? 'Central de obrigações' : isFiscal ? 'Configuração fiscal' : isBox ? 'Alteração nas caixinhas' : isExpense ? 'Alteração de despesa' : isTransfer ? 'Movimento do titular' : isOpening ? 'Movimento de abertura' : isSettlement ? 'Pagamento de obrigação' : isReversal ? 'Estorno de pagamento' : 'Abertura de obrigação'} · tentativa de{' '}
            {formatTimestampPtBr(marker.startedAt)}
            {isOtherObligation ? ' · pertence a outra obrigação' : ''}
          </p>
        </div>
      </div>

      {isExpense || isOpening || isTransfer ? null : attempt ? (
        <dl className="grid grid-cols-1 gap-3 tabular-nums min-[380px]:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Saída pretendida</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(attempt.payload.amountCents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Data efetiva / meio</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">
              {formatIsoDatePtBr(attempt.payload.settlementDate)}
            </dd>
            <dd className="text-xs text-[var(--hm-text-secondary)]">
              {method ? PAYMENT_METHOD_LABELS[method] : 'Meio não informado'}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Saldo revisado</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(attempt.balanceBeforeCents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Saldo após (prévia)</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(attempt.balanceAfterCents)}
            </dd>
          </div>
        </dl>
      ) : reversalAttempt ? (
        <dl className="grid grid-cols-1 gap-3 tabular-nums min-[380px]:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Retorno ao caixa</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(reversalAttempt.amountCents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Pagamento original</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">
              {formatIsoDatePtBr(reversalAttempt.settlementDate)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Saldo após (prévia)</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(reversalAttempt.balanceAfterCents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Motivo</dt>
            <dd className="text-sm break-words text-[var(--hm-text)]">
              {reversalAttempt.payload.reason}
            </dd>
          </div>
        </dl>
      ) : obligationAttempt ? (
        <dl className="grid grid-cols-1 gap-3 tabular-nums min-[380px]:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Origem</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {OBLIGATION_ORIGIN_LABELS[obligationAttempt.payload.obligationOrigin]}
            </dd>
            <dd className="text-xs break-words text-[var(--hm-text-secondary)]">
              {obligationAttempt.payload.description}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Valor da obrigação</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {formatBrlCents(obligationAttempt.payload.originalAmountCents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Saída imediata no caixa</dt>
            <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
              {obligationAttempt.payload.initialPaymentCents
                ? formatBrlCents(obligationAttempt.payload.initialPaymentCents)
                : 'Nenhuma (em aberto)'}
            </dd>
            <dd className="text-xs text-[var(--hm-text-secondary)]">
              {obligationAttempt.payload.initialPaymentDate
                ? formatIsoDatePtBr(obligationAttempt.payload.initialPaymentDate)
                : obligationAttempt.payload.dueDate
                  ? `Venc.: ${formatIsoDatePtBr(obligationAttempt.payload.dueDate)}`
                  : 'Sem vencimento'}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Meio de pagamento</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">
              {obligationMethod ? PAYMENT_METHOD_LABELS[obligationMethod] : 'Não informado'}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Prévia indisponível.</strong> Os valores desta
          tentativa não estão mais na memória (por exemplo, após recarregar a página). O navegador
          guarda só a identificação dela, por isso não há reenvio.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'submitting' ? 'Aguardando a resposta do servidor...' : null}
        {activity === 'resending'
          ? isSettlement
            ? 'Reenviando o mesmo pagamento...'
            : isReversal
              ? 'Reenviando o mesmo estorno...'
              : 'Reenviando a mesma obrigação...'
          : null}
        {activity === 'checking' ? 'Consultando o servidor...' : null}
        {activity === 'abandoning' ? 'Cancelando a tentativa...' : null}
        {activity === 'idle' ? (detail ?? 'Ainda não há resultado definitivo desta tentativa.') : null}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novas operações financeiras desta empresa ficam bloqueadas até uma resposta definitiva.
        {activity === 'idle'
          ? ' Verificar apenas consulta; cancelar impede que a tentativa grave depois.'
          : ''}
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {!sendingFirstTime ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void controller.check()}
              className={PRIMARY_BUTTON}
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Verificar no servidor</span>
            </button>
            {canResend ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void controller.resend()}
                className={SECONDARY_BUTTON}
              >
                {isSettlement
                  ? 'Reenviar mesmo pagamento'
                  : isReversal
                    ? 'Reenviar mesmo estorno'
                    : 'Reenviar mesma obrigação'}
              </button>
            ) : null}
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmation(true)}
                className={ATTENTION_BUTTON}
              >
                Cancelar tentativa anterior
              </button>
              <ConfirmDialog
                open={confirmation}
                title="Cancelar esta tentativa?"
                description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
                confirmLabel="Confirmar cancelamento"
                cancelLabel="Voltar"
                tone="danger"
                onConfirm={() => {
                  setConfirmation(false)
                  void controller.abandon()
                }}
                onCancel={() => setConfirmation(false)}
              />
            </>
          </>
        ) : null}
        {targetId && targetId !== viewedObligationId ? (
          <button type="button" onClick={() => onOpenObligation(targetId)} className={SECONDARY_BUTTON}>
            Abrir obrigação pendente
          </button>
        ) : null}
      </div>
    </section>
  )
}
