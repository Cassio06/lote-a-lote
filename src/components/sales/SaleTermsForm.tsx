import { FieldIssueMessage } from '../reservations/reservationUi'
import { SaleInvoiceField } from './SaleInvoiceField'
import type { FormEvent } from 'react'
import { formatBrlCents, formatCentsForInput } from '../../domain/acquisitions'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import { SALE_CHANNEL_OPTIONS, type SaleChannel } from '../../domain/sales'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { PlusIcon, TrashIcon } from '../Icons'
import { Notice, Panel, PaymentMethodField, TextField } from '../reservations/reservationUi'
import {
  distributeTotal,
  readCents,
  type InstallmentDraft,
  type SaleDraft,
  type SaleUnit,
  type SettlementDraft,
} from './saleDraft'

export const SALE_FORM_ID = 'sale-terms-form'
export const SALE_ERROR_ID = 'sale-form-error'

interface SaleTermsFormProps {
  readonly draft: SaleDraft
  readonly onChange: (patch: Partial<SaleDraft>) => void
  readonly units: readonly SaleUnit[]
  readonly businessDate: string | null
  /** Preenchido somente na conversão de reserva. */
  readonly reservation: {
    readonly agreedAmountCents: MoneyCents
    readonly customerName: string | null
    readonly customerContact: string | null
  } | null
  readonly errorFieldId: string | null
  readonly onSubmit: (event: FormEvent) => void
  readonly onAddInstallment: () => void
  readonly onRemoveUnit?: (itemId: string) => void
}

export function SaleTermsForm({
  draft,
  onChange,
  units,
  businessDate,
  reservation,
  errorFieldId,
  onSubmit,
  onAddInstallment,
  onRemoveUnit,
}: SaleTermsFormProps) {
  const field = (id: string) => ({
    id,
    invalid: errorFieldId === id,
    describedBy: SALE_ERROR_ID,
  })
  const fee = readCents(draft.fee, 0) ?? 0
  const freight = readCents(draft.freight, 0) ?? 0

  function setGross(itemId: string, value: string) {
    onChange({ gross: { ...draft.gross, [itemId]: value } })
  }

  function distribute(totalCents: MoneyCents) {
    const parts = distributeTotal(totalCents, units)
    const gross = { ...draft.gross }
    for (const [itemId, value] of parts) {
      gross[itemId] = formatCentsForInput(value)
    }
    onChange({ gross })
  }

  function updateInstallment(key: number, patch: Partial<InstallmentDraft>) {
    onChange({
      installments: draft.installments.map((item) =>
        item.key === key ? { ...item, ...patch } : item,
      ),
    })
  }

  const kitTotal = readCents(draft.kitTotal)

  return (
    <form
      id={SALE_FORM_ID}
      noValidate
      onSubmit={onSubmit}
      className="flex flex-col gap-6"
    >
      <Panel compact embedded
        id="titulo-precos-venda"
        title="Preço por unidade"
        note="Desconto, taxa e frete são divididos entre as peças."
      >
        {units.length === 0 ? <Notice>Selecione ao menos uma unidade para informar preços.</Notice> : null}

        {reservation ? (
          <button
            type="button"
            onClick={() => distribute(reservation.agreedAmountCents)}
            className={`${SECONDARY_BUTTON} self-start`}
          >
            Usar valor combinado ({formatBrlCents(reservation.agreedAmountCents)})
          </button>
        ) : null}

        {units.length > 1 ? (
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
            <TextField
              id="sale-kit-total"
              label="Total do kit (R$, opcional)"
              inputMode="decimal"
              value={draft.kitTotal}
              onChange={(kitTotal) => onChange({ kitTotal })}
            />
            <button
              type="button"
              disabled={kitTotal === null}
              onClick={() => kitTotal !== null && distribute(kitTotal)}
              className={SECONDARY_BUTTON}
            >
              Distribuir entre as unidades
            </button>
          </div>
        ) : null}

        <ul aria-label="Preço por unidade" className="flex flex-col gap-2.5">
          {units.map((unit) => (
            <li key={unit.itemId} className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3">
              <div className="min-w-0">
                <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                  {unit.sku} · {unit.title}
                </p>
                <p className="text-xs break-words tabular-nums text-[var(--hm-text-secondary)]">
                  Anúncio: {formatBrlCents(unit.listedPriceCents, 'não informado')} · Custo:{' '}
                  {unit.allocatedCostCents === null
                    ? 'desconhecido'
                    : formatBrlCents(parseMoneyCents(unit.allocatedCostCents + unit.directCostCents))}
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 basis-40">
                  <TextField
                    {...field(`sale-gross-${unit.itemId}`)}
                    label={`Valor de venda de ${unit.sku} (R$)`}
                    inputMode="decimal"
                    value={draft.gross[unit.itemId] ?? ''}
                    onChange={(value) => setGross(unit.itemId, value)}
                  />
                </div>
                {unit.listedPriceCents !== null && unit.listedPriceCents > 0 ? (
                  <button
                    type="button"
                    aria-label={`Usar anúncio de ${unit.sku}`}
                    onClick={() => setGross(unit.itemId, formatCentsForInput(unit.listedPriceCents))}
                    className={SECONDARY_BUTTON}
                  >
                    Usar anúncio
                  </button>
                ) : null}
                {onRemoveUnit ? (
                  <button
                    type="button"
                    aria-label={`Remover ${unit.sku} da venda`}
                    onClick={() => onRemoveUnit(unit.itemId)}
                    className={SECONDARY_BUTTON}
                  >
                    <TrashIcon className="h-4 w-4 shrink-0" />
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel compact embedded
        id="titulo-entrega-valores"
        title="Entrega, desconto, taxa e frete"
        note="A venda entra no mês da entrega. Taxa e frete pagos pela loja reduzem o valor que sobra."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            {...field('sale-delivery-date')}
            label="Data da entrega ou saída"
            type="date"
            max={businessDate ?? undefined}
            value={draft.deliveryDate ?? businessDate ?? ''}
            onChange={(deliveryDate) => onChange({ deliveryDate })}
          />
          <SaleInvoiceField issued={draft.invoiceIssued} onChange={invoiceIssued => onChange({ invoiceIssued })} />
          <TextField
            {...field('sale-discount')}
            label="Desconto (R$)"
            inputMode="decimal"
            value={draft.discount}
            onChange={(discount) => onChange({ discount })}
          />
          <TextField
            {...field('sale-fee')}
            label="Taxa de venda (R$)"
            inputMode="decimal"
            value={draft.fee}
            onChange={(value) => onChange({ fee: value })}
          />
          <TextField
            {...field('sale-freight')}
            label="Frete pago pela loja (R$)"
            inputMode="decimal"
            value={draft.freight}
            onChange={(value) => onChange({ freight: value })}
          />
          {fee > 0 ? (
            <>
              <TextField
                id="sale-fee-counterparty"
                label="Quem cobra a taxa (opcional)"
                maxLength={120}
                value={draft.feeCounterparty}
                onChange={(feeCounterparty) => onChange({ feeCounterparty })}
              />
              <TextField
                {...field('sale-fee-due')}
                label="Vencimento da taxa (opcional)"
                type="date"
                value={draft.feeDueDate}
                onChange={(feeDueDate) => onChange({ feeDueDate })}
              />
            </>
          ) : null}
          {freight > 0 ? (
            <>
              <TextField
                id="sale-freight-counterparty"
                label="Quem faz o frete (opcional)"
                maxLength={120}
                value={draft.freightCounterparty}
                onChange={(freightCounterparty) => onChange({ freightCounterparty })}
              />
              <TextField
                {...field('sale-freight-due')}
                label="Vencimento do frete (opcional)"
                type="date"
                value={draft.freightDueDate}
                onChange={(freightDueDate) => onChange({ freightDueDate })}
              />
            </>
          ) : null}
        </div>
      </Panel>

      <Panel compact embedded id="titulo-cliente-venda" title="Cliente e canal" note="Tudo opcional.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            id="sale-customer"
            label="Cliente"
            maxLength={120}
            value={draft.customerName ?? reservation?.customerName ?? ''}
            onChange={(customerName) => onChange({ customerName })}
          />
          <TextField
            id="sale-contact"
            label="Contato"
            maxLength={120}
            value={draft.customerContact ?? reservation?.customerContact ?? ''}
            onChange={(customerContact) => onChange({ customerContact })}
          />
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="sale-channel" className={FIELD_LABEL}>
              Canal de venda
            </label>
            <select
              id="sale-channel"
              value={draft.salesChannel}
              onChange={(event) => onChange({ salesChannel: event.target.value as SaleChannel | '' })}
              className={FIELD}
            >
              <option value="">Não informado</option>
              {SALE_CHANNEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <TextField
            id="sale-channel-note"
            label="Detalhe do canal"
            maxLength={120}
            value={draft.salesChannelNote}
            onChange={(salesChannelNote) => onChange({ salesChannelNote })}
          />
        </div>
        <TextField
          id="sale-notes"
          label="Observações"
          maxLength={240}
          value={draft.notes}
          onChange={(notes) => onChange({ notes })}
        />
      </Panel>

      <Panel compact embedded
        id="titulo-previsoes-venda"
        title="Previsões de recebimento"
        note="Informe quando o cliente vai pagar. O dinheiro só entra no caixa quando você registrar o recebimento."
      >
        {draft.installments.map((installment, index) => (
          <div
            key={installment.key}
            role="group"
            aria-label={`Previsão ${index + 1}`}
            className="hm-surface-subtle grid grid-cols-1 items-end gap-3 rounded-xl p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
          >
            <TextField
              {...field(`sale-installment-amount-${installment.key}`)}
              label="Valor previsto (R$)"
              inputMode="decimal"
              value={installment.amount}
              onChange={(amount) => updateInstallment(installment.key, { amount })}
            />
            <TextField
              {...field(`sale-installment-date-${installment.key}`)}
              label="Vencimento"
              type="date"
              value={installment.dueDate}
              onChange={(dueDate) => updateInstallment(installment.key, { dueDate })}
            />
            <TextField
              id={`sale-installment-label-${installment.key}`}
              label="Descrição (opcional)"
              maxLength={80}
              value={installment.label}
              onChange={(label) => updateInstallment(installment.key, { label })}
            />
            <button
              type="button"
              aria-label={`Remover previsão ${index + 1}`}
              onClick={() =>
                onChange({
                  installments: draft.installments.filter((item) => item.key !== installment.key),
                  receiptInstallment:
                    draft.receiptInstallment === String(installment.key)
                      ? ''
                      : draft.receiptInstallment,
                })
              }
              className={SECONDARY_BUTTON}
            >
              <TrashIcon className="h-4 w-4 shrink-0" />
            </button>
          </div>
        ))}
        <button
          type="button"
          id="sale-add-installment"
          aria-describedby={errorFieldId === 'sale-add-installment' ? 'sale-add-installment-error' : undefined}
          onClick={onAddInstallment}
          className={`${SECONDARY_BUTTON} self-start`}
        >
          <PlusIcon className="h-4 w-4 shrink-0" />
          <span>Adicionar previsão</span>
        </button>
        <FieldIssueMessage fieldId="sale-add-installment" />
      </Panel>

      <Panel compact embedded
        id="titulo-recebimento-venda"
        title="Recebimento agora"
        note="Só o que já entrou. A data é a do caixa, não a da entrega."
      >
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-[var(--hm-text)]">
          <input
            type="checkbox"
            checked={draft.hasReceipt}
            onChange={(event) => onChange({ hasReceipt: event.target.checked })}
            className="h-5 w-5 shrink-0 accent-[var(--hm-action)]"
          />
          Já recebi um valor do cliente
        </label>
        {draft.hasReceipt ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              {...field('sale-receipt-amount')}
              label="Valor pago pelo cliente (R$)"
              inputMode="decimal"
              value={draft.receiptAmount}
              onChange={(receiptAmount) => onChange({ receiptAmount })}
            />
            <TextField
              {...field('sale-receipt-date')}
              label="Data em que entrou"
              type="date"
              max={businessDate ?? undefined}
              value={draft.receiptDate ?? businessDate ?? ''}
              onChange={(receiptDate) => onChange({ receiptDate })}
            />
            {fee > 0 ? (
              <TextField
                {...field('sale-receipt-fee')}
                label="Taxa descontada deste pagamento (R$)"
                inputMode="decimal"
                value={draft.receiptWithheldFee}
                onChange={(receiptWithheldFee) => onChange({ receiptWithheldFee })}
              />
            ) : null}
            {freight > 0 ? (
              <TextField
                {...field('sale-receipt-freight')}
                label="Frete descontado deste pagamento (R$)"
                inputMode="decimal"
                value={draft.receiptWithheldFreight}
                onChange={(receiptWithheldFreight) => onChange({ receiptWithheldFreight })}
              />
            ) : null}
            <PaymentMethodField
              id="sale-receipt-method"
              value={draft.receiptMethod}
              onChange={(receiptMethod) => onChange({ receiptMethod })}
            />
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="sale-receipt-installment" className={FIELD_LABEL}>
                Vincular a uma previsão
              </label>
              <select
                id="sale-receipt-installment"
                value={draft.receiptInstallment}
                onChange={(event) => onChange({ receiptInstallment: event.target.value })}
                aria-invalid={errorFieldId === 'sale-receipt-installment' || undefined}
                aria-describedby={errorFieldId === 'sale-receipt-installment' ? 'sale-receipt-installment-error' : undefined}
                className={FIELD}
              >
                <option value="">Não vincular</option>
                {draft.installments.map((installment, index) => (
                  <option key={installment.key} value={String(installment.key)}>
                    Previsão {index + 1}
                    {installment.amount ? ` · R$ ${installment.amount}` : ''}
                  </option>
                ))}
              </select>
              <FieldIssueMessage fieldId="sale-receipt-installment" />
            </div>
          </div>
        ) : null}
      </Panel>

      {fee > 0 || freight > 0 ? (
        <Panel compact embedded
          id="titulo-encargos-pagos"
          title="Taxa e frete já pagos à parte"
          note="Marque apenas o que saiu do caixa à parte. O que foi descontado do pagamento não é pago de novo."
        >
          {fee > 0 ? (
            <SettlementFields
              prefix="sale-fee-paid"
              label="Já paguei a taxa em separado"
              value={draft.feeSettlement}
              businessDate={businessDate}
              field={field}
              onChange={(feeSettlement) => onChange({ feeSettlement })}
            />
          ) : null}
          {freight > 0 ? (
            <SettlementFields
              prefix="sale-freight-paid"
              label="Já paguei o frete em separado"
              value={draft.freightSettlement}
              businessDate={businessDate}
              field={field}
              onChange={(freightSettlement) => onChange({ freightSettlement })}
            />
          ) : null}
        </Panel>
      ) : null}
    </form>
  )
}

function SettlementFields({
  prefix,
  label,
  value,
  businessDate,
  field,
  onChange,
}: {
  readonly prefix: string
  readonly label: string
  readonly value: SettlementDraft
  readonly businessDate: string | null
  readonly field: (id: string) => { id: string; invalid: boolean; describedBy: string }
  readonly onChange: (value: SettlementDraft) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-[var(--hm-text)]">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
          className="h-5 w-5 shrink-0 accent-[var(--hm-action)]"
        />
        {label}
      </label>
      {value.enabled ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <TextField
            {...field(`${prefix}-amount`)}
            label={prefix === 'sale-fee-paid' ? 'Taxa paga (R$)' : 'Frete pago (R$)'}
            inputMode="decimal"
            value={value.amount}
            onChange={(amount) => onChange({ ...value, amount })}
          />
          <TextField
            {...field(`${prefix}-date`)}
            label={prefix === 'sale-fee-paid' ? 'Data do pagamento da taxa' : 'Data do pagamento do frete'}
            type="date"
            max={businessDate ?? undefined}
            value={value.date ?? businessDate ?? ''}
            onChange={(date) => onChange({ ...value, date })}
          />
          <PaymentMethodField
            id={`${prefix}-method`}
            value={value.method}
            onChange={(method) => onChange({ ...value, method })}
          />
        </div>
      ) : null}
    </div>
  )
}
