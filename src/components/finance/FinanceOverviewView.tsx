import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useCsvExport } from '../../app/useCsvExport'
import {
  formatBrlCents,
  formatIsoDatePtBr,
  generateIdempotencyKey,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import {
  CASH_ENTRY_ORIGIN_LABELS,
  DEFAULT_FINANCE_QUERY,
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  areFinanceQueriesEqual,
  type CashEntryOrigin,
  type FinanceObligationStatusFilter,
  type FinanceOriginFilter,
  type FinanceQuery,
  type PaymentMethod,
} from '../../domain/finance'
import type {
  CreateObligationInput,
  FinanceExportKind,
  FinanceService,
  FinancialOverview,
  UnlinkedDirectCostItem,
  UnlinkedDirectCostsPage,
} from '../../finance/types'
import { downloadFile } from '../../app/downloadFile'
import { buildFinanceCsv } from '../../finance/financeCsv'
import { OpeningBalancesPanel } from './OpeningBalancesPanel'
import { PlusIcon, RefreshIcon } from '../Icons'
import { PageHeader } from '../layout/PageHeader'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type {
  ObligationAttempt,
  PendingFinanceController,
  PendingFinanceSnapshot,
} from './pendingFinanceController'

interface FinanceOverviewViewProps {
  readonly companyId: string
  readonly service: FinanceService
  readonly controller: PendingFinanceController
  readonly snapshot: PendingFinanceSnapshot
  readonly revision: number
  readonly query: FinanceQuery
  readonly onQueryChange: (query: FinanceQuery) => void
  readonly restoreFocusId: string | null
  readonly onOpenObligation: (obligationId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenReservation?: (reservationId: string) => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
}

type ComposerMode =
  | { readonly kind: 'general_expense' }
  | { readonly kind: 'direct_item_cost'; readonly cost: UnlinkedDirectCostItem }

const UNLINKED_COSTS_PAGE_SIZE = 25

interface UnlinkedCostsLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly page: UnlinkedDirectCostsPage | null
  readonly error: string | null
}

type ExportRaw =
  | { readonly status: 'loading'; readonly kind: FinanceExportKind }
  | {
      readonly status: 'done' | 'blocked' | 'error'
      readonly kind: FinanceExportKind
      readonly message: string
    }

const EXPORT_BUTTON_LABELS: Record<FinanceExportKind, string> = {
  cash: 'Exportar caixa efetivo (CSV)',
  obligations: 'Exportar contas a pagar (CSV)',
  receivables: 'Exportar contas a receber (CSV)',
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

const ORIGINS = Object.keys(CASH_ENTRY_ORIGIN_LABELS) as CashEntryOrigin[]

const TABLE = 'w-full min-w-0 border-collapse text-left'
const THEAD = 'sr-only sm:not-sr-only sm:table-header-group'
const TH = 'px-3 py-2 text-xs font-medium text-[var(--hm-text-muted)] sm:border-b sm:border-[var(--hm-border)]'
const TBODY = 'flex flex-col gap-3 sm:table-row-group'
const TR = 'hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-4 sm:table-row sm:rounded-none sm:bg-transparent sm:p-0 sm:[&>td]:border-b sm:[&>td]:border-[var(--hm-border)]'
const TD = 'min-w-0 sm:table-cell sm:px-3 sm:py-3 sm:align-top'

/** Vencimento destacado: vermelho quando vencida; âmbar quando vence em até 7 dias. Só apresentação. */
function dueTone(
  obligation: { readonly isOverdue: boolean; readonly dueDate: string | null; readonly status: string },
  businessDate: string,
): 'overdue' | 'soon' | null {
  if (obligation.status === 'paid') return null
  if (obligation.isOverdue) return 'overdue'
  if (!obligation.dueDate) return null
  const days = (Date.parse(`${obligation.dueDate}T00:00:00Z`) - Date.parse(`${businessDate}T00:00:00Z`)) / 86_400_000
  return days >= 0 && days <= 7 ? 'soon' : null
}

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
    <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
      <dt className="text-sm text-[var(--hm-text-secondary)]">{label}</dt>
      <dd className="mt-1 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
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
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
      <div>
        <h2 id={id} className="text-xl leading-tight font-semibold text-[var(--hm-text)]">
          {title}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{note}</p>
      </div>
      {children}
    </section>
  )
}

function ExportControl({
  kind,
  state,
  anyLoading,
  onExport,
}: {
  readonly kind: FinanceExportKind
  readonly state: ExportRaw | null
  readonly anyLoading: boolean
  readonly onExport: (kind: FinanceExportKind) => void
}) {
  const loading = state?.status === 'loading'
  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        onClick={() => onExport(kind)}
        disabled={anyLoading}
        aria-busy={loading}
        className={SECONDARY_BUTTON}
      >
        <span>{loading ? 'Exportando...' : EXPORT_BUTTON_LABELS[kind]}</span>
      </button>
      {state && state.status !== 'loading' ? (
        <p
          role={state.status === 'done' ? 'status' : 'alert'}
          data-testid={`finance-export-message-${kind}`}
          className={
            state.status === 'done'
              ? 'text-xs text-[var(--hm-text-secondary)] sm:text-sm'
              : 'hm-badge-attention rounded-lg px-3 py-2 text-xs sm:text-sm'
          }
        >
          {state.message}
        </p>
      ) : null}
    </div>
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
  snapshot,
  revision,
  query,
  onQueryChange,
  restoreFocusId,
  onOpenObligation,
  onOpenAcquisition,
  onOpenInventoryItem,
  onOpenReservation,
  onOpenSale,
  onOpenExchange,
}: FinanceOverviewViewProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<OverviewLoad | null>(null)
  const [draft, setDraft] = useState<FinanceQuery>(query)
  const [filterError, setFilterError] = useState<string | null>(null)
  const [composer, setComposer] = useState<ComposerMode | null>(null)
  const [obDescription, setObDescription] = useState('')
  const [obAmountInput, setObAmountInput] = useState('')
  const [obCounterparty, setObCounterparty] = useState('')
  const [obDueDate, setObDueDate] = useState('')
  const [obPayNow, setObPayNow] = useState(false)
  const [obPayDate, setObPayDate] = useState('')
  const [obPayMethod, setObPayMethod] = useState<PaymentMethod | ''>('pix')
  const [obNotes, setObNotes] = useState('')
  const [obError, setObError] = useState<string | null>(null)
  const [obReview, setObReview] = useState<ObligationAttempt | null>(null)
  const [seenConfirmed, setSeenConfirmed] = useState(snapshot.confirmed)
  const [unlinkedSearchDraft, setUnlinkedSearchDraft] = useState('')
  const [unlinkedSearchApplied, setUnlinkedSearchApplied] = useState('')
  const [unlinkedPageIndex, setUnlinkedPageIndex] = useState(0)
  const [unlinkedReloadToken, setUnlinkedReloadToken] = useState(0)
  const [unlinkedLoad, setUnlinkedLoad] = useState<UnlinkedCostsLoad | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const composerHeadingRef = useRef<HTMLHeadingElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const dateFromRef = useRef<HTMLInputElement>(null)
  const restoreRef = useRef<HTMLButtonElement>(null)
  const pendingRestore = useRef(restoreFocusId !== null)

  // Uma gravação confirmada fecha e limpa o rascunho; recusas e cancelamentos o preservam.
  if (seenConfirmed !== snapshot.confirmed) {
    setSeenConfirmed(snapshot.confirmed)
    setComposer(null)
    setObReview(null)
    setObError(null)
  }

  const locked = snapshot.marker !== null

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

  const { state: exportCurrent, start: startExport } = useCsvExport<ExportRaw>(
    companyId, queryKey, controller,
  )
  const exportEntries = service.exportEntries
  const exportAnyLoading = exportCurrent?.status === 'loading'

  async function handleExportCsv(kind: FinanceExportKind) {
    if (!exportEntries || exportAnyLoading) return
    const { isCurrent, finish } = startExport({ status: 'loading', kind })
    const account = kind === 'receivables' ? 'a receber' : 'a pagar'
    // Usa o recorte APLICADO (query), nunca o rascunho dos campos nem a página exibida.
    const res = await exportEntries.call(service, companyId, kind, query)
    if (!isCurrent()) return
    if (!res.ok) {
      if (res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      finish({
        status: 'error',
        kind,
        message: 'Não foi possível exportar agora. Tente novamente em instantes.',
      })
      return
    }
    const csv = buildFinanceCsv(res.data, kind)
    if (!csv.ok) {
      finish(
        csv.reason === 'too_large'
          ? {
              status: 'blocked',
              kind,
              message: `O recorte tem ${csv.total} ${kind === 'cash' ? 'movimentos' : `contas ${account}`}; refine os filtros para exportar até ${csv.maxRows}.`,
            }
          : {
              status: 'error',
              kind,
              message: 'A exportação veio incompleta e nada foi baixado. Tente novamente.',
            },
      )
      return
    }
    try {
      downloadFile(csv.file)
    } catch {
      finish({ status: 'error', kind, message: 'Não foi possível gerar o arquivo para download.' })
      return
    }
    const one = csv.file.rowCount === 1
    const exported =
      kind === 'cash'
        ? one ? 'movimento exportado' : 'movimentos exportados'
        : one ? `conta ${account} exportada` : `contas ${account} exportadas`
    finish({
      status: 'done',
      kind,
      message: `${csv.file.rowCount} ${exported} em ${csv.file.filename}.`,
    })
  }

  const hasUnlinkedRpc = typeof service.queryUnlinkedDirectCosts === 'function'
  const unlinkedQueryKey = `${unlinkedSearchApplied}|${unlinkedPageIndex}`
  const unlinkedRequestKey = `${unlinkedQueryKey}#${reloadToken}#${unlinkedReloadToken}#${revision}`

  useEffect(() => {
    if (!hasUnlinkedRpc) {
      return
    }
    let active = true
    const offset = unlinkedPageIndex * UNLINKED_COSTS_PAGE_SIZE
    async function runUnlinked() {
      const res = await service.queryUnlinkedDirectCosts!(companyId, {
        search: unlinkedSearchApplied || undefined,
        limit: UNLINKED_COSTS_PAGE_SIZE,
        offset,
      })
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (
        res.ok &&
        res.data.items.length === 0 &&
        res.data.filteredTotalCount > 0 &&
        unlinkedPageIndex > 0
      ) {
        // Após liquidar o último item de uma página final (ex.: o 101º custo), retorna à última página válida.
        const lastValidPage = Math.max(
          0,
          Math.ceil(res.data.filteredTotalCount / UNLINKED_COSTS_PAGE_SIZE) - 1,
        )
        setUnlinkedPageIndex(lastValidPage)
        return
      }
      setUnlinkedLoad((previous) => ({
        queryKey: unlinkedQueryKey,
        requestKey: unlinkedRequestKey,
        page: res.ok
          ? res.data
          : previous?.queryKey === unlinkedQueryKey
            ? previous.page
            : null,
        error: res.ok ? null : res.message,
      }))
    }
    void runUnlinked()
    return () => {
      active = false
    }
  }, [
    companyId,
    controller,
    hasUnlinkedRpc,
    service,
    unlinkedPageIndex,
    unlinkedQueryKey,
    unlinkedRequestKey,
    unlinkedSearchApplied,
  ])

  const currentUnlinked = unlinkedLoad?.queryKey === unlinkedQueryKey ? unlinkedLoad : null
  const unlinkedPageData = hasUnlinkedRpc ? (currentUnlinked?.page ?? null) : null
  const unlinkedLoading =
    hasUnlinkedRpc && (currentUnlinked === null || currentUnlinked.requestKey !== unlinkedRequestKey)
  const unlinkedError = hasUnlinkedRpc && !unlinkedLoading ? (currentUnlinked?.error ?? null) : null

  const displayedUnlinkedItems = hasUnlinkedRpc
    ? (unlinkedPageData?.items ?? (unlinkedSearchApplied === '' && unlinkedPageIndex === 0 ? (data?.unlinkedDirectCosts ?? []) : []))
    : (data?.unlinkedDirectCosts ?? [])
  const totalUnlinkedCount = hasUnlinkedRpc
    ? (unlinkedPageData?.totalUnlinkedCount ??
        data?.unlinkedDirectCostsTotal ??
        data?.unlinkedDirectCosts.length ??
        0)
    : (data?.unlinkedDirectCostsTotal ?? data?.unlinkedDirectCosts.length ?? 0)
  const filteredUnlinkedCount = hasUnlinkedRpc
    ? (unlinkedPageData?.filteredTotalCount ?? totalUnlinkedCount)
    : totalUnlinkedCount
  const unlinkedPageCount = Math.max(1, Math.ceil(filteredUnlinkedCount / UNLINKED_COSTS_PAGE_SIZE))
  const showUnlinkedPanel = totalUnlinkedCount > 0 || unlinkedSearchApplied.length > 0 || unlinkedError !== null

  function handleUnlinkedSearchSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = unlinkedSearchDraft.trim()
    if (trimmed === unlinkedSearchApplied && unlinkedPageIndex === 0) {
      setUnlinkedReloadToken((prev) => prev + 1)
      return
    }
    setUnlinkedPageIndex(0)
    setUnlinkedSearchApplied(trimmed)
  }

  function handleClearUnlinkedSearch() {
    setUnlinkedSearchDraft('')
    setUnlinkedPageIndex(0)
    setUnlinkedSearchApplied('')
  }

  useEffect(() => {
    if (data && pendingRestore.current) {
      pendingRestore.current = false
      const target = restoreRef.current ?? headingRef.current
      target?.focus()
    }
  }, [data])

  useEffect(() => {
    if (obReview) {
      reviewHeadingRef.current?.focus()
    } else if (composer) {
      composerHeadingRef.current?.focus()
    }
  }, [composer, obReview])

  const reload = () => setReloadToken((previous) => previous + 1)

  function openGeneralExpenseComposer() {
    if (!data || locked) return
    controller.dismissResolution()
    setComposer({ kind: 'general_expense' })
    setObDescription('')
    setObAmountInput('')
    setObCounterparty('')
    setObDueDate('')
    setObPayNow(false)
    setObPayDate(data.businessDate)
    setObPayMethod('pix')
    setObNotes('')
    setObError(null)
    setObReview(null)
  }

  function openDirectCostComposer(cost: UnlinkedDirectCostItem) {
    if (!data || locked) return
    controller.dismissResolution()
    setComposer({ kind: 'direct_item_cost', cost })
    setObDescription(`${cost.itemSku} · ${cost.description}`)
    setObAmountInput('')
    setObCounterparty('')
    setObDueDate('')
    setObPayNow(true)
    setObPayDate(data.businessDate)
    setObPayMethod('pix')
    setObNotes('')
    setObError(null)
    setObReview(null)
  }

  function handlePrepareObligationReview(event: FormEvent) {
    event.preventDefault()
    if (!data || !composer || locked) return
    controller.dismissResolution()
    setObError(null)

    const trimmedDesc = obDescription.trim()
    if (trimmedDesc.length === 0 || trimmedDesc.length > 240) {
      setObError('Informe uma descrição entre 1 e 240 caracteres.')
      return
    }

    let amountCents = composer.kind === 'direct_item_cost' ? composer.cost.amountCents : null
    if (composer.kind === 'general_expense') {
      const parsed = parseBrlInputToCents(obAmountInput)
      if (!parsed.ok || parsed.value === null || parsed.value <= 0) {
        setObError('Informe um valor positivo em reais (ex.: 120,00).')
        return
      }
      amountCents = parsed.value
    }

    const effectivePayDate = obPayDate || data.businessDate
    if (obPayNow) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectivePayDate) || effectivePayDate < '1970-01-01') {
        setObError('Informe a data efetiva do pagamento.')
        return
      }
      if (effectivePayDate > data.businessDate) {
        setObError(
          `A data efetiva não pode ser posterior a ${formatIsoDatePtBr(data.businessDate)}, data atual da empresa.`,
        )
        return
      }
    }

    const payload: CreateObligationInput = {
      companyId,
      idempotencyKey: generateIdempotencyKey(
        composer.kind === 'direct_item_cost' ? 'fin01-dcost' : 'fin01-gexp',
      ),
      obligationOrigin: composer.kind,
      description: trimmedDesc,
      competenceDate:
        composer.kind === 'direct_item_cost' ? composer.cost.businessDate : data.businessDate,
      originalAmountCents: amountCents!,
      dueDate: obPayNow ? null : obDueDate.trim() || null,
      originCostEntryId: composer.kind === 'direct_item_cost' ? composer.cost.costEntryId : null,
      counterpartyName: obCounterparty.trim() || null,
      notes: obNotes.trim() || null,
      initialPaymentCents: obPayNow ? amountCents! : null,
      initialPaymentDate: obPayNow ? effectivePayDate : null,
      paymentMethod: obPayNow && obPayMethod ? obPayMethod : null,
    }
    setObReview({ payload })
  }

  function handleConfirmObligation() {
    if (!obReview || locked) return
    const attempt = obReview
    setObReview(null)
    void controller.submitObligation(attempt)
  }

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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Financeiro"
        headingRef={headingRef}
        context={
          data
            ? `Data da empresa: ${formatIsoDatePtBr(data.businessDate)} (${data.timezone})`
            : 'Contas a pagar e caixa'
        }
        actions={
          <>
            {data ? (
              <button
                type="button"
                onClick={openGeneralExpenseComposer}
                disabled={locked}
                className={PRIMARY_BUTTON}
              >
                <PlusIcon className="h-4 w-4 shrink-0" />
                <span>Registrar despesa geral</span>
              </button>
            ) : null}
            <button type="button" onClick={reload} disabled={refreshing} className={SECONDARY_BUTTON}>
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>{refreshing && data ? 'Atualizando...' : 'Atualizar'}</span>
            </button>
          </>
        }
      />

      {composer && data ? (
        <section
          aria-labelledby="titulo-nova-obrigacao-financeiro"
          className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6"
        >
          {!obReview ? (
            <form noValidate onSubmit={handlePrepareObligationReview} className="flex flex-col gap-3">
              <div>
                <h2
                  id="titulo-nova-obrigacao-financeiro"
                  ref={composerHeadingRef}
                  tabIndex={-1}
                  className="text-base font-bold text-[var(--hm-text)] focus:outline-none"
                >
                  {composer.kind === 'direct_item_cost'
                    ? `Vincular / pagar custo direto · ${composer.cost.itemSku}`
                    : 'Registrar despesa geral da empresa'}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  {composer.kind === 'direct_item_cost'
                    ? `Valor exato já registrado na peça (${formatBrlCents(composer.cost.amountCents)} em ${formatIsoDatePtBr(composer.cost.businessDate)}). A liquidação gera saída no caixa uma única vez sem duplicar o custo da unidade.`
                    : 'Despesa geral vinculada à empresa, sem imputar custo a nenhuma peça. Você revisará valor e data antes de confirmar.'}
                </p>
              </div>

              {obError ? (
                <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
                  {obError}
                </p>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                  <label htmlFor="fin-ob-desc" className={FIELD_LABEL}>
                    Descrição
                  </label>
                  <input
                    id="fin-ob-desc"
                    type="text"
                    maxLength={240}
                    value={obDescription}
                    onChange={(event) => {
                      setObDescription(event.target.value)
                      setObError(null)
                    }}
                    placeholder={
                      composer.kind === 'direct_item_cost'
                        ? 'Descrição do custo direto'
                        : 'Ex.: Embalagens antiestáticas, internet bancada'
                    }
                    className={FIELD}
                  />
                </div>

                {composer.kind === 'general_expense' ? (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor="fin-ob-amount" className={FIELD_LABEL}>
                      Valor (R$)
                    </label>
                    <input
                      id="fin-ob-amount"
                      type="text"
                      inputMode="decimal"
                      value={obAmountInput}
                      onChange={(event) => {
                        setObAmountInput(event.target.value)
                        setObError(null)
                      }}
                      placeholder="Ex.: 120,00"
                      className={FIELD}
                    />
                  </div>
                ) : (
                  <div className="hm-surface-subtle flex flex-col justify-center rounded-xl p-3">
                    <span className="text-xs font-semibold text-[var(--hm-text-muted)]">
                      Valor vinculado (EST-03)
                    </span>
                    <span className="mt-0.5 text-sm font-bold tabular-nums text-[var(--hm-text)]">
                      {formatBrlCents(composer.cost.amountCents)}
                    </span>
                  </div>
                )}

                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="fin-ob-counterparty" className={FIELD_LABEL}>
                    Fornecedor / destinatário (opcional)
                  </label>
                  <input
                    id="fin-ob-counterparty"
                    type="text"
                    maxLength={160}
                    value={obCounterparty}
                    onChange={(event) => setObCounterparty(event.target.value)}
                    placeholder="Ex.: Loja de insumos / técnico"
                    className={FIELD}
                  />
                </div>

                {!obPayNow ? (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor="fin-ob-due" className={FIELD_LABEL}>
                      Vencimento (opcional)
                    </label>
                    <input
                      id="fin-ob-due"
                      type="date"
                      value={obDueDate}
                      onChange={(event) => setObDueDate(event.target.value)}
                      className={FIELD}
                    />
                  </div>
                ) : null}

                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="fin-ob-notes" className={FIELD_LABEL}>
                    Observações (opcional)
                  </label>
                  <input
                    id="fin-ob-notes"
                    type="text"
                    maxLength={240}
                    value={obNotes}
                    onChange={(event) => setObNotes(event.target.value)}
                    className={FIELD}
                  />
                </div>
              </div>

              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-[var(--hm-text)] sm:text-sm">
                <input
                  type="checkbox"
                  checked={obPayNow}
                  onChange={(event) => {
                    setObPayNow(event.target.checked)
                    setObError(null)
                  }}
                  className="h-4 w-4 accent-[var(--hm-action)]"
                />
                <span>Confirmar pagamento integral imediato no caixa</span>
              </label>

              {obPayNow ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor="fin-ob-paydate" className={FIELD_LABEL}>
                      Data efetiva do pagamento
                    </label>
                    <input
                      id="fin-ob-paydate"
                      type="date"
                      max={data.businessDate}
                      value={obPayDate || data.businessDate}
                      onChange={(event) => {
                        setObPayDate(event.target.value)
                        setObError(null)
                      }}
                      className={FIELD}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor="fin-ob-method" className={FIELD_LABEL}>
                      Meio de pagamento (opcional)
                    </label>
                    <select
                      id="fin-ob-method"
                      value={obPayMethod}
                      onChange={(event) => setObPayMethod(event.target.value as PaymentMethod | '')}
                      className={FIELD}
                    >
                      <option value="">Não informado</option>
                      {PAYMENT_METHOD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setComposer(null)
                    setObError(null)
                  }}
                  className={SECONDARY_BUTTON}
                >
                  Cancelar
                </button>
                <button type="submit" disabled={locked} className={PRIMARY_BUTTON}>
                  {composer.kind === 'direct_item_cost'
                    ? 'Revisar vínculo de custo direto'
                    : 'Revisar despesa geral'}
                </button>
              </div>
            </form>
          ) : (
            <div className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4">
              <h2
                id="titulo-nova-obrigacao-financeiro"
                ref={reviewHeadingRef}
                tabIndex={-1}
                className="text-base font-bold text-[var(--hm-text)] focus:outline-none"
              >
                Revisão antes de confirmar
              </h2>
              <dl className="grid grid-cols-1 gap-3 tabular-nums sm:grid-cols-2 lg:grid-cols-4">
                <div className="min-w-0">
                  <dt className="text-xs text-[var(--hm-text-muted)]">Origem</dt>
                  <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
                    {OBLIGATION_ORIGIN_LABELS[obReview.payload.obligationOrigin]}
                  </dd>
                  <dd className="text-xs break-words text-[var(--hm-text-secondary)]">
                    {obReview.payload.description}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-[var(--hm-text-muted)]">Valor da obrigação</dt>
                  <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
                    {formatBrlCents(obReview.payload.originalAmountCents)}
                  </dd>
                  <dd className="text-xs text-[var(--hm-text-secondary)]">
                    Competência {formatIsoDatePtBr(obReview.payload.competenceDate)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-[var(--hm-text-muted)]">Saída imediata no caixa</dt>
                  <dd className="text-sm font-bold break-words text-[var(--hm-text)]">
                    {obReview.payload.initialPaymentCents
                      ? formatBrlCents(obReview.payload.initialPaymentCents)
                      : 'Nenhuma (fica em aberto)'}
                  </dd>
                  <dd className="text-xs text-[var(--hm-text-secondary)]">
                    {obReview.payload.initialPaymentDate
                      ? `Data efetiva: ${formatIsoDatePtBr(obReview.payload.initialPaymentDate)}`
                      : `Vencimento: ${obReview.payload.dueDate ? formatIsoDatePtBr(obReview.payload.dueDate) : 'Não informado'}`}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-[var(--hm-text-muted)]">
                    {obReview.payload.initialPaymentCents ? 'Meio de pagamento' : 'Saldo previsto'}
                  </dt>
                  <dd className="text-sm font-bold text-[var(--hm-text)]">
                    {obReview.payload.initialPaymentCents
                      ? obReview.payload.paymentMethod
                        ? PAYMENT_METHOD_LABELS[obReview.payload.paymentMethod]
                        : 'Não informado'
                      : formatBrlCents(obReview.payload.originalAmountCents)}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--hm-border)] pt-3">
                <button
                  type="button"
                  onClick={() => setObReview(null)}
                  className={SECONDARY_BUTTON}
                >
                  Editar dados
                </button>
                <button
                  type="button"
                  disabled={locked}
                  onClick={handleConfirmObligation}
                  className={PRIMARY_BUTTON}
                >
                  {obReview.payload.obligationOrigin === 'direct_item_cost'
                    ? 'Confirmar vínculo de custo direto'
                    : 'Confirmar despesa geral'}
                </button>
              </div>
            </div>
          )}
        </section>
      ) : null}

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
                  {CASH_ENTRY_ORIGIN_LABELS[origin]}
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
            {query.origin === 'all' ? 'todas' : CASH_ENTRY_ORIGIN_LABELS[query.origin]} · situação{' '}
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
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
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
                    <dt className="text-[var(--hm-text-secondary)]">{CASH_ENTRY_ORIGIN_LABELS[origin]}</dt>
                    <dd className="font-semibold tabular-nums text-[var(--hm-text)]">
                      {formatBrlCents(data.cashFiltered.byOrigin[origin] ?? 0n)}
                    </dd>
                  </div>
                ))}
              </dl>
            </Panel>
          </div>

          {service.queryOpeningSettlements && service.recordOpeningSettlement && (
            <OpeningBalancesPanel key={reloadToken + ':' + revision} companyId={companyId}
              controller={controller} query={service.queryOpeningSettlements} locked={locked} />
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
            <Panel
              id="titulo-obrigacoes"
              title="Obrigações"
              note="Filtradas por origem e situação, sem limite de período. Sem filtro de origem, o CSV também inclui contas da abertura."
            >
              {exportEntries ? (
                <ExportControl
                  kind="obligations"
                  state={exportCurrent?.kind === 'obligations' ? exportCurrent : null}
                  anyLoading={exportAnyLoading}
                  onExport={(kind) => void handleExportCsv(kind)}
                />
              ) : null}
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
                  <div className="min-w-0 overflow-x-auto">
                    <table className={TABLE}>
                      <caption className="sr-only">Obrigações</caption>
                      <thead className={THEAD}>
                        <tr>
                          <th scope="col" className={TH}>Obrigação</th>
                          <th scope="col" className={TH}>Vencimento</th>
                          <th scope="col" className={`${TH} sm:text-right`}>Valor</th>
                          <th scope="col" className={TH}>Ações</th>
                        </tr>
                      </thead>
                      <tbody className={TBODY}>
                        {data.obligations.map((obligation) => {
                          const tone = dueTone(obligation, data.businessDate)
                          return (
                            <tr key={obligation.id} className={TR}>
                              <td className={TD}>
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
                                    <span className="rounded-full bg-[var(--hm-risk)] px-2 py-0.5 font-bold text-white">
                                      Vencida
                                    </span>
                                  ) : null}
                                </div>
                                <h3 className="mt-1.5 text-sm font-semibold break-words text-[var(--hm-text)]">
                                  {obligation.description}
                                </h3>
                                {obligation.counterpartyName ? (
                                  <p className="text-xs break-words text-[var(--hm-text-secondary)]">
                                    {obligation.counterpartyName}
                                  </p>
                                ) : null}
                              </td>
                              <td className={`${TD} text-xs break-words ${tone === 'overdue' ? 'font-semibold text-[var(--hm-risk)]' : tone === 'soon' ? 'font-semibold text-[var(--hm-attention)]' : 'text-[var(--hm-text-secondary)]'}`}>
                                {obligation.dueDate
                                  ? `Vence em ${formatIsoDatePtBr(obligation.dueDate)}`
                                  : 'Sem vencimento informado'}
                              </td>
                              <td className={`${TD} text-sm tabular-nums sm:text-right`}>
                                <p className="break-words text-[var(--hm-text)]">
                                  Em aberto: <strong>{formatBrlCents(obligation.remainingAmountCents)}</strong>{' '}
                                  de {formatBrlCents(obligation.originalAmountCents)}
                                </p>
                              </td>
                              <td className={TD}>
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
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Panel>

            <Panel
              id="titulo-movimentos"
              title="Movimentos de caixa"
              note="Filtrados por período e origem."
            >
              {exportEntries ? (
                <ExportControl
                  kind="cash"
                  state={exportCurrent?.kind === 'cash' ? exportCurrent : null}
                  anyLoading={exportAnyLoading}
                  onExport={(kind) => void handleExportCsv(kind)}
                />
              ) : null}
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
                  <div className="min-w-0 overflow-x-auto">
                    <table className={TABLE}>
                      <caption className="sr-only">Movimentos de caixa</caption>
                      <thead className={THEAD}>
                        <tr>
                          <th scope="col" className={TH}>Movimento</th>
                          <th scope="col" className={TH}>Origem e meio</th>
                          <th scope="col" className={TH}>Ações</th>
                        </tr>
                      </thead>
                      <tbody className={TBODY}>
                        {data.cashEntries.map((entry) => (
                          <tr key={entry.id} className={TR}>
                            <td className={`${TD} tabular-nums`}>
                              <p className={`text-sm font-semibold break-words ${entry.entryDirection === 'outflow' ? 'text-[var(--hm-text)]' : 'text-[var(--hm-gain)]'}`}>
                                {entry.entryDirection === 'outflow' ? 'Saída' : 'Entrada'} de{' '}
                                {formatBrlCents(entry.amountCents)} em{' '}
                                {formatIsoDatePtBr(entry.effectiveDate)}
                              </p>
                              <p className="text-sm break-words text-[var(--hm-text)]">{entry.description}</p>
                            </td>
                            <td className={`${TD} text-xs break-words text-[var(--hm-text-secondary)]`}>
                              {CASH_ENTRY_ORIGIN_LABELS[entry.entryOrigin]} ·{' '}
                              {entry.paymentMethod
                                ? PAYMENT_METHOD_LABELS[entry.paymentMethod]
                                : 'Meio não informado'}
                            </td>
                            <td className={TD}>
                                <div className="flex flex-wrap gap-2">
                                  {entry.obligationId ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenObligation(entry.obligationId!)}
                                      aria-label={`Ver obrigação do movimento: ${entry.description}`}
                                      className={SECONDARY_BUTTON}
                                    >
                                      Ver obrigação
                                    </button>
                                  ) : null}
                                  {entry.originReservationId && onOpenReservation ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenReservation(entry.originReservationId!)}
                                      aria-label={`Ver reserva do movimento: ${entry.description}`}
                                      className={SECONDARY_BUTTON}
                                    >
                                      Ver reserva
                                    </button>
                                  ) : null}
                                  {entry.originSaleId && onOpenSale ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenSale(entry.originSaleId!)}
                                      aria-label={`Ver venda do movimento: ${entry.description}`}
                                      className={SECONDARY_BUTTON}
                                    >
                                      Ver venda
                                    </button>
                                  ) : null}
                                  {entry.originExchangeId && onOpenExchange ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenExchange(entry.originExchangeId!)}
                                      aria-label={`Ver troca do movimento: ${entry.description}`}
                                      className={SECONDARY_BUTTON}
                                    >
                                      Ver troca
                                    </button>
                                  ) : null}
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
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Panel>
          </div>

          {exportEntries ? (
            <Panel
              id="titulo-recebiveis"
              title="Contas a receber de vendas"
              note="O período do caixa filtra pela data da venda. Origem, situação das obrigações e aquisição não se aplicam. Saldos de reservas e da abertura ficam de fora."
            >
              <ExportControl
                kind="receivables"
                state={exportCurrent?.kind === 'receivables' ? exportCurrent : null}
                anyLoading={exportAnyLoading}
                onExport={(kind) => void handleExportCsv(kind)}
              />
            </Panel>
          ) : null}

          {showUnlinkedPanel ? (
            <Panel
              id="titulo-custos-sem-obrigacao"
              title={`Custos de peças sem obrigação vinculada (${totalUnlinkedCount})`}
              note="Já compõem o custo da peça, sem pagamento registrado aqui. Independe do recorte de período; use a busca ou a paginação para alcançar qualquer custo antigo."
            >
              {hasUnlinkedRpc ? (
                <form
                  onSubmit={handleUnlinkedSearchSubmit}
                  aria-label="Buscar custos diretos sem obrigação"
                  className="flex flex-col gap-2 sm:flex-row sm:items-end"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <label htmlFor="unlinked-costs-search" className={FIELD_LABEL}>
                      Buscar por SKU, peça ou descrição
                    </label>
                    <input
                      id="unlinked-costs-search"
                      type="search"
                      maxLength={120}
                      value={unlinkedSearchDraft}
                      onChange={(event) => setUnlinkedSearchDraft(event.target.value)}
                      placeholder="Ex.: GPU-0001 ou pasta térmica"
                      className={FIELD}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={unlinkedLoading} className={PRIMARY_BUTTON}>
                      Buscar custos
                    </button>
                    {unlinkedSearchApplied ? (
                      <button
                        type="button"
                        disabled={unlinkedLoading}
                        onClick={handleClearUnlinkedSearch}
                        className={SECONDARY_BUTTON}
                      >
                        Limpar busca
                      </button>
                    ) : null}
                  </div>
                </form>
              ) : null}

              {unlinkedError ? (
                <div role="alert" className="hm-badge-attention flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-sm">
                  <span>{unlinkedError}</span>
                  <button
                    type="button"
                    onClick={() => setUnlinkedReloadToken((prev) => prev + 1)}
                    className={SECONDARY_BUTTON}
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : null}

              {hasUnlinkedRpc && (filteredUnlinkedCount > displayedUnlinkedItems.length || unlinkedSearchApplied) ? (
                <p className="text-xs text-[var(--hm-text-secondary)]">
                  {filteredUnlinkedCount === 0
                    ? `Nenhum custo direto encontrado para "${unlinkedSearchApplied}" entre ${totalUnlinkedCount} elegíveis.`
                    : `Mostrando ${unlinkedPageIndex * UNLINKED_COSTS_PAGE_SIZE + 1}–${unlinkedPageIndex * UNLINKED_COSTS_PAGE_SIZE + displayedUnlinkedItems.length} de ${filteredUnlinkedCount}${unlinkedSearchApplied ? ` encontrado(s) (total elegível: ${totalUnlinkedCount})` : ' custos diretos elegíveis'} · página ${unlinkedPageIndex + 1} de ${unlinkedPageCount}.`}
                </p>
              ) : null}

              {unlinkedLoading && displayedUnlinkedItems.length === 0 ? (
                <Notice>Carregando custos diretos elegíveis...</Notice>
              ) : displayedUnlinkedItems.length === 0 ? (
                <Notice>
                  {unlinkedSearchApplied
                    ? 'Nenhum custo direto sem obrigação corresponde à busca.'
                    : 'Nenhum custo direto sem obrigação nesta página.'}
                </Notice>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {displayedUnlinkedItems.map((cost) => (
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
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => openDirectCostComposer(cost)}
                          aria-label={`Vincular ou pagar custo direto: ${cost.itemSku}`}
                          className={PRIMARY_BUTTON}
                        >
                          Vincular / pagar
                        </button>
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
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {hasUnlinkedRpc && unlinkedPageCount > 1 ? (
                <nav
                  aria-label="Paginação de custos diretos sem obrigação"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hm-border)] pt-3"
                >
                  <span className="text-xs font-medium text-[var(--hm-text-secondary)]">
                    Página {unlinkedPageIndex + 1} de {unlinkedPageCount}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={unlinkedLoading || unlinkedPageIndex === 0}
                      onClick={() => setUnlinkedPageIndex((prev) => Math.max(0, prev - 1))}
                      className={SECONDARY_BUTTON}
                    >
                      Anteriores
                    </button>
                    <button
                      type="button"
                      disabled={unlinkedLoading || unlinkedPageIndex >= unlinkedPageCount - 1}
                      onClick={() =>
                        setUnlinkedPageIndex((prev) => Math.min(unlinkedPageCount - 1, prev + 1))
                      }
                      className={SECONDARY_BUTTON}
                    >
                      Próximos
                    </button>
                    {unlinkedPageCount > 2 && unlinkedPageIndex < unlinkedPageCount - 1 ? (
                      <button
                        type="button"
                        disabled={unlinkedLoading}
                        onClick={() => setUnlinkedPageIndex(unlinkedPageCount - 1)}
                        className={SECONDARY_BUTTON}
                      >
                        Mais antigos
                      </button>
                    ) : null}
                  </div>
                </nav>
              ) : null}
            </Panel>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
