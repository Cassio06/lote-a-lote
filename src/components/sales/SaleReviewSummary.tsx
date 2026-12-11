import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import {
  SALE_CHANNEL_LABELS,
  SALE_CHARGE_KIND_LABELS,
  SALE_LINE_COST_ORIGIN_LABELS,
  extractSaleCompetence,
  type SalePreviewBreakdown,
} from '../../domain/sales'
import type { SaleCarriedReservationPayment } from '../../sales/types'
import { describeMethod, plural } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact } from '../reservations/reservationUi'
import type { ReviewedSale, SaleUnit } from './saleDraft'
import { describeProfitGap, formatCompetence, formatProfit } from './saleFormat'

interface SaleReviewSummaryProps {
  readonly sale: ReviewedSale
  readonly preview: SalePreviewBreakdown
  readonly units: readonly SaleUnit[]
  readonly receivableAfterCents: MoneyCents
  readonly netDepositCents: MoneyCents
  readonly carriedPayments: readonly SaleCarriedReservationPayment[]
}

const SECTION = 'flex min-w-0 flex-col gap-2'
const HEADING = 'text-sm font-bold text-[var(--hm-text)]'
const NOTE = 'text-xs text-[var(--hm-text-secondary)]'

/** Revisão antes de confirmar: competência, caixa e previsão ficam em blocos separados. */
export function SaleReviewSummary({
  sale,
  preview,
  units,
  receivableAfterCents,
  netDepositCents,
  carriedPayments,
}: SaleReviewSummaryProps) {
  const competence = extractSaleCompetence(sale.deliveryDate)
  const receipt = sale.initialReceipt
  const withheld = (receipt?.withheldFeeCents ?? 0) + (receipt?.withheldFreightCents ?? 0)
  const netIn = receipt ? parseMoneyCents(receipt.grossAmountCents - withheld) : null

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Competência da venda" className={SECTION}>
        <h4 className={HEADING}>
          Resultado por competência {formatCompetence(competence.competenceYear, competence.competenceMonth)}
        </h4>
        <p className={NOTE}>
          Reconhecido pela entrega em {formatIsoDatePtBr(sale.deliveryDate)}. Prévia calculada neste
          aparelho; o servidor confirma os valores.
        </p>
        <dl className={FACTS_GRID}>
          <Fact label="Bruto" value={formatBrlCents(preview.grossAmountCents)} />
          <Fact label="Desconto" value={formatBrlCents(preview.discountAmountCents)} />
          <Fact label="Valor cobrado" value={formatBrlCents(preview.chargedAmountCents)} />
          <Fact label="Taxa" value={formatBrlCents(preview.feeAmountCents)} />
          <Fact label="Frete suportado" value={formatBrlCents(preview.sellerFreightAmountCents)} />
          <Fact label="Receita líquida" value={formatBrlCents(preview.netRevenueAmountCents)} />
          <Fact
            label="Custo"
            value={formatBrlCents(preview.totalCostCents, 'Indisponível')}
          />
          <Fact
            label="Lucro previsto"
            value={formatProfit(preview.profitCents)}
            note={describeProfitGap(preview.costCompleteness, preview.unknownCostItemCount, units.length)}
          />
        </dl>
      </section>

      <section aria-label="Unidades da revisão" className={SECTION}>
        <h4 className={HEADING}>
          {plural(units.length, 'unidade sai', 'unidades saem')} do estoque
        </h4>
        <ul className="flex flex-col gap-2">
          {units.map((unit, index) => {
            const line = preview.lines[index]!
            return (
              <li key={unit.itemId} className="hm-surface flex min-w-0 flex-col gap-2 rounded-lg p-3">
                <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                  {unit.sku} · {unit.title}
                </p>
                <p className={`${NOTE} break-words`}>
                  Origem: {unit.originTitle ?? 'sem compra vinculada'} ·{' '}
                  {SALE_LINE_COST_ORIGIN_LABELS[line.costOrigin]}
                </p>
                <dl className={FACTS_GRID}>
                  <Fact
                    label="Cobrado"
                    value={formatBrlCents(line.chargedAmountCents)}
                    note={`Bruto ${formatBrlCents(line.grossAmountCents)}`}
                  />
                  <Fact label="Encargos rateados" value={formatBrlCents(line.allocatedChargesCents)} />
                  <Fact label="Receita líquida" value={formatBrlCents(line.netRevenueAmountCents)} />
                  <Fact label="Lucro previsto" value={formatProfit(line.profitCents)} />
                </dl>
              </li>
            )
          })}
        </ul>
      </section>

      <section aria-label="Caixa nesta confirmação" className={SECTION}>
        <h4 className={HEADING}>Caixa nesta confirmação</h4>
        {receipt || sale.initialChargeSettlements.length > 0 ? (
          <dl className={FACTS_GRID}>
            {receipt ? (
              <Fact
                label="Entra no caixa"
                value={formatBrlCents(netIn)}
                note={`${formatIsoDatePtBr(receipt.effectiveDate)} · ${describeMethod(receipt.paymentMethod)}${withheld > 0 ? ` · pago ${formatBrlCents(receipt.grossAmountCents)}, retido ${formatBrlCents(parseMoneyCents(withheld))}` : ''}${receipt.installmentSequence ? ` · previsão ${receipt.installmentSequence}` : ''}`}
              />
            ) : null}
            {sale.initialChargeSettlements.map((settlement) => (
              <Fact
                key={settlement.chargeKind}
                label={`Sai do caixa: ${SALE_CHARGE_KIND_LABELS[settlement.chargeKind]}`}
                value={formatBrlCents(settlement.amountCents)}
                note={formatIsoDatePtBr(settlement.effectiveDate)}
              />
            ))}
          </dl>
        ) : (
          <p className={NOTE}>Nada entra nem sai do caixa agora.</p>
        )}
      </section>

      <section aria-label="Recebível e previsões" className={SECTION}>
        <h4 className={HEADING}>Recebível e previsões</h4>
        <dl className={FACTS_GRID}>
          {netDepositCents > 0 ? (
            <Fact
              label="Sinal já creditado"
              value={formatBrlCents(netDepositCents)}
              note="Já está no caixa nas datas originais; não entra de novo"
            />
          ) : null}
          <Fact label="Saldo a receber (prévia)" value={formatBrlCents(receivableAfterCents)} />
        </dl>
        {carriedPayments.length > 0 ? (
          <ul aria-label="Recibos creditados" className={`${NOTE} flex flex-col gap-1 tabular-nums`}>
            {carriedPayments.map((payment) => (
              <li key={payment.reservationPaymentId}>
                {formatBrlCents(payment.netAppliedCents)} recebido em{' '}
                {formatIsoDatePtBr(payment.effectiveDate)} · {describeMethod(payment.paymentMethod)}
                {payment.refundedAmountCents > 0
                  ? ` · devolvido ${formatBrlCents(payment.refundedAmountCents)}`
                  : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {sale.installments.length > 0 ? (
          <>
            <p className={NOTE}>Previsões são planejamento: não movimentam o caixa.</p>
            <ol className="flex flex-col gap-1 text-sm tabular-nums text-[var(--hm-text)]">
              {sale.installments.map((installment, index) => (
                <li key={index} className="break-words">
                  {index + 1}. {formatBrlCents(installment.expectedAmountCents)} em{' '}
                  {formatIsoDatePtBr(installment.dueDate)}
                  {installment.label ? ` · ${installment.label}` : ''}
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className={NOTE}>Nenhuma previsão informada.</p>
        )}
      </section>

      <dl className={FACTS_GRID}>
        <Fact
          label="Cliente"
          value={sale.customerName ?? 'Não informado'}
          note={sale.customerContact ?? undefined}
        />
        <Fact
          label="Canal"
          value={sale.salesChannel ? SALE_CHANNEL_LABELS[sale.salesChannel] : 'Não informado'}
          note={sale.salesChannelNote ?? undefined}
        />
        {sale.feeAmountCents > 0 ? (
          <Fact
            label="Taxa devida a"
            value={sale.feeCounterpartyName ?? 'Não informado'}
            note={sale.feeDueDate ? `Vence em ${formatIsoDatePtBr(sale.feeDueDate)}` : undefined}
          />
        ) : null}
        {sale.sellerFreightAmountCents > 0 ? (
          <Fact
            label="Frete devido a"
            value={sale.sellerFreightCounterpartyName ?? 'Não informado'}
            note={
              sale.sellerFreightDueDate
                ? `Vence em ${formatIsoDatePtBr(sale.sellerFreightDueDate)}`
                : undefined
            }
          />
        ) : null}
        <Fact label="Observações" value={sale.notes ?? 'Nenhuma'} />
      </dl>
    </div>
  )
}
