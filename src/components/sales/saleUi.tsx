import { useState, type ReactNode, type Ref } from 'react'
import {
  SALE_ORIGIN_LABELS,
  SALE_RECEIVABLE_STATUS_LABELS,
  type SaleChargeSettlementSummaryStatus,
  type SaleOriginKind,
  type SaleReceivableStatus,
} from '../../domain/sales'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'

const BADGE = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold'
const NEUTRAL = 'hm-surface-subtle text-[var(--hm-text-secondary)]'
const CHARGE_SUMMARY_LABELS = {
  open: 'Taxa ou frete a pagar',
  partially_settled: 'Taxa ou frete pago em parte',
  settled: 'Taxa e frete pagos',
}

export function OriginBadge({ origin }: { readonly origin: SaleOriginKind }) {
  return <span className={`${BADGE} ${NEUTRAL}`}>{SALE_ORIGIN_LABELS[origin]}</span>
}

export function ReceivableBadge({
  status,
  overdue,
}: {
  readonly status: SaleReceivableStatus
  readonly overdue: boolean
}) {
  const tone = overdue ? 'hm-badge-attention' : status === 'received' ? 'hm-badge-gain' : 'hm-badge-action'
  return (
    <span className={`${BADGE} ${tone}`}>
      {SALE_RECEIVABLE_STATUS_LABELS[status]}
      {overdue ? ' · Parcela vencida' : ''}
    </span>
  )
}

export function ChargeBadge({ status }: { readonly status: SaleChargeSettlementSummaryStatus }) {
  if (status === 'none') return null
  const tone = status === 'settled' ? NEUTRAL : 'hm-badge-attention'
  return <span className={`${BADGE} ${tone}`}>{CHARGE_SUMMARY_LABELS[status]}</span>
}

export function SummaryItem({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-tight text-[var(--hm-text-muted)]">{label}</dt>
      <dd className="text-[13px] font-bold break-words tabular-nums text-[var(--hm-text)]">{value}</dd>
    </div>
  )
}

/**
 * Resumo e ação principal sempre à vista: gruda acima da navegação inferior no celular.
 * Em telas muito baixas (teclado virtual) volta ao fluxo para não cobrir o campo.
 */
export function ActionBar({
  summary,
  alert,
  children,
}: {
  readonly summary: ReactNode
  readonly alert?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label="Resumo e ação principal"
      className="sticky bottom-[calc(4rem_+_env(safe-area-inset-bottom,0px))] z-20 flex flex-col gap-2 rounded-xl border border-[var(--hm-border-strong)] bg-[var(--hm-surface-elevated)] p-3 shadow-lg lg:bottom-4 [@media(max-height:500px)]:static"
    >
      {alert}
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-4">
        <dl className="grid min-w-0 grid-cols-3 gap-2 md:flex md:gap-6">{summary}</dl>
        <div className="flex gap-2 [&>button]:flex-1 md:[&>button]:flex-none">{children}</div>
      </div>
    </div>
  )
}

export function ReadError({
  title,
  message,
  onRetry,
}: {
  readonly title: string
  readonly message: string
  readonly onRetry: () => void
}) {
  return (
    <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
      <p className="text-sm font-semibold text-[var(--hm-text)]">{title}</p>
      <p className="text-sm break-words text-[var(--hm-text-secondary)]">{message}</p>
      <button type="button" onClick={onRetry} className={SECONDARY_BUTTON}>
        Tentar novamente
      </button>
    </section>
  )
}

export function SaleReviewStep({
  headingRef,
  stale,
  disabled,
  confirmLabel,
  onEdit,
  onConfirm,
  children,
}: {
  readonly headingRef: Ref<HTMLHeadingElement>
  /** A venda mudou desde a revisão. */
  readonly stale: boolean
  readonly disabled: boolean
  readonly confirmLabel: string
  readonly onEdit: () => void
  readonly onConfirm: () => void
  readonly children: ReactNode
}) {
  return (
    <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
      <h3 ref={headingRef} tabIndex={-1} className="text-sm font-bold text-[var(--hm-text)]">
        Revise antes de confirmar
      </h3>
      {stale ? (
        <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          Esta venda mudou em outra operação. Volte, confira os valores e revise novamente.
        </p>
      ) : null}
      {children}
      <div className="flex flex-col-reverse gap-2 border-t border-[var(--hm-border)] pt-3 sm:flex-row sm:justify-end">
        <button type="button" onClick={onEdit} className={SECONDARY_BUTTON}>
          Editar dados
        </button>
        <button type="button" onClick={onConfirm} disabled={disabled || stale} className={PRIMARY_BUTTON}>
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}

/**
 * Bloco recolhido da ficha da venda. `forceOpen` mantém aberto o que tem pendência, erro ou fluxo em
 * andamento: nada que exija ação fica escondido, e o usuário não consegue fechá-lo enquanto isso vale.
 */
export function Disclosure({
  summary,
  forceOpen = false,
  children,
}: {
  readonly summary: ReactNode
  readonly forceOpen?: boolean
  readonly children: ReactNode
}) {
  const [userOpen, setUserOpen] = useState(false)
  return (
    <details
      open={userOpen || forceOpen}
      onToggle={(event) => setUserOpen(event.currentTarget.open)}
      className="hm-surface rounded-2xl px-4"
    >
      <summary
        onClick={forceOpen ? (event) => event.preventDefault() : undefined}
        className="min-h-11 cursor-pointer py-3 text-sm font-bold"
      >
        {summary}
      </summary>
      {children}
    </details>
  )
}
