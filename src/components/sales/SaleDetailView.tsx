import { useEffect, useRef, useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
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
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import type { PendingSaleController, PendingSaleSnapshot } from './pendingSaleController'
import { SaleChargeForm } from './SaleChargeForm'
import { describeProfitGap, formatCompetence, formatProfit } from './saleFormat'
import { SaleWarranty } from './Warranties'
import { SaleReceiptForm } from './SaleReceiptForm'
import { ActionBar, ChargeBadge, OriginBadge, ReadError, ReceivableBadge, SummaryItem } from './saleUi'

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

const ITEM = 'hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5'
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
      headingRef.current?.focus()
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
  const openCharge = detail?.charges.find((charge) => charge.remainingAmountCents > 0)
  const formProps = detail
    ? { companyId, detail, controller, snapshot, outdated, onClose: closeAction }
    : null
  const margin = sale
    ? computeSaleMarginPercent(sale.profitCents, sale.netRevenueAmountCents)
    : null

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>{backLabel}</span>
        </button>
        <button type="button" onClick={reload} disabled={reloading} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{reloading && detail ? 'Atualizando...' : 'Atualizar'}</span>
        </button>
      </div>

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
          <section
            aria-labelledby="titulo-detalhe-venda"
            className="hm-surface flex flex-col gap-5 rounded-2xl p-4 sm:p-6"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <OriginBadge origin={sale.originKind} />
                <ReceivableBadge
                  status={sale.receivableStatus}
                  overdue={sale.overdueInstallmentCount > 0}
                />
                <ChargeBadge status={sale.chargeSettlementStatus} />
              </div>
              <h1
                id="titulo-detalhe-venda"
                ref={headingRef}
                tabIndex={-1}
                className="mt-2 text-xl font-bold tracking-tight break-words text-[var(--hm-text)] sm:text-2xl"
              >
                Venda para {sale.customerName ?? 'cliente não informado'}
              </h1>
              {sale.customerContact ? <p className={SMALL}>{sale.customerContact}</p> : null}
              <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
                Entrega em {formatIsoDatePtBr(sale.deliveryDate)} · competência{' '}
                {formatCompetence(sale.competenceYear, sale.competenceMonth)}
              </p>
              <p className="text-xs text-[var(--hm-text-muted)]">
                Data da empresa: {formatIsoDatePtBr(detail.businessDate)} ({detail.timezone})
                {sale.salesChannel ? ` · Canal: ${SALE_CHANNEL_LABELS[sale.salesChannel]}` : ''}
                {sale.salesChannelNote ? ` (${sale.salesChannelNote})` : ''}
              </p>
              {sale.notes ? <p className={`mt-1 ${SMALL}`}>{sale.notes}</p> : null}
            </div>

            <div className="flex flex-col gap-2">
              <h2 className={BLOCK_TITLE}>Resultado por competência</h2>
              <dl className={FACTS_GRID}>
                <Fact label="Bruto" value={formatBrlCents(sale.grossAmountCents)} />
                <Fact label="Desconto" value={formatBrlCents(sale.discountAmountCents)} />
                <Fact label="Valor cobrado" value={formatBrlCents(sale.chargedAmountCents)} />
                <Fact label="Taxa" value={formatBrlCents(sale.feeAmountCents)} />
                <Fact label="Frete suportado" value={formatBrlCents(sale.sellerFreightAmountCents)} />
                <Fact label="Receita líquida" value={formatBrlCents(sale.netRevenueAmountCents)} />
                <Fact
                  label="Custo"
                  value={formatBrlCents(sale.totalCostCents, 'Indisponível')}
                />
                <Fact
                  label="Lucro"
                  value={formatProfit(sale.profitCents)}
                  note={
                    describeProfitGap(sale.costCompleteness, sale.unknownCostItemCount, sale.itemCount) ??
                    (margin === null ? undefined : `Margem ${margin.toLocaleString('pt-BR')}%`)
                  }
                />
              </dl>
            </div>

            <div className="flex flex-col gap-2">
              <h2 className={BLOCK_TITLE}>Recebível do cliente</h2>
              <dl className={FACTS_GRID}>
                <Fact
                  label="Sinal já creditado"
                  value={formatBrlCents(sale.carriedReservationDepositCents)}
                  note={sale.carriedReservationDepositCents > 0 ? 'Entrou nas datas originais' : undefined}
                />
                <Fact label="Recebido nesta venda" value={formatBrlCents(sale.directReceiptsGrossCents)} />
                <Fact label="Quitado" value={formatBrlCents(sale.totalReceivableSettledCents)} />
                <Fact
                  label="Saldo a receber"
                  value={formatBrlCents(sale.receivableRemainingCents)}
                  note={
                    sale.nextDueDate && sale.receivableRemainingCents > 0
                      ? `Próxima previsão: ${formatIsoDatePtBr(sale.nextDueDate)}`
                      : undefined
                  }
                />
              </dl>
            </div>

            <div className="flex flex-col gap-2">
              <h2 className={BLOCK_TITLE}>Caixa efetivo</h2>
              <dl className={FACTS_GRID}>
                <Fact
                  label="Entradas líquidas"
                  value={formatBrlCents(sale.totalCashCollectedCents)}
                  note="Sinal creditado e recebimentos"
                />
                <Fact label="Retido na fonte" value={formatBrlCents(sale.chargesWithheldTotalCents)} />
                <Fact
                  label="Encargos pagos à parte"
                  value={formatBrlCents(sale.chargesPaidSeparatelyTotalCents)}
                />
                <Fact label="Efeito no caixa" value={formatBrlCents(sale.netCashEffectCents)} />
              </dl>
            </div>

            {onOpenFinance ? (
              <button type="button" onClick={onOpenFinance} className={`${SECONDARY_BUTTON} self-start`}>
                Ver caixa no Financeiro
              </button>
            ) : null}
          </section>

          {formProps && mode?.kind === 'receipt' && sale.receivableRemainingCents > 0 ? (
            <SaleReceiptForm key="receipt" {...formProps} />
          ) : null}
          {formProps && mode?.kind === 'charge' ? (
            <SaleChargeForm key={mode.chargeId} {...formProps} initialChargeId={mode.chargeId} />
          ) : null}

          <Panel
            id="titulo-unidades-vendidas"
            title={`Unidades (${detail.lines.length})`}
            note="Valores rateados em centavos pelo servidor, com a origem de cada unidade."
          >
            <ul className="flex flex-col gap-2.5">
              {detail.lines.map((line) => (
                <SaleLine
                  key={line.id}
                  line={line}
                  onOpenInventoryItem={onOpenInventoryItem}
                  onOpenAcquisition={onOpenAcquisition}
                  onOpenExchange={onOpenExchange}
                />
              ))}
            </ul>
          </Panel>

          {service.queryWarranties && service.recordWarranty && (
            <SaleWarranty key={requestKey} companyId={companyId} service={service} controller={controller}
              detail={detail} locked={locked || outdated || mode !== null || adjustmentOpen} onRefresh={reload}
              onFlowOpenChange={setWarrantyOpen} />
          )}

          {detail.conversionSource ? (
            <Panel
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
              <ul aria-label="Recibos da reserva" className="flex flex-col gap-2.5">
                {detail.carriedReservationPayments.map((payment) => (
                  <li key={payment.reservationPaymentId} className={`${ITEM} tabular-nums`}>
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                      {formatBrlCents(payment.netAppliedCents)} creditado · recebido em{' '}
                      {formatIsoDatePtBr(payment.effectiveDate)}
                    </p>
                    <p className={SMALL}>
                      {describeMethod(payment.paymentMethod)} ·{' '}
                      {RECONCILIATION_STATUS_LABELS[payment.reconciliationStatus]} · original{' '}
                      {formatBrlCents(payment.originalAmountCents)}
                      {payment.refundedAmountCents > 0
                        ? `, devolvido ${formatBrlCents(payment.refundedAmountCents)}`
                        : ''}
                    </p>
                    <p className={CASH_ID}>Entrada de caixa: {payment.cashEntryId}</p>
                  </li>
                ))}
              </ul>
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

          <Panel
            id="titulo-previsoes-detalhe"
            title={`Previsões (${detail.installments.length})`}
            note="Planejamento e vencimentos. Não movimentam o caixa."
          >
            {detail.installments.length === 0 ? (
              <Notice>Nenhuma previsão informada.</Notice>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {detail.installments.map((installment) => (
                  <li key={installment.id} className={ITEM}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm font-bold break-words text-[var(--hm-text)]">
                        {installment.sequenceNumber}. {installment.label ?? 'Previsão'} · vence em{' '}
                        {formatIsoDatePtBr(installment.dueDate)}
                      </p>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          installment.isOverdue
                            ? 'hm-badge-attention'
                            : installment.status === 'received'
                              ? 'hm-badge-gain'
                              : 'hm-badge-action'
                        }`}
                      >
                        {SALE_INSTALLMENT_STATUS_LABELS[installment.status]}
                        {installment.isOverdue && installment.status !== 'overdue' ? ' · Vencida' : ''}
                      </span>
                    </div>
                    <dl className="grid grid-cols-3 gap-2">
                      <Fact label="Previsto" value={formatBrlCents(installment.expectedAmountCents)} />
                      <Fact label="Recebido" value={formatBrlCents(installment.receivedAmountCents)} />
                      <Fact label="Falta" value={formatBrlCents(installment.remainingAmountCents)} />
                    </dl>
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          <Panel
            id="titulo-recebimentos-venda"
            title={`Recebimentos (${detail.receipts.length})`}
            note="Cada recebimento tem no máximo uma entrada líquida no caixa."
          >
            {detail.receipts.length === 0 ? (
              <Notice>Nenhum recebimento registrado diretamente nesta venda.</Notice>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {detail.receipts.map((receipt) => (
                  <li key={receipt.id} className={`${ITEM} tabular-nums`}>
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                      {formatBrlCents(receipt.grossAmountCents)} em{' '}
                      {formatIsoDatePtBr(receipt.effectiveDate)} · entrou{' '}
                      {formatBrlCents(receipt.netCashInflowCents)}
                    </p>
                    <p className={SMALL}>
                      Taxa retida {formatBrlCents(receipt.withheldFeeCents)} · frete retido{' '}
                      {formatBrlCents(receipt.withheldFreightCents)}
                    </p>
                    <p className={SMALL}>
                      {describeMethod(receipt.paymentMethod)} ·{' '}
                      {RECONCILIATION_STATUS_LABELS[receipt.reconciliationStatus]}
                      {receipt.notes ? ` · ${receipt.notes}` : ''}
                    </p>
                    <p className={CASH_ID}>
                      {receipt.cashEntryId
                        ? `Entrada de caixa: ${receipt.cashEntryId}`
                        : 'Sem entrada de caixa: valor todo retido'}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          <Panel
            id="titulo-encargos"
            title={`Encargos (${detail.charges.length})`}
            note="Já descontados da receita líquida. O pagamento só afeta o caixa quando acontece."
          >
            {detail.charges.length === 0 ? (
              <Notice>Esta venda não tem taxa nem frete suportado.</Notice>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {detail.charges.map((charge) => (
                  <li key={charge.id} className={ITEM}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm font-bold break-words text-[var(--hm-text)]">
                        {SALE_CHARGE_KIND_LABELS[charge.chargeKind]}
                      </p>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          charge.status === 'settled' ? 'hm-badge-gain' : 'hm-badge-attention'
                        }`}
                      >
                        {SALE_CHARGE_STATUS_LABELS[charge.status]}
                        {charge.isOverdue ? ' · Vencido' : ''}
                      </span>
                    </div>
                    <p className={SMALL}>
                      {charge.counterpartyName ?? 'Favorecido não informado'}
                      {charge.dueDate ? ` · vence em ${formatIsoDatePtBr(charge.dueDate)}` : ''}
                    </p>
                    <dl className={FACTS_GRID}>
                      <Fact label="Valor" value={formatBrlCents(charge.originalAmountCents)} />
                      <Fact label="Retido" value={formatBrlCents(charge.withheldAmountCents)} />
                      <Fact label="Pago à parte" value={formatBrlCents(charge.paidSeparatelyCents)} />
                      <Fact label="Falta" value={formatBrlCents(charge.remainingAmountCents)} />
                    </dl>
                    {charge.remainingAmountCents > 0 ? (
                      <button
                        type="button"
                        id={`liquidar-${charge.id}`}
                        disabled={locked}
                        onClick={(event) =>
                          openAction({ kind: 'charge', chargeId: charge.id }, event.currentTarget)
                        }
                        aria-label={`Liquidar encargo: ${SALE_CHARGE_KIND_LABELS[charge.chargeKind]}`}
                        className={`${SECONDARY_BUTTON} self-start`}
                      >
                        Liquidar
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {detail.chargeSettlements.length > 0 ? (
              <ol aria-label="Liquidações em separado" className="flex flex-col gap-2.5">
                {detail.chargeSettlements.map((settlement) => (
                  <li key={settlement.id} className={`${ITEM} tabular-nums`}>
                    <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                      {formatBrlCents(settlement.amountCents)} em{' '}
                      {formatIsoDatePtBr(settlement.effectiveDate)} ·{' '}
                      {SALE_CHARGE_KIND_LABELS[settlement.chargeKind]}
                    </p>
                    <p className={SMALL}>
                      {describeMethod(settlement.paymentMethod)}
                      {settlement.notes ? ` · ${settlement.notes}` : ''}
                    </p>
                    <p className={CASH_ID}>Saída de caixa: {settlement.cashEntryId}</p>
                  </li>
                ))}
              </ol>
            ) : null}
          </Panel>

          {adjustmentController && adjustmentSnapshot ? (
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
                  : warrantyOpen ? 'Conclua a edição da garantia antes de iniciar um ajuste.' : undefined
              }
              onReloadSale={reload}
              onFlowOpenChange={setAdjustmentOpen}
            />
          ) : null}

          {mode === null && !adjustmentOpen && !warrantyOpen ? (
            <ActionBar
              summary={
                <>
                  <SummaryItem label="A receber" value={formatBrlCents(sale.receivableRemainingCents)} />
                  <SummaryItem label="Encargos a pagar" value={formatBrlCents(sale.chargesRemainingTotalCents)} />
                  <SummaryItem label="Lucro" value={formatProfit(sale.profitCents)} />
                </>
              }
            >
              {sale.receivableRemainingCents > 0 ? (
                <button
                  type="button"
                  id="acao-receber"
                  disabled={locked}
                  onClick={(event) => openAction({ kind: 'receipt' }, event.currentTarget)}
                  className={PRIMARY_BUTTON}
                >
                  Registrar recebimento
                </button>
              ) : null}
              {openCharge ? (
                <button
                  type="button"
                  id="acao-liquidar"
                  disabled={locked}
                  onClick={(event) =>
                    openAction({ kind: 'charge', chargeId: openCharge.id }, event.currentTarget)
                  }
                  className={sale.receivableRemainingCents > 0 ? SECONDARY_BUTTON : PRIMARY_BUTTON}
                >
                  Liquidar encargo
                </button>
              ) : null}
            </ActionBar>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function SaleLine({
  line,
  onOpenInventoryItem,
  onOpenAcquisition,
  onOpenExchange,
}: {
  readonly line: SaleLineItem
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
}) {
  return (
    <li className={ITEM}>
      <div className="min-w-0">
        <p className="text-sm font-bold break-words text-[var(--hm-text)]">
          {line.sku} · {line.title}
        </p>
        <p className={SMALL}>
          {line.category} · {ITEM_CONDITION_LABELS[line.condition]} · Origem:{' '}
          {line.originAcquisitionTitle ?? 'sem compra vinculada'}
        </p>
      </div>
      <dl className={FACTS_GRID}>
        <Fact label="Cobrado" value={formatBrlCents(line.chargedAmountCents)} />
        <Fact label="Receita líquida" value={formatBrlCents(line.netRevenueAmountCents)} />
        <Fact
          label="Custo"
          value={formatBrlCents(line.totalCostCents, 'Desconhecido')}
          note={SALE_LINE_COST_ORIGIN_LABELS[line.costOrigin]}
        />
        <Fact label="Lucro" value={formatProfit(line.profitCents)} />
      </dl>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-xs font-semibold text-[var(--hm-text)]">
          Composição e origem de {line.sku}
        </summary>
        <dl className={FACTS_GRID}>
          <Fact label="Bruto" value={formatBrlCents(line.grossAmountCents)} />
          <Fact label="Desconto" value={formatBrlCents(line.discountAmountCents)} />
          <Fact label="Taxa" value={formatBrlCents(line.feeAmountCents)} />
          <Fact label="Frete" value={formatBrlCents(line.sellerFreightAmountCents)} />
          <Fact label="Custo-base" value={formatBrlCents(line.allocatedCostCents, 'Desconhecido')} />
          <Fact
            label="Custo direto"
            value={formatBrlCents(line.directCostCents)}
            note={plural(line.directCostEntryCount, 'lançamento', 'lançamentos')}
          />
          <Fact label="Anunciado (referência)" value={formatBrlCents(line.listedPriceCents, 'Não informado')} />
          <Fact label="Entrada no estoque" value={formatIsoDatePtBr(line.itemEntryDate)} />
          <Fact
            label="Competência da compra"
            value={formatIsoDatePtBr(line.originAcquisitionCompetenceDate)}
          />
          <Fact
            label="Competência da venda"
            value={formatCompetence(line.competenceYear, line.competenceMonth)}
          />
        </dl>
      </details>
      <div className="flex flex-wrap gap-2">
        {onOpenInventoryItem ? (
          <button
            type="button"
            onClick={() => onOpenInventoryItem(line.itemId)}
            aria-label={`Ver no estoque: ${line.sku}`}
            className={SECONDARY_BUTTON}
          >
            Ver no estoque
          </button>
        ) : null}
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
    </li>
  )
}
