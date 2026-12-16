import { useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatTimestampPtBr } from '../../domain/acquisitions'
import { ATTENTION_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import type { PendingMigrationController, PendingMigrationSnapshot } from './pendingMigrationController'

interface PendingMigrationPanelProps {
  readonly snapshot: PendingMigrationSnapshot
  readonly controller: PendingMigrationController
}

/**
 * Confirmação com resultado incerto. Mostra o estado, a chave só em forma abreviada e as três
 * saídas manuais: verificar (só consulta), reenviar o mesmo lote com a mesma chave (só com o
 * conteúdo ainda em memória) e cancelar a tentativa. Nada acontece sozinho.
 */
export function PendingMigrationPanel({ snapshot, controller }: PendingMigrationPanelProps) {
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

  return (
    <section
      aria-labelledby="titulo-confirmacao-migracao-pendente"
      aria-busy={busy}
      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" aria-hidden="true" />
        <div className="min-w-0">
          <h2
            id="titulo-confirmacao-migracao-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime ? 'Enviando o lote ao histórico legado' : 'Confirmação do lote pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            Tentativa de {formatTimestampPtBr(marker.startedAt)} · chave{' '}
            <span className="font-mono">{marker.idempotencyKey.slice(0, 8)}</span>
          </p>
        </div>
      </div>

      {attempt ? (
        <dl className="grid min-w-0 grid-cols-2 gap-3 tabular-nums">
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Vendas enviadas</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.salesSelectedCount}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Despesas enviadas</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.expenseSelectedCount}</dd>
          </div>
        </dl>
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Conteúdo indisponível.</strong> Os valores desta tentativa não estão
          mais na memória (por exemplo, após recarregar a página). O navegador guarda só a identificação opaca dela, por
          isso não há reenvio: só é possível verificar ou cancelar.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'submitting' ? 'Aguardando a resposta do servidor...' : null}
        {activity === 'resending' ? 'Reenviando o mesmo lote com a mesma chave...' : null}
        {activity === 'checking' ? 'Consultando o servidor...' : null}
        {activity === 'abandoning' ? 'Cancelando a tentativa...' : null}
        {activity === 'idle' ? (detail ?? 'Ainda não há resultado definitivo desta tentativa.') : null}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novas confirmações desta empresa ficam bloqueadas até uma resposta definitiva. Nada é reenviado sozinho.
        {activity === 'idle' ? ' Verificar apenas consulta; cancelar impede que a tentativa grave depois.' : ''}
      </p>

      {!sendingFirstTime ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button type="button" disabled={busy} onClick={() => void controller.check()} className={PRIMARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Verificar no servidor</span>
          </button>
          {attempt ? (
            <button type="button" disabled={busy} onClick={() => void controller.resend()} className={SECONDARY_BUTTON}>
              Reenviar o mesmo lote
            </button>
          ) : null}
          <>
            <button type="button" disabled={busy} onClick={() => setConfirmation(true)} className={ATTENTION_BUTTON}>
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
        </div>
      ) : null}
    </section>
  )
}
