/**
 * Montagem dos ajustes pós-venda no detalhe de uma venda (NEG-04): histórico original com seleção de
 * linhas do kit, devolução física/desconto/cancelamento de saldo, reembolso efetivo e recuperação de
 * encargo, sobre o controlador de comandos e a venda já carregada pelo detalhe.
 *
 * Regras que esta montagem garante:
 * - A revisão fica presa ao snapshot da venda (id + versão). Se a venda mudar, ela é descartada.
 * - A devolução física só é revisada com a versão vigente da unidade, lida do Estoque; sem leitura,
 *   fica bloqueada. A versão gravada na venda nunca a substitui.
 * - Confirmar envia exatamente a entrada preparada na revisão (mesma chave de idempotência).
 * - Depois de confirmar, o fluxo volta ao histórico e a venda é relida.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useToast } from '../ui/Toast'
import { SALE_ADJUSTMENT_KIND_LABELS } from '../../domain/sales'
import type {
  RecordSaleAdjustmentInput,
  RecordSaleChargeRecoveryInput,
  RecordSaleRefundInput,
  SaleDetail,
} from '../../sales/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import { AdjustmentReviewPanel } from './AdjustmentReviewPanel'
import type { AdjustmentCommandController, AdjustmentSnapshot } from './adjustmentCommandController'
import { toOperationView } from './adjustmentCommandController'
import type {
  AdjustmentDraftView,
  AdjustmentKindView,
  AdjustmentReviewView,
  ChargeRecoveryDraftView,
  ChargeRecoveryReviewView,
  RefundDraftView,
  RefundReviewView,
  ReviewView,
} from './adjustmentTypes'
import { ChargeRecoveryPanel } from './ChargeRecoveryPanel'
import { ADJUSTMENTS_HEADING_ID } from './adjustmentPendingFormat'
import { loadCurrentItemVersions, type ItemVersionSource } from './currentItemVersions'
import { OriginalSaleHistoryPanel } from './OriginalSaleHistoryPanel'
import { RefundReviewPanel } from './RefundReviewPanel'
import {
  describeSale,
  initialAdjustmentDraft,
  initialChargeRecoveryDraft,
  initialRefundDraft,
  prepareAdjustment,
  prepareChargeRecovery,
  prepareRefund,
  toAdjustmentLines,
  toOriginalSaleView,
  toRecoverableCharges,
  toRefundSources,
  type PreparedCommand,
} from './saleAdjustmentAdapter'

export interface SaleAdjustmentsWorkspaceProps {
  readonly companyId: string
  /** Venda já lida pelo detalhe; a revisão fica presa ao id e à versão dela. */
  readonly detail: SaleDetail
  readonly controller: AdjustmentCommandController
  readonly snapshot: AdjustmentSnapshot
  /** Estoque, só para ler a versão vigente das unidades devolvidas. Ausente: devolução física bloqueada. */
  readonly inventory: ItemVersionSource | null
  /** `true` enquanto o detalhe relê a venda ou mostra dados da última consulta. */
  readonly outdated: boolean
  /** Motivo de um bloqueio de fora, como um comando de venda pendente. */
  readonly externalLockReason?: string
  readonly onReloadSale: () => void
  /** Informa ao detalhe se há um formulário de ajuste aberto (para recolher a barra de ações). */
  readonly onFlowOpenChange?: (open: boolean) => void
}

type Flow =
  | { readonly kind: 'overview' }
  | { readonly kind: 'adjust'; readonly adjustment: AdjustmentKindView; readonly lineIds: readonly string[] }
  | { readonly kind: 'refund' }
  | { readonly kind: 'recovery' }

type Prepared =
  | { readonly tag: 'adjust'; readonly saleKey: string; readonly value: PreparedCommand<AdjustmentReviewView, RecordSaleAdjustmentInput> }
  | { readonly tag: 'refund'; readonly saleKey: string; readonly value: PreparedCommand<RefundReviewView, RecordSaleRefundInput> }
  | { readonly tag: 'recovery'; readonly saleKey: string; readonly value: PreparedCommand<ChargeRecoveryReviewView, RecordSaleChargeRecoveryInput> }

type ReviewState = { readonly status: 'idle' } | { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string }

const KIND_CHOICES: readonly { readonly kind: AdjustmentKindView; readonly hint: string; readonly continueLabel: string }[] = [
  {
    kind: 'physical_return',
    hint: 'A unidade volta ao estoque em avaliação e a receita do mês do ajuste diminui.',
    continueLabel: 'Continuar com a devolução',
  },
  {
    kind: 'post_sale_discount',
    hint: 'Reduz a receita sem mexer no estoque.',
    continueLabel: 'Continuar com o desconto',
  },
  {
    kind: 'receivable_cancellation',
    hint: 'Cancela saldo que o cliente ainda devia. Não gera caixa.',
    continueLabel: 'Continuar com o cancelamento',
  },
]

const VERSION_NOTICE = 'Os dados da venda mudaram depois da revisão. Revise de novo antes de confirmar.'
const OUTDATED_NOTICE = 'A venda está sendo atualizada. Aguarde e tente de novo para não confirmar sobre dados antigos.'

export function SaleAdjustmentsWorkspace({
  companyId,
  detail,
  controller,
  snapshot,
  inventory,
  outdated,
  externalLockReason,
  onReloadSale,
  onFlowOpenChange,
}: SaleAdjustmentsWorkspaceProps) {
  const headingId = ADJUSTMENTS_HEADING_ID
  const formRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  /** Só o cancelamento devolve o foco ao gatilho; a confirmação deixa o foco no aviso do resultado. */
  const restoreFocusRef = useRef(false)
  const requestRef = useRef(0)
  const saleKey = `${detail.sale.id}:${detail.sale.version}`

  const [flow, setFlow] = useState<Flow>({ kind: 'overview' })
  const [chosenKind, setChosenKind] = useState<AdjustmentKindView>('physical_return')
  const [selection, setSelection] = useState<readonly string[]>([])
  const [adjustDraft, setAdjustDraft] = useState<AdjustmentDraftView>(() => initialAdjustmentDraft(detail, []))
  const [refundDraft, setRefundDraft] = useState<RefundDraftView>(() => initialRefundDraft(detail))
  const [recoveryDraft, setRecoveryDraft] = useState<ChargeRecoveryDraftView>(() => initialChargeRecoveryDraft(detail))
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [reviewState, setReviewState] = useState<ReviewState>({ status: 'idle' })
  const [notice, setNotice] = useState<string | null>(null)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)

  // Uma gravação confirmada fecha o fluxo e pede a releitura da venda.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    setFlow({ kind: 'overview' })
    setPrepared(null)
    setReviewState({ status: 'idle' })
    setSelection([])
    setNotice(null)
  }

  // A revisão pertence a um snapshot da venda: mudou a versão, volta a ser preciso revisar.
  if (prepared !== null && prepared.saleKey !== saleKey) {
    setPrepared(null)
    setNotice(VERSION_NOTICE)
  }

  // Fora da renderização: invalida leituras em curso e pede a releitura da venda gravada.
  const { show } = useToast()
  const lastConfirmedRef = useRef(snapshot.confirmed)
  useEffect(() => {
    if (lastConfirmedRef.current === snapshot.confirmed) return
    lastConfirmedRef.current = snapshot.confirmed
    const kind = snapshot.resolution?.commandType
    show(kind === 'record_sale_refund' ? 'Reembolso registrado.' : kind === 'record_sale_charge_recovery' ? 'Valor recuperado registrado.' : 'Ajuste da venda registrado.', 'success')
    requestRef.current += 1
    onReloadSale()
  }, [onReloadSale, show, snapshot.confirmed, snapshot.resolution])

  const open = flow.kind !== 'overview'
  useEffect(() => {
    onFlowOpenChange?.(open)
    return () => onFlowOpenChange?.(false)
  }, [onFlowOpenChange, open])

  useEffect(() => {
    if (open) {
      formRef.current?.focus()
      return
    }
    if (!restoreFocusRef.current) return
    restoreFocusRef.current = false
    const target = returnFocusRef.current
    returnFocusRef.current = null
    if (target && target.isConnected) {
      target.focus()
      return
    }
    // O gatilho saiu da tela junto do histórico: o foco volta ao título da seção.
    const heading = document.getElementById(headingId)
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }, [headingId, open])

  const pending = snapshot.marker !== null
  const lockReason = pending
    ? 'Há uma confirmação pendente. Resolva-a antes de iniciar outro ajuste.'
    : (externalLockReason ?? null)
  const locked = lockReason !== null

  const sources = useMemo(() => toRefundSources(detail), [detail])
  const charges = useMemo(() => toRecoverableCharges(detail), [detail])
  const unlinkedPayments = detail.carriedReservationPayments.filter((payment) => !payment.id).length
  const saleLabel = describeSale(detail)

  function begin(next: Flow, draftReset: () => void) {
    controller.dismissResolution()
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    requestRef.current += 1
    setPrepared(null)
    setReviewState({ status: 'idle' })
    setNotice(null)
    draftReset()
    setFlow(next)
  }

  function leave() {
    restoreFocusRef.current = true
    controller.dismissResolution()
    requestRef.current += 1
    setPrepared(null)
    setReviewState({ status: 'idle' })
    setNotice(null)
    setFlow({ kind: 'overview' })
  }

  function reloadBase() {
    controller.dismissResolution()
    requestRef.current += 1
    setPrepared(null)
    setReviewState({ status: 'idle' })
    setNotice(null)
    onReloadSale()
  }

  function reviewFor<T>(tag: Prepared['tag'], pick: (value: Prepared) => T | null): ReviewView<T> {
    if (reviewState.status === 'loading') return { status: 'loading' }
    if (reviewState.status === 'error') return { status: 'error', message: reviewState.message }
    if (prepared && prepared.tag === tag && prepared.saleKey === saleKey) {
      const result = pick(prepared)
      if (result !== null) return { status: 'ready', result }
    }
    return { status: 'idle' }
  }

  async function requestAdjustment(draft: AdjustmentDraftView) {
    if (flow.kind !== 'adjust') return
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    const request = ++requestRef.current
    setNotice(null)
    setPrepared(null)
    setReviewState({ status: 'loading' })
    let itemVersions: Readonly<Record<string, number>> = {}
    let unavailable: string | undefined
    if (flow.adjustment === 'physical_return') {
      const itemIds = detail.lines.filter((line) => flow.lineIds.includes(line.id)).map((line) => line.itemId)
      const loaded = await loadCurrentItemVersions(inventory, companyId, itemIds)
      if (request !== requestRef.current) return
      if (loaded.ok) {
        itemVersions = loaded.versions
      } else if (loaded.code === 'session_expired') {
        controller.expireSession()
        return
      } else if (loaded.code === 'unavailable') {
        unavailable = loaded.message
      } else {
        setReviewState({ status: 'error', message: loaded.message })
        return
      }
    }
    const value = prepareAdjustment({
      companyId,
      detail,
      kind: flow.adjustment,
      lineIds: flow.lineIds,
      draft,
      itemVersions,
      itemVersionsUnavailableMessage: unavailable,
    })
    setPrepared({ tag: 'adjust', saleKey, value })
    setReviewState({ status: 'idle' })
  }

  function requestRefund(draft: RefundDraftView) {
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    requestRef.current += 1
    setNotice(null)
    setReviewState({ status: 'idle' })
    setPrepared({ tag: 'refund', saleKey, value: prepareRefund({ companyId, detail, draft }) })
  }

  function requestRecovery(draft: ChargeRecoveryDraftView) {
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    requestRef.current += 1
    setNotice(null)
    setReviewState({ status: 'idle' })
    setPrepared({ tag: 'recovery', saleKey, value: prepareChargeRecovery({ companyId, detail, draft }) })
  }

  /** Envia exatamente a entrada preparada na revisão exibida. */
  function confirm(tag: Prepared['tag'], review: unknown) {
    if (outdated) {
      setNotice(OUTDATED_NOTICE)
      return
    }
    if (!prepared || prepared.tag !== tag || prepared.saleKey !== saleKey || prepared.value.review !== review) return
    if (prepared.tag === 'adjust' && prepared.value.input) {
      controller.submit({ commandType: 'record_sale_adjustment', payload: prepared.value.input })
    } else if (prepared.tag === 'refund' && prepared.value.input) {
      controller.submit({ commandType: 'record_sale_refund', payload: prepared.value.input })
    } else if (prepared.tag === 'recovery' && prepared.value.input) {
      controller.submit({ commandType: 'record_sale_charge_recovery', payload: prepared.value.input })
    }
  }

  const saleView = useMemo(
    () => ({ status: 'ready', data: toOriginalSaleView(detail, chosenKind) }) as const,
    [chosenKind, detail],
  )
  const choice = KIND_CHOICES.find((item) => item.kind === chosenKind) ?? KIND_CHOICES[0]!

  const noticeBlock = notice ? (
    <p role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
      {notice}
    </p>
  ) : null

  if (flow.kind === 'adjust') {
    return (
      <div ref={formRef} tabIndex={-1} role="group" aria-label={SALE_ADJUSTMENT_KIND_LABELS[flow.adjustment]} className="flex flex-col gap-4 outline-none">
        {noticeBlock}
        <AdjustmentReviewPanel
          saleLabel={saleLabel}
          kind={flow.adjustment}
          lines={toAdjustmentLines(detail, flow.lineIds)}
          businessDate={detail.businessDate}
          draft={adjustDraft}
          onDraftChange={setAdjustDraft}
          review={reviewFor('adjust', (value) => (value.tag === 'adjust' ? value.value.review : null))}
          operation={toOperationView(snapshot, 'record_sale_adjustment')}
          onRequestReview={(draft) => void requestAdjustment(draft)}
          onConfirm={(review) => confirm('adjust', review)}
          onCancel={leave}
          onReloadSale={reloadBase}
        />
      </div>
    )
  }

  if (flow.kind === 'refund') {
    return (
      <div ref={formRef} tabIndex={-1} role="group" aria-label="Reembolso efetivo" className="flex flex-col gap-4 outline-none">
        {noticeBlock}
        {unlinkedPayments > 0 ? (
          <Notice>
            {unlinkedPayments === 1
              ? '1 sinal reaproveitado da reserva ainda não tem o identificador do vínculo com a venda e não aparece como origem.'
              : `${unlinkedPayments} sinais reaproveitados da reserva ainda não têm o identificador do vínculo com a venda e não aparecem como origem.`}{' '}
            Nenhum identificador é deduzido por aproximação.
          </Notice>
        ) : null}
        <RefundReviewPanel
          saleLabel={saleLabel}
          sources={sources}
          businessDate={detail.businessDate}
          draft={refundDraft}
          onDraftChange={setRefundDraft}
          review={reviewFor('refund', (value) => (value.tag === 'refund' ? value.value.review : null))}
          operation={toOperationView(snapshot, 'record_sale_refund')}
          onRequestReview={requestRefund}
          onConfirm={(review) => confirm('refund', review)}
          onCancel={leave}
          onReloadSale={reloadBase}
        />
      </div>
    )
  }

  if (flow.kind === 'recovery') {
    return (
      <div ref={formRef} tabIndex={-1} role="group" aria-label="Recuperação de encargo" className="flex flex-col gap-4 outline-none">
        {noticeBlock}
        <ChargeRecoveryPanel
          saleLabel={saleLabel}
          charges={charges}
          businessDate={detail.businessDate}
          draft={recoveryDraft}
          onDraftChange={setRecoveryDraft}
          review={reviewFor('recovery', (value) => (value.tag === 'recovery' ? value.value.review : null))}
          operation={toOperationView(snapshot, 'record_sale_charge_recovery')}
          onRequestReview={requestRecovery}
          onConfirm={(review) => confirm('recovery', review)}
          onCancel={leave}
          onReloadSale={reloadBase}
        />
      </div>
    )
  }

  const refundBlocked = sources.length === 0
  const recoveryBlocked = charges.length === 0
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <Panel
        id={headingId}
        title="Ajustes pós-venda"
        note="A venda original nunca é reescrita. Cada ajuste vira um fato novo, com data e mês de referência próprias."
      >
        {noticeBlock}
        {lockReason ? (
          <p role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
            {lockReason}
          </p>
        ) : null}
        <fieldset className="flex min-w-0 flex-col gap-2" disabled={locked}>
          <legend className="text-sm font-bold text-[var(--hm-text)]">Tipo de ajuste da receita</legend>
          {KIND_CHOICES.map((item) => {
            const inputId = `${headingId}-${item.kind}`
            const checked = chosenKind === item.kind
            return (
              <label
                key={item.kind}
                htmlFor={inputId}
                className={`hm-surface-subtle flex min-h-11 min-w-0 items-start gap-3 rounded-xl border p-3 ${
                  checked ? 'border-[var(--hm-action)]' : 'border-transparent'
                } ${locked ? '' : 'cursor-pointer'}`}
              >
                <input
                  id={inputId}
                  type="radio"
                  name={`${headingId}-tipo`}
                  checked={checked}
                  onChange={() => {
                    setChosenKind(item.kind)
                    setSelection([])
                  }}
                  className="mt-0.5 h-5 w-5 shrink-0"
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-bold break-words text-[var(--hm-text)]">{SALE_ADJUSTMENT_KIND_LABELS[item.kind]}</span>
                  <span className="text-xs break-words text-[var(--hm-text-secondary)]">{item.hint}</span>
                </span>
              </label>
            )
          })}
        </fieldset>
      </Panel>

      <OriginalSaleHistoryPanel
        sale={saleView}
        selectedLineIds={selection}
        onSelectionChange={setSelection}
        onRetry={onReloadSale}
        continueLabel={choice.continueLabel}
        lockedReason={lockReason ?? undefined}
        onContinue={(lineIds) =>
          begin({ kind: 'adjust', adjustment: chosenKind, lineIds }, () =>
            setAdjustDraft(initialAdjustmentDraft(detail, lineIds)),
          )
        }
      />

      <Panel
        id={`${headingId}-dinheiro`}
        title="Dinheiro que saiu ou voltou"
        note="Reembolso e recuperação mexem no caixa de verdade e são passos separados do ajuste da receita."
      >
        <dl className={FACTS_GRID}>
          <Fact
            label="Já reembolsado"
            value={String((detail.refunds ?? []).length)}
            note={(detail.refunds ?? []).length === 1 ? 'reembolso registrado' : 'reembolsos registrados'}
          />
          <Fact
            label="Já recuperado de encargos"
            value={String((detail.chargeRecoveries ?? []).length)}
            note={(detail.chargeRecoveries ?? []).length === 1 ? 'recuperação registrada' : 'recuperações registradas'}
          />
        </dl>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            disabled={locked || refundBlocked}
            aria-describedby={refundBlocked ? `${headingId}-sem-origem` : undefined}
            onClick={() => begin({ kind: 'refund' }, () => setRefundDraft(initialRefundDraft(detail)))}
            className={`${SECONDARY_BUTTON} sm:flex-1`}
          >
            Registrar reembolso efetivo
          </button>
          <button
            type="button"
            disabled={locked || recoveryBlocked}
            aria-describedby={recoveryBlocked ? `${headingId}-sem-encargo` : undefined}
            onClick={() => begin({ kind: 'recovery' }, () => setRecoveryDraft(initialChargeRecoveryDraft(detail)))}
            className={`${SECONDARY_BUTTON} sm:flex-1`}
          >
            Registrar recuperação de encargo
          </button>
        </div>
        {refundBlocked ? (
          <p id={`${headingId}-sem-origem`} className="text-xs text-[var(--hm-text-secondary)]">
            Não há recebimento nem sinal reaproveitado identificado para reembolsar.
          </p>
        ) : null}
        {recoveryBlocked ? (
          <p id={`${headingId}-sem-encargo`} className="text-xs text-[var(--hm-text-secondary)]">
            Esta venda não tem encargo que possa ser recuperado.
          </p>
        ) : null}
      </Panel>
    </section>
  )
}
