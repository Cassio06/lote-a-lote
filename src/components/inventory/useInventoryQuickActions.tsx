import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useToast } from '../ui/Toast'
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { formatBrlCents, formatCentsForInput, parseBrlInputToCents } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import { validateListedPriceInput } from '../../domain/inventory'
import type { InventoryListItem, InventoryPage, InventoryService } from '../../inventory/types'
import { BookmarkIcon, CheckCircleIcon, ShoppingBagIcon, TagIcon } from '../Icons'
import {
  canChangeListedPrice,
  canReleaseFromTriage,
  canReserveRow,
  canSellRow,
  changeRowPrice,
  releaseFromTriage,
  runBatch,
  type BatchReport,
  type QuickMutationContext,
  type QuickOutcome,
} from './inventoryQuickMutations'
import { BulkDialog, type BatchKind } from './BulkDialog'

interface Options {
  readonly service: InventoryService | null
  readonly userId: string
  readonly companyId: string
  readonly page: InventoryPage | null
  /** Há pendência de preço/registro, ou outra operação ocupando a lista. */
  readonly locked: boolean
  readonly onSellItem?: (itemId: string) => void
  readonly onReserveItem?: (itemId: string) => void
  readonly onMarkersChanged: () => void
  readonly onSessionExpired: () => void
  readonly onReload: () => void
}

type BatchReview = { readonly targets: readonly InventoryListItem[] } & (
  | { readonly kind: 'release' }
  | { readonly kind: 'price'; readonly priceCents: MoneyCents }
)

interface Progress {
  readonly kind: BatchKind
  readonly done: number
  readonly total: number
}

const btn =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'
const btnPrimary =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--hm-action)] px-3 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'

export function useInventoryQuickActions(opts: Options) {
  const { service, userId, companyId, page, locked, onSellItem, onReserveItem } = opts
  const { show } = useToast()
  const [review, setReview] = useState<BatchReview | null>(null)
  const [selectedIds, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [priceDialogOpen, setPriceDialogOpen] = useState(false)
  const [bulkPriceInput, setBulkPriceInput] = useState('')
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [report, setReport] = useState<{ kind: BatchKind; data: BatchReport } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editInput, setEditInput] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [rowBusyId, setRowBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const busyRef = useRef(false)

  const rows = useMemo(() => page?.items ?? [], [page])
  // A seleção só vale para unidades que continuam na página exibida.
  const selected = useMemo(
    () => new Set(rows.filter((entry) => selectedIds.has(entry.item.id)).map((entry) => entry.item.id)),
    [rows, selectedIds],
  )
  const busy = progress !== null || rowBusyId !== null
  const blocked = locked || busy

  const ctx: QuickMutationContext | null = useMemo(
    () =>
      service && page
        ? {
            service,
            userId,
            companyId,
            businessDate: page.businessDate,
            onMarkersChanged: opts.onMarkersChanged,
            onSessionExpired: opts.onSessionExpired,
          }
        : null,
    [service, page, userId, companyId, opts.onMarkersChanged, opts.onSessionExpired],
  )

  const selectedRows = rows.filter((entry) => selected.has(entry.item.id))
  const releasable = selectedRows.filter((entry) => canReleaseFromTriage(entry, service))
  const priceable = selectedRows.filter(canChangeListedPrice)

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function messageFor(outcome: QuickOutcome): { tone: 'ok' | 'error'; text: string } | null {
    if (outcome.status === 'session') return null
    return { tone: outcome.status === 'done' ? 'ok' : 'error', text: outcome.message }
  }

  async function releaseOne(row: InventoryListItem) {
    if (!ctx || busyRef.current || blocked) return
    busyRef.current = true
    setRowBusyId(row.item.id)
    setNotice(null)
    const outcome = await releaseFromTriage(ctx, row)
    busyRef.current = false
    setRowBusyId(null)
    if (outcome.status === 'done') show(outcome.message, 'success')
    setNotice(messageFor(outcome))
    opts.onReload()
  }

  async function savePriceInline(row: InventoryListItem) {
    if (!ctx || busyRef.current || blocked) return
    const validation = validateListedPriceInput(editInput, row.item.listed_price_cents)
    if (!validation.ok) {
      setEditError(validation.error)
      return
    }
    busyRef.current = true
    setRowBusyId(row.item.id)
    setEditError(null)
    const outcome = await changeRowPrice(ctx, row, validation.newCents)
    busyRef.current = false
    setRowBusyId(null)
    if (outcome.status === 'failed') {
      setEditError(outcome.message)
      opts.onReload()
      return
    }
    setEditingId(null)
    if (outcome.status === 'done') show(outcome.message, 'success')
    setNotice(messageFor(outcome))
    opts.onReload()
  }

  function openEditor(row: InventoryListItem) {
    if (blocked) return
    setEditError(null)
    setEditInput(formatCentsForInput(row.item.listed_price_cents))
    setEditingId(row.item.id)
  }

  function reviewPrice() {
    const parsed = parseBrlInputToCents(bulkPriceInput)
    if (!parsed.ok || parsed.value === null) {
      setDialogError(parsed.ok ? 'Informe o preço em reais (use 0,00 para preço zero).' : parsed.error)
      return
    }
    const cents = parsed.value
    const targets = priceable.filter((row) => row.item.listed_price_cents !== cents)
    if (targets.length === 0) {
      setDialogError('Todas as unidades selecionadas já estão com esse preço.')
      return
    }
    setPriceDialogOpen(false)
    setReview({ kind: 'price', targets, priceCents: cents })
  }

  async function runBulk(batch: BatchReview) {
    if (!ctx || busyRef.current || blocked) return
    const { kind, targets } = batch
    const run = batch.kind === 'release'
      ? (row: InventoryListItem) => releaseFromTriage(ctx, row)
      : (row: InventoryListItem) => changeRowPrice(ctx, row, batch.priceCents)
    setReview(null)
    busyRef.current = true
    setDialogError(null)
    setNotice(null)
    setReport(null)
    setProgress({ kind, done: 0, total: targets.length })
    const data = await runBatch(targets, run, (done, total) => setProgress({ kind, done, total }))
    busyRef.current = false
    setProgress(null)
    setReport({ kind, data })
    if (data.succeeded > 0) show(kind === 'release' ? 'Liberações registradas.' : 'Preços salvos.', 'success')
    const failedIds = new Set(data.failures.map((failure) => failure.itemId))
    setSelected(failedIds)
    opts.onReload()
  }

  const bulkDisabled = blocked || !ctx

  const bulkBar: ReactNode = (
    <>
      {selectedRows.length > 0 && !progress ? (
        <div
          role="region"
          aria-label="Ações para as unidades selecionadas"
          className="hm-surface flex flex-wrap items-center gap-2 rounded-2xl p-3"
        >
          <span className="text-sm font-semibold text-[var(--hm-text)]">
            {selectedRows.length} {selectedRows.length === 1 ? 'selecionada' : 'selecionadas'}
          </span>
          {releasable.length > 0 ? (
            <button type="button" className={btnPrimary} disabled={bulkDisabled} onClick={() => setReview({ kind: 'release', targets: releasable })}>
              <CheckCircleIcon className="h-4 w-4 shrink-0" />
              Liberar {releasable.length} {releasable.length === 1 ? 'selecionada' : 'selecionadas'}
            </button>
          ) : null}
          {priceable.length > 0 ? (
            <button
              type="button"
              className={btn}
              disabled={bulkDisabled}
              onClick={() => {
                setBulkPriceInput('')
                setDialogError(null)
                setPriceDialogOpen(true)
              }}
            >
              <TagIcon className="h-4 w-4 shrink-0" />
              Definir preço ({priceable.length})
            </button>
          ) : null}
          <button type="button" className={btn} onClick={() => setSelected(new Set())}>
            Limpar seleção
          </button>
        </div>
      ) : null}

      {progress ? (
        <p role="status" aria-live="polite" className="hm-surface rounded-2xl p-3 text-sm font-semibold text-[var(--hm-text)]">
          {progress.kind === 'release' ? 'Liberando' : 'Alterando preço'}: {progress.done} de {progress.total} concluídas.
          Não feche esta tela.
        </p>
      ) : null}

      {report ? (
        <section role="status" className="hm-surface flex flex-col gap-2 rounded-2xl p-4 text-sm text-[var(--hm-text)]">
          <p className="font-semibold">
            {report.data.succeeded} de {report.data.total}{' '}
            {report.kind === 'release' ? 'liberadas' : 'com preço alterado'}
            {report.data.failures.length > 0 ? `; ${report.data.failures.length} com problema` : ''}
            {report.data.skipped.length > 0 ? `; ${report.data.skipped.length} não processadas` : ''}.
          </p>
          {report.data.interruptedMessage ? (
            <p className="text-[var(--hm-attention)]">Lote interrompido: {report.data.interruptedMessage}</p>
          ) : null}
          {report.data.failures.length > 0 ? (
            <ul className="list-disc pl-5 text-[var(--hm-text-secondary)]">
              {report.data.failures.map((failure) => (
                <li key={failure.itemId}>
                  <span className="font-mono text-xs">{failure.sku}</span>: {failure.message}
                </li>
              ))}
            </ul>
          ) : null}
          {report.data.skipped.length > 0 ? (
            <p className="text-[var(--hm-text-secondary)]">
              Não processadas: {report.data.skipped.join(', ')}. As com problema continuam selecionadas.
            </p>
          ) : null}
          <div>
            <button type="button" className={btn} onClick={() => setReport(null)}>
              Fechar relatório
            </button>
          </div>
        </section>
      ) : null}

      {notice ? (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`hm-surface rounded-2xl p-3 text-sm font-semibold ${notice.tone === 'error' ? 'text-[var(--hm-attention)]' : 'text-[var(--hm-text)]'}`}
        >
          {notice.text}
        </p>
      ) : null}

      {priceDialogOpen ? (
        <BulkDialog
          count={priceable.length}
          priceInput={bulkPriceInput}
          onPriceInput={setBulkPriceInput}
          error={dialogError}
          onCancel={() => {
            setPriceDialogOpen(false)
            setDialogError(null)
          }}
          onReview={reviewPrice}
        />
      ) : null}
      {review ? (
        <ConfirmDialog
          open
          title={review.kind === 'release' ? 'Liberar para venda?' : 'Aplicar o novo preço?'}
          description={review.kind === 'release'
            ? `Unidades a liberar: ${review.targets.length}. Cada unidade recebe um registro de inspeção.`
            : `Novo preço: ${formatBrlCents(review.priceCents)}. Unidades afetadas: ${review.targets.length}.`}
          confirmLabel={review.kind === 'release' ? 'Liberar' : 'Aplicar preço'}
          cancelLabel="Cancelar"
          tone="default"
          confirmDisabled={blocked || !ctx}
          onCancel={() => setReview(null)}
          onConfirm={() => void runBulk(review)}
        />
      ) : null}
    </>
  )

  function priceCell(row: InventoryListItem, content: ReactNode): ReactNode {
    const { item } = row
    if (editingId === item.id) {
      const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          setEditingId(null)
        }
      }
      return (
        <form
          className="relative z-[2] flex flex-col gap-1"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void savePriceInline(row)
          }}
        >
          <label className="text-xs text-[var(--hm-text-secondary)]" htmlFor={`preco-${item.id}`}>
            Novo preço (R$) de {item.sku}
          </label>
          <input
            id={`preco-${item.id}`}
            type="text"
            inputMode="decimal"
            autoFocus
            value={editInput}
            disabled={rowBusyId === item.id}
            onChange={(event) => setEditInput(event.target.value)}
            onKeyDown={onKey}
            placeholder="Ex.: 1.250,00"
            className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
          />
          <span className="text-xs text-[var(--hm-text-muted)]">Enter salva, Esc cancela.</span>
          {editError ? <span role="alert" className="text-xs text-[var(--hm-attention)]">{editError}</span> : null}
        </form>
      )
    }
    if (!canChangeListedPrice(row)) return content
    return (
      <button
        type="button"
        disabled={blocked}
        aria-label={`Alterar preço de ${item.sku}`}
        onClick={() => openEditor(row)}
        className="relative z-[2] min-h-11 w-full cursor-pointer rounded-lg text-left hover:bg-[var(--hm-surface-subtle)] disabled:cursor-not-allowed"
      >
        {content}
      </button>
    )
  }

  function rowActions(row: InventoryListItem): ReactNode {
    const { item } = row
    const selectable = canReleaseFromTriage(row, service) || canChangeListedPrice(row)
    return (
      <div className="flex flex-wrap items-center gap-2">
        {selectable ? (
          <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              className="h-5 w-5 cursor-pointer"
              checked={selected.has(item.id)}
              disabled={busy}
              onChange={() => toggle(item.id)}
              aria-label={`Selecionar ${item.sku}`}
            />
          </label>
        ) : null}
        {canReleaseFromTriage(row, service) ? (
          <button type="button" className={btnPrimary} disabled={blocked} aria-label={`Liberar ${item.sku}`} onClick={() => void releaseOne(row)}>
            <CheckCircleIcon className="h-4 w-4 shrink-0" />
            <span>{rowBusyId === item.id ? 'Liberando...' : 'Liberar'}</span>
          </button>
        ) : null}
        {canSellRow(row, onSellItem) ? (
          <button type="button" className={btnPrimary} disabled={blocked} aria-label={`Vender ${item.sku}`} onClick={() => onSellItem?.(item.id)}>
            <ShoppingBagIcon className="h-4 w-4 shrink-0" />
            <span>Vender</span>
          </button>
        ) : null}
        {canReserveRow(row, onReserveItem) ? (
          <button type="button" className={btn} disabled={blocked} aria-label={`Reservar ${item.sku}`} onClick={() => onReserveItem?.(item.id)}>
            <BookmarkIcon className="h-4 w-4 shrink-0" />
            <span>Reservar</span>
          </button>
        ) : null}
        {canChangeListedPrice(row) ? (
          <button type="button" className={btn} disabled={blocked} aria-label={`Preço de ${item.sku}`} onClick={() => openEditor(row)}>
            <TagIcon className="h-4 w-4 shrink-0" />
            <span>Preço</span>
          </button>
        ) : null}
      </div>
    )
  }

  return { bulkBar, rowActions, priceCell }
}
