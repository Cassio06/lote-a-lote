import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  DEFAULT_FINANCE_QUERY,
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  areFinanceQueriesEqual,
  type FinanceObligationStatusFilter,
  type FinanceOriginFilter,
  type FinanceQuery,
  type FinancialObligationOrigin,
} from '../../domain/finance'
import type { FinanceService, FinancialOverview } from '../../finance/types'
import { RefreshIcon } from '../Icons'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

interface FinanceOverviewViewProps {
  readonly companyId: string
  readonly service: FinanceService
  readonly controller: PendingFinanceController
  readonly revision: number
  readonly query: FinanceQuery
  readonly onQueryChange: (query: FinanceQuery) => void
  readonly restoreFocusId: string | null
  readonly onOpenObligation: (obligationId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
}

interface OverviewLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly data: FinancialOverview | null
  readonly error: string | null
}

const STATUS_FILTER_LABELS: Record<FinanceObligationStatusFilter, string> = {
  all: 'Todas',
  open_or_partial: 'Com saldo em aberto',
  ...OBLIGATION_STATUS_LABELS,
}

const ORIGINS = Object.keys(OBLIGATION_ORIGIN_LABELS) as FinancialObligationOrigin[]

function describePeriod({ dateFrom, dateTo }: FinanceQuery): string {
  if (dateFrom && dateTo) {
    return `${formatIsoDatePtBr(dateFrom)} a ${formatIsoDatePtBr(dateTo)}`
  }
  if (dateFrom) return `a partir de ${formatIsoDatePtBr(dateFrom)}`
  if (dateTo) return `até ${formatIsoDatePtBr(dateTo)}`
  return 'todo o histórico'
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function Total({
  label,
  value,
  note,
}: {
  readonly label: string
  readonly value: string
  readonly note: string
}) {
  return (
    <div className="hm-surface-subtle min-w-0 rounded-xl p-3.5">
      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">{label}</dt>
      <dd className="mt-1 text-xl font-bold break-words tabular-nums text-[var(--hm-text)]">
        {value}
      </dd>
      <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{note}</dd>
    </div>
  )
}

function Panel({
  id,
  title,
  note,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
      <div>
        <h2 id={id} className="text-base font-bold tracking-tight text-[var(--hm-text)]">
          {title}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{note}</p>
      </div>
      {children}
    </section>
  )
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
      {children}
    </p>
  )
}

export function FinanceOverviewView({
  companyId,
  service,
  controller,
  revision,
  query,
  onQueryChange,
  restoreFocusId,
  onOpenObligation,
  onOpenAcquisition,
  onOpenInventoryItem,
}: FinanceOverviewViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<OverviewLoad | null>(null)
  const [draft, setDraft] = useState<FinanceQuery>(query)
  const [filterError, setFilterError] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const dateFromRef = useRef<HTMLInputElement>(null)
  const restoreRef = useRef<HTMLButtonElement>(null)
  const pendingRestore = useRef(restoreFocusId !== null)

  const queryKey = [query.dateFrom, query.dateTo, query.origin, query.obligationStatus].join('|')
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.queryOverview(companyId, query)
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      setLoad((previous) => ({
        queryKey,
        requestKey,
        data: res.ok ? res.data : previous?.queryKey === queryKey ? previous.data : null,
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, query, queryKey, requestKey, service])

  // Dados de outro recorte nunca aparecem sob o rótulo do recorte atual.
  const current = load?.queryKey === queryKey ? load : null
  const data = current?.data ?? null
  const refreshing = current === null || current.requestKey !== requestKey
  const error = refreshing ? null : current.error

  useEffect(() => {
    if (data && pendingRestore.current) {
      pendingRestore.current = false
      const target = restoreRef.current ?? headingRef.current
      target?.focus()
    }
  }, [data])

  const reload = () => setReloadToken((previous) => previous + 1)

  function applyQuery(next: FinanceQuery) {
    setFilterError(null)
    if (areFinanceQueriesEqual(next, query)) {
      reload()
      return
    }
    onQueryChange(next)
  }

  function handleFilter(event: FormEvent) {
    event.preventDefault()
    if (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) {
      setFilterError('A data inicial não pode ser posterior à data final.')
      dateFromRef.current?.focus()
      return
    }
    applyQuery(draft)
  }

  const hasFilter = !areFinanceQueriesEqual(query, DEFAULT_FINANCE_QUERY)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-bold tracking-tight text-[var(--hm-text)]"
          >
            Financeiro
          </h1>
          <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
            {data
              ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})`
              : 'Contas a pagar e caixa'}
          </p>
        </div>
        <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
        </button>
      </div>

      <form
        noValidate
        onSubmit={handleFilter}
        aria-label="Recorte do financeiro"
        className="hm-surface flex flex-col gap-3 rounded-2xl p-4"
      >
        <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="finance-date-from" className={FIELD_LABEL}>
              Caixa de
            </label>
            <input
              id="finance-date-from"
              ref={dateFromRef}
              type="date"
              value={draft.dateFrom}
              onChange={(event) => setDraft({ ...draft, dateFrom: event.target.value })}
              aria-invalid={filterError !== null}
              aria-describedby={filterError ? 'finance-filter-error' : undefined}
              className={FIELD}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="finance-date-to" className={FIELD_LABEL}>
              Caixa até
            </label>
            <input
              id="finance-date-to"
              type="date"
              value={draft.dateTo}
              onChange={(event) => setDraft({ ...draft, dateTo: event.target.value })}
              className={FIELD}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="finance-origin" className={FIELD_LABEL}>
              Origem
            </label>
            <select
              id="finance-origin"
              value={draft.origin}
              onChange={(event) =>
                setDraft({ ...draft, origin: event.target.value as FinanceOriginFilter })
              }
              className={FIELD}
            >
              <option value="all">Todas</option>
              {ORIGINS.map((origin) => (
                <option key={origin} value={origin}>
                  {OBLIGATION_ORIGIN_LABELS[origin]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="finance-status" className={FIELD_LABEL}>
              Situação da obrigação
            </label>
            <select
              id="finance-status"
              value={draft.obligationStatus}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  obligationStatus: event.target.value as FinanceObligationStatusFilter,
                })
              }
              className={FIELD}
            >
              {Object.entries(STATUS_FILTER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {filterError ? (
          <p id="finance-filter-error" role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
            {filterError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-[var(--hm-text-secondary)]">
            Recorte: caixa de {describePeriod(query)} · origem{' '}
            {query.origin === 'all' ? 'todas' : OBLIGATION_ORIGIN_LABELS[query.origin]} · situação{' '}
            {STATUS_FILTER_LABELS[query.obligationStatus].toLocaleLowerCase('pt-BR')}
          </p>
          <div className="flex flex-wrap gap-2">
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setDraft(DEFAULT_FINANCE_QUERY)
                  applyQuery(DEFAULT_FINANCE_QUERY)
                }}
                className={SECONDARY_BUTTON}
              >
                Limpar recorte
              </button>
            ) : null}
            <button type="submit" className={PRIMARY_BUTTON}>
              Aplicar recorte
            </button>
          </div>
        </div>
      </form>

      {!data && !error ? (
        <p role="status" className="hm-surface rounded-2xl p-6 text-sm text-[var(--hm-text-secondary)]">
          Carregando o financeiro...
        </p>
      ) : null}

      {error ? (
        <section role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-5">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            {data
              ? 'Não foi possível atualizar. Os dados abaixo são da última consulta.'
              : 'Não foi possível carregar o financeiro'}
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">{error}</p>
          <button type="button" onClick={reload} className={PRIMARY_BUTTON}>
            Tentar novamente
          </button>
        </section>
      ) : null}

      {data ? (
        <>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start">
            <Panel
              id="titulo-previsto"
              title="Previsto — ainda não saiu do caixa"
              note="Toda a empresa, independente do recorte."
            >
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Total
                  label="A pagar previsto"
                  value={formatBrlCents(data.obligationsSummary.totalExpectedRemainingCents)}
                  note={`${plural(data.obligationsSummary.openCount, 'em aberto', 'em aberto')} · ${plural(data.obligationsSummary.partiallyPaidCount, 'parcialmente paga', 'parcialmente pagas')} · ${data.obligationsSummary.noDueDateOpenCount} sem vencimento`}
                />
                <Total
                  label="Vencidas"
                  value={formatBrlCents(data.obligationsSummary.overdueRemainingCents)}
                  note={plural(data.obligationsSummary.overdueCount, 'obrigação vencida', 'obrigações vencidas')}
                />
              </dl>
            </Panel>

            <Panel
              id="titulo-caixa"
              title="Caixa — movimentos registrados"
              note={
                data.hasOpeningBalance
                  ? 'Valores efetivos, na data em que ocorreram.'
                  : 'Sem saldo inicial conciliado: não é saldo bancário.'
              }
            >
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Total
                  label="Líquido registrado (empresa)"
                  value={formatBrlCents(data.cashCompany.netRegisteredMovementsCents)}
                  note={plural(data.cashCompany.entryCount, 'movimento', 'movimentos')}
                />
                <Total
                  label="Saídas no recorte"
                  value={formatBrlCents(data.cashFiltered.totalOutflowsCents)}
                  note={`${plural(data.cashFiltered.entryCount, 'movimento', 'movimentos')} · entradas ${formatBrlCents(data.cashFiltered.totalInflowsCents)}`}
                />
              </dl>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                {ORIGINS.map((origin) => (
                  <div key={origin} className="flex min-w-0 flex-wrap justify-between gap-x-2">
                    <dt className="text-[var(--hm-text-secondary)]">{OBLIGATION_ORIGIN_LABELS[origin]}</dt>
                    <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
                      {formatBrlCents(data.cashFiltered.byOrigin[origin])}
                    </dd>
                  </div>
                ))}
              </dl>
            </Panel>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start">
            <Panel
              id="titulo-obrigacoes"
              title="Obrigações"
              note="Filtradas por origem e situação; o período vale só para o caixa."
            >
              {data.obligations.length === 0 ? (
                <Notice>
                  {data.obligationsSummary.totalCount === 0
                    ? 'Nenhuma obrigação registrada ainda.'
                    : 'Nenhuma obrigação neste recorte.'}
                </Notice>
              ) : (
                <>
                  {data.obligationsFilteredTotal > data.obligations.length ? (
                    <p className="hm-badge-attention rounded-xl p-3 text-sm">
                      Mostrando {data.obligations.length} de {data.obligationsFilteredTotal}{' '}
                      obrigações. Restrinja a origem ou a situação para ver as demais.
                    </p>
                  ) : null}
                  <ul className="flex flex-col gap-2.5">
                    {data.obligations.map((obligation) => (
                      <li key={obligation.id} className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-3.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                          <span className="hm-badge-action rounded-full px-2 py-0.5">
                            {OBLIGATION_ORIGIN_LABELS[obligation.obligationOrigin]}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 ${obligation.status === 'paid' ? 'hm-badge-gain' : 'hm-badge-attention'}`}
                          >
                            {OBLIGATION_STATUS_LABELS[obligation.status]}
                          </span>
                          {obligation.isOverdue ? (
                            <span className="hm-badge-attention rounded-full px-2 py-0.5 font-bold">
                              Vencida
                            </span>
                          ) : null}
                        </div>
                        <div className="min-w-0 tabular-nums">
                          <h3 className="text-sm font-bold break-words text-[var(--hm-text)]">
                            {obligation.description}
                          </h3>
                          <p className="text-sm break-words text-[var(--hm-text)]">
                            Em aberto: <strong>{formatBrlCents(obligation.remainingAmountCents)}</strong>{' '}
                            de {formatBrlCents(obligation.originalAmountCents)}
                          </p>
                          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                            {obligation.dueDate
                              ? `Vence em ${formatIsoDatePtBr(obligation.dueDate)}`
                              : 'Sem vencimento informado'}
                            {obligation.counterpartyName ? ` · ${obligation.counterpartyName}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            ref={obligation.id === restoreFocusId ? restoreRef : undefined}
                            onClick={() => onOpenObligation(obligation.id)}
                            aria-label={`Ver obrigação: ${obligation.description}`}
                            className={SECONDARY_BUTTON}
                          >
                            Ver obrigação
                          </button>
                          {obligation.originAcquisitionId && onOpenAcquisition ? (
                            <button
                              type="button"
                              onClick={() => onOpenAcquisition(obligation.originAcquisitionId!)}
                              aria-label={`Ver compra de origem: ${obligation.acquisitionTitle ?? obligation.description}`}
                              className={SECONDARY_BUTTON}
                            >
                              Ver compra
                            </button>
                          ) : null}
                          {obligation.originItemId && onOpenInventoryItem ? (
                            <button
                              type="button"
                              onClick={() => onOpenInventoryItem(obligation.originItemId!)}
                              aria-label={`Ver peça de origem: ${obligation.itemSku ?? obligation.description}`}
                              className={SECONDARY_BUTTON}
                            >
                              Ver peça
                            </button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Panel>

            <Panel
              id="titulo-movimentos"
              title="Movimentos de caixa"
              note="Filtrados por período e origem."
            >
              {data.cashEntries.length === 0 ? (
                <Notice>
                  {data.cashCompany.entryCount === 0
                    ? 'Nenhum movimento de caixa registrado ainda.'
                    : 'Nenhum movimento neste recorte.'}
                </Notice>
              ) : (
                <>
                  {data.cashFiltered.entryCount > data.cashEntries.length ? (
                    <p className="hm-badge-attention rounded-xl p-3 text-sm">
                      Mostrando {data.cashEntries.length} de {data.cashFiltered.entryCount}{' '}
                      movimentos; os totais consideram todos. Restrinja o período para ver os demais.
                    </p>
                  ) : null}
                  <ul className="flex flex-col gap-2.5">
                    {data.cashEntries.map((entry) => (
                      <li key={entry.id} className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-3.5">
                        <div className="min-w-0 tabular-nums">
                          <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                            {entry.entryDirection === 'outflow' ? 'Saída' : 'Entrada'} de{' '}
                            {formatBrlCents(entry.amountCents)} em{' '}
                            {formatIsoDatePtBr(entry.effectiveDate)}
                          </p>
                          <p className="text-sm break-words text-[var(--hm-text)]">{entry.description}</p>
                          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                            {OBLIGATION_ORIGIN_LABELS[entry.entryOrigin]} ·{' '}
                            {entry.paymentMethod
                              ? PAYMENT_METHOD_LABELS[entry.paymentMethod]
                              : 'Meio não informado'}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenObligation(entry.obligationId)}
                            aria-label={`Ver obrigação do movimento: ${entry.description}`}
                            className={SECONDARY_BUTTON}
                          >
                            Ver obrigação
                          </button>
                          {entry.originAcquisitionId && onOpenAcquisition ? (
                            <button
                              type="button"
                              onClick={() => onOpenAcquisition(entry.originAcquisitionId!)}
                              aria-label={`Ver compra do movimento: ${entry.acquisitionTitle ?? entry.description}`}
                              className={SECONDARY_BUTTON}
                            >
                              Ver compra
                            </button>
                          ) : null}
                          {entry.originItemId && onOpenInventoryItem ? (
                            <button
                              type="button"
                              onClick={() => onOpenInventoryItem(entry.originItemId!)}
                              aria-label={`Ver peça do movimento: ${entry.itemSku ?? entry.description}`}
                              className={SECONDARY_BUTTON}
                            >
                              Ver peça
                            </button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Panel>
          </div>

          {data.unlinkedDirectCosts.length > 0 ? (
            <Panel
              id="titulo-custos-sem-obrigacao"
              title="Custos de peças sem obrigação vinculada"
              note="Já compõem o custo da peça, sem pagamento registrado aqui. Independe do recorte; lista limitada a 100."
            >
              <ul className="flex flex-col gap-2.5">
                {data.unlinkedDirectCosts.map((cost) => (
                  <li
                    key={cost.costEntryId}
                    className="hm-surface-subtle flex flex-wrap items-center justify-between gap-2 rounded-xl p-3.5"
                  >
                    <div className="min-w-0 tabular-nums">
                      <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                        {cost.itemSku} · {formatBrlCents(cost.amountCents)}
                      </p>
                      <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                        {cost.description} · {formatIsoDatePtBr(cost.businessDate)}
                      </p>
                    </div>
                    {onOpenInventoryItem ? (
                      <button
                        type="button"
                        onClick={() => onOpenInventoryItem(cost.itemId)}
                        aria-label={`Ver peça sem obrigação: ${cost.itemSku}`}
                        className={SECONDARY_BUTTON}
                      >
                        Ver peça
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
