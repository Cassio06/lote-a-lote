import type { OpeningMonthlyHistoryProof } from '../../migration'
import { Stat } from './migrationUi'
import { shortHash } from './migrationLabels'
import { describeMonthlyHistoryWindow, formatCompetenceMonth } from './openingMonthlyHistoryText'

const TITLE = 'Base mensal até o corte'

/**
 * Base mensal do histórico até o corte, mostrada na conferência. É só contexto e candidata a prova:
 * não exibe total financeiro, não calcula lucro e nunca bloqueia a abertura. Quando o servidor não
 * devolveu a base (opção desligada ou servidor anterior), nada é exibido.
 */
export function MonthlyHistoryReview({
  proof,
  stale,
}: {
  readonly proof: OpeningMonthlyHistoryProof | undefined
  readonly stale: boolean
}) {
  if (!proof) {
    return null
  }
  const staleNote = stale ? ' Resumo da conferência anterior.' : ''
  return (
    <section aria-label={TITLE} className="flex min-w-0 flex-col gap-2">
      <h5 className="text-xs font-bold text-[var(--hm-text)]">{TITLE}</h5>
      {proof.status === 'available' ? (
        <>
          <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
            <Stat label="Competência inicial" value={formatCompetenceMonth(proof.windowFromMonth)} />
            <Stat label="Meses na base" value={proof.monthCount} />
            <Stat label="Resumo da base (início)" value={shortHash(proof.sourceMonthsDigest)} />
          </dl>
          <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
            O servidor encontrou {describeMonthlyHistoryWindow(proof)} do histórico até o corte. Se você confirmar, esta base
            fica candidata a ser guardada como prova da abertura. Nenhum valor financeiro é mostrado aqui.{staleNote}
          </p>
        </>
      ) : proof.status === 'empty' ? (
        <p role="status" className="hm-surface-subtle rounded-xl p-3 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          Não há histórico mensal até o corte. Isso não impede a abertura.{staleNote}
        </p>
      ) : (
        <p role="status" className="hm-badge-attention rounded-xl p-3 text-xs leading-relaxed">
          <strong>Base mensal indisponível agora.</strong> O servidor não conseguiu ler o histórico mensal, então esta
          conferência não tem base mensal para guardar como prova. Isso não impede a abertura.{staleNote}
        </p>
      )}
    </section>
  )
}
