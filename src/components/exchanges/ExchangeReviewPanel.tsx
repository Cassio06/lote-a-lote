import type { Ref } from 'react'
import {
  ITEM_CONDITION_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
  formatTimestampPtBr,
} from '../../domain/acquisitions'
import { parseMoneyCents } from '../../domain/contracts'
import {
  EXCHANGE_ALLOCATION_MODE_LABELS,
  EXCHANGE_ITEM_INELIGIBILITY_LABELS,
  EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS,
  type ExchangeBreakdown,
} from '../../domain/exchanges'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, TextField } from '../reservations/reservationUi'
import {
  canConfirmReview,
  manualBootFieldId,
  manualCostFieldId,
  reviewProblems,
  type ExchangeReview,
  type ManualAllocationCheck,
  type ManualAllocationDraft,
} from './exchangeDraft'
import { formatDifference } from './exchangeFormat'
import { GuardIssueList, PendingDecisionBadge } from './exchangeUi'

const SECTION = 'flex min-w-0 flex-col gap-2'
const HEADING = 'text-sm font-bold text-[var(--hm-text)]'
const NOTE = 'text-xs text-[var(--hm-text-secondary)]'
const CARD = 'hm-surface flex min-w-0 flex-col gap-2 rounded-lg p-3'

function describeTraceability(breakdown: ExchangeBreakdown, deliveredSkus: readonly string[]): string {
  const { originTraceability } = breakdown
  if (originTraceability.kind === 'delivered_item_only') {
    return `Sem aquisição vinculada: a origem fica rastreada pela unidade entregue ${deliveredSkus[0] ?? ''}. Nenhuma compra é criada.`
  }
  return 'A origem da aquisição é preservada nas unidades recebidas. Nenhuma compra nova é criada.'
}

/** Quanto falta ou passou para o fechamento exato, em linguagem de negócio. */
function describeClosure(label: string, difference: bigint, total: string): string {
  if (difference === 0n) return `${label}: fecha exatamente em ${total}.`
  return difference > 0n
    ? `${label}: faltam ${formatBrlCents(difference)} para fechar ${total}.`
    : `${label}: passou ${formatBrlCents(-difference)} de ${total}.`
}

interface ExchangeReviewPanelProps {
  readonly review: ExchangeReview
  readonly headingRef: Ref<HTMLHeadingElement>
  /** A seleção mudou depois da revisão. */
  readonly stale: boolean
  /** Uma conferência no servidor está em andamento. */
  readonly busy: boolean
  readonly error: string | null
  /** Divisão manual em edição; `null` enquanto a divisão exibida é a do servidor. */
  readonly manual: ManualAllocationDraft | null
  readonly manualCheck: ManualAllocationCheck | null
  /** O que está digitado difere do que o servidor conferiu. */
  readonly manualDirty: boolean
  readonly manualErrorFieldId: string | null
  readonly acknowledged: boolean
  readonly onAcknowledge: (value: boolean) => void
  readonly onStartManual: () => void
  readonly onManualChange: (draft: ManualAllocationDraft) => void
  readonly onApplyManual: () => void
  readonly onBackToProportional: () => void
  readonly onEdit: () => void
  readonly onConfirm: () => void
}

export function ExchangeReviewPanel({
  review,
  headingRef,
  stale,
  busy,
  error,
  manual,
  manualCheck,
  manualDirty,
  manualErrorFieldId,
  acknowledged,
  onAcknowledge,
  onStartManual,
  onManualChange,
  onApplyManual,
  onBackToProportional,
  onEdit,
  onConfirm,
}: ExchangeReviewPanelProps) {
  const { snapshot, exchange } = review
  const { breakdown } = snapshot
  const problems = reviewProblems(snapshot)
  const confirmable = canConfirmReview(review)
  const deliveredSkus = snapshot.deliveredItems.map((item) => item.sku)
  const difference = breakdown?.agreedBalanceDifferenceCents ?? null
  const divergenceDirection =
    difference !== null && difference > 0
      ? 'superam o valor combinado para as peças entregues'
      : 'ficam abaixo do valor combinado para as peças entregues'
  const absDifference = difference === null ? null : parseMoneyCents(Math.abs(difference))
  const hasBoot = (breakdown?.bootReceivedCents ?? 0) > 0
  const confirmDisabled = busy || stale || !confirmable || manualDirty || !acknowledged

  return (
    <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
      <h3 ref={headingRef} tabIndex={-1} className={HEADING}>
        Revise antes de confirmar
      </h3>
      <p className={NOTE}>
        Valores conferidos pelo servidor em {formatTimestampPtBr(snapshot.reviewedAt)}, com a data da
        empresa em {formatIsoDatePtBr(snapshot.businessDate)}. A confirmação grava exatamente o que
        aparece aqui.
      </p>

      {stale ? (
        <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          Esta troca mudou em outra operação. Volte, confira as unidades e revise novamente.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm break-words">
          {error}
        </p>
      ) : null}

      <GuardIssueList issues={snapshot.blockingIssues} />
      {problems.length > 0 ? (
        <ul aria-label="Pendências desta revisão" className="flex flex-col gap-2">
          {problems.map((problem) => (
            <li key={problem} className="hm-badge-attention rounded-xl p-3 text-sm break-words">
              {problem}
            </li>
          ))}
        </ul>
      ) : null}

      <section aria-label="Unidades entregues" className={SECTION}>
        <h4 className={HEADING}>
          {snapshot.deliveredItems.length === 1 ? 'Unidade entregue' : 'Unidades entregues'}
        </h4>
        {breakdown ? <p className={NOTE}>{describeTraceability(breakdown, deliveredSkus)}</p> : null}
        <ul className="flex flex-col gap-2">
          {snapshot.deliveredItems.map((item) => (
            <li key={item.itemId} className={CARD}>
              <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                {item.sku} · {item.title}
              </p>
              <p className={`${NOTE} break-words`}>
                {item.category} · {ITEM_CONDITION_LABELS[item.condition]} · Origem:{' '}
                {item.originAcquisition?.title ?? 'sem aquisição vinculada'}
                {item.itemEntryDate ? ` · entrou em ${formatIsoDatePtBr(item.itemEntryDate)}` : ''}
                {item.priorChainDepth > 0 ? ` · já veio de ${item.priorChainDepth} troca(s)` : ''}
              </p>
              {!item.eligible && item.ineligibilityReason ? (
                <p className="text-xs font-semibold text-[var(--hm-attention)]">
                  {EXCHANGE_ITEM_INELIGIBILITY_LABELS[item.ineligibilityReason]}
                </p>
              ) : null}
              <dl className={FACTS_GRID}>
                <Fact label="Custo de entrada" value={formatBrlCents(item.allocatedCostCents, 'Pendente')} />
                <Fact
                  label="Custos diretos"
                  value={formatBrlCents(item.directCostCents)}
                  note={`${item.directCostEntryCount} ${item.directCostEntryCount === 1 ? 'lançamento' : 'lançamentos'}`}
                />
                <Fact
                  label="Custo de origem"
                  value={formatBrlCents(item.originCostBasisCents, 'Indisponível')}
                />
                <Fact
                  label="Valor combinado"
                  value={formatBrlCents(item.agreedValueCents)}
                  note={`Versão conferida: ${item.currentVersion}`}
                />
              </dl>
            </li>
          ))}
        </ul>
        {breakdown ? (
          <dl className={FACTS_GRID}>
            <Fact
              label="Custo de origem total"
              value={formatBrlCents(breakdown.originCostBasisTotalCents)}
              note={`${formatBrlCents(breakdown.deliveredAllocatedCostTotalCents)} base + ${formatBrlCents(breakdown.deliveredDirectCostTotalCents)} diretos`}
            />
          </dl>
        ) : null}
      </section>

      {breakdown ? (
        <section aria-label="Divisão do custo e da volta" className={SECTION}>
          <h4 className={HEADING}>Divisão entre as unidades recebidas</h4>
          <p className={NOTE}>
            {EXCHANGE_ALLOCATION_MODE_LABELS[breakdown.allocationMode]}. Custo carregado = custo de
            origem recebido menos a parcela da volta; é a base do lucro de cada revenda.
          </p>
          <ul className="flex flex-col gap-2">
            {snapshot.receivedItems.map((item) => {
              const allocation = breakdown.receivedAllocations.find(
                (line) => line.lineIndex === item.lineIndex,
              )
              const suggestedCost = allocation?.proportionalSuggestedOriginCostCents ?? null
              const suggestedBoot = allocation?.proportionalSuggestedBootReceivedCents ?? null
              const adjusted =
                breakdown.allocationMode === 'manual' &&
                (suggestedCost !== item.allocatedOriginCostCents ||
                  suggestedBoot !== item.allocatedBootReceivedCents)
              return (
                <li key={`${item.lineIndex}-${item.sku}`} className={CARD}>
                  <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                    {item.sku} · {item.title}
                  </p>
                  <p className={`${NOTE} break-words`}>
                    {item.category} · {ITEM_CONDITION_LABELS[item.condition]} ·{' '}
                    {EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS[item.initialOperationalStatus]}
                  </p>
                  <dl className={FACTS_GRID}>
                    <Fact label="Valor combinado" value={formatBrlCents(item.agreedValueCents)} />
                    <Fact
                      label="Custo de origem recebido"
                      value={formatBrlCents(item.allocatedOriginCostCents, 'Indisponível')}
                    />
                    <Fact
                      label="Parcela da volta"
                      value={formatBrlCents(item.allocatedBootReceivedCents, 'Indisponível')}
                    />
                    <Fact
                      label="Custo carregado"
                      value={formatBrlCents(item.carriedCostBasisCents, 'Indisponível')}
                    />
                  </dl>
                  {adjusted ? (
                    <p className="text-xs break-words text-[var(--hm-attention)]">
                      <span className="font-semibold">Ajustado manualmente.</span> Sugestão
                      proporcional: custo {formatBrlCents(suggestedCost, 'indisponível')} · volta{' '}
                      {formatBrlCents(suggestedBoot, 'indisponível')}.
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
          <dl className={FACTS_GRID}>
            <Fact label="Volta recebida" value={formatBrlCents(breakdown.bootReceivedCents)} />
            <Fact
              label="Custo carregado total"
              value={formatBrlCents(breakdown.carriedCostBasisTotalCents)}
            />
          </dl>

          {snapshot.receivedItems.length > 1 ? (
            manual && manualCheck ? (
              <fieldset className="hm-surface flex min-w-0 flex-col gap-3 rounded-lg p-3">
                <legend className="px-1 text-sm font-bold text-[var(--hm-text)]">
                  Ajuste manual da divisão
                </legend>
                <p className={NOTE}>
                  Informe quanto do custo de origem
                  {hasBoot ? ' e da volta' : ''} fica em cada unidade. As somas precisam fechar ao
                  centavo; o servidor confere de novo antes de liberar a confirmação.
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {snapshot.receivedItems.map((item, index) => (
                    <div key={item.lineIndex} className="flex min-w-0 flex-col gap-3">
                      <TextField
                        id={manualCostFieldId(index)}
                        label={`Custo de origem de ${item.sku} (R$)`}
                        value={manual.costs[index] ?? ''}
                        inputMode="decimal"
                        invalid={manualErrorFieldId === manualCostFieldId(index)}
                        describedBy="exchange-manual-status"
                        onChange={(value) =>
                          onManualChange({
                            ...manual,
                            costs: manual.costs.map((cost, at) => (at === index ? value : cost)),
                          })
                        }
                      />
                      {hasBoot ? (
                        <TextField
                          id={manualBootFieldId(index)}
                          label={`Parcela da volta de ${item.sku} (R$)`}
                          value={manual.boots[index] ?? ''}
                          inputMode="decimal"
                          invalid={manualErrorFieldId === manualBootFieldId(index)}
                          describedBy="exchange-manual-status"
                          onChange={(value) =>
                            onManualChange({
                              ...manual,
                              boots: manual.boots.map((boot, at) => (at === index ? value : boot)),
                            })
                          }
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
                <div
                  id="exchange-manual-status"
                  role="status"
                  className={`rounded-xl p-3 text-sm ${manualCheck.exact ? 'hm-badge-gain' : 'hm-badge-attention'}`}
                >
                  {manualCheck.costDifference === null ? (
                    <p>{manualCheck.fieldError?.message ?? 'Preencha todos os campos para conferir.'}</p>
                  ) : (
                    <>
                      <p>
                        {describeClosure(
                          'Custo de origem',
                          manualCheck.costDifference,
                          formatBrlCents(breakdown.originCostBasisTotalCents),
                        )}
                      </p>
                      {hasBoot && manualCheck.bootDifference !== null ? (
                        <p>
                          {describeClosure(
                            'Volta',
                            manualCheck.bootDifference,
                            formatBrlCents(breakdown.bootReceivedCents),
                          )}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>
                {manualDirty ? (
                  <p className={NOTE}>
                    O ajuste ainda não foi conferido pelo servidor: a confirmação fica bloqueada até
                    conferir.
                  </p>
                ) : null}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={onApplyManual}
                    disabled={busy || !manualCheck.exact}
                    className={PRIMARY_BUTTON}
                  >
                    {busy ? 'Conferindo...' : 'Conferir ajuste'}
                  </button>
                  <button
                    type="button"
                    onClick={onBackToProportional}
                    disabled={busy}
                    className={SECONDARY_BUTTON}
                  >
                    Voltar à divisão proporcional
                  </button>
                </div>
              </fieldset>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={onStartManual}
                  disabled={busy || !confirmable}
                  className={SECONDARY_BUTTON}
                >
                  Ajustar divisão manualmente
                </button>
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {breakdown ? (
        <section aria-label="Valores combinados e divergência" className={SECTION}>
          <h4 className={HEADING}>Conferência dos valores combinados</h4>
          <p className={NOTE}>
            Valor combinado é só a avaliação comercial da troca. Não é receita, não entra no caixa e
            não altera o custo.
          </p>
          <dl className={FACTS_GRID}>
            <Fact label="Entregues" value={formatBrlCents(breakdown.deliveredSideAgreedTotalCents)} />
            <Fact label="Recebidas" value={formatBrlCents(breakdown.receivedAgreedTotalCents)} />
            <Fact
              label="Recebidas + volta"
              value={formatBrlCents(breakdown.receivedSideAgreedTotalCents)}
            />
            <Fact
              label="Diferença"
              value={difference === null ? 'Indisponível' : formatDifference(difference)}
            />
          </dl>
          {breakdown.agreedValuesReconcile ? (
            <p className="hm-badge-gain rounded-xl p-3 text-sm">
              Os valores combinados fecham: recebidas mais a volta igualam as entregues.
            </p>
          ) : (
            <p role="note" className="hm-badge-attention rounded-xl p-3 text-sm">
              <span className="font-semibold">Divergência de {formatBrlCents(absDifference)}:</span>{' '}
              as recebidas mais a volta {divergenceDirection}. A troca pode ser confirmada com essa diferença, mas confirme que ela é intencional.
            </p>
          )}
        </section>
      ) : null}

      {breakdown ? (
        <section aria-label="Caixa e resultado nesta troca" className={SECTION}>
          <h4 className={HEADING}>Caixa e resultado nesta troca</h4>
          <dl className={FACTS_GRID}>
            <Fact
              label="Entra no caixa"
              value={formatBrlCents(breakdown.cashInflowCents)}
              note={
                breakdown.createsCashEntry && breakdown.bootEffectiveDate
                  ? `Uma única entrada em ${formatIsoDatePtBr(breakdown.bootEffectiveDate)}`
                  : 'Nada entra no caixa'
              }
            />
            <Fact label="Receita na troca" value={formatBrlCents(breakdown.recognizedRevenueOnExchangeCents)} />
            <Fact
              label="Lucro na troca"
              value={formatBrlCents(breakdown.recognizedProfitOnExchangeCents)}
              note="O lucro aparece no mês de cada revenda"
            />
            <Fact
              label="Recuperado pela volta"
              value={formatBrlCents(breakdown.recoveryDeltaOnExchangeCents)}
              note={`Falta recuperar ${formatBrlCents(breakdown.remainingCostToRecoverCents)}`}
            />
          </dl>
          <p className={`${NOTE} flex flex-wrap items-center gap-2`}>
            <PendingDecisionBadge />
            <span>
              O indicador definitivo de recuperação do investimento ainda não foi aprovado: aqui
              aparecem só os fatos de caixa.
            </span>
          </p>
          <p className={`${NOTE} flex flex-wrap items-center gap-2`}>
            <PendingDecisionBadge />
            <span>Depois de confirmada, a troca não pode ser corrigida pelo sistema.</span>
          </p>
        </section>
      ) : null}

      <dl className={FACTS_GRID}>
        <Fact label="Data da troca" value={formatIsoDatePtBr(exchange.exchangeDate)} />
        <Fact
          label="Outra parte da troca"
          value={exchange.counterpartyName ?? 'Não informada'}
          note={exchange.counterpartyContact ?? undefined}
        />
        <Fact label="Observações" value={exchange.notes ?? 'Nenhuma'} />
      </dl>

      <div className="flex flex-col gap-3 border-t border-[var(--hm-border)] pt-3">
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-[var(--hm-text)]">
          <input
            type="checkbox"
            id="exchange-acknowledge"
            checked={acknowledged}
            disabled={busy || stale || !confirmable}
            onChange={(event) => onAcknowledge(event.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--hm-action)]"
          />
          <span>
            Conferi a divisão do custo e da volta e os valores combinados
            {difference !== null && difference !== 0
              ? `, inclusive a diferença de ${formatBrlCents(absDifference)}`
              : ''}
            .
          </span>
        </label>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onEdit} className={SECONDARY_BUTTON}>
            Editar dados
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={PRIMARY_BUTTON}
          >
            Confirmar troca
          </button>
        </div>
      </div>
    </div>
  )
}
