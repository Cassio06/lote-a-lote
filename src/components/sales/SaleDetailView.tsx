import { DocumentsBlock } from '../documents/Documents'
import { DataTable } from '../ui/DataTable'
import { RecordValue } from '../reservations/RecordValue'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import { PageHeader } from '../layout/PageHeader'
import { useEffect, useRef, useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
  generateIdempotencyKey,
} from '../../domain/acquisitions'
import { RECONCILIATION_STATUS_LABELS } from '../../domain/finance'
import {
  SALE_CHANNEL_LABELS,
  SALE_CHARGE_KIND_LABELS,
  SALE_CHARGE_STATUS_LABELS,
  SALE_INSTALLMENT_STATUS_LABELS,
  SALE_LINE_COST_ORIGIN_LABELS,
  computeSaleMarginPercent,
} from '../../domain/sales'
import type { SaleDetail, SaleLineItem, SalesService } from '../../sales/types'
import {
  SaleAdjustmentsWorkspace,
  type AdjustmentCommandController,
  type AdjustmentSnapshot,
  type ItemVersionSource,
} from '../adjustments'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ArrowLeftIcon, RefreshIcon } from '../Icons'
import { describeMethod, plural } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact, Panel } from '../reservations/reservationUi'
import type { PendingSaleController, PendingSaleSnapshot } from './pendingSaleController'
import { SaleChargeForm } from './SaleChargeForm'
import { describeProfitGap, formatCompetence, formatProfit } from './saleFormat'
import { SaleWarranty } from './Warranties'
import { SaleReceiptForm } from './SaleReceiptForm'
import { ChargeBadge, Disclosure, OriginBadge, ReadError, ReceivableBadge } from './saleUi'

interface SaleDetailViewProps {
  readonly companyId: string
  readonly saleId: string
  readonly service: SalesService
  readonly controller: PendingSaleController
  readonly snapshot: PendingSaleSnapshot
  /** Ajustes pós-venda; ausentes quando o serviço do ambiente não oferece as operações. */
  readonly adjustmentController?: AdjustmentCommandController | null
  readonly adjustmentSnapshot?: AdjustmentSnapshot | null
  readonly inventoryService?: ItemVersionSource | null
  readonly backLabel: string
  readonly onBack: () => void
  readonly onCreateDirect: () => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenReservation?: (reservationId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
  readonly onOpenFinance?: () => void
}

interface DetailLoad {
  readonly requestKey: string
  readonly detail: SaleDetail | null
  readonly error: string | null
}

type ActionMode = { readonly kind: 'receipt' } | { readonly kind: 'charge'; readonly chargeId: string }

const SMALL = 'text-xs break-words text-[var(--hm-text-secondary)]'
const CASH_ID = 'font-mono text-[11px] break-all text-[var(--hm-text-muted)]'
const BLOCK_TITLE = 'text-sm font-bold text-[var(--hm-text)]'

export function SaleDetailView({
  companyId,
  saleId,
  service,
  controller,
  snapshot,
  adjustmentController = null,
  adjustmentSnapshot = null,
  inventoryService = null,
  backLabel,
  onBack,
  onCreateDirect,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenReservation,
  onOpenExchange,
  onOpenFinance,
}: SaleDetailViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<DetailLoad | null>(null)
  const [mode, setMode] = useState<ActionMode | null>(null)
  const [warrantyOpen, setWarrantyOpen] = useState(false)
  const [adjustmentOpen, setAdjustmentOpen] = useState(false)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusedHeading = useRef(false)
  const triggerId = useRef<string | null>(null)
  const requestKey = `${reloadToken}:${snapshot.revision}`

  // Uma gravação confirmada fecha a ação; recusas e cancelamentos preservam o rascunho.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    setMode(null)
  }

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.getSaleDetail(companyId, saleId)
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
  }, [companyId, controller, requestKey, saleId, service])

  const detail = load?.detail ?? null
  const reloading = load === null || load.requestKey !== requestKey
  const loadError = reloading ? null : load.error
  const outdated = reloading || loadError !== null
  // Uma tentativa pendente de ajuste ou de venda trava as demais gravações desta venda.
  const locked = snapshot.marker !== null || adjustmentSnapshot?.marker != null

  useEffect(() => {
    if (detail && !focusedHeading.current) {
      focusedHeading.current = true
      if (headingRef.current) {
        headingRef.current.id = 'titulo-detalhe-venda'
        headingRef.current.focus()
      }
    }
  }, [detail])

  useEffect(() => {
    if (mode === null && triggerId.current) {
      document.getElementById(triggerId.current)?.focus()
      triggerId.current = null
    }
  }, [mode])

  const reload = () => setReloadToken((previous) => previous + 1)

  function openAction(next: ActionMode, trigger: HTMLElement) {
    controller.dismissResolution()
    triggerId.current = trigger.id
    setMode(next)
  }

  const closeAction = () => setMode(null)

  const sale = detail?.sale ?? null
  const title = sale?.customerName ? 'Venda para ' + sale.customerName : 'Venda sem cliente informado'
  const firstItem = detail?.lines[0]
  const stockReturn = backLabel === 'Voltar ao item no estoque' || backLabel === 'Voltar ao estoque'
  const openStock = stockReturn ? onBack : onOpenInventoryItem && firstItem
    ? () => onOpenInventoryItem(firstItem.itemId) : null
  const openCharge = detail?.charges.find((charge) => charge.remainingAmountCents > 0)
  const overdueChargeCount = detail?.charges.filter((charge) => charge.isOverdue).length ?? 0
  const formProps = detail
    ? { companyId, detail, controller, snapshot, outdated, onClose: closeAction }
    : null
  const margin = sale
    ? computeSaleMarginPercent(sale.profitCents, sale.netRevenueAmountCents)
    : null

  const navigationActions = (
    <>
      {(!stockReturn || !detail) && <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
        <ArrowLeftIcon className="h-4 w-4 shrink-0" />
        <span>{backLabel}</span>
      </button>}
      <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
        <RefreshIcon className="h-4 w-4 shrink-0" />
        <span>{reloading && detail ? 'Atualizando...' : 'Atualizar'}</span>
      </button>
    </>
  )

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {detail && sale ? (
        <PageHeader
          title={title}
          headingRef={headingRef}
          context={<>Entrega em {formatIsoDatePtBr(sale.deliveryDate)} · mês da venda{' '}
              {formatCompetence(sale.competenceYear, sale.competenceMonth)}</>}
          actions={navigationActions}
        />
      ) : <div className="flex flex-wrap gap-2">{navigationActions}</div>}

      {!detail && !loadError ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando a venda...
        </p>
      ) : null}

      {loadError ? (
        <ReadError
          title={
            detail
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar a venda'
          }
          message={loadError}
          onRetry={reload}
        />
      ) : null}

      {detail && sale ? (
        <>
          <section aria-label="Resumo da venda" className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2">
              <OriginBadge origin={sale.originKind} />
              <ReceivableBadge
                status={sale.receivableStatus}
                overdue={sale.overdueInstallmentCount > 0}
              />
              <ChargeBadge status={sale.chargeSettlementStatus} />
            </div>
            {service.correctSaleInvoice && sale.invoiceIssued !== undefined && <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Nota fiscal emitida: <strong>{sale.invoiceReported === false ? 'Não informada' : sale.invoiceIssued ? 'Sim' : 'Não'}</strong></span>
              <button type="button" className={`${SECONDARY_BUTTON} min-h-11`} disabled={locked || outdated || mode !== null || adjustmentOpen || warrantyOpen}
                onClick={() => controller.submit({ commandType: 'correct_sale_invoice', payload: {
                  companyId, saleId, invoiceIssued: !sale.invoiceIssued, idempotencyKey: generateIdempotencyKey('correct_sale_invoice'),
                } })}>{sale.invoiceIssued ? 'Corrigir para sem nota fiscal' : 'Marcar nota fiscal como emitida'}</button>
              {sale.invoiceReported === false && (
                <button type="button" className={`${SECONDARY_BUTTON} min-h-11`} disabled={locked || outdated || mode !== null || adjustmentOpen || warrantyOpen}
                  onClick={() => controller.submit({ commandType: 'correct_sale_invoice', payload: {
                    companyId, saleId, invoiceIssued: false, idempotencyKey: generateIdempotencyKey('correct_sale_invoice'),
                  } })}>Marcar que não emiti nota</button>
              )}
            </div>}
            <StatStrip items={[
              { label: 'Peças', value: sale.itemCount },
              { label: 'Valor cobrado', value: formatBrlCents(sale.chargedAmountCents, 'Sem dado') },
              { label: 'Recebido', value: formatBrlCents(sale.totalReceivableSettledCents, 'Sem dado'),
                hint: <InfoHint label="Sobre o valor recebido">Valor bruto pago pelo cliente, incluindo o sinal aproveitado da reserva. Consulte Devolução e estorno para ver eventuais reembolsos.</InfoHint> },
              { label: 'A receber', value: formatBrlCents(sale.receivableRemainingCents, 'Sem dado'),
                note: sale.nextDueDate && sale.receivableRemainingCents > 0
                  ? 'Próxima previsão em ' + formatIsoDatePtBr(sale.nextDueDate) : undefined },
              { label: 'Lucro', value: formatProfit(sale.profitCents),
                note: describeProfitGap(sale.costCompleteness, sale.unknownCostItemCount, sale.itemCount) ?? undefined },
              ...(openCharge ? [{
                label: 'Taxa e frete a pagar',
                value: formatBrlCents(sale.chargesRemainingTotalCents, 'Sem dado'),
                note: overdueChargeCount > 0
                  ? plural(overdueChargeCount, 'pagamento vencido', 'pagamentos vencidos') : undefined,
              }] : []),
            ]} />
            {firstItem ? (
              <p className={SMALL}>
                {firstItem.sku} · {firstItem.title}
                {detail.lines.length > 1 ? ' e mais ' + plural(detail.lines.length - 1, 'peça', 'peças') : null}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onCreateDirect}
                disabled={locked || mode !== null || adjustmentOpen || warrantyOpen} className={PRIMARY_BUTTON}>
                Nova venda
              </button>
              {openStock ? (
                <button type="button" onClick={openStock}
                  disabled={locked || mode !== null || adjustmentOpen || warrantyOpen} className={SECONDARY_BUTTON}>
                  Voltar ao estoque
                </button>
              ) : null}
            </div>
            {mode === null && !adjustmentOpen && !warrantyOpen && (sale.receivableRemainingCents > 0 || openCharge) ? (
              <div className="flex flex-wrap gap-2">
                {sale.receivableRemainingCents > 0 ? (
                  <button
                    type="button"
                    id="acao-receber"
                    disabled={locked || outdated}
                    onClick={(event) => openAction({ kind: 'receipt' }, event.currentTarget)}
                    className={SECONDARY_BUTTON}
                  >
                    Registrar recebimento
                  </button>
                ) : null}
                {openCharge ? (
                  <button
                    type="button"
                    id="acao-liquidar"
                    disabled={locked || outdated}
                    onClick={(event) =>
                      openAction({ kind: 'charge', chargeId: openCharge.id }, event.currentTarget)
                    }
                    className={SECONDARY_BUTTON}
                  >
                    Pagar taxa ou frete
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          {formProps && mode?.kind === 'receipt' && sale.receivableRemainingCents > 0 ? (
            <SaleReceiptForm key="receipt" {...formProps} />
          ) : null}
          {formProps && mode?.kind === 'charge' ? (
            <SaleChargeForm key={mode.chargeId} {...formProps} initialChargeId={mode.chargeId} />
          ) : null}

          <Disclosure
            summary="Recebimentos, taxas e frete"
          >
            <div className="flex min-w-0 flex-col gap-3 pb-4">
              {detail.conversionSource ? (
                <Panel compact
                  id="titulo-sinal-reserva"
                  title="Reserva convertida"
                  note="Os recebimentos abaixo já estavam no caixa; a conversão não criou nova entrada."
                >
                  <dl className={FACTS_GRID}>
                    <Fact
                      label="Valor combinado na reserva"
                      value={formatBrlCents(detail.conversionSource.reservationAgreedAmountCents)}
                    />
                    <Fact
                      label="Recebido"
                      value={formatBrlCents(detail.conversionSource.reservationTotalReceivedCents)}
                    />
                    <Fact
                      label="Devolvido"
                      value={formatBrlCents(detail.conversionSource.reservationTotalRefundedCents)}
                    />
                    <Fact
                      label="Sinal líquido creditado"
                      value={formatBrlCents(detail.conversionSource.reservationNetDepositCents)}
                    />
                  </dl>
                  <DataTable label="Recibos da reserva" rows={detail.carriedReservationPayments}
                    rowKey={(payment) => payment.reservationPaymentId}
                    columns={[
                      { label: 'Data do recebimento', cell: (payment) => formatIsoDatePtBr(payment.effectiveDate) },
                      { label: 'Pagamento', cell: (payment) => (
                        <RecordValue note={RECONCILIATION_STATUS_LABELS[payment.reconciliationStatus]}>
                          {describeMethod(payment.paymentMethod)}
                        </RecordValue>
                      ) },
                      { label: 'Creditado', numeric: true, cell: (payment) => formatBrlCents(payment.netAppliedCents, 'Sem dado') },
                      { label: 'Original', numeric: true, cell: (payment) => formatBrlCents(payment.originalAmountCents, 'Sem dado') },
                      { label: 'Devolvido', numeric: true, cell: (payment) => formatBrlCents(payment.refundedAmountCents, 'Sem dado') },
                      { label: 'Entrada de caixa', cell: (payment) => <span className={CASH_ID}>Entrada de caixa: {payment.cashEntryId}</span> },
                    ]}
                  />
                  {onOpenReservation ? (
                    <button
                      type="button"
                      onClick={() => onOpenReservation(detail.conversionSource!.reservationId)}
                      className={`${SECONDARY_BUTTON} self-start`}
                    >
                      Ver reserva
                    </button>
                  ) : null}
                </Panel>
              ) : null}

              <Panel compact
                id="titulo-previsoes-detalhe"
                title={`Previsões (${detail.installments.length})`}
                note="Planejamento e vencimentos. Não movimentam o caixa."
              >
                <DataTable label="Previsões" rows={detail.installments} rowKey={(item) => item.id}
                  empty="Nenhuma previsão informada."
                  columns={[
                    { label: 'Previsão', cell: (item) => <strong>{item.sequenceNumber}. {item.label ?? 'Previsão'}</strong> },
                    { label: 'Vencimento', cell: (item) => formatIsoDatePtBr(item.dueDate) },
                    { label: 'Situação', cell: (item) => (
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        item.isOverdue ? 'hm-badge-attention' : item.status === 'received' ? 'hm-badge-gain' : 'hm-badge-action'
                      }`}>
                        {SALE_INSTALLMENT_STATUS_LABELS[item.status]}
                        {item.isOverdue && item.status !== 'overdue' ? ' · Vencida' : ''}
                      </span>
                    ) },
                    { label: 'Previsto', numeric: true, cell: (item) => formatBrlCents(item.expectedAmountCents, 'Sem dado') },
                    { label: 'Recebido', numeric: true, cell: (item) => formatBrlCents(item.receivedAmountCents, 'Sem dado') },
                    { label: 'Falta', numeric: true, cell: (item) => formatBrlCents(item.remainingAmountCents, 'Sem dado') },
                  ]}
                />
              </Panel>

              <Panel compact
                id="titulo-recebimentos-venda"
                title={`Recebimentos (${detail.receipts.length})`}
                note="Cada recebimento tem no máximo uma entrada líquida no caixa."
              >
                <DataTable label="Recebimentos da venda" rows={detail.receipts} rowKey={(receipt) => receipt.id}
                  empty="Nenhum recebimento registrado diretamente nesta venda."
                  columns={[
                    { label: 'Data efetiva', cell: (receipt) => <strong>{formatIsoDatePtBr(receipt.effectiveDate)}</strong> },
                    { label: 'Pagamento', cell: (receipt) => (
                      <RecordValue note={RECONCILIATION_STATUS_LABELS[receipt.reconciliationStatus] + (receipt.notes ? ` · ${receipt.notes}` : '')}>
                        {describeMethod(receipt.paymentMethod)}
                      </RecordValue>
                    ) },
                    { label: 'Recebido', numeric: true, cell: (receipt) => formatBrlCents(receipt.grossAmountCents, 'Sem dado') },
                    { label: 'Líquido no caixa', numeric: true, cell: (receipt) => formatBrlCents(receipt.netCashInflowCents, 'Sem dado') },
                    { label: 'Taxa descontada do pagamento', numeric: true, cell: (receipt) => formatBrlCents(receipt.withheldFeeCents, 'Sem dado') },
                    { label: 'Frete descontado do pagamento', numeric: true, cell: (receipt) => formatBrlCents(receipt.withheldFreightCents, 'Sem dado') },
                    { label: 'Entrada de caixa', cell: (receipt) => (
                      <span className={CASH_ID}>{receipt.cashEntryId ?? 'Sem entrada no caixa: todo o valor foi descontado'}</span>
                    ) },
                  ]}
                />
              </Panel>

              <Panel compact
                id="titulo-encargos"
                title={`Taxa e frete (${detail.charges.length})`}
                note="Já descontados da receita líquida. O pagamento só afeta o caixa quando acontece."
              >
                <DataTable label="Taxa e frete" rows={detail.charges} rowKey={(charge) => charge.id}
                  empty="Esta venda não tem taxa nem frete suportado."
                  columns={[
                    { label: 'Despesa', cell: (charge) => (
                      <RecordValue note={<>
                        {charge.counterpartyName ?? 'Favorecido não informado'}
                        {charge.dueDate ? ` · vence em ${formatIsoDatePtBr(charge.dueDate)}` : ''}
                      </>}>{SALE_CHARGE_KIND_LABELS[charge.chargeKind]}</RecordValue>
                    ) },
                    { label: 'Situação', cell: (charge) => (
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        charge.status === 'settled' ? 'hm-badge-gain' : 'hm-badge-attention'
                      }`}>
                        {SALE_CHARGE_STATUS_LABELS[charge.status]}{charge.isOverdue ? ' · Vencido' : ''}
                      </span>
                    ) },
                    { label: 'Valor', numeric: true, cell: (charge) => formatBrlCents(charge.originalAmountCents, 'Sem dado') },
                    { label: 'Descontado do pagamento', numeric: true, cell: (charge) => formatBrlCents(charge.withheldAmountCents, 'Sem dado') },
                    { label: 'Pago à parte', numeric: true, cell: (charge) => formatBrlCents(charge.paidSeparatelyCents, 'Sem dado') },
                    { label: 'Falta', numeric: true, cell: (charge) => formatBrlCents(charge.remainingAmountCents, 'Sem dado') },
                  ]}
                  rowActions={detail.charges.some((charge) => charge.remainingAmountCents > 0) ? (charge) => (
                    charge.remainingAmountCents > 0 ? (
                      <button type="button" id={`liquidar-${charge.id}`} disabled={locked || outdated || mode !== null || adjustmentOpen || warrantyOpen}
                        aria-label={`Pagar despesa: ${SALE_CHARGE_KIND_LABELS[charge.chargeKind]}`}
                        onClick={(event) => openAction({ kind: 'charge', chargeId: charge.id }, event.currentTarget)}
                        className={SECONDARY_BUTTON}>
                        Liquidar
                      </button>
                    ) : null
                  ) : undefined}
                />
                {detail.chargeSettlements.length > 0 ? (
                  <DataTable label="Pagamentos feitos à parte" rows={detail.chargeSettlements} rowKey={(settlement) => settlement.id}
                    columns={[
                      { label: 'Despesa', cell: (settlement) => SALE_CHARGE_KIND_LABELS[settlement.chargeKind] },
                      { label: 'Data efetiva', cell: (settlement) => formatIsoDatePtBr(settlement.effectiveDate) },
                      { label: 'Pagamento', cell: (settlement) => (
                        <RecordValue note={settlement.notes ?? undefined}>{describeMethod(settlement.paymentMethod)}</RecordValue>
                      ) },
                      { label: 'Valor', numeric: true, cell: (settlement) => formatBrlCents(settlement.amountCents, 'Sem dado') },
                      { label: 'Saída de caixa', cell: (settlement) => <span className={CASH_ID}>{settlement.cashEntryId}</span> },
                    ]}
                  />
                ) : null}
              </Panel>
            </div>
          </Disclosure>

          {service.queryWarranties && service.recordWarranty ? (
            <SaleWarranty revision={requestKey} companyId={companyId} service={service} controller={controller}
              detail={detail} locked={locked || outdated || mode !== null || adjustmentOpen} onRefresh={reload}
              onFlowOpenChange={setWarrantyOpen} />
          ) : null}

          {adjustmentController && adjustmentSnapshot ? (
            <Disclosure
              forceOpen={adjustmentOpen || adjustmentSnapshot.marker !== null}
              summary={<>
                Devolução e estorno
                {adjustmentSnapshot.marker !== null && adjustmentSnapshot.activity !== 'submitting' ? (
                  <span className="hm-badge-attention ml-2 rounded-lg px-2.5 py-1 text-xs">Confirmação pendente</span>
                ) : null}
              </>}
            >
              <div className="flex min-w-0 flex-col gap-3 pb-4">
                <SaleAdjustmentsWorkspace
                  key={`${detail.sale.id}`}
                  companyId={companyId}
                  detail={detail}
                  controller={adjustmentController}
                  snapshot={adjustmentSnapshot}
                  inventory={inventoryService}
                  outdated={outdated}
                  externalLockReason={
                    snapshot.marker !== null
                      ? 'Há uma confirmação de venda pendente. Resolva-a antes de iniciar um ajuste.'
                      : warrantyOpen ? 'Conclua a edição da garantia antes de iniciar um ajuste.'
                      : mode !== null ? 'Conclua a operação de pagamento antes de iniciar um ajuste.' : undefined
                  }
                  onReloadSale={reload}
                  onFlowOpenChange={setAdjustmentOpen}
                />
              </div>
            </Disclosure>
          ) : null}

          <Disclosure summary="Histórico e detalhes da venda">
            <div className="flex min-w-0 flex-col gap-3 pb-4">
              <div className="min-w-0 break-words">
                {sale.customerContact ? <p className={SMALL}>{sale.customerContact}</p> : null}
                <p className="text-xs text-[var(--hm-text-muted)]">
                  Data da empresa: {formatIsoDatePtBr(detail.businessDate)} ({detail.timezone})
                  {sale.salesChannel ? ` · Canal: ${SALE_CHANNEL_LABELS[sale.salesChannel]}` : ''}
                  {sale.salesChannelNote ? ` (${sale.salesChannelNote})` : ''}
                </p>
                {sale.notes ? <p className={`mt-1 ${SMALL}`}>{sale.notes}</p> : null}
              </div>
              <div className="grid min-w-0 gap-4 xl:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2 xl:row-span-2">
                  <h2 className={BLOCK_TITLE}>Resultado no mês da entrega</h2>
                  <StatStrip items={[
                    { label: 'Antes do desconto', value: formatBrlCents(sale.grossAmountCents, 'Sem dado') },
                    { label: 'Desconto', value: formatBrlCents(sale.discountAmountCents, 'Sem dado') },
                    { label: 'Valor cobrado', value: formatBrlCents(sale.chargedAmountCents, 'Sem dado') },
                    { label: 'Taxa', value: formatBrlCents(sale.feeAmountCents, 'Sem dado') },
                  ]} />
                  <StatStrip items={[
                    { label: 'Frete suportado', value: formatBrlCents(sale.sellerFreightAmountCents, 'Sem dado') },
                    { label: 'Receita líquida', value: formatBrlCents(sale.netRevenueAmountCents, 'Sem dado') },
                    { label: 'Custo', value: formatBrlCents(sale.totalCostCents, 'Sem dado') },
                    { label: 'Lucro', value: sale.profitCents === null ? 'Sem dado' : formatProfit(sale.profitCents), note: describeProfitGap(sale.costCompleteness, sale.unknownCostItemCount, sale.itemCount) ??
                      (margin === null ? undefined : `Margem ${margin.toLocaleString('pt-BR')}%`) },
                  ]} />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <h2 className={BLOCK_TITLE}>A receber do cliente</h2>
                  <StatStrip items={[
                    { label: 'Sinal já creditado', value: formatBrlCents(sale.carriedReservationDepositCents, 'Sem dado'), note: sale.carriedReservationDepositCents > 0 ? 'Entrou nas datas originais' : undefined },
                    { label: 'Recebido nesta venda', value: formatBrlCents(sale.directReceiptsGrossCents, 'Sem dado') },
                    { label: 'Quitado', value: formatBrlCents(sale.totalReceivableSettledCents, 'Sem dado') },
                    { label: 'Saldo a receber', value: formatBrlCents(sale.receivableRemainingCents, 'Sem dado'), note: sale.nextDueDate && sale.receivableRemainingCents > 0
                      ? `Próxima previsão: ${formatIsoDatePtBr(sale.nextDueDate)}`
                      : undefined },
                  ]} />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <h2 className={BLOCK_TITLE}>Caixa efetivo</h2>
                  <StatStrip items={[
                    { label: 'Entradas líquidas', value: formatBrlCents(sale.totalCashCollectedCents, 'Sem dado'), note: 'Sinal creditado e recebimentos' },
                    { label: 'Taxa e frete descontados do pagamento', value: formatBrlCents(sale.chargesWithheldTotalCents, 'Sem dado') },
                    { label: 'Taxa e frete pagos à parte', value: formatBrlCents(sale.chargesPaidSeparatelyTotalCents, 'Sem dado') },
                    { label: 'Efeito no caixa', value: formatBrlCents(sale.netCashEffectCents, 'Sem dado') },
                  ]} />
                </div>
              </div>

              {onOpenFinance ? (
                <button type="button" onClick={onOpenFinance} className={`${SECONDARY_BUTTON} self-start`}>
                  Ver caixa no Financeiro
                </button>
              ) : null}
              <Panel compact
                id="titulo-unidades-vendidas"
                title={`Unidades (${detail.lines.length})`}
                note="Valores rateados em centavos pelo servidor, com a origem de cada unidade."
              >
                <DataTable label="Unidades da venda" rows={detail.lines} rowKey={(line) => line.id}
                  openRow={onOpenInventoryItem ? (line) => ({
                    label: `Ver no estoque: ${line.sku}`,
                    onClick: () => onOpenInventoryItem(line.itemId),
                  }) : undefined}
                  columns={[
                    { label: 'Unidade', cell: (line) => (
                      <RecordValue note={`${line.category} · ${ITEM_CONDITION_LABELS[line.condition]} · Origem: ${line.originAcquisitionTitle ?? 'sem compra vinculada'}`}>
                        {line.sku} · {line.title}
                      </RecordValue>
                    ) },
                    { label: 'Cobrado', numeric: true, cell: (line) => formatBrlCents(line.chargedAmountCents, 'Sem dado') },
                    { label: 'Receita líquida', numeric: true, cell: (line) => formatBrlCents(line.netRevenueAmountCents, 'Sem dado') },
                    { label: 'Custo', numeric: true, cell: (line) => (
                      <RecordValue note={SALE_LINE_COST_ORIGIN_LABELS[line.costOrigin]}>
                        {formatBrlCents(line.totalCostCents, 'Sem dado')}
                      </RecordValue>
                    ) },
                    { label: 'Lucro', numeric: true, cell: (line) => formatBrlCents(line.profitCents, 'Sem dado') },
                  ]}
                  rowActions={(line) => (
                    <SaleLineActions line={line} onOpenAcquisition={onOpenAcquisition} onOpenExchange={onOpenExchange} />
                  )}
                />
              </Panel>
            </div>
          </Disclosure>
          <DocumentsBlock companyId={companyId} link={{ type: 'sale', id: saleId }}
            initialMonth={`${sale.competenceYear}-${String(sale.competenceMonth).padStart(2, '0')}`} />
        </>
      ) : null}
    </div>
  )
}

function SaleLineActions({
  line,
  onOpenAcquisition,
  onOpenExchange,
}: {
  readonly line: SaleLineItem
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold text-[var(--hm-text)]">
          Composição e origem de {line.sku}
        </summary>
        <dl className="grid gap-2 sm:grid-cols-2">
          <Fact label="Antes do desconto" value={formatBrlCents(line.grossAmountCents)} />
          <Fact label="Desconto" value={formatBrlCents(line.discountAmountCents)} />
          <Fact label="Taxa" value={formatBrlCents(line.feeAmountCents)} />
          <Fact label="Frete" value={formatBrlCents(line.sellerFreightAmountCents)} />
          <Fact label="Custo de entrada" value={formatBrlCents(line.allocatedCostCents, 'Desconhecido')} />
          <Fact
            label="Custo direto"
            value={formatBrlCents(line.directCostCents)}
            note={plural(line.directCostEntryCount, 'lançamento', 'lançamentos')}
          />
          <Fact label="Anunciado (referência)" value={formatBrlCents(line.listedPriceCents, 'Não informado')} />
          <Fact label="Entrada no estoque" value={formatIsoDatePtBr(line.itemEntryDate)} />
          <Fact
            label="Mês da compra"
            value={formatIsoDatePtBr(line.originAcquisitionCompetenceDate)}
          />
          <Fact
            label="Mês da venda"
            value={formatCompetence(line.competenceYear, line.competenceMonth)}
          />
        </dl>
      </details>
      <div className="flex flex-wrap gap-2">
        {line.originAcquisitionId && onOpenAcquisition ? (
          <button
            type="button"
            onClick={() => onOpenAcquisition(line.originAcquisitionId!)}
            aria-label={`Ver compra de origem de ${line.sku}`}
            className={SECONDARY_BUTTON}
          >
            Ver compra
          </button>
        ) : null}
        {line.originExchangeId && onOpenExchange ? (
          <button
            type="button"
            onClick={() => onOpenExchange(line.originExchangeId!)}
            aria-label={`Ver troca de origem de ${line.sku}`}
            className={SECONDARY_BUTTON}
          >
            Ver troca de origem
          </button>
        ) : null}
      </div>
    </div>
  )
}
