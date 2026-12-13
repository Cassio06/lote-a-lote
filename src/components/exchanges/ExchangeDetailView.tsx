import { DataTable } from '../ui/DataTable'
import { RecordValue } from '../reservations/RecordValue'
import { StatStrip } from '../ui/StatStrip'
import { PageHeader } from '../layout/PageHeader'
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
    <DataTable label={label} rows={events} rowKey={(event) => event.cashEntryId}
      columns={[
        { label: 'Movimento', cell: (event) => <strong>{formatIsoDatePtBr(event.effectiveDate)} · {POST_SALE_KIND_LABELS[event.kind]} · {event.entryDirection === 'outflow' ? 'Saída' : 'Entrada'}</strong> },
        { label: 'Pagamento', cell: (event) => (
          <RecordValue note={event.relatedItemIds.map(skuOf).join(', ') || undefined}>
            {describeMethod(event.paymentMethod)} · {RECONCILIATION_STATUS_LABELS[event.reconciliationStatus]}
          </RecordValue>
        ) },
        { label: 'Valor', numeric: true, cell: (event) => (
          <><span className="sr-only">{event.entryDirection === 'outflow' ? 'Saída de ' : 'Entrada de '}</span>
          {event.entryDirection === 'outflow' ? '−' : '+'}{formatBrlCents(event.amountCents, 'Sem dado')}</>
        ) },
        { label: 'Lançamento', cell: (event) => <span className={CASH_ID}>{event.cashEntryId}</span> },
      ]}
    />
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
    <DataTable label={label} rows={events} rowKey={(event) => event.cashEntryId}
      columns={[
        { label: 'Movimento', cell: (event) => <strong>{formatIsoDatePtBr(event.effectiveDate)} · {CASH_KIND_LABELS[event.kind]}</strong> },
        { label: 'Pagamento', cell: (event) => (
          <RecordValue note={event.relatedItemIds.map(skuOf).join(', ') || undefined}>
            {describeMethod(event.paymentMethod)} · {RECONCILIATION_STATUS_LABELS[event.reconciliationStatus]}
          </RecordValue>
        ) },
        { label: 'Valor', numeric: true, cell: (event) => formatBrlCents(event.amountCents, 'Sem dado') },
        { label: 'Lançamento', cell: (event) => <span className={CASH_ID}>{event.cashEntryId}</span> },
      ]}
    />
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
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title={`Troca de ${formatIsoDatePtBr(exchange.exchangeDate)}`}
        headingRef={headingRef}
        context={<>
          {exchange.counterpartyName ?? 'Outra parte não informada'}
          {exchange.counterpartyContact ? ` · ${exchange.counterpartyContact}` : ''} ·{' '}
          {EXCHANGE_ALLOCATION_MODE_LABELS[exchange.allocationMode]} · registrada em{' '}
          {formatTimestampPtBr(exchange.recordedAt)}
        </>}
        actions={<>
          {backButton}
          <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" />
            <span>{reloading ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
        </>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <BootBadge kind={exchange.bootKind} />
        <ChainStatusBadge status={exchange.resaleStatus} />
      </div>

      {loadError ? (
        <ReadError
          title="Não foi possível atualizar. Os dados abaixo são da última consulta."
          message={loadError}
          onRetry={reload}
        />
      ) : null}

      <Panel compact
        id="titulo-resumo-troca"
        title="Resumo"
        note="A troca não reconhece receita nem lucro. O lucro nasce na revenda de cada unidade recebida."
      >
        <StatStrip items={[
          { label: 'Custo de origem', value: formatBrlCents(exchange.originCostBasisTotalCents, 'Sem dado') },
          { label: 'Volta recebida', value: formatBrlCents(exchange.bootReceivedCents, 'Sem dado'), note: exchange.bootEffectiveDate
            ? `Caixa em ${formatIsoDatePtBr(exchange.bootEffectiveDate)}`
            : 'Nada entrou no caixa' },
          { label: 'Custo carregado', value: formatBrlCents(exchange.carriedCostBasisTotalCents, 'Sem dado') },
          { label: 'Falta recuperar', value: formatBrlCents(exchange.remainingCostToRecoverCents, 'Sem dado'), note: `Recuperado na troca: ${formatBrlCents(exchange.recoveryDeltaOnExchangeCents)}` },
        ]} />
        <StatStrip items={[
          { label: 'Receita na troca', value: formatBrlCents(exchange.recognizedRevenueOnExchangeCents, 'Sem dado') },
          { label: 'Lucro na troca', value: formatBrlCents(exchange.recognizedProfitOnExchangeCents, 'Sem dado') },
          { label: 'Valores combinados', value: `${formatBrlCents(exchange.deliveredAgreedTotalCents)} → ${formatBrlCents(exchange.receivedAgreedTotalCents)}`, note: `Diferença com a volta: ${formatDifference(exchange.agreedBalanceDifferenceCents)}` },
          { label: 'Revendas', value: `${exchange.resoldUnitCount} de ${exchange.receivedItemCount}`, note: `Lucro acumulado: ${formatProfit(exchange.accumulatedRealizedProfitCents)}` },
        ]} />
        {exchange.evidenceSummary || exchange.notes ? (
          <dl className={FACTS_GRID}>
            {exchange.evidenceSummary ? (
              <Fact label="Comprovante ou referência" value={exchange.evidenceSummary} />
            ) : null}
            {exchange.notes ? <Fact label="Observações" value={exchange.notes} /> : null}
          </dl>
        ) : null}
      </Panel>

      <Panel compact
        id="titulo-origem-troca"
        title="Origem preservada"
        note="Nenhuma compra é criada: as unidades recebidas herdam a origem das entregues."
      >
        <DataTable label="Origens reaproveitadas" rows={detail.originAllocations} rowKey={(origin) => origin.originAcquisitionId ?? origin.originDeliveredItemId ?? origin.traceabilityKind}
          columns={[
            { label: 'Origem', cell: (origin) => (
              <RecordValue note={<>
                {origin.traceabilityKind === 'acquisition'
                  ? origin.originAcquisitionCompetenceDate
                    ? `Mês de referência ${formatIsoDatePtBr(origin.originAcquisitionCompetenceDate)} · `
                    : ''
                  : 'Rastreada pela própria peça entregue · '}
                participação {formatBasisPoints(origin.shareBasisPoints)}
              </>}>
                {origin.traceabilityKind === 'acquisition'
                  ? `Aquisição: ${origin.originAcquisitionTitle ?? 'sem título'}`
                  : `Unidade entregue ${origin.originDeliveredItemSku ?? ''}, sem aquisição vinculada`}
              </RecordValue>
            ) },
            { label: 'Custo de origem', numeric: true, cell: (origin) => formatBrlCents(origin.originCostBasisCents, 'Sem dado') },
            { label: 'Custo carregado', numeric: true, cell: (origin) => formatBrlCents(origin.carriedCostBasisCents, 'Sem dado') },
          ]}
          rowActions={onOpenAcquisition || onOpenInventoryItem ? (origin) => (
            <div className="flex flex-wrap gap-2">
              {origin.originAcquisitionId && onOpenAcquisition ? (
                <button type="button" onClick={() => onOpenAcquisition(origin.originAcquisitionId!)} className={SECONDARY_BUTTON}>
                  Abrir aquisição de origem
                </button>
              ) : null}
              {origin.originDeliveredItemId && onOpenInventoryItem ? (
                <button type="button" onClick={() => onOpenInventoryItem(origin.originDeliveredItemId!)} className={SECONDARY_BUTTON}>
                  Abrir unidade de origem
                </button>
              ) : null}
            </div>
          ) : undefined}
        />
      </Panel>

      <Panel compact id="titulo-entregues-troca" title="Unidades entregues"
        note="A garantia de venda não se aplica às peças entregues nesta troca.">
        <DataTable label="Unidades entregues" rows={detail.deliveredLines} rowKey={(line) => line.id}
          openRow={onOpenInventoryItem ? (line) => ({
            label: `Abrir unidade ${line.sku}`,
            onClick: () => onOpenInventoryItem(line.itemId),
          }) : undefined}
          columns={[
            { label: 'Unidade', cell: (line) => (
              <RecordValue note={<>
                {line.category} · {ITEM_CONDITION_LABELS[line.condition]} · Origem:{' '}
                {line.originAcquisitionTitle ?? 'sem aquisição vinculada'}
                {line.itemEntryDate ? ` · entrou em ${formatIsoDatePtBr(line.itemEntryDate)}` : ''} ·
                versão {line.itemVersionBefore} → {line.itemVersionAfter} ·{' '}
                {OPERATIONAL_STATUS_LABELS[line.operationalStatusAfter]}
              </>}>{line.sku} · {line.title}</RecordValue>
            ) },
            { label: 'Custo de entrada', numeric: true, cell: (line) => formatBrlCents(line.allocatedCostCents, 'Sem dado') },
            { label: 'Custos diretos', numeric: true, cell: (line) => (
              <RecordValue note={plural(line.directCostEntryCount, 'lançamento', 'lançamentos')}>
                {formatBrlCents(line.directCostCents, 'Sem dado')}
              </RecordValue>
            ) },
            { label: 'Custo de origem', numeric: true, cell: (line) => formatBrlCents(line.originCostBasisCents, 'Sem dado') },
            { label: 'Valor combinado', numeric: true, cell: (line) => formatBrlCents(line.agreedValueCents, 'Sem dado') },
          ]}
        />
      </Panel>

      <Panel compact id="titulo-recebidas-troca" title="Unidades recebidas">
        <DataTable label="Unidades recebidas" rows={detail.receivedLines} rowKey={(line) => line.id}
          openRow={onOpenInventoryItem ? (line) => ({
            label: `Abrir unidade ${line.sku}`,
            onClick: () => onOpenInventoryItem(line.itemId),
          }) : undefined}
          columns={[
            { label: 'Unidade', cell: (line) => (
              <RecordValue note={<>
                {line.category} · {ITEM_CONDITION_LABELS[line.condition]} · entrou como{' '}
                {EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS[line.initialOperationalStatus]} · hoje{' '}
                {OPERATIONAL_STATUS_LABELS[line.currentOperationalStatus]} · cadeia nível{' '}
                {line.chainDepth}
              </>}>{line.sku} · {line.title}</RecordValue>
            ) },
            { label: 'Situação', cell: (line) => (
              <div className="flex flex-col gap-1">
                <div><UnitStatusBadge status={line.resaleStatus} /></div>
                {line.resaleStatus === 'resold' &&
                line.resaleCompetenceYear !== null &&
                line.resaleCompetenceMonth !== null ? (
                  <dl className="grid gap-2">
                    <Fact
                      label="Mês de referência do lucro"
                      value={formatCompetence(line.resaleCompetenceYear, line.resaleCompetenceMonth)}
                      note={line.resaleDeliveryDate ? `Entrega em ${formatIsoDatePtBr(line.resaleDeliveryDate)}` : undefined}
                    />
                    <Fact label="Receita líquida" value={formatBrlCents(line.resaleNetRevenueCents, 'Sem dado')} />
                    <Fact label="Lucro da revenda" value={formatBrlCents(line.resaleProfitCents, 'Sem dado')} />
                  </dl>
                ) : null}
              </div>
            ) },
            { label: 'Custo de origem recebido', numeric: true, cell: (line) => formatBrlCents(line.allocatedOriginCostCents, 'Sem dado') },
            { label: 'Parcela da volta', numeric: true, cell: (line) => formatBrlCents(line.allocatedBootReceivedCents, 'Sem dado') },
            { label: 'Custo carregado', numeric: true, cell: (line) => formatBrlCents(line.carriedCostBasisCents, 'Sem dado') },
            { label: 'Custos diretos depois da troca', numeric: true, cell: (line) => formatBrlCents(line.postTradeDirectCostCents, 'Sem dado') },
            { label: 'Valor combinado', numeric: true, cell: (line) => formatBrlCents(line.agreedValueCents, 'Sem dado') },
          ]}
        />
      </Panel>

      <Panel compact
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

      <Panel compact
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
            <h3 className={BLOCK_TITLE}>Lucro por mês de referência</h3>
            <DataTable label="Lucro por mês de referência" rows={summary.realizedProfitByMonth}
              rowKey={(slice) => `${slice.competenceYear}-${slice.competenceMonth}`}
              columns={[
                { label: 'Mês de referência', cell: (slice) => formatCompetence(slice.competenceYear, slice.competenceMonth) },
                { label: 'Revendas', numeric: true, cell: (slice) => slice.resoldItemCount },
                { label: 'Lucro', numeric: true, cell: (slice) => formatBrlCents(slice.realizedProfitCents, 'Sem dado') },
              ]}
            />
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
          <DataTable label="Unidades da cadeia" rows={nodesByDepth} rowKey={(node) => node.itemId}
            columns={[
              { label: 'SKU', cell: (node) => <strong>{node.sku}</strong> },
              { label: 'Nível', numeric: true, cell: (node) => node.chainDepth },
              { label: 'Situação', cell: (node) => (
                <RecordValue note={node.resaleDeliveryDate ? `Revendida em ${formatIsoDatePtBr(node.resaleDeliveryDate)}` : undefined}>
                  {OPERATIONAL_STATUS_LABELS[node.operationalStatus]}
                </RecordValue>
              ) },
            ]}
          />
        </div>
      </Panel>

      <Panel compact
        id="titulo-revendas-troca"
        title="Revendas das unidades recebidas"
        note="O lucro de cada unidade é reconhecido no mês da entrega da revenda."
      >
        <DataTable label="Revendas das unidades recebidas" rows={sales} rowKey={(lines) => lines[0]!.saleId}
          empty="Nenhuma unidade recebida foi revendida ainda."
          openRow={onOpenSale ? (lines) => ({
            label: `Abrir venda de ${formatIsoDatePtBr(lines[0]!.deliveryDate)}: ${lines.map((line) => line.receivedItemSku).join(', ')}`,
            onClick: () => onOpenSale(lines[0]!.saleId),
          }) : undefined}
          columns={[
            { label: 'Venda', cell: ([first]) => first && (
              <RecordValue note={<>
                {plural(first.saleLineCount, 'unidade', 'unidades')} na venda
                {first.saleIncludesExternalItems ? ' · inclui peças de outras origens' : ''} ·{' '}
                {plural(first.saleCashReceiptCount, 'recebimento', 'recebimentos')}
              </>}>Venda entregue em {formatIsoDatePtBr(first.deliveryDate)}</RecordValue>
            ) },
            { label: 'Recebido na venda inteira', numeric: true, cell: (lines) => (
              <RecordValue note={lines.length > 1 ? 'Um valor só: não some entre as linhas' : undefined}>
                {formatBrlCents(lines[0]!.saleCashCollectedCents, 'Sem dado')}
              </RecordValue>
            ) },
            { label: 'A receber na venda', numeric: true, cell: ([first]) => formatBrlCents(first?.saleReceivableRemainingCents, 'Sem dado') },
            { label: 'Unidades da cadeia nesta venda', cell: (lines) => (
              <div className="grid gap-2">
                {lines.map((line) => (
                  <div key={line.saleLineId} className="min-w-0">
                    <p className={BLOCK_TITLE}>
                      {line.receivedItemSku} · mês de referência {formatCompetence(line.competenceYear, line.competenceMonth)}
                    </p>
                    <dl className="grid gap-1 sm:grid-cols-3">
                      <Fact label="Receita líquida" value={formatBrlCents(line.netRevenueAmountCents, 'Sem dado')} />
                      <Fact label="Custo total" value={formatBrlCents(line.totalCostCents, 'Sem dado')}
                        note={`${formatBrlCents(line.carriedCostBasisCents)} carregado + ${formatBrlCents(line.postTradeDirectCostCents)} depois da troca`} />
                      <Fact label="Lucro da revenda" value={formatBrlCents(line.profitCents, 'Sem dado')} />
                    </dl>
                  </div>
                ))}
              </div>
            ) },
          ]}
        />
      </Panel>

      <Panel compact id="titulo-pendencias-troca" title="Pendências de decisão">
        <ul className="flex flex-col gap-2">
          <li className={ITEM}>
            <span className="flex flex-wrap items-center gap-2">
              <span className={BLOCK_TITLE}>Correção depois de confirmar</span>
              <PendingDecisionBadge />
            </span>
            <span className={SMALL}>
              A troca confirmada não pode ser editada nem estornada pelo sistema até a política ser
              aprovada.
            </span>
          </li>
          <li className={ITEM}>
            <span className="flex flex-wrap items-center gap-2">
              <span className={BLOCK_TITLE}>Indicador definitivo de recuperação do investimento</span>
              <PendingDecisionBadge />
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
