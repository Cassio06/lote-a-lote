import { formatBrlCents } from '../../domain/acquisitions'
import { StatStrip } from '../ui/StatStrip'
import {
  OPENING_LEGACY_CONTRACT_VERSION,
  type OpeningCashCutoffContext,
  type OpeningPersistedContractVersion,
  type PersistedOpeningCashCutoffEvidence,
} from '../../migration'
import { shortHash } from './migrationLabels'
import { Badge } from './reviewUi'

/**
 * Caixa já registrado no app até o corte, mostrado na conferência. É um contexto para quem
 * confirma o saldo declarado: não é saldo, não calcula lucro e não altera a conferência.
 */
export function CashCutoffReview({
  context,
  stale,
}: {
  /** `null`: abertura sem caixa (ou sem contexto); nada é exibido e nenhuma etapa é criada. */
  readonly context: OpeningCashCutoffContext | null
  readonly stale: boolean
}) {
  if (!context) {
    return null
  }
  return (
    <section aria-label="Lançamentos de caixa até o corte" className="flex min-w-0 flex-col gap-2">
      <h5 className="text-xs font-bold text-[var(--hm-text)]">Lançamentos de caixa até o corte</h5>
      <StatStrip items={[
        { label: 'Data de referência (fim do dia, inclusive)', value: context.referenceDate },
        { label: 'Lançamentos até o corte', value: context.entryCount },
        { label: 'Entradas registradas', value: formatBrlCents(context.inflowsCents) },
        { label: 'Saídas registradas', value: formatBrlCents(context.outflowsCents) },
      ]} />
      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
        {context.entryCount === 0
          ? 'Nenhum lançamento de caixa registrado no app até o corte. '
          : 'Lançamentos de caixa já registrados no app com data efetiva até o corte. '}
        Estes números ficam separados do saldo declarado e não indicam lucro. Se um lançamento até o corte aparecer depois da
        confirmação, o saldo de caixa fica parcial no Painel.
        {stale ? ' Resumo da conferência anterior.' : ''}
      </p>
    </section>
  )
}

/**
 * Recibo e releitura: mostra a evidência selada quando existe. Sem ela, em abertura v3 com caixa,
 * informa que o saldo é parcial; o recibo e o saldo gravado continuam rastreáveis.
 */
export function CashCutoffReceipt({
  evidence,
  contractVersion,
  includesCash,
}: {
  readonly evidence: PersistedOpeningCashCutoffEvidence | null | undefined
  readonly contractVersion: OpeningPersistedContractVersion | undefined
  readonly includesCash: boolean
}) {
  if (!includesCash) {
    return null
  }
  if (evidence) {
    return (
      <section aria-label="Evidência de caixa da abertura" className="flex min-w-0 flex-col gap-2">
        <h4 className="text-sm font-bold text-[var(--hm-text)]">Evidência de caixa da abertura</h4>
        <StatStrip items={[
          { label: 'Data de referência (fim do dia, inclusive)', value: evidence.referenceDate },
          { label: 'Lançamentos até o corte', value: evidence.cutoffEntryCount },
          { label: 'Entradas registradas', value: formatBrlCents(evidence.cutoffInflowsCents) },
          { label: 'Saídas registradas', value: formatBrlCents(evidence.cutoffOutflowsCents) },
        ]} />
        <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
          Fuso {evidence.serverTimezone} · vinculada à revisão {shortHash(evidence.boundReviewVersion)}. Gravada junto com a abertura, separada do saldo de caixa declarado e sem inferir lucro.
        </p>
      </section>
    )
  }
  return (
    <section aria-label="Evidência de caixa da abertura" className="flex min-w-0 flex-col gap-2">
      <h4 className="text-sm font-bold text-[var(--hm-text)]">Evidência de caixa da abertura</h4>
      {contractVersion === OPENING_LEGACY_CONTRACT_VERSION ? (
        <p role="status" className="hm-badge-attention rounded-xl p-3 text-xs leading-relaxed">
          <strong>Saldo de caixa parcial, sem prova de cobertura.</strong> Esta abertura foi confirmada na versão anterior do
          contrato, que não gravava o resumo do caixa até o corte. O saldo gravado e o recibo continuam válidos e consultáveis;
          só não há como provar que todo lançamento até o corte entrou nesse saldo.
        </p>
      ) : (
        <p role="status" className="hm-surface-subtle rounded-xl p-3 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          <Badge tone="neutral">Sem evidência</Badge> Nenhum resumo do caixa até o corte foi devolvido para esta abertura.
        </p>
      )}
    </section>
  )
}
