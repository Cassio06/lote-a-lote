import { useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
/**
 * Painel de recuperação para confirmação de fechamento mensal com resultado incerto ou
 * retomada após recarga (F5).
 *
 * Exibe apenas metadados opacos (período, fonte, timestamp, chave abreviada e fingerprint
 * abreviado), nunca dados financeiros do storage. Nunca reenvia sozinho: oferece verificação
 * somente leitura no servidor, reenvio manual com a mesma chave (somente quando a tentativa
 * ainda está em memória) e abandono explícito.
 */
import { useEffect, useRef } from 'react'
import { ANALYTICS_DATA_SOURCE_LABELS } from '../../analytics'
import { formatTimestampPtBr } from '../../domain/acquisitions'
import { ATTENTION_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import { monthLabelLong, shortFingerprint } from './analyticsModel'
import type {
  PendingPeriodClosingController,
  PendingPeriodClosingSnapshot,
} from './pendingPeriodClosingController'

export interface PendingPeriodClosingPanelProps {
  readonly snapshot: PendingPeriodClosingSnapshot
  readonly controller: PendingPeriodClosingController
}

export function PendingPeriodClosingPanel({
  snapshot,
  controller,
}: PendingPeriodClosingPanelProps) {
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const { marker, attempt, activity, detail, attention } = snapshot
  const headingRef = useRef<HTMLHeadingElement>(null)
  const seenAttention = useRef(attention)
  const hasMarker = marker !== null
  const sendingFirstTime = activity === 'submitting'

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
  const periodLabel = monthLabelLong(marker.competenceKey)
  const sourceLabel = ANALYTICS_DATA_SOURCE_LABELS[marker.source]

  return (
    <section
      aria-labelledby="titulo-bi-fechamento-pendente"
      aria-busy={busy}
      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon
          className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <h2
            id="titulo-bi-fechamento-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime
              ? `Enviando fechamento de ${periodLabel}`
              : `Confirmação de fechamento pendente · ${periodLabel}`}
          </h2>
          <p className="mt-0.5 text-xs break-words text-[var(--hm-text-secondary)]">
            Fonte: {sourceLabel} · tentativa de {formatTimestampPtBr(marker.startedAt)} · chave{' '}
            <span className="font-mono" title={marker.idempotencyKey}>
              {marker.idempotencyKey.slice(0, 14)}
            </span>{' '}
            · evidência{' '}
            <span className="font-mono" title={marker.evidenceFingerprint}>
              {shortFingerprint(marker.evidenceFingerprint)}
            </span>
          </p>
        </div>
      </div>

      {attempt ? (
        <dl className="grid min-w-0 grid-cols-1 gap-2 min-[380px]:grid-cols-2">
          <div className="hm-surface-subtle min-w-0 rounded-xl p-2.5">
            <dt className="text-xs text-[var(--hm-text-secondary)]">Mês de referência e fonte</dt>
            <dd className="mt-0.5 text-sm font-bold break-words text-[var(--hm-text)]">
              {attempt.competenceLabel} · {attempt.sourceLabel}
            </dd>
          </div>
          <div className="hm-surface-subtle min-w-0 rounded-xl p-2.5">
            <dt className="text-xs text-[var(--hm-text-secondary)]">Atestações enviadas</dt>
            <dd className="mt-0.5 text-sm font-bold break-words text-[var(--hm-text)]">
              {attempt.input.zeroActivityVerified ? 'Zero verificado' : 'Com atividade'}
              {attempt.input.source === 'operational'
                ? attempt.input.generalExpensesCoverageAttested
                  ? ' · despesas gerais atestadas'
                  : ' · despesas gerais sem atestação'
                : ' · legado sem dedução'}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Retomada após recarga.</strong> Os detalhes da
          tentativa não estão mais na memória. O navegador guarda apenas o marcador opaco sem dados
          financeiros, por isso não há reenvio automático nem manual: verifique o resultado no
          servidor ou abandone esta tentativa.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'submitting' ? 'Aguardando a resposta do servidor…' : null}
        {activity === 'resending' ? 'Reenviando o fechamento com a mesma chave…' : null}
        {activity === 'checking' ? 'Consultando o resultado no servidor…' : null}
        {activity === 'abandoning' ? 'Abandonando a tentativa no servidor…' : null}
        {activity === 'idle'
          ? (detail ?? 'Resultado incerto: ainda não há confirmação definitiva desta tentativa.')
          : null}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novos fechamentos desta empresa ficam bloqueados até uma resposta definitiva. Nada é
        reenviado sozinho.
        {activity === 'idle'
          ? ' Verificar apenas consulta o servidor; abandonar impede que esta chave grave depois.'
          : ''}
      </p>

      {!sendingFirstTime ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            disabled={busy}
            onClick={() => void controller.check()}
            className={`${PRIMARY_BUTTON} min-h-12 w-full sm:w-auto`}
          >
            <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Verificar no servidor</span>
          </button>
          {attempt ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void controller.resend()}
              className={`${SECONDARY_BUTTON} min-h-12 w-full sm:w-auto`}
            >
              Reenviar com a mesma chave
            </button>
          ) : null}
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmation(true)}
              className={`${ATTENTION_BUTTON} min-h-12 w-full sm:w-auto`}
            >
              Abandonar tentativa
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
        </div>
      ) : null}
    </section>
  )
}
