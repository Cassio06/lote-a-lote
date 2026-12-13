import type { ReactNode } from 'react'
import {
  EXCHANGE_CHAIN_RESALE_STATUS_LABELS,
  EXCHANGE_SCOPE_GUARD_LABELS,
  EXCHANGE_UNIT_RESALE_STATUS_LABELS,
  type ExchangeBootKind,
  type ExchangeChainResaleStatus,
  type ExchangePendingDecisionId,
  type ExchangeScopeGuardIssue,
  type ExchangeUnitResaleStatus,
} from '../../domain/exchanges'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { PENDING_FLOWS } from './exchangeFormat'

const BADGE = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold'
const NEUTRAL = 'hm-surface-subtle text-[var(--hm-text-secondary)]'

export function ChainStatusBadge({ status }: { readonly status: ExchangeChainResaleStatus }) {
  const tone =
    status === 'fully_resold'
      ? 'hm-badge-gain'
      : status === 'in_stock'
        ? 'hm-badge-action'
        : status === 'partially_resold'
          ? 'hm-badge-attention'
          : NEUTRAL
  return <span className={`${BADGE} ${tone}`}>{EXCHANGE_CHAIN_RESALE_STATUS_LABELS[status]}</span>
}

export function UnitStatusBadge({ status }: { readonly status: ExchangeUnitResaleStatus }) {
  const tone = status === 'resold' ? 'hm-badge-gain' : status === 'in_stock' ? 'hm-badge-action' : NEUTRAL
  return <span className={`${BADGE} ${tone}`}>{EXCHANGE_UNIT_RESALE_STATUS_LABELS[status]}</span>
}

export function BootBadge({ kind }: { readonly kind: ExchangeBootKind }) {
  return (
    <span className={`${BADGE} ${kind === 'received_now' ? 'hm-badge-gain' : NEUTRAL}`}>
      {kind === 'received_now' ? 'Com volta recebida' : 'Sem volta'}
    </span>
  )
}

/** Decisão ainda não tomada por Cássio: identifica o fluxo sem oferecer ação. */
export function PendingDecisionBadge({ decision }: { readonly decision: ExchangePendingDecisionId | string }) {
  return <span className={`${BADGE} hm-badge-attention`}>Aguarda {decision}</span>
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

/** Erro de leitura com nova tentativa; a lista ou o detalhe mantêm a última consulta boa. */
export function ReadError({
  title,
  message,
  onRetry,
  retryLabel = 'Tentar novamente',
}: {
  readonly title: string
  readonly message: string
  readonly onRetry: () => void
  readonly retryLabel?: string
}) {
  return (
    <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
      <p className="text-sm font-semibold text-[var(--hm-text)]">{title}</p>
      <p className="text-sm break-words text-[var(--hm-text-secondary)]">{message}</p>
      <button type="button" onClick={onRetry} className={SECONDARY_BUTTON}>
        {retryLabel}
      </button>
    </section>
  )
}

/** Bloqueios devolvidos pela revisão, com a decisão pendente (D-05/D-07/D-22) identificada. */
export function GuardIssueList({
  issues,
  label = 'Bloqueios da revisão',
}: {
  readonly issues: readonly ExchangeScopeGuardIssue[]
  readonly label?: string
}) {
  if (issues.length === 0) return null
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {issues.map((issue, index) => (
        <li key={`${issue.reason}-${index}`} className="hm-badge-attention flex flex-col gap-1 rounded-xl p-3 text-sm">
          <span className="flex flex-wrap items-center gap-2">
            {issue.pendingDecisionId ? <PendingDecisionBadge decision={issue.pendingDecisionId} /> : null}
            <span className="font-semibold">
              {issue.kind === 'pending_decision' ? 'Fluxo ainda não liberado' : 'Corrija antes de confirmar'}
            </span>
          </span>
          <span className="break-words">{issue.message}</span>
        </li>
      ))}
    </ul>
  )
}

export function PendingFlowsPanel() {
  return (
    <details className="hm-surface rounded-2xl p-4 sm:p-5">
      <summary className="min-h-11 cursor-pointer text-sm font-bold text-[var(--hm-text)]">
        Fluxos aguardando decisão
      </summary>
      <p className="mt-2 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Estes casos ainda não têm regra aprovada. O sistema os identifica e recusa, sem oferecer ação.
      </p>
      <ul aria-label="Fluxos aguardando decisão" className="mt-3 flex flex-col gap-2">
        {PENDING_FLOWS.map((flow) => (
          <li key={flow.reason} className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--hm-text)]">{flow.title}</span>
              <PendingDecisionBadge decision={flow.decision} />
            </span>
            <span className="text-xs break-words text-[var(--hm-text-secondary)]">
              {EXCHANGE_SCOPE_GUARD_LABELS[flow.reason]}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}
