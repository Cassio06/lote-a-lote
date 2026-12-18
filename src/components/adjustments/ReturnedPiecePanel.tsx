import { useState } from 'react'
import type { ItemOperationalStatus } from '../../domain/contracts'
import { OPERATIONAL_STATUS_LABELS, formatIsoDatePtBr } from '../../domain/acquisitions'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import { INSPECTION_STATUS_LABELS, describeUnit } from './adjustmentFormat'
import type { LoadView, OperationView, ReturnedPieceView } from './adjustmentTypes'
import { Badge, CostValue, LoadGate, OperationNotice, StepActions } from './adjustmentUi'
import { useFocusWhen } from './useFocusWhen'

const EVALUATION_STATUSES: readonly ItemOperationalStatus[] = ['returned_for_inspection', 'pending_inspection', 'in_maintenance', 'in_testing']

export interface ReturnedPiecePanelProps {
  readonly piece: LoadView<ReturnedPieceView>
  readonly operation: OperationView
  readonly onRetry: () => void
  /** Abre a avaliação existente (EST-03); ausente, o botão não aparece. */
  readonly onOpenInspection?: (piece: ReturnedPieceView) => void
  /**
   * Libera a peça quando a avaliação já foi aprovada. Ausente, a liberação acontece só pelo
   * registro de avaliação (`onOpenInspection`), que é a regra do servidor após uma devolução.
   */
  readonly onReturnToAvailable?: (piece: ReturnedPieceView) => void
  /** Leva ao fluxo de descarte desta peça; ausente, o botão não aparece. */
  readonly onStartDisposal?: (piece: ReturnedPieceView) => void
  readonly onReloadPiece?: () => void
  /** Abre a venda de origem do ciclo; ausente, o botão não aparece. */
  readonly onOpenOriginalSale?: () => void
}

function ReturnedPieceBody({
  piece,
  operation,
  onOpenInspection,
  onReturnToAvailable,
  onStartDisposal,
  onReloadPiece,
  onOpenOriginalSale,
}: Omit<ReturnedPiecePanelProps, 'piece' | 'onRetry'> & { readonly piece: ReturnedPieceView }) {
  const [confirming, setConfirming] = useState(false)
  const confirmRef = useFocusWhen<HTMLHeadingElement>(confirming)
  const inEvaluation = EVALUATION_STATUSES.includes(piece.status)
  const busy = operation.status === 'saving'
  const locked = busy || operation.status === 'uncertain' || operation.status === 'done'
  const inspectionTone =
    piece.inspection.status === 'completed' ? 'gain' : piece.inspection.status === 'in_progress' ? 'action' : 'attention'
  const canReturn =
    onReturnToAvailable !== undefined && inEvaluation && piece.canReturnToAvailable && operation.status !== 'version_conflict'

  return (
    <Panel
      id={`peca-devolvida-${piece.itemId}`}
      title={piece.label}
      note="A peça volta da venda para avaliação. Ela só fica disponível depois de uma avaliação aprovada."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={inEvaluation ? 'attention' : 'gain'}>{OPERATIONAL_STATUS_LABELS[piece.status]}</Badge>
        <Badge tone={inspectionTone}>{INSPECTION_STATUS_LABELS[piece.inspection.status]}</Badge>
        <Badge>Ciclo {piece.cycleNumber}</Badge>
      </div>

      <dl className={FACTS_GRID}>
        <Fact label="Identificação" value={describeUnit(piece.sku, piece.serial)} />
        <Fact label="Devolvida em" value={formatIsoDatePtBr(piece.returnedOn)} note={`Venda original ${piece.originalSaleCode}`} />
        <Fact label="Versão da peça" value={String(piece.version)} />
        <Fact
          label="Última avaliação"
          value={piece.inspection.summary ?? 'Sem registro'}
          note={piece.inspection.updatedAt ? formatIsoDatePtBr(piece.inspection.updatedAt.slice(0, 10)) : undefined}
        />
      </dl>

      {onOpenOriginalSale ? (
        <button type="button" onClick={onOpenOriginalSale} className={`${SECONDARY_BUTTON} self-start`}>
          Abrir venda original
        </button>
      ) : null}

      <section aria-labelledby={`custo-${piece.itemId}`} className="flex flex-col gap-2">
        <h3 id={`custo-${piece.itemId}`} className="text-sm font-bold text-[var(--hm-text)]">
          Custo do ciclo {piece.cycleNumber}
        </h3>
        <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
          <Fact label="Base herdada da venda" value={<CostValue cents={piece.baseCostCents} />} />
          <Fact label="Gastos diretos do ciclo" value={<CostValue cents={piece.cycleDirectCostCents} label="Não apurados" />} />
          <Fact label="Custo total" value={<CostValue cents={piece.totalCostCents} />} />
        </dl>
        {piece.baseCostCents === null ? (
          <Notice>
            O custo de origem desta peça é desconhecido, então o custo do novo ciclo continua desconhecido. Isso não é R$ 0,00.
          </Notice>
        ) : null}
      </section>

      {inEvaluation && !piece.canReturnToAvailable ? (
        <p id={`bloqueio-${piece.itemId}`} role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
          <strong>Ainda não pode voltar ao disponível. </strong>
          {piece.blockedReason ?? 'Registre uma avaliação aprovada antes de liberar a peça.'}
        </p>
      ) : null}

      <OperationNotice operation={operation} noun="A peça" onReload={onReloadPiece} />

      {inEvaluation && confirming && !locked && canReturn && onReturnToAvailable ? (
        <section
          aria-labelledby={`confirma-${piece.itemId}`}
          className="flex flex-col gap-3 rounded-xl border border-[var(--hm-border-strong)] p-3.5"
        >
          <h3 id={`confirma-${piece.itemId}`} ref={confirmRef} tabIndex={-1} className="text-sm font-bold text-[var(--hm-text)]">
            Liberar {piece.label} para venda?
          </h3>
          <p className="text-sm text-[var(--hm-text-secondary)]">
            A peça sai de avaliação e volta ao estoque disponível, com o custo do ciclo {piece.cycleNumber} mostrado acima.
          </p>
          <StepActions>
            <button type="button" onClick={() => setConfirming(false)} className={SECONDARY_BUTTON}>
              Ainda não
            </button>
            <button
              type="button"
              onClick={() => onReturnToAvailable(piece)}
              className={PRIMARY_BUTTON}
            >
              Confirmar retorno ao disponível
            </button>
          </StepActions>
        </section>
      ) : null}

      {operation.status === 'done' || !inEvaluation ? null : (
        <StepActions>
          {onStartDisposal ? (
            <button type="button" disabled={locked} onClick={() => onStartDisposal(piece)} className={SECONDARY_BUTTON}>
              Descartar peça
            </button>
          ) : null}
          {onOpenInspection ? (
            <button
              type="button"
              disabled={locked}
              onClick={() => onOpenInspection(piece)}
              className={onReturnToAvailable ? SECONDARY_BUTTON : PRIMARY_BUTTON}
            >
              {piece.inspection.status === 'not_started' ? 'Iniciar avaliação' : 'Abrir avaliação'}
            </button>
          ) : null}
          {onReturnToAvailable ? (
            <button
              type="button"
              disabled={locked || !canReturn || confirming}
              aria-describedby={!piece.canReturnToAvailable ? `bloqueio-${piece.itemId}` : undefined}
              onClick={() => setConfirming(true)}
              className={PRIMARY_BUTTON}
            >
              {busy ? 'Gravando…' : 'Voltar ao disponível'}
            </button>
          ) : null}
        </StepActions>
      )}
    </Panel>
  )
}

export function ReturnedPiecePanel({ piece, onRetry, ...rest }: ReturnedPiecePanelProps) {
  return (
    <LoadGate
      state={piece}
      title="Não foi possível carregar a peça devolvida"
      loadingLabel="Carregando a peça devolvida…"
      emptyMessage="Nenhuma peça devolvida em avaliação."
      onRetry={onRetry}
    >
      {(data) => <ReturnedPieceBody key={`${data.itemId}-${data.version}`} piece={data} {...rest} />}
    </LoadGate>
  )
}
