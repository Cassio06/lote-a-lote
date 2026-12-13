/**
 * Montagem da peça devolvida e do descarte no detalhe de uma unidade do Estoque (NEG-04).
 *
 * Regras que esta montagem garante:
 * - A peça devolvida só volta a ficar disponível pela avaliação aprovada (EST-03): não há botão de
 *   liberação aqui, apenas o caminho para a avaliação.
 * - A revisão do descarte fica presa ao snapshot da unidade (id + versão) e à versão vigente que o
 *   detalhe acabou de ler; confirmar envia exatamente a entrada revisada (mesma chave).
 * - O custo desconhecido segue desconhecido: a perda fica sem valor, nunca R$ 0,00.
 * - Sem código de venda no contrato, a venda de origem é só indicada, nunca inventada.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useToast } from '../ui/Toast'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import { DISPOSAL_REASON_LABELS, describeDisposalLoss, isDisposableStatus } from '../../domain/inventory'
import type { InventoryItemDetail, RecordDisposalInput } from '../../inventory/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import { ITEM_ADJUSTMENTS_ANCHOR_ID } from './adjustmentPendingFormat'
import type { DisposalDraftView, DisposalReviewView, ReviewView } from './adjustmentTypes'
import { DisposalPanel } from './DisposalPanel'
import { toDisposalOperationView, type DisposalCommandController, type DisposalSnapshot } from './disposalCommandController'
import {
  initialDisposalDraft,
  prepareDisposal,
  toDisposalPieceView,
  toReturnedPieceView,
} from './inventoryAdjustmentAdapter'
import { ReturnedPiecePanel } from './ReturnedPiecePanel'
import type { PreparedCommand } from './saleAdjustmentAdapter'

export interface InventoryAdjustmentsWorkspaceProps {
  readonly companyId: string
  /** Unidade já lida pelo detalhe; a revisão fica presa ao id e à versão dela. */
  readonly detail: InventoryItemDetail
  /** Ausente quando o serviço do ambiente não oferece as operações de descarte. */
  readonly controller: DisposalCommandController | null
  readonly snapshot: DisposalSnapshot | null
  /** `true` enquanto o detalhe relê a unidade. */
  readonly outdated: boolean
  /** Motivo de um bloqueio de fora, como uma confirmação de preço ou registro técnico pendente. */
  readonly externalLockReason?: string
  /** Abre o registro de avaliação (EST-03), único caminho para tornar a peça disponível. */
  readonly onOpenInspection?: () => void
  readonly onOpenOriginalSale?: (saleId: string) => void
  readonly onReload: () => void
  /** Informa ao detalhe se o formulário de descarte está aberto. */
  readonly onFlowOpenChange?: (open: boolean) => void
}

const OUTDATED_NOTICE = 'A unidade está sendo atualizada. Aguarde e tente de novo para não confirmar sobre dados antigos.'
const VERSION_NOTICE = 'Os dados da unidade mudaram depois da revisão. Revise de novo antes de confirmar.'

type Prepared = { readonly snapshotKey: string; readonly value: PreparedCommand<DisposalReviewView, RecordDisposalInput> }

export function InventoryAdjustmentsWorkspace({
  companyId,
  detail,
  controller,
  snapshot,
  outdated,
  externalLockReason,
  onOpenInspection,
  onOpenOriginalSale,
  onReload,
  onFlowOpenChange,
}: InventoryAdjustmentsWorkspaceProps) {
  const { item } = detail.row
  const snapshotKey = `${item.id}:${item.version}`
  const formRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const restoreFocusRef = useRef(false)
  const [disposing, setDisposing] = useState(false)
  const [draft, setDraft] = useState<DisposalDraftView>(() => initialDisposalDraft(detail.businessDate))
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot?.confirmed ?? 0)

  // Uma gravação confirmada fecha o fluxo; a unidade é relida fora da renderização.
  if (seenConfirmed !== (snapshot?.confirmed ?? 0)) {
    setSeenConfirmed(snapshot?.confirmed ?? 0)
    setDisposing(false)
    setPrepared(null)
    setNotice(null)
  }

  // A revisão pertence a um snapshot da unidade: mudou a versão, volta a ser preciso revisar.
  if (prepared !== null && prepared.snapshotKey !== snapshotKey) {
    setPrepared(null)
    setNotice(VERSION_NOTICE)
  }

  const { show } = useToast()
  const lastConfirmedRef = useRef(snapshot?.confirmed ?? 0)
  useEffect(() => {
    const confirmed = snapshot?.confirmed ?? 0
    if (lastConfirmedRef.current === confirmed) return
    lastConfirmedRef.current = confirmed
    show('Descarte registrado.', 'success')
    onReload()
  }, [onReload, show, snapshot?.confirmed])

  useEffect(() => {
    onFlowOpenChange?.(disposing)
    return () => onFlowOpenChange?.(false)
  }, [disposing, onFlowOpenChange])

  useEffect(() => {
    if (disposing) {
      formRef.current?.focus()
      return
    }
    if (!restoreFocusRef.current) return
    restoreFocusRef.current = false
    const target = triggerRef.current
    triggerRef.current = null
    if (target && target.isConnected) target.focus()
  }, [disposing])

  const status = item.operational_status
  const returned = status === 'returned_for_inspection'
  const canDispose = controller !== null && snapshot !== null && isDisposableStatus(status)
  const pending = snapshot?.marker != null
  const lockReason = pending
    ? 'Há um descarte com confirmação pendente. Resolva-o antes de iniciar outro.'
    : (externalLockReason ?? null)
  const locked = lockReason !== null

  const returnedView = useMemo(
    () => toReturnedPieceView(detail, 'registrada no ciclo'),
    [detail],
  )
  const originSaleId = detail.cycles?.[0]?.originSaleId ?? null

  function startDisposal() {
    controller?.dismissResolution()
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPrepared(null)
    setNotice(null)
    setDraft(initialDisposalDraft(detail.businessDate))
    setDisposing(true)
  }

  function leave() {
    restoreFocusRef.current = true
    controller?.dismissResolution()
    setPrepared(null)
    setNotice(null)
    setDisposing(false)
  }

  function reloadBase() {
    controller?.dismissResolution()
    setPrepared(null)
    setNotice(null)
    onReload()
  }

  function request(next: DisposalDraftView) {
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    setNotice(null)
    setPrepared({ snapshotKey, value: prepareDisposal({ companyId, detail, draft: next }) })
  }

  function confirm(review: DisposalReviewView) {
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    if (!controller || !prepared || prepared.snapshotKey !== snapshotKey || prepared.value.review !== review || !prepared.value.input) return
    controller.submit(prepared.value.input)
  }

  const review: ReviewView<DisposalReviewView> =
    prepared && prepared.snapshotKey === snapshotKey ? { status: 'ready', result: prepared.value.review } : { status: 'idle' }

  const noticeBlock = notice ? (
    <p role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
      {notice}
    </p>
  ) : null

  if (disposing && controller && snapshot) {
    return (
      <div id={ITEM_ADJUSTMENTS_ANCHOR_ID} ref={formRef} tabIndex={-1} role="group" aria-label="Descarte da unidade" className="flex flex-col gap-4 outline-none">
        {noticeBlock}
        <DisposalPanel
          piece={{ status: 'ready', data: toDisposalPieceView(detail) }}
          businessDate={detail.businessDate}
          draft={draft}
          onDraftChange={setDraft}
          review={review}
          operation={toDisposalOperationView(snapshot, item.id)}
          onRetry={reloadBase}
          onRequestReview={request}
          onConfirm={confirm}
          onCancel={leave}
          onReloadPiece={reloadBase}
        />
      </div>
    )
  }

  const record = detail.disposal ?? null
  if (!returned && !canDispose && !record) return null

  return (
    <section id={ITEM_ADJUSTMENTS_ANCHOR_ID} aria-label="Peça devolvida e descarte" className="flex min-w-0 flex-col gap-4">
      {noticeBlock}
      {lockReason ? (
        <p role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
          {lockReason}
        </p>
      ) : null}

      {returned ? (
        <>
          <ReturnedPiecePanel
            piece={{ status: 'ready', data: returnedView }}
            operation={{ status: 'idle' }}
            onRetry={reloadBase}
            onOpenInspection={onOpenInspection ? () => onOpenInspection() : undefined}
            onStartDisposal={canDispose && !locked ? startDisposal : undefined}
            onOpenOriginalSale={originSaleId && onOpenOriginalSale ? () => onOpenOriginalSale(originSaleId) : undefined}
          />
          <Notice>
            A peça devolvida só volta a ficar disponível quando uma avaliação aprovada for registrada em Inspeção / manutenção. Nenhuma devolução é
            automática.
          </Notice>
        </>
      ) : canDispose ? (
        <Panel
          id={`${ITEM_ADJUSTMENTS_ANCHOR_ID}-descarte`}
          title="Descarte gerencial"
          note="A baixa física reconhece o custo do ciclo como perda gerencial. Não há movimento de caixa."
        >
          <button type="button" disabled={locked} onClick={startDisposal} className={`${SECONDARY_BUTTON} self-start`}>
            Descartar peça
          </button>
        </Panel>
      ) : null}

      {record ? (
        <Panel
          id={`${ITEM_ADJUSTMENTS_ANCHOR_ID}-registro`}
          title="Descarte registrado"
          note="Fato gerencial do ciclo, sem movimento de caixa."
        >
          <DisposalRecord record={record} />
        </Panel>
      ) : null}
    </section>
  )
}

function DisposalRecord({ record }: { readonly record: NonNullable<InventoryItemDetail['disposal']> }) {
  const loss = describeDisposalLoss(record.lossState, record.managementLossCents, record.costState)
  return (
    <dl className={FACTS_GRID}>
      <Fact label="Data do descarte" value={formatIsoDatePtBr(record.disposalDate)} note={`Ciclo ${record.cycleNumber}`} />
      <Fact label="Motivo" value={DISPOSAL_REASON_LABELS[record.reasonCode]} note={record.reasonNote ?? undefined} />
      <Fact label="Perda gerencial" value={loss.value} note={loss.note} />
      <Fact
        label="Mês de referência"
        value={`${String(record.competenceMonth).padStart(2, '0')}/${record.competenceYear}`}
        note="Sem movimento de caixa"
      />
    </dl>
  )
}
