import type { StockCapitalBucketSummary } from '../../alerts/types'
import type { Bi04FinanceSection, Bi04StockAndAlertsSection } from '../../analytics'
import { Card, EmptyNote } from '../analytics/analyticsUi'
import {
  aggregateFigure,
  countText,
  formatDay,
  optionalMoneyFigure,
  plural,
  positionFigure,
  reasonText,
} from './dashboardModel'
import { DrillLink, Fact, FigureValue, MUTED, ScopeNote, TILE, type Navigate } from './dashboardUi'

/** Fluxo na janela de caixa e compromissos na posição. Nada aqui é lucro. */
export function CashPanel({
  finance,
  onNavigate,
}: {
  readonly finance: Bi04FinanceSection
  readonly onNavigate: Navigate
}) {
  const { cashWindowFlow: flow, commitments, drillDowns } = finance
  return (
    <Card
      id="hm-dash-cash"
      title="Caixa e compromissos"
      description={`Fluxo por data efetiva de ${formatDay(flow.window.startDate)} a ${formatDay(flow.window.endDate)}; saldos em ${formatDay(commitments.positionDate)}.`}
    >
      <ScopeNote scope={flow.filterScope} />
      {flow.status === 'available' ? (
        <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
          <Fact label="Fluxo líquido na janela" figure={optionalMoneyFigure(flow.netCashFlowCents, flow.reason)} hint={flow.entryCount === 0 ? 'Nenhum lançamento na janela' : plural(flow.entryCount ?? 0, 'lançamento', 'lançamentos')} />
          <Fact label="Entradas" figure={optionalMoneyFigure(flow.inflowsCents, flow.reason)} />
          <Fact label="Saídas" figure={optionalMoneyFigure(flow.outflowsCents, flow.reason)} />
        </dl>
      ) : (
        <EmptyNote>Fluxo de caixa indisponível: {reasonText(flow.reason)}.</EmptyNote>
      )}
      <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
        <Fact
          label="Encargos de venda em aberto"
          figure={positionFigure(commitments.saleChargesOpen)}
          hint={commitments.saleChargesPendingCount === null ? null : plural(commitments.saleChargesPendingCount, 'venda', 'vendas')}
        />
        <Fact
          label="Sinais devolvíveis"
          figure={positionFigure(commitments.refundableReservationDeposits)}
          hint={commitments.openReservationCount === null ? null : plural(commitments.openReservationCount, 'reserva aberta', 'reservas abertas')}
        />
        <Fact
          label="Saldo a receber em reservas (previsão)"
          figure={optionalMoneyFigure(commitments.reservationAgreedRemainingForecastCents, commitments.refundableReservationDeposits.status === 'unavailable' ? commitments.refundableReservationDeposits.reason : null)}
          hint="Acordado e ainda não recebido: não é recebível nem caixa"
        />
      </dl>
      <div className="flex flex-wrap items-start gap-2">
        <DrillLink link={drillDowns.cash} onNavigate={onNavigate} />
        <DrillLink link={drillDowns.payables} onNavigate={onNavigate} />
        <DrillLink link={drillDowns.receivables} onNavigate={onNavigate} />
        <DrillLink link={drillDowns.reservations} onNavigate={onNavigate} />
      </div>
    </Card>
  )
}

function Bucket({ label, bucket }: { readonly label: string; readonly bucket: StockCapitalBucketSummary }) {
  return (
    <li className={TILE}>
      <span className="text-xs font-semibold text-[var(--hm-text-secondary)]">
        {label} · {plural(bucket.itemCount, 'peça', 'peças')}
      </span>
      <FigureValue figure={aggregateFigure(bucket.costCapital, null)} />
      <span className={MUTED}>a custo</span>
    </li>
  )
}

export function StockPanel({
  stock,
  onNavigate,
}: {
  readonly stock: Bi04StockAndAlertsSection
  readonly onNavigate: Navigate
}) {
  const { alerts, stalledCapital } = stock
  return (
    <Card
      id="hm-dash-stock"
      title="Estoque e capital parado"
      description={`Posição em ${formatDay(stock.positionDate)}. Custo e preço anunciado são bases separadas.`}
    >
      <ScopeNote scope={stock.filterScope} />
      {stock.status === 'unavailable' ? (
        <EmptyNote>Estoque indisponível: {reasonText(stock.unavailableReason)}.</EmptyNote>
      ) : (
        <>
          <p className="text-sm break-words text-[var(--hm-text)]">
            Peças físicas: <strong>{countText(stock.physicalUnitCount)}</strong> · disponíveis: <strong>{countText(stock.availableUnitCount)}</strong> · sem custo:{' '}
            <strong>{countText(stock.costMissingCount)}</strong> · sem preço: <strong>{countText(stock.priceMissingCount)}</strong> · sem idade apurada:{' '}
            <strong>{countText(stock.ageUnavailableCount)}</strong>
          </p>
          <dl className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
            <Fact label="Preço anunciado" figure={aggregateFigure(stock.listedSaleValue, stock.unavailableReason ?? 'source_unavailable')} hint="Não é receita nem valor de venda confirmado" />
            <Fact label="Estimativa confirmada de liquidação" figure={positionFigure(stock.confirmedLiquidationEstimate)} />
          </dl>
          {stalledCapital ? (
            <ul aria-label="Capital parado por faixa" className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2">
              <Bucket label="Atenção ou mais" bucket={stalledCapital.attentionOrOlder} />
              <Bucket label="Parado ou crítico" bucket={stalledCapital.stalledOrCritical} />
              <Bucket label="Só crítico" bucket={stalledCapital.criticalOnly} />
              <Bucket label="Suspensos (reserva ou manutenção)" bucket={stalledCapital.suspendedByStatus} />
            </ul>
          ) : (
            <EmptyNote>Capital parado indisponível: o relatório de idade do estoque não respondeu.</EmptyNote>
          )}
          {alerts ? (
            <p className="text-sm break-words text-[var(--hm-text)]">
              Alertas na fila: <strong>{alerts.actionableCount}</strong> ({alerts.actionableByBand.critical} críticos) · suspensos:{' '}
              <strong>{alerts.suspendedCount}</strong> · adiados: <strong>{alerts.snoozedCount}</strong>
            </p>
          ) : (
            <p className={MUTED}>Fila de alertas indisponível nesta consulta.</p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <DrillLink link={stock.drillDowns.stock} onNavigate={onNavigate} />
        <DrillLink link={stock.drillDowns.alerts} onNavigate={onNavigate} />
        <DrillLink link={stock.drillDowns.criticalAlerts} onNavigate={onNavigate} />
      </div>
    </Card>
  )
}
