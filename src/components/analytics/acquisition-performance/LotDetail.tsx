import type { LotProfitGap } from '../../../analytics'
/**
 * Ficha de uma aquisição: capital e caixa, as duas coberturas com datas próprias, resultado por
 * competência, projeção, encerramento, linhagem e o que ficou fora. Tudo lido de `Bi03LotPerformance`.
 */
import { useId, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import type {
  Bi03ClassifiedCashEntry,
  Bi03CoverageTransition,
  Bi03LotPerformance,
  Bi03PerformanceReport,
  Bi03TimelinePoint,
} from '../../../analytics'
import { ACQUISITION_TYPE_LABELS } from '../../../domain/acquisitions'
import { CASH_ENTRY_ORIGIN_LABELS } from '../../../domain/finance'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { describeMoney, describePercent, monthLabel } from '../analyticsModel'
import { shortId, SMALL_TEXT } from '../analyticsStyles'
import { EmptyNote, Notice, ShortList, StateBadge, Stat } from '../analyticsUi'
import {
  CONSIDERATION_LABELS,
  COST_COVERAGE_LABELS,
  cashRoleLabel,
  cashStatusLabel,
  declaresPartialHistory,
  describeAmount,
  describeCoveredNow,
  describeDay,
  describeDayCount,
  describeKnownAmount,
  describeRatio,
  estimateBasisLabel,
  formatDate,
  formatMoney,
  gapLabel,
  lifecycleTag,
  pendingLabel,
  plural,
  realizedIncompleteReason,
} from './performanceModel'
import { Block, Figure } from './performanceUi'

export interface LotDetailProps {
  readonly lot: Bi03LotPerformance
  readonly report: Bi03PerformanceReport
  readonly headingRef?: Ref<HTMLHeadingElement>
  readonly onClose: () => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
}

const GRID = 'grid grid-cols-1 gap-2 min-[560px]:grid-cols-2 lg:grid-cols-3'

function ShortRef({ id }: { readonly id: string }) {
  return (
    <span title={id} className="break-all tabular-nums">
      {shortId(id)}
    </span>
  )
}

function RefList({ label, ids, note }: { readonly label: string; readonly ids: readonly string[]; readonly note?: (id: string) => ReactNode }) {
  if (ids.length === 0) return null
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold text-[var(--hm-text)]">
        {label} ({ids.length})
      </p>
      <ShortList
        items={ids}
        label={label}
        render={(id) => (
          <li key={id} className={SMALL_TEXT}>
            <ShortRef id={id} />
            {note ? <> · {note(id)}</> : null}
          </li>
        )}
      />
    </div>
  )
}

function History({
  label,
  transitions,
  partial,
}: {
  readonly label: string
  readonly transitions: readonly (Bi03CoverageTransition & { readonly principalPaidCents?: bigint })[]
  readonly partial: boolean
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold text-[var(--hm-text)]">
        Histórico de cruzamentos{partial ? ' (parcial: só fatos conhecidos)' : ''}
      </p>
      {transitions.length === 0 ? (
        <p className={SMALL_TEXT}>Nenhum cruzamento observado.</p>
      ) : (
        <ul aria-label={label} className="flex min-w-0 flex-col gap-1">
          {transitions.map((transition) => (
            <li key={`${transition.date}-${String(transition.covered)}`} className={SMALL_TEXT}>
              <strong>{formatDate(transition.date)}</strong>: {transition.covered ? 'passou a cobrir' : 'deixou de cobrir'} · líquido{' '}
              {formatMoney(transition.netRecoveryCents)}
              {transition.principalPaidCents === undefined ? '' : ` · principal pago ${formatMoney(transition.principalPaidCents)}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Timeline({ points, partial }: { readonly points: readonly Bi03TimelinePoint[]; readonly partial: boolean }) {
  if (points.length === 0) return <p className={SMALL_TEXT}>Nenhum movimento datado ligado ao lote.</p>
  return (
    <details className="min-w-0">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-[var(--hm-text)]">
        Evolução por data ({points.length}){partial ? ' · parcial: só fatos conhecidos' : ''}
      </summary>
      <ul aria-label="Evolução por data" className="flex min-w-0 flex-col gap-2">
        {points.map((point) => (
          <li key={point.date} className="hm-surface-subtle rounded-lg p-2.5 text-xs break-words text-[var(--hm-text-secondary)]">
            <strong className="text-[var(--hm-text)]">{formatDate(point.date)}</strong> · principal pago{' '}
            {formatMoney(point.principalPaidCents)} · saldo da obrigação{' '}
            {point.principalRemainingCents === null ? 'sem obrigação registrada' : formatMoney(point.principalRemainingCents)} ·
            recuperação líquida {formatMoney(point.netRecoveryCents)} · falta para o principal pago{' '}
            {point.remainingToCoverPrincipalPaidCents === null ? 'sem prova' : formatMoney(point.remainingToCoverPrincipalPaidCents)} ·
            falta para o contratado {point.remainingToCoverCents === null ? 'sem prova' : formatMoney(point.remainingToCoverCents)}
          </li>
        ))}
      </ul>
    </details>
  )
}

function CashEntry({ entry, acquisitionId }: { readonly entry: Bi03ClassifiedCashEntry; readonly acquisitionId: string }) {
  const part = entry.parts.find((candidate) => candidate.acquisitionId === acquisitionId)
  return (
    <li data-cash={entry.cashEntryId} className="hm-surface-subtle min-w-0 rounded-lg p-2.5 text-xs break-words text-[var(--hm-text-secondary)]">
      <p className="text-[var(--hm-text)]">
        <strong>{formatDate(entry.effectiveDate)}</strong> · {entry.direction === 'inflow' ? 'Entrada' : 'Saída'} ·{' '}
        <span className="tabular-nums">{formatMoney(part ? part.amountCents : entry.amountCents)}</span>
        {part ? '' : ' (lançamento inteiro)'}
      </p>
      <p>
        {CASH_ENTRY_ORIGIN_LABELS[entry.origin] ?? entry.origin} · {cashRoleLabel(entry.role)} · {cashStatusLabel(entry)}
      </p>
      {entry.releaseDate !== null && entry.releaseDate > entry.effectiveDate ? (
        <p>Disponível para recuperação a partir de {formatDate(entry.releaseDate)}.</p>
      ) : null}
      <p>
        Lançamento <ShortRef id={entry.cashEntryId} />
        {entry.sourceId ? (
          <>
            {' '}
            · negociação <ShortRef id={entry.sourceId} />
          </>
        ) : null}
      </p>
    </li>
  )
}

const gapText: Record<LotProfitGap, string> = {
  contracted_amount_missing: 'Falta o valor contratado da compra.',
  opening_cost_unknown: 'Falta o custo da peça da abertura.',
  opening_exchange_unresolved: 'A troca da peça da abertura ainda precisa de conferência.',
  cash_attribution_incomplete: 'Não foi possível dividir todo o caixa entre os lotes.',
  expense_payment_unproven: 'Há despesa sem pagamento comprovado.',
  reservation_release_unproven: 'Falta a data de liberação do sinal.',
  dataset_completeness_unproven: 'A leitura dos dados está incompleta.',
}

export function LotDetail({ lot, report, headingRef, onClose, onOpenAcquisition }: LotDetailProps) {
  const { recovery, realized, projection, physical, financial, chain, calculation, consideration } = lot
  const paid = recovery.paidPrincipal
  const cashReason = recovery.cashIncompleteReason
  const principalReason = recovery.principalIncompleteReason
  const coverageIncomplete = cashReason !== null || principalReason !== null
  const realizedReason = realizedIncompleteReason(lot)
  const profit = report.lotProfit.entries.find(entry => entry.kind === 'acquisition' && entry.id === lot.acquisitionId)
  const money = (value: bigint | null) => value === null ? 'Indisponível' : formatMoney(value)
  const readReason = report.datasetCompleteness === 'complete' ? null : ('dataset_completeness_unproven' as const)
  // Lançamentos do cálculo, os com parte deste lote (principal, frete) e os sinais das reservas envolvidas.
  const cashIds = new Set(calculation.cashEntryIds)
  const signalIds = new Set(recovery.returnableSignals.reservationIds)
  const entries = report.cashEntries
    .filter(
      (entry) =>
        cashIds.has(entry.cashEntryId) ||
        entry.parts.some((part) => part.acquisitionId === lot.acquisitionId) ||
        (entry.sourceId !== null && signalIds.has(entry.sourceId)),
    )
    // Só para leitura: em ordem de data efetiva (o relatório vem ordenado por identificador).
    .sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate))
  const titleId = useId()

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') onClose()
  }

  return (
    <article aria-labelledby={titleId} onKeyDown={onKeyDown} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-lg font-bold break-words text-[var(--hm-text)]">
            Ficha · {lot.title}
          </h2>
          <p className={SMALL_TEXT}>
            {ACQUISITION_TYPE_LABELS[lot.acquisitionType]} · data de referência da aquisição {formatDate(lot.competenceDate)}
            {lot.counterpartyName ? ` · ${lot.counterpartyName}` : ''} · números até {formatDate(report.businessDate)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onOpenAcquisition ? (
            <button type="button" onClick={() => onOpenAcquisition(lot.acquisitionId)} className={SECONDARY_BUTTON}>
              Abrir aquisição
            </button>
          ) : null}
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            Voltar à lista
          </button>
        </div>
      </div>
      <div>
        <StateBadge tag={lifecycleTag(lot.lifecycle)} />
      </div>

      {report.datasetCompleteness !== 'complete' ? (
        <Notice tone="attention" role="note">
          {gapLabel('dataset_completeness_unproven')}. Nenhum lote é apresentado como encerrado ou ranqueado.
        </Notice>
      ) : null}
      {cashReason && cashReason !== 'dataset_completeness_unproven' ? (
        <Notice tone="attention" role="note">
          {gapLabel(cashReason)}
        </Notice>
      ) : null}
      {principalReason && principalReason !== 'dataset_completeness_unproven' ? (
        <Notice tone="attention" role="note">
          {gapLabel(principalReason)}
        </Notice>
      ) : null}

      <Block title="Lucro do lote" description="A meta inclui o valor contratado e o frete de entrada.">
        {profit ? <>
          <div className="grid min-w-0 gap-3 break-words tabular-nums sm:grid-cols-2 lg:grid-cols-3">
            <Stat label="Meta">{money(profit.goalCents)}</Stat>
            <Stat label="Recuperado">{money(profit.recoveredCents)}</Stat>
            <Stat label="Falta recuperar">{money(profit.remainingCents)}</Stat>
            <Stat label="Lucro do lote">{money(profit.profitCents)}</Stat>
            <Stat label="Data em que se pagou">{profit.paidSince ? formatDate(profit.paidSince) : '—'}</Stat>
            {profit.closedLossCents !== null && (
              <Stat label="Prejuízo no encerramento" note={profit.closedLossDeducted
                ? `Descontado em ${formatDate(profit.closedOn!)}` : 'Não confirmado. O valor não foi descontado.'}>
                {formatMoney(profit.closedLossCents)}
              </Stat>
            )}
          </div>
          {profit.gaps.length > 0 && <p className="text-sm">Dados parciais. {profit.gaps.map(gap => gapText[gap]).join(' ')}</p>}
        </> : <p>Indisponível</p>}
      </Block>

      <Block title="Capital e caixa" description="Contratado, desembolso efetivo, obrigações e recuperação líquida são valores diferentes.">
        <dl className={GRID}>
          <Stat
            label="Valor contratado"
            note={
              consideration.kind === 'cash'
                ? CONSIDERATION_LABELS.cash
                : `${CONSIDERATION_LABELS[consideration.kind]} · itens com valor provado: ${formatMoney(consideration.itemValueCents)}${
                    consideration.unattributedItemCount > 0 ? ` · ${plural(consideration.unattributedItemCount, 'item sem valor', 'itens sem valor')}` : ''
                  }`
            }
          >
            <Figure display={describeAmount(recovery.contractedComparableCents)} />
          </Stat>
          <Stat label="Desembolso pago (principal)" note={recovery.isInstallmentPurchase ? 'Compra parcelada: baixas até a data de referência' : 'Baixas até a data de referência'}>
            <Figure display={describeKnownAmount(recovery.principalPaidCents, principalReason)} />
          </Stat>
          <Stat label="Saldo de principal a pagar" note="Sobre as obrigações registradas">
            <Figure display={describeAmount(recovery.principalRemainingCents)} />
          </Stat>
          <Stat label="Recuperação líquida" note="Entradas menos devoluções e despesas atribuíveis. Sinal devolvível fica fora.">
            <Figure display={describeKnownAmount(recovery.netRecoveryCents, cashReason)} />
          </Stat>
          <Stat label="Entradas atribuídas">
            <Figure display={describeKnownAmount(recovery.inflowsCents, cashReason)} />
          </Stat>
          <Stat label="Devoluções a clientes">
            <Figure display={describeKnownAmount(recovery.refundsCents, cashReason)} />
          </Stat>
          <Stat label="Despesas atribuíveis" note="Taxa e frete de venda, custo direto">
            <Figure display={describeKnownAmount(recovery.attributableExpensesCents, cashReason)} />
          </Stat>
          <Stat label="Frete de entrada pago" note="Fora do principal e da recuperação">
            <Figure display={describeKnownAmount(recovery.entryCostsPaidCents, readReason)} />
          </Stat>
          <Stat label="Sinal devolvível em aberto" note="Reservas abertas: ainda não é recuperação">
            <Figure display={describeKnownAmount(recovery.returnableSignals.openReservationCents, readReason)} />
          </Stat>
          <Stat label="Sinal de reserva sem decisão" note="Reservas encerradas: fora da recuperação">
            <Figure display={describeKnownAmount(recovery.returnableSignals.unresolvedAfterClosureCents, readReason)} />
          </Stat>
          {recovery.unreleasedReservationCash.cashEntryIds.length > 0 ? (
            <Stat label="Saldo do sinal sem data de liberação comprovada" note="Fora da recuperação elegível">
              <Figure display={describeKnownAmount(recovery.unreleasedReservationCash.netCents, cashReason)} />
            </Stat>
          ) : null}
        </dl>
      </Block>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Block
          title="Recuperação do principal pago"
          description="Desembolso efetivo: principal pago ao fornecedor até cada data, no saldo do fim do dia. Frete de entrada e itens dados não entram."
        >
          <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2">
            <Stat label="Data em que cobriu o principal pago">
              <Figure display={describeDay(paid.firstCoveredDate)} />
            </Stat>
            <Stat label="Dias até cobrir o principal pago">
              <Figure display={describeDayCount(paid.recoveryDays)} />
            </Stat>
            <Stat label="Situação hoje (principal pago)">{describeCoveredNow(paid.currentlyCovered, coverageIncomplete)}</Stat>
            <Stat label="Líquido sobre o principal pago">
              <Figure display={describeRatio(recovery.recoveryOverPrincipalPaidPercent)} />
            </Stat>
          </dl>
          {paid.coverageLostAfterFirst ? (
            <Notice tone="attention" role="note">
              Houve perda de cobertura do principal pago depois do primeiro cruzamento, por nova parcela paga ou por saída atribuível
              (devolução ou despesa). As datas estão no histórico.
            </Notice>
          ) : null}
          <History
            label="Cruzamentos do principal pago"
            transitions={paid.coverageHistory}
            partial={coverageIncomplete || declaresPartialHistory(paid)}
          />
        </Block>

        <Block
          title="Cobertura do contratado"
          description="Referência sobre o capital contratado. É a base do ranking de prazo e não é a recuperação do desembolso."
        >
          <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2">
            <Stat label="Data em que cobriu o contratado">
              <Figure display={describeDay(recovery.firstCoveredDate)} />
            </Stat>
            <Stat label="Dias até cobrir o contratado">
              <Figure display={describeDayCount(recovery.recoveryDays)} />
            </Stat>
            <Stat label="Situação hoje (contratado)">{describeCoveredNow(recovery.currentlyCovered, cashReason !== null)}</Stat>
            <Stat label="Líquido sobre o contratado">
              <Figure display={describeRatio(recovery.progressOverContractedPercent)} />
            </Stat>
            <Stat label="Sobra ou falta sobre o contratado" note="Negativo significa que ainda falta">
              <Figure display={describeAmount(recovery.surplusOrShortfallCents)} />
            </Stat>
          </dl>
          {recovery.coverageLostAfterFirst ? (
            <Notice tone="attention" role="note">
              Houve perda de cobertura do contratado depois do primeiro cruzamento, por devolução ou despesa atribuível. As datas
              estão no histórico.
            </Notice>
          ) : null}
          <History
            label="Cruzamentos do contratado"
            transitions={recovery.coverageHistory}
            partial={cashReason !== null || declaresPartialHistory(recovery)}
          />
        </Block>
      </div>
      <Timeline points={recovery.timeline} partial={coverageIncomplete || declaresPartialHistory(recovery)} />

      <Block title="Resultado realizado" description="Resultado das peças vendidas da venda ou troca, com custo alocado por linha. Não é caixa nem projeção.">
        {realizedReason ? <Notice tone="attention" role="note">{gapLabel(realizedReason)}</Notice> : null}
        <dl className={GRID}>
          <Stat label="Resultado das peças vendidas">
            <Figure display={describeMoney(realized.accumulatedRealizedProfit)} />
          </Stat>
          <Stat label="ROI sobre o custo das unidades vendidas">
            <Figure display={describePercent(realized.roiPercent)} />
          </Stat>
          <Stat label="Unidades vendidas (base)" note={COST_COVERAGE_LABELS[realized.costCoverage]}>
            {realized.soldUnitCount}
          </Stat>
        </dl>
        {realized.byCompetenceMonth.length > 0 ? (
          <ul aria-label="Resultado por mês de referência" className="flex min-w-0 flex-col gap-1">
            {realized.byCompetenceMonth.map((month) => (
              <li key={month.competenceKey} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="text-[var(--hm-text-secondary)]">{monthLabel(month.competenceKey)}</span>
                <Figure display={describeMoney(month.realizedProfit)} />
              </li>
            ))}
          </ul>
        ) : null}
        <RefList label="Ajustes sem atribuição ao lote" ids={realized.unattributedResultEventIds} />
      </Block>

      <Block title="Projeção · não é lucro realizado" variant="projected" description="Nunca se soma ao resultado realizado.">
        {projection.remainingUnitCount === 0 ? (
          <p className={SMALL_TEXT}>Sem unidades remanescentes: não há o que projetar.</p>
        ) : (
          <>
            <dl className={GRID}>
              <Stat label="Custo das unidades em estoque" note={plural(projection.remainingUnitCount, 'unidade', 'unidades')}>
                <Figure display={describeAmount(projection.capitalInStockCents)} />
              </Stat>
              <Stat label="Valor estimado de saída">
                <Figure display={describeAmount(projection.estimatedExitValueCents)} />
              </Stat>
              <Stat label="Resultado projetado">
                <Figure display={describeAmount(projection.projectedResultCents)} />
              </Stat>
            </dl>
            <ShortList
              items={projection.premises}
              label="Premissas da projeção"
              render={(premise) => (
                <li key={premise.itemId} className={SMALL_TEXT}>
                  Unidade <ShortRef id={premise.itemId} /> · custo{' '}
                  {premise.carriedCostCents === null ? 'desconhecido' : formatMoney(premise.carriedCostCents)} · saída estimada{' '}
                  {premise.estimatedExitValueCents === null ? 'não informada' : formatMoney(premise.estimatedExitValueCents)} ·{' '}
                  {estimateBasisLabel(premise.basis)}
                </li>
              )}
            />
          </>
        )}
      </Block>

      <Block title="Encerramento" description="O estoque pode estar encerrado com saldo financeiro ainda aberto.">
        <dl className={GRID}>
          <Stat
            label="Fechamento físico"
            note={`${plural(physical.unitsInStock, 'unidade em estoque', 'unidades em estoque')} · ${plural(physical.unitsExited, 'saída', 'saídas')}`}
          >
            {physical.status === 'closed'
              ? physical.closedDate
                ? `Encerrado em ${formatDate(physical.closedDate)}`
                : 'Encerrado, sem data comprovada'
              : physical.status === 'open'
                ? 'Aberto'
                : 'Sem prova'}
          </Stat>
          <Stat label="Saldo financeiro" note={financial.closedDate ? `Encerrado em ${formatDate(financial.closedDate)}` : undefined}>
            {financial.status === 'closed' ? 'Liquidado' : 'Em aberto'}
          </Stat>
          <Stat label="Dias até o encerramento">
            <Figure display={describeDayCount(lot.closureDays)} />
          </Stat>
        </dl>
        {financial.pending.length > 0 ? (
          <ul aria-label="Pendências financeiras" className="flex min-w-0 flex-col gap-1.5">
            {financial.pending.map((pending) => (
              <li key={`${pending.kind}-${pending.refs.join()}`} className="hm-surface-subtle rounded-lg p-2.5 text-sm break-words">
                <span className="text-[var(--hm-text)]">{pendingLabel(pending.kind)}</span>
                <span className="ml-1.5 tabular-nums text-[var(--hm-text-secondary)]">
                  {pending.amountCents === null ? '· valor não apurado' : `· ${formatMoney(pending.amountCents)}`}
                </span>
                {pending.refs.length > 0 ? (
                  <span className={`${SMALL_TEXT} block`}>
                    Referências:{' '}
                    {pending.refs.map((ref, index) => (
                      <span key={ref}>
                        {index > 0 ? ', ' : ''}
                        <ShortRef id={ref} />
                      </span>
                    ))}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <RefList label="Saídas sem data" ids={physical.exitDateMissingItemIds} />
      </Block>

      <Block
        title="Origens e referências"
        description={`Linhagem do lote: ${plural(chain.itemCount, 'unidade', 'unidades')} na cadeia, ${plural(chain.exchangeIds.length, 'troca', 'trocas')}.`}
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[560px]:grid-cols-2">
          <RefList label="Unidades de origem" ids={chain.rootItemIds} />
          <RefList
            label="Unidades recebidas em troca"
            ids={chain.descendantItemIds}
            note={(id) => `${chain.depthByItemId[id] ?? 1}ª geração`}
          />
          <RefList label="Trocas" ids={chain.exchangeIds} />
          <RefList label="Vendas" ids={calculation.saleIds} />
          <RefList label="Baixas de obrigações" ids={calculation.settlementIds} />
          <RefList label="Unidades com custo desconhecido" ids={lot.unknownCostItemIds} />
        </div>
        {entries.length === 0 ? (
          <EmptyNote>Nenhum lançamento de caixa ligado a esta aquisição.</EmptyNote>
        ) : (
          <ShortList
            items={entries}
            label="Lançamentos de caixa da aquisição"
            render={(entry) => <CashEntry key={entry.cashEntryId} entry={entry} acquisitionId={lot.acquisitionId} />}
          />
        )}
        {recovery.unattributedCash.cashEntryIds.length > 0 ? (
          <Notice tone="attention" role="note">
            Fora da recuperação deste lote, por falta de atribuição comprovada: entradas{' '}
            {formatMoney(recovery.unattributedCash.inflowsCents)} e saídas {formatMoney(recovery.unattributedCash.outflowsCents)} de
            lançamentos compartilhados com outros lotes.
          </Notice>
        ) : null}
      </Block>
    </article>
  )
}
