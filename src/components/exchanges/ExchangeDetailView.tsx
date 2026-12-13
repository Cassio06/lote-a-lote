import { useEffect, useRef, useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  OPERATIONAL_STATUS_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
  formatTimestampPtBr,
} from '../../domain/acquisitions'
import {
  EXCHANGE_ALLOCATION_MODE_LABELS,
  EXCHANGE_CASH_ORIGIN_LABELS,
  EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS,
} from '../../domain/exchanges'
import { RECONCILIATION_STATUS_LABELS } from '../../domain/finance'
import type {
  ExchangeDetail,
  ExchangeDownstreamResaleSummary,
  ExchangeLineageCashEvent,
  ExchangeLineagePostSaleCashEvent,
  ExchangesService,
} from '../../exchanges/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { ArrowLeftIcon, RefreshIcon } from '../Icons'
import { describeMethod, plural } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import { formatBasisPoints, formatCompetence, formatDifference, formatProfit } from './exchangeFormat'
import {
  BootBadge,
  ChainStatusBadge,
  PendingDecisionBadge,
  ReadError,
  UnitStatusBadge,
} from './exchangeUi'
import type { PendingExchangeController, PendingExchangeSnapshot } from './pendingExchangeController'

interface ExchangeDetailViewProps {
  readonly companyId: string
  readonly exchangeId: string
  readonly service: ExchangesService
  readonly controller: PendingExchangeController
  readonly snapshot: PendingExchangeSnapshot
  readonly backLabel: string
  readonly onBack: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenFinance?: () => void
}

interface DetailLoad {
  readonly requestKey: string
  readonly detail: ExchangeDetail | null
  readonly error: string | null
}

const ITEM = 'hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5'
const SMALL = 'text-xs break-words text-[var(--hm-text-secondary)]'
const BLOCK_TITLE = 'text-sm font-bold text-[var(--hm-text)]'
const CASH_ID = 'font-mono text-[11px] break-all text-[var(--hm-text-muted)]'

const CASH_KIND_LABELS: Record<ExchangeLineageCashEvent['kind'], string> = {
  exchange_boot_receipt: EXCHANGE_CASH_ORIGIN_LABELS.exchange_boot_receipt,
  sale_receipt: 'Recebimento de venda',
  reservation_deposit_carried: 'Sinal de reserva aproveitado na venda',
}

const POST_SALE_KIND_LABELS: Record<ExchangeLineagePostSaleCashEvent['kind'], string> = {
  sale_refund: 'Reembolso de venda',
  sale_charge_recovery: 'Recuperação de taxa ou frete',
}

/** Reembolso é saída e recuperação documentada de encargo é entrada, cada um na sua data efetiva. */
function PostSaleCashList({
  label,
  events,
  skuOf,
}: {
  readonly label: string
  readonly events: readonly ExchangeLineagePostSaleCashEvent[]
  readonly skuOf: (itemId: string) => string
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {events.map((event) => {
        const outflow = event.entryDirection === 'outflow'
        return (
          <li key={event.cashEntryId} className={ITEM}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className={BLOCK_TITLE}>
                  {formatIsoDatePtBr(event.effectiveDate)} · {POST_SALE_KIND_LABELS[event.kind]} ·{' '}
                  {outflow ? 'Saída' : 'Entrada'}
                </p>
                <p className={SMALL}>
                  {describeMethod(event.paymentMethod)} · {RECONCILIATION_STATUS_LABELS[event.reconciliationStatus]}
                  {event.relatedItemIds.length > 0 ? ` · ${event.relatedItemIds.map(skuOf).join(', ')}` : ''}
                </p>
                <p className={CASH_ID}>{event.cashEntryId}</p>
              </div>
              <p className="text-sm font-bold tabular-nums text-[var(--hm-text)]">
                <span className="sr-only">{outflow ? 'Saída de ' : 'Entrada de '}</span>
                {outflow ? '−' : '+'}
                {formatBrlCents(event.amountCents)}
              </p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** Uma venda pode ter várias linhas da mesma cadeia: os valores de caixa são da venda inteira. */
function groupBySale(resales: readonly ExchangeDownstreamResaleSummary[]) {
  const groups = new Map<string, ExchangeDownstreamResaleSummary[]>()
  for (const resale of resales) {
    groups.set(resale.saleId, [...(groups.get(resale.saleId) ?? []), resale])
  }
  return [...groups.values()]
}

function CashEventList({
  label,
  events,
  skuOf,
}: {
  readonly label: string
  readonly events: readonly ExchangeLineageCashEvent[]
  readonly skuOf: (itemId: string) => string
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {events.map((event) => (
        <li key={event.cashEntryId} className={ITEM}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className={BLOCK_TITLE}>
                {formatIsoDatePtBr(event.effectiveDate)} · {CASH_KIND_LABELS[event.kind]}
              </p>
              <p className={SMALL}>
                {describeMethod(event.paymentMethod)} ·{' '}
                {RECONCILIATION_STATUS_LABELS[event.reconciliationStatus]}
                {event.relatedItemIds.length > 0
                  ? ` · ${event.relatedItemIds.map(skuOf).join(', ')}`
                  : ''}
              </p>
              <p className={CASH_ID}>{event.cashEntryId}</p>
            </div>
            <p className="text-sm font-bold tabular-nums text-[var(--hm-text)]">
              {formatBrlCents(event.amountCents)}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}

export function ExchangeDetailView({
  companyId,
  exchangeId,
  service,
  controller,
  snapshot,
  backLabel,
  onBack,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenSale,
  onOpenFinance,
}: ExchangeDetailViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<DetailLoad | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusedHeading = useRef(false)
  const requestKey = `${reloadToken}:${snapshot.revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.getExchangeDetail(companyId, exchangeId)
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      setLoad((previous) => ({
        requestKey,
        detail: res.ok ? res.data : (previous?.detail ?? null),
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, exchangeId, requestKey, service])

  const detail = load?.detail ?? null
  const reloading = load === null || load.requestKey !== requestKey
  const loadError = reloading ? null : load.error

  useEffect(() => {
    if (detail && !focusedHeading.current) {
      focusedHeading.current = true
      headingRef.current?.focus()
    }
  }, [detail])

  const reload = () => setReloadToken((previous) => previous + 1)

  const backButton = (
    <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
      <ArrowLeftIcon className="h-4 w-4 shrink-0" />
      <span>{backLabel}</span>
    </button>
  )

  if (!detail) {
    return (
      <div className="flex flex-col items-start gap-4">
        {backButton}
        {loadError ? (
          <div className="w-full">
            <ReadError title="Não foi possível carregar a troca" message={loadError} onRetry={reload} />
          </div>
        ) : (
          <p role="status" className="hm-surface w-full rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
            Carregando troca...
          </p>
        )}
      </div>
    )
  }

  const { exchange, lineage } = detail
  const skuByItem = new Map<string, string>([
    ...lineage.nodes.map((node) => [node.itemId, node.sku] as const),
    ...detail.deliveredLines.map((line) => [line.itemId, line.sku] as const),
    ...detail.receivedLines.map((line) => [line.itemId, line.sku] as const),
  ])
  const skuOf = (itemId: string) => skuByItem.get(itemId) ?? itemId
  const lineageOnly = lineage.cashEvents.filter((event) => event.attributionScope === 'exchange_lineage_only')
  const sharedKit = lineage.cashEvents.filter((event) => event.attributionScope === 'shared_kit_sale')
  const postSaleEvents = lineage.postSaleCashEvents ?? []
  const lineageOnlyPostSale = postSaleEvents.filter((event) => event.attributionScope === 'exchange_lineage_only')
  const sharedKitPostSale = postSaleEvents.filter((event) => event.attributionScope === 'shared_kit_sale')
  const summary = lineage.summary
  const refundedCents = summary.totalSaleCashRefundedCents ?? 0n
  const recoveredCents = summary.totalSaleChargeRecoveredCents ?? 0n
  const hasNetPostSale = postSaleEvents.length > 0 || refundedCents > 0n || recoveredCents > 0n
  const sales = groupBySale(detail.downstreamResales)
  const downstreamReceivableRemainingCents = sales.reduce(
    (acc, group) => acc + BigInt(group[0]!.saleReceivableRemainingCents),
    0n,
  )
  const hasOpenDownstreamReceivable = downstreamReceivableRemainingCents > 0n
  const chainPhysicalNote = summary.isChainClosed
    ? hasOpenDownstreamReceivable
      ? `Sem peças em estoque · ${formatBrlCents(downstreamReceivableRemainingCents)} a receber nas revendas`
      : 'Sem peças em estoque (cadeia física encerrada)'
    : 'Com peça(s) em estoque'
  const boot = detail.bootSettlement
  const nodesByDepth = [...lineage.nodes].sort(
    (a, b) => a.chainDepth - b.chainDepth || a.sku.localeCompare(b.sku),
  )

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-3">
        {backButton}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <BootBadge kind={exchange.bootKind} />
            <ChainStatusBadge status={exchange.resaleStatus} />
          </div>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="mt-1.5 text-xl font-bold tracking-tight text-[var(--hm-text)] sm:text-2xl"
          >
            Troca de {formatIsoDatePtBr(exchange.exchangeDate)}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
            {exchange.counterpartyName ?? 'Contraparte não informada'}
            {exchange.counterpartyContact ? ` · ${exchange.counterpartyContact}` : ''} ·{' '}
            {EXCHANGE_ALLOCATION_MODE_LABELS[exchange.allocationMode]} · registrada em{' '}
            {formatTimestampPtBr(exchange.recordedAt)}
          </p>
        </div>
        <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{reloading ? 'Atualizando...' : 'Atualizar'}</span>
        </button>
      </div>

      {loadError ? (
        <ReadError
          title="Não foi possível atualizar. Os dados abaixo são da última consulta."
          message={loadError}
          onRetry={reload}
        />
      ) : null}

      <Panel
        id="titulo-resumo-troca"
        title="Resumo"
        note="A troca não reconhece receita nem lucro. O lucro nasce na revenda de cada unidade recebida."
      >
        <dl className={FACTS_GRID}>
          <Fact label="Custo de origem" value={formatBrlCents(exchange.originCostBasisTotalCents)} />
          <Fact
            label="Volta recebida"
            value={formatBrlCents(exchange.bootReceivedCents)}
            note={
              exchange.bootEffectiveDate
                ? `Caixa em ${formatIsoDatePtBr(exchange.bootEffectiveDate)}`
                : 'Nada entrou no caixa'
            }
          />
          <Fact label="Custo carregado" value={formatBrlCents(exchange.carriedCostBasisTotalCents)} />
          <Fact
            label="Falta recuperar"
            value={formatBrlCents(exchange.remainingCostToRecoverCents)}
            note={`Recuperado na troca: ${formatBrlCents(exchange.recoveryDeltaOnExchangeCents)}`}
          />
          <Fact label="Receita na troca" value={formatBrlCents(exchange.recognizedRevenueOnExchangeCents)} />
          <Fact label="Lucro na troca" value={formatBrlCents(exchange.recognizedProfitOnExchangeCents)} />
          <Fact
            label="Valores atribuídos"
            value={`${formatBrlCents(exchange.deliveredAgreedTotalCents)} → ${formatBrlCents(exchange.receivedAgreedTotalCents)}`}
            note={`Diferença com a volta: ${formatDifference(exchange.agreedBalanceDifferenceCents)}`}
          />
          <Fact
            label="Revendas"
            value={`${exchange.resoldUnitCount} de ${exchange.receivedItemCount}`}
            note={`Lucro acumulado: ${formatProfit(exchange.accumulatedRealizedProfitCents)}`}
          />
        </dl>
        {exchange.evidenceSummary || exchange.notes ? (
          <dl className={FACTS_GRID}>
            {exchange.evidenceSummary ? (
              <Fact label="Evidência" value={exchange.evidenceSummary} />
            ) : null}
            {exchange.notes ? <Fact label="Observações" value={exchange.notes} /> : null}
          </dl>
        ) : null}
      </Panel>

      <Panel
        id="titulo-origem-troca"
        title="Origem preservada"
        note="Nenhuma compra é criada: as unidades recebidas herdam a origem das entregues."
      >
        <ul className="flex flex-col gap-2.5">
          {detail.originAllocations.map((origin, index) => (
            <li key={`${origin.originAcquisitionId ?? origin.originDeliveredItemId}-${index}`} className={ITEM}>
              <p className={BLOCK_TITLE}>
                {origin.traceabilityKind === 'acquisition'
                  ? `Aquisição: ${origin.originAcquisitionTitle ?? 'sem título'}`
                  : `Unidade entregue ${origin.originDeliveredItemSku ?? ''}, sem aquisição vinculada`}
              </p>
              <p className={SMALL}>
                {origin.traceabilityKind === 'acquisition'
                  ? origin.originAcquisitionCompetenceDate
                    ? `Competência ${formatIsoDatePtBr(origin.originAcquisitionCompetenceDate)} · `
                    : ''
                  : 'Rastreada pela própria peça entregue · '}
                participação {formatBasisPoints(origin.shareBasisPoints)}
              </p>
              <dl className={FACTS_GRID}>
                <Fact label="Custo de origem" value={formatBrlCents(origin.originCostBasisCents)} />
                <Fact label="Custo carregado" value={formatBrlCents(origin.carriedCostBasisCents)} />
              </dl>
              <div className="flex flex-wrap gap-2">
                {origin.originAcquisitionId && onOpenAcquisition ? (
                  <button
                    type="button"
                    onClick={() => onOpenAcquisition(origin.originAcquisitionId!)}
                    className={SECONDARY_BUTTON}
                  >
                    Abrir aquisição de origem
                  </button>
                ) : null}
                {origin.originDeliveredItemId && onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(origin.originDeliveredItemId!)}
                    className={SECONDARY_BUTTON}
                  >
                    Abrir unidade de origem
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel id="titulo-entregues-troca" title="Unidades entregues"
        note="A garantia de venda não se aplica às peças entregues nesta troca.">
        <ul className="flex flex-col gap-2.5">
          {detail.deliveredLines.map((line) => (
            <li key={line.id} className={ITEM}>
              <p className={`${BLOCK_TITLE} break-words`}>
                {line.sku} · {line.title}
              </p>
              <p className={SMALL}>
                {line.category} · {ITEM_CONDITION_LABELS[line.condition]} · Origem:{' '}
                {line.originAcquisitionTitle ?? 'sem aquisição vinculada'}
                {line.itemEntryDate ? ` · entrou em ${formatIsoDatePtBr(line.itemEntryDate)}` : ''} ·
                versão {line.itemVersionBefore} → {line.itemVersionAfter} ·{' '}
                {OPERATIONAL_STATUS_LABELS[line.operationalStatusAfter]}
              </p>
              <dl className={FACTS_GRID}>
                <Fact label="Custo-base" value={formatBrlCents(line.allocatedCostCents)} />
                <Fact
                  label="Custos diretos"
                  value={formatBrlCents(line.directCostCents)}
                  note={plural(line.directCostEntryCount, 'lançamento', 'lançamentos')}
                />
                <Fact label="Custo de origem" value={formatBrlCents(line.originCostBasisCents)} />
                <Fact label="Valor atribuído" value={formatBrlCents(line.agreedValueCents)} />
              </dl>
              {onOpenInventoryItem ? (
                <div>
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(line.itemId)}
                    className={SECONDARY_BUTTON}
                  >
                    Abrir unidade {line.sku}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel id="titulo-recebidas-troca" title="Unidades recebidas">
        <ul className="flex flex-col gap-2.5">
          {detail.receivedLines.map((line) => (
            <li key={line.id} className={ITEM}>
              <div className="flex flex-wrap items-center gap-2">
                <UnitStatusBadge status={line.resaleStatus} />
              </div>
              <p className={`${BLOCK_TITLE} break-words`}>
                {line.sku} · {line.title}
              </p>
              <p className={SMALL}>
                {line.category} · {ITEM_CONDITION_LABELS[line.condition]} · entrou como{' '}
                {EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS[line.initialOperationalStatus]} · hoje{' '}
                {OPERATIONAL_STATUS_LABELS[line.currentOperationalStatus]} · cadeia nível{' '}
                {line.chainDepth}
              </p>
              <dl className={FACTS_GRID}>
                <Fact label="Custo de origem recebido" value={formatBrlCents(line.allocatedOriginCostCents)} />
                <Fact label="Parcela da volta" value={formatBrlCents(line.allocatedBootReceivedCents)} />
                <Fact label="Custo carregado" value={formatBrlCents(line.carriedCostBasisCents)} />
                <Fact
                  label="Custos diretos depois da troca"
                  value={formatBrlCents(line.postTradeDirectCostCents)}
                />
                <Fact label="Valor atribuído" value={formatBrlCents(line.agreedValueCents)} />
                {line.resaleStatus === 'resold' &&
                line.resaleCompetenceYear !== null &&
                line.resaleCompetenceMonth !== null ? (
                  <>
                    <Fact
                      label="Competência do lucro"
                      value={formatCompetence(line.resaleCompetenceYear, line.resaleCompetenceMonth)}
                      note={
                        line.resaleDeliveryDate
                          ? `Entrega em ${formatIsoDatePtBr(line.resaleDeliveryDate)}`
                          : undefined
                      }
                    />
                    <Fact label="Receita líquida" value={formatProfit(line.resaleNetRevenueCents)} />
                    <Fact label="Lucro da revenda" value={formatProfit(line.resaleProfitCents)} />
                  </>
                ) : null}
              </dl>
              {onOpenInventoryItem ? (
                <div>
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(line.itemId)}
                    className={SECONDARY_BUTTON}
                  >
                    Abrir unidade {line.sku}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel
        id="titulo-volta-troca"
        title="Volta e caixa da troca"
        note="A volta entra uma única vez no caixa, na data efetiva informada, e não na data da troca."
      >
        {boot.kind === 'received_now' ? (
          <dl className={FACTS_GRID}>
            <Fact label="Valor recebido" value={formatBrlCents(boot.amountCents)} />
            <Fact label="Data efetiva no caixa" value={formatIsoDatePtBr(boot.effectiveDate)} />
            <Fact label="Meio de pagamento" value={describeMethod(boot.paymentMethod)} />
            <Fact
              label="Conciliação"
              value={boot.reconciliationStatus ? RECONCILIATION_STATUS_LABELS[boot.reconciliationStatus] : 'Não informada'}
              note={boot.recordedAt ? `Gravada em ${formatTimestampPtBr(boot.recordedAt)}` : undefined}
            />
          </dl>
        ) : (
          <Notice>Troca sem volta: nada entrou nem saiu do caixa.</Notice>
        )}
        {boot.cashEntryId ? <p className={CASH_ID}>Lançamento {boot.cashEntryId}</p> : null}
        {boot.notes ? <p className={SMALL}>{boot.notes}</p> : null}
        {onOpenFinance ? (
          <div>
            <button type="button" onClick={onOpenFinance} className={SECONDARY_BUTTON}>
              Abrir Financeiro
            </button>
          </div>
        ) : null}
      </Panel>

      <Panel
        id="titulo-cadeia-troca"
        title="Cadeia e caixa em datas reais"
        note={
          hasNetPostSale
            ? 'Cada movimento aparece uma vez, na sua data efetiva, com reembolsos como saída e recuperações como entrada. Os totais abaixo são líquidos desses movimentos. Nenhuma data é imputada pela entrega.'
            : 'Cada movimento aparece uma vez, na sua data efetiva. Nenhuma data é imputada pela entrega.'
        }
      >
        <dl className={FACTS_GRID}>
          <Fact label="Saltos da cadeia" value={String(summary.hopCount)} note={chainPhysicalNote} />
          <Fact
            label="Capital da cadeia"
            value={formatBrlCents(summary.totalCapitalBasisCents, 'Indisponível')}
            note={`Custo raiz ${formatBrlCents(summary.rootOriginCostCents, 'indisponível')}`}
          />
          <Fact
            label={hasNetPostSale ? 'Caixa líquido da cadeia' : 'Caixa da cadeia'}
            value={formatBrlCents(summary.totalCashCollectedCents)}
            note={
              hasNetPostSale
                ? `Volta ${formatBrlCents(summary.totalBootCashReceivedCents)} + vendas líquidas ${formatBrlCents(summary.totalSaleCashCollectedCents)} (já descontados reembolsos de ${formatBrlCents(refundedCents)} e somadas recuperações de ${formatBrlCents(recoveredCents)})`
                : `Volta ${formatBrlCents(summary.totalBootCashReceivedCents)} + vendas ${formatBrlCents(summary.totalSaleCashCollectedCents)}`
            }
          />
          {hasOpenDownstreamReceivable ? (
            <Fact
              label="A receber nas revendas"
              value={formatBrlCents(downstreamReceivableRemainingCents)}
              note="Revenda a prazo: só entra no caixa na data efetiva do recebimento"
            />
          ) : null}
          <Fact
            label="Em estoque (custo carregado)"
            value={formatBrlCents(summary.currentInStockCarriedCostTotalCents)}
          />
          <Fact label="Lucro acumulado" value={formatBrlCents(summary.accumulatedRealizedProfitCents)} />
        </dl>

        {summary.realizedProfitByMonth.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <h3 className={BLOCK_TITLE}>Lucro por mês de competência</h3>
            <ul aria-label="Lucro por mês de competência" className="flex flex-col gap-1 text-sm tabular-nums text-[var(--hm-text)]">
              {summary.realizedProfitByMonth.map((slice) => (
                <li key={`${slice.competenceYear}-${slice.competenceMonth}`} className="flex flex-wrap justify-between gap-2">
                  <span>
                    {formatCompetence(slice.competenceYear, slice.competenceMonth)} ·{' '}
                    {plural(slice.resoldItemCount, 'revenda', 'revendas')}
                  </span>
                  <span className="font-bold">{formatBrlCents(slice.realizedProfitCents)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Notice>Nenhuma revenda ainda: o lucro desta cadeia ainda não foi reconhecido.</Notice>
        )}

        <div className="flex flex-col gap-2">
          <h3 className={BLOCK_TITLE}>Movimentos de caixa da cadeia</h3>
          {lineageOnly.length === 0 && lineageOnlyPostSale.length === 0 ? (
            <Notice>Nenhum movimento de caixa registrado nesta cadeia.</Notice>
          ) : (
            <>
              {lineageOnly.length > 0 ? (
                <CashEventList label="Movimentos de caixa da cadeia" events={lineageOnly} skuOf={skuOf} />
              ) : null}
              {lineageOnlyPostSale.length > 0 ? (
                <PostSaleCashList
                  label="Reembolsos e recuperações da cadeia"
                  events={lineageOnlyPostSale}
                  skuOf={skuOf}
                />
              ) : null}
            </>
          )}
        </div>

        {summary.hasSharedKitSaleCashEvents || sharedKit.length > 0 || sharedKitPostSale.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className={BLOCK_TITLE}>Kit de origem mista</h3>
            <p className={SMALL}>
              Vendas de kit que misturam unidades desta cadeia com peças de outras origens. O valor
              {sharedKitPostSale.length > 0 ? ' líquido de reembolsos e recuperações' : ' recebido'} não é rateado por peça e
              fica fora do caixa da cadeia:{' '}
              <strong className="tabular-nums text-[var(--hm-text)]">
                {formatBrlCents(summary.sharedKitSaleCashCollectedCents)}
              </strong>
              .
            </p>
            {sharedKit.length > 0 ? (
              <CashEventList label="Movimentos de kit de origem mista" events={sharedKit} skuOf={skuOf} />
            ) : null}
            {sharedKitPostSale.length > 0 ? (
              <PostSaleCashList
                label="Reembolsos e recuperações de kit de origem mista"
                events={sharedKitPostSale}
                skuOf={skuOf}
              />
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <h3 className={BLOCK_TITLE}>Unidades da cadeia</h3>
          <ul aria-label="Unidades da cadeia" className="flex flex-col gap-1.5 text-sm text-[var(--hm-text)]">
            {nodesByDepth.map((node) => (
              <li key={node.itemId} className="break-words">
                <span className="font-semibold">{node.sku}</span> · nível {node.chainDepth} ·{' '}
                {OPERATIONAL_STATUS_LABELS[node.operationalStatus]}
                {node.resaleDeliveryDate ? ` · revendida em ${formatIsoDatePtBr(node.resaleDeliveryDate)}` : ''}
              </li>
            ))}
          </ul>
        </div>
      </Panel>

      <Panel
        id="titulo-revendas-troca"
        title="Revendas das unidades recebidas"
        note="O lucro de cada unidade é reconhecido no mês da entrega da revenda."
      >
        {sales.length === 0 ? (
          <Notice>Nenhuma unidade recebida foi revendida ainda.</Notice>
        ) : (
          <ul className="flex flex-col gap-3">
            {sales.map((lines) => {
              const first = lines[0]!
              return (
                <li key={first.saleId} className={ITEM}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className={BLOCK_TITLE}>
                        Venda entregue em {formatIsoDatePtBr(first.deliveryDate)}
                      </p>
                      <p className={SMALL}>
                        {plural(first.saleLineCount, 'unidade', 'unidades')} na venda
                        {first.saleIncludesExternalItems ? ' · inclui peças de outras origens' : ''} ·{' '}
                        {plural(first.saleCashReceiptCount, 'recebimento', 'recebimentos')}
                      </p>
                    </div>
                    {onOpenSale ? (
                      <button
                        type="button"
                        onClick={() => onOpenSale(first.saleId)}
                        aria-label={`Abrir venda de ${formatIsoDatePtBr(first.deliveryDate)}: ${lines.map((line) => line.receivedItemSku).join(', ')}`}
                        className={SECONDARY_BUTTON}
                      >
                        Abrir venda
                      </button>
                    ) : null}
                  </div>
                  <dl className={FACTS_GRID}>
                    <Fact
                      label="Recebido na venda inteira"
                      value={formatBrlCents(first.saleCashCollectedCents)}
                      note={lines.length > 1 ? 'Um valor só: não some entre as linhas' : undefined}
                    />
                    <Fact label="A receber na venda" value={formatBrlCents(first.saleReceivableRemainingCents)} />
                  </dl>
                  <ul aria-label="Linhas da cadeia nesta venda" className="flex flex-col gap-2">
                    {lines.map((line) => (
                      <li key={line.saleLineId} className="hm-surface flex min-w-0 flex-col gap-2 rounded-lg p-3">
                        <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                          {line.receivedItemSku} · competência{' '}
                          {formatCompetence(line.competenceYear, line.competenceMonth)}
                        </p>
                        <dl className={FACTS_GRID}>
                          <Fact label="Receita líquida" value={formatProfit(line.netRevenueAmountCents)} />
                          <Fact
                            label="Custo total"
                            value={formatBrlCents(line.totalCostCents)}
                            note={`${formatBrlCents(line.carriedCostBasisCents)} carregado + ${formatBrlCents(line.postTradeDirectCostCents)} depois da troca`}
                          />
                          <Fact label="Lucro da revenda" value={formatProfit(line.profitCents)} />
                        </dl>
                      </li>
                    ))}
                  </ul>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      <Panel id="titulo-pendencias-troca" title="Pendências de decisão">
        <ul className="flex flex-col gap-2">
          <li className={ITEM}>
            <span className="flex flex-wrap items-center gap-2">
              <span className={BLOCK_TITLE}>Correção depois de confirmar</span>
              <PendingDecisionBadge decision="D-07" />
            </span>
            <span className={SMALL}>
              A troca confirmada não pode ser editada nem estornada pelo sistema até a política ser
              aprovada.
            </span>
          </li>
          <li className={ITEM}>
            <span className="flex flex-wrap items-center gap-2">
              <span className={BLOCK_TITLE}>Indicador definitivo de recuperação do investimento</span>
              <PendingDecisionBadge decision="D-22" />
            </span>
            <span className={SMALL}>
              Aqui aparecem apenas os fatos de caixa e de recuperação. O indicador para compras
              parceladas e contraprestação não monetária ainda não foi aprovado.
            </span>
          </li>
        </ul>
      </Panel>
    </div>
  )
}
