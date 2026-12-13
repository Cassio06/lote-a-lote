import { useEffect, useRef, useState } from 'react'
import { formatBrlCents, formatTimestampPtBr } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type ConfirmOpeningResult,
  type OpeningPendingItem,
  type OpeningUnitOutcome,
  type PersistedOpeningState,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { CheckCircleIcon } from '../Icons'
import { shortHash } from './migrationLabels'
import { Stat } from './migrationUi'
import { CashCutoffReceipt } from './OpeningCashCutoff'
import { HistoryDigestView, PendingItemsList } from './OpeningEffectSummary'
import { BALANCE_NATURE_LABELS } from './openingLabels'
import { Badge } from './reviewUi'

const PAGE_SIZE = 20

const UNIT_OUTCOME_LABELS: Readonly<Record<OpeningUnitOutcome, string>> = {
  created: 'Unidade física criada',
  linked: 'Vinculada a unidade existente',
  kept_in_review: 'Mantida em revisão',
  ignored: 'Ignorada na abertura',
}

const OVERLAP_STATE_LABELS: Readonly<Record<string, string>> = {
  linked: 'Vinculada (mesmo fato)',
  pending_value_decision: 'Vinculada com divergência de valor',
  distinct: 'Ocorrências distintas',
  unreconciled: 'Sem conciliação',
}

function formatDueDate(detail: PersistedOpeningState['balances'][number]['breakdown'][number]): string {
  if (detail.dueDatePrecision === 'exact_date' && detail.dueBusinessDate) {
    return detail.dueBusinessDate
  }
  if (
    detail.dueDatePrecision === 'month_only' &&
    detail.dueCompetenceYear !== null &&
    detail.dueCompetenceMonth !== null
  ) {
    return formatCompetencePeriod({
      precision: 'month_only',
      businessDate: null,
      competenceYear: detail.dueCompetenceYear,
      competenceMonth: detail.dueCompetenceMonth,
    })
  }
  return 'Vencimento desconhecido'
}

/**
 * Corpo reutilizável do recibo persistido da abertura: identificação imutável, contadores,
 * saldos independentes, unidades, decisões e garantias de não-efeito do servidor.
 */
export function OpeningReceiptBody({
  receipt,
  persisted,
  pendingItems = [],
  showReplay = true,
}: {
  readonly receipt: ConfirmOpeningResult
  readonly persisted?: PersistedOpeningState | null
  readonly pendingItems?: readonly OpeningPendingItem[]
  readonly showReplay?: boolean
}) {
  const [page, setPage] = useState(0)
  const pageCount = Math.max(1, Math.ceil(receipt.units.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const visibleUnits = receipt.units.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  const persistedBalanceById = new Map((persisted?.balances ?? []).map((item) => [item.balanceId, item]))
  const [contentHash = '', contextHash = ''] = receipt.reviewVersion.split('.')

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <dl className="grid min-w-0 grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Abertura</dt>
          <dd className="break-all font-mono text-[11px] font-semibold text-[var(--hm-text)]">{receipt.openingId}</dd>
          <dd className="mt-0.5 text-[11px] text-[var(--hm-text-secondary)]">
            Data de referência: <strong>{receipt.referenceDate}</strong>
          </dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Confirmada em</dt>
          <dd className="font-semibold text-[var(--hm-text)]">{formatTimestampPtBr(receipt.confirmedAt)}</dd>
          <dd className="text-[11px] text-[var(--hm-text-muted)]">
            Fuso: {receipt.serverTimezone} · dia servidor {receipt.serverBusinessDate}
          </dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Execução</dt>
          <dd className="break-all font-mono text-[11px] font-semibold text-[var(--hm-text)]">{receipt.executionId}</dd>
          {showReplay ? (
            <dd className="mt-0.5 text-[11px] text-[var(--hm-text-muted)]">
              {receipt.replayed ? 'Recibo recuperado sem duplicação' : 'Primeira gravação'}
            </dd>
          ) : null}
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5 sm:col-span-2 lg:col-span-3">
          <dt className="text-[11px] text-[var(--hm-text-muted)]">Versão da revisão</dt>
          <dd className="break-all font-mono text-[11px] text-[var(--hm-text)]">
            conteúdo {shortHash(contentHash)} · contexto {shortHash(contextHash)}
          </dd>
        </div>
      </dl>

      <section aria-label="Resumo gravado da abertura" className="flex min-w-0 flex-col gap-2">
        <h4 className="text-sm font-bold text-[var(--hm-text)]">Resumo gravado da abertura</h4>
        <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
          <Stat label="Unidades criadas" value={receipt.counters.createdUnits} />
          <Stat label="Unidades vinculadas" value={receipt.counters.linkedUnits} />
          <Stat
            label="Mantidas em revisão"
            value={receipt.counters.keptInReviewUnits}
            tone={receipt.counters.keptInReviewUnits > 0 ? 'attention' : 'default'}
          />
          <Stat label="Ignoradas" value={receipt.counters.ignoredUnits} />
          <Stat
            label="Reservadas fora do estoque novo"
            value={receipt.counters.reservedKeptOrIgnoredUnits}
            tone={receipt.counters.reservedKeptOrIgnoredUnits > 0 ? 'attention' : 'default'}
          />
          <Stat label="Saldos independentes" value={receipt.counters.balances} />
          <Stat label="Itens de detalhamento" value={receipt.counters.balanceItems} />
          <Stat label="Candidatas fora da seleção" value={receipt.counters.unselectedCandidateUnits} />
        </dl>
      </section>

      <section aria-label="Saldos gravados na abertura" className="flex min-w-0 flex-col gap-2">
        <h4 className="text-sm font-bold text-[var(--hm-text)]">Saldos independentes gravados</h4>
        <ul className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
          {receipt.balances.map((balance) => {
            const detail = persistedBalanceById.get(balance.balanceId)
            return (
              <li key={balance.balanceId} className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3 text-xs">
                <p className="text-[11px] text-[var(--hm-text-muted)]">{BALANCE_NATURE_LABELS[balance.nature]}</p>
                <p className="break-words text-base font-bold tabular-nums text-[var(--hm-text)]">
                  {formatBrlCents(balance.amountCents)}
                </p>
                <p className="text-[11px] text-[var(--hm-text-secondary)]">
                  {balance.amountState === 'confirmed_zero' ? 'Zero confirmado' : 'Valor informado'} ·{' '}
                  {balance.breakdownItemCount > 0
                    ? `${balance.breakdownItemCount} item(ns) no detalhamento`
                    : 'Sem detalhamento'}
                </p>
                {detail?.conferenceNote ? (
                  <p className="break-words text-[11px] text-[var(--hm-text-muted)]">Nota: {detail.conferenceNote}</p>
                ) : null}
                {detail && detail.breakdown.length > 0 ? (
                  <ul className="mt-1 flex flex-col gap-1 border-t border-[var(--hm-border)] pt-1.5 text-[11px]">
                    {detail.breakdown.map((item) => (
                      <li key={item.itemKey} className="break-words text-[var(--hm-text-secondary)]">
                        <strong className="text-[var(--hm-text)]">{item.label}</strong> ·{' '}
                        <span className="tabular-nums">{formatBrlCents(item.amountCents)}</span> · {formatDueDate(item)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ul>
      </section>

      <CashCutoffReceipt
        evidence={receipt.cashCutoffEvidence ?? persisted?.cashCutoffEvidence ?? null}
        contractVersion={receipt.contractVersion ?? persisted?.contractVersion}
        includesCash={receipt.balances.some((balance) => balance.nature === 'cash')}
      />

      {receipt.units.length > 0 ? (
        <section aria-label="Destino das unidades na abertura" className="flex min-w-0 flex-col gap-2">
          <h4 className="text-sm font-bold text-[var(--hm-text)]">Destino das unidades ({receipt.units.length})</h4>
          <ul className="flex min-w-0 flex-col gap-2">
            {visibleUnits.map((unit) => (
              <li key={unit.unitKey} className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3 text-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="break-all font-mono font-semibold text-[var(--hm-text)]">{unit.unitKey}</span>
                  <Badge tone={unit.outcome === 'created' || unit.outcome === 'linked' ? 'gain' : 'neutral'}>
                    {UNIT_OUTCOME_LABELS[unit.outcome]}
                  </Badge>
                </div>
                {unit.sku || unit.itemId ? (
                  <p className="break-all text-[11px] text-[var(--hm-text-secondary)]">
                    {unit.sku ? (
                      <>
                        SKU <span className="font-mono font-semibold text-[var(--hm-text)]">{unit.sku}</span> ·{' '}
                      </>
                    ) : null}
                    {unit.itemId ? (
                      <>
                        Item <span className="font-mono">{unit.itemId}</span>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          {pageCount > 1 ? (
            <nav aria-label="Paginação do recibo de unidades" className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} className={SECONDARY_BUTTON}>
                Anterior
              </button>
              <span className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Página {safePage + 1} de {pageCount}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage(safePage + 1)}
                className={SECONDARY_BUTTON}
              >
                Próxima
              </button>
            </nav>
          ) : null}
        </section>
      ) : null}

      {receipt.overlapDecisions.length > 0 || receipt.straddlingMonths.length > 0 ? (
        <section aria-label="Decisões registradas na abertura" className="flex min-w-0 flex-col gap-2">
          <h4 className="text-sm font-bold text-[var(--hm-text)]">Decisões de histórico registradas</h4>
          {receipt.overlapDecisions.length > 0 ? (
            <ul className="flex flex-col gap-1 text-xs text-[var(--hm-text-secondary)]">
              {receipt.overlapDecisions.map((decision) => (
                <li key={decision.decisionId} className="hm-surface-subtle rounded-lg px-2.5 py-1.5">
                  Par <span className="font-mono">{decision.pairKey.slice(0, 24)}</span> ·{' '}
                  <strong>{OVERLAP_STATE_LABELS[decision.state] ?? decision.state}</strong>
                </li>
              ))}
            </ul>
          ) : null}
          {receipt.straddlingMonths.length > 0 ? (
            <ul className="flex flex-col gap-1 text-xs text-[var(--hm-text-secondary)]">
              {receipt.straddlingMonths.map((month) => (
                <li key={month.monthId} className="hm-surface-subtle rounded-lg px-2.5 py-1.5">
                  Competência {String(month.competenceMonth).padStart(2, '0')}/{month.competenceYear} ·{' '}
                  <strong>
                    {month.status === 'explicitly_reconciled' ? 'Conciliação explícita registrada' : 'Pendente de conciliação'}
                  </strong>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {persisted?.historyDigest ? <HistoryDigestView digest={persisted.historyDigest} /> : null}
      {pendingItems.length > 0 ? <PendingItemsList items={pendingItems} /> : null}

      <section aria-label="Sem efeitos colaterais confirmados" className="flex min-w-0 flex-col gap-2">
        <h4 className="text-sm font-bold text-[var(--hm-text)]">Ausência de efeitos colaterais confirmada pelo servidor</h4>
        <ul className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
          {[
            ['Lançamentos de caixa criados', receipt.nonEffects.cashEntries],
            ['Obrigações financeiras criadas', receipt.nonEffects.financialObligations],
            ['Liquidações financeiras criadas', receipt.nonEffects.financialSettlements],
            ['Vendas operacionais criadas', receipt.nonEffects.sales],
            ['Registros legados criados', receipt.nonEffects.legacyRecords],
            ['Reservas ou sinais criados', receipt.nonEffects.reservations + receipt.nonEffects.deposits],
            ['Aquisições fictícias criadas', receipt.nonEffects.acquisitions],
            ['Itens existentes alterados', receipt.nonEffects.existingItemsChanged],
          ].map(([label, count]) => (
            <li key={String(label)} className="hm-badge-gain flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]">
              <CheckCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {label}: <strong className="tabular-nums">{count}</strong>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <p className="hm-surface-subtle rounded-xl p-3 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
        <strong>Abertura imutável:</strong> esta fotografia fica registrada sem apagamento nem segunda abertura para esta
        empresa. Reabertura ou ajuste posterior depende de decisão de produto.
      </p>
    </div>
  )
}

interface OpeningConfirmationReportProps {
  readonly receipt: ConfirmOpeningResult
  readonly persisted?: PersistedOpeningState | null
  readonly pendingItems?: readonly OpeningPendingItem[]
  readonly message: string
  readonly onDismiss: () => void
}

/** Relatório auditável do recibo persistido após a confirmação da abertura. */
export function OpeningConfirmationReport({
  receipt,
  persisted,
  pendingItems,
  message,
  onDismiss,
}: OpeningConfirmationReportProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [receipt.executionId])

  return (
    <section
      aria-labelledby="titulo-recibo-abertura"
      className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl border border-[var(--hm-gain)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <CheckCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-gain)]" aria-hidden="true" />
        <div className="min-w-0">
          <h3
            id="titulo-recibo-abertura"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)] outline-offset-4"
          >
            Recibo da abertura confirmada
          </h3>
          <p role="status" className="mt-0.5 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
            {message}
          </p>
        </div>
      </div>

      <OpeningReceiptBody receipt={receipt} persisted={persisted} pendingItems={pendingItems} />

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" onClick={onDismiss} className={SECONDARY_BUTTON}>
          Fechar recibo
        </button>
      </div>
    </section>
  )
}
