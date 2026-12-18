import type { FormEvent } from 'react'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { TrashIcon } from '../Icons'
import { PaymentMethodField, TextField } from '../reservations/reservationUi'
import { SALE_FORM_ID } from './SaleTermsForm'
import { SaleInvoiceField } from './SaleInvoiceField'
import type { SaleDraft, SaleUnit } from './saleDraft'

export const QUICK_PRICE_ID = 'sale-quick-price'

export function QuickSaleForm({
  price, businessDate, draft, units, outdated, onRemoveUnit, onChange, onPriceChange, onExpand, onSubmit,
}: {
  readonly price: string
  readonly businessDate: string | null
  readonly draft: SaleDraft
  readonly units: readonly SaleUnit[]
  readonly outdated: boolean
  readonly onRemoveUnit?: (itemId: string) => void
  readonly onChange: (patch: Partial<SaleDraft>) => void
  readonly onPriceChange: (price: string) => void
  readonly onExpand: () => void
  readonly onSubmit: (event: FormEvent) => void
}) {
  return (
    <form id={SALE_FORM_ID} noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
      {units.length > 0 ? (
        <ul aria-label="Peças da venda" className="flex flex-wrap gap-2">
          {units.map((unit) => (
            <li key={unit.itemId} className="hm-surface-subtle flex min-w-0 items-center gap-2 rounded-xl px-3 py-1.5">
              <span className="min-w-0 break-words text-sm">{unit.title}</span>
              {onRemoveUnit ? (
                <button
                  type="button"
                  aria-label={`Remover ${unit.sku} da venda`}
                  className={`${SECONDARY_BUTTON} shrink-0`}
                  onClick={() => onRemoveUnit(unit.itemId)}
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <TextField
          id={QUICK_PRICE_ID}
          label="Preço final (R$)"
          inputMode="decimal"
          value={price}
          onChange={onPriceChange}
        />
        <PaymentMethodField
          id="sale-receipt-method"
          label="Forma de pagamento"
          value={draft.receiptMethod}
          onChange={(receiptMethod) => onChange({ receiptMethod })}
        />
        <TextField
          id="sale-customer"
          label="Cliente (opcional)"
          maxLength={120}
          value={draft.customerName ?? ''}
          onChange={(customerName) => onChange({ customerName })}
        />
        <SaleInvoiceField issued={draft.invoiceIssued} onChange={invoiceIssued => onChange({ invoiceIssued })} />
      </div>
      {businessDate ? (
        <p className="text-sm text-[var(--hm-text-secondary)]">
          Recebimento à vista hoje, {formatIsoDatePtBr(businessDate)}.
        </p>
      ) : null}
      <button type="button" disabled={outdated} onClick={onExpand} className={`${SECONDARY_BUTTON} self-start`}>
        Mais opções
      </button>
    </form>
  )
}
