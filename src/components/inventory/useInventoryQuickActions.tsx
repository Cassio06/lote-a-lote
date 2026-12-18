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
import { InventoryStatusAction } from './InventoryStatusAction'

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
  /** Chamado após "Liberar", quando o botão usado deixa de existir. */
  readonly onReleased?: () => void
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

function batchSummary(kind: BatchKind, data: BatchReport): string {
  const what = kind === 'release' ? 'liberadas' : 'com preço alterado'
  const problems = data.failures.length > 0 ? `; ${data.failures.length} com problema` : ''
  const skipped = data.skipped.length > 0 ? `; ${data.skipped.length} não processadas` : ''
  return `${data.succeeded} de ${data.total} ${what}${problems}${skipped}.`
}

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

  // Sucesso vira só toast; erro e resultado incerto ficam só na faixa da lista, sem sumir sozinhos.
  function reportOutcome(outcome: QuickOutcome) {
    if (outcome.status === 'done') {
      show(outcome.message, 'success')
      setNotice(null)
      return
    }
    setNotice(messageFor(outcome))
  }

  async function releaseOne(row: InventoryListItem) {
    if (!ctx || busyRef.current || blocked) return
    busyRef.current = true
    setRowBusyId(row.item.id)
    setNotice(null)
    const outcome = await releaseFromTriage(ctx, row)
    busyRef.current = false
    setRowBusyId(null)
    reportOutcome(outcome)
    opts.onReload()
    // O botão "Liberar" some da linha; o foco vai para o título da tela.
    opts.onReleased?.()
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
    reportOutcome(outcome)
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
    // Lote sem problema: um único toast com o resumo. Com problema: só o relatório na tela, que fica até ser fechado.
    const clean = data.failures.length === 0 && data.skipped.length === 0 && !data.interruptedMessage
    if (clean) show(batchSummary(kind, data), 'success')
    else setReport({ kind, data })
    const failedIds = new Set(data.failures.map((failure) => failure.itemId))
    setSelected(failedIds)
    opts.onReload()
    if (kind === 'release') opts.onReleased?.()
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
          <p className="font-semibold">{batchSummary(report.kind, report.data)}</p>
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
      const saving = rowBusyId === item.id
      return (
        <form
          className="hm-price-edit relative z-[2] flex flex-col gap-1.5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void savePriceInline(row)
          }}
          onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setEditingId(null)
            }
          }}
        >
          <label className="text-xs text-[var(--hm-text-secondary)]" htmlFor={`preco-${item.id}`}>
            Novo preço de {item.sku}
          </label>
          <div className="flex w-full items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 focus-within:border-[var(--hm-action)]">
            <span aria-hidden="true" className="shrink-0 whitespace-nowrap text-sm font-semibold text-[var(--hm-text-secondary)]">R$</span>
            <input
              id={`preco-${item.id}`}
              type="text"
              inputMode="decimal"
              autoFocus
              value={editInput}
              disabled={saving}
              aria-invalid={editError ? true : undefined}
              onChange={(event) => setEditInput(event.target.value)}
              placeholder="1.250,00"
              className="min-h-11 w-full min-w-0 bg-transparent py-2 text-sm text-[var(--hm-text)] tabular-nums outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={btnPrimary} disabled={saving}>
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
            <button type="button" className={btn} disabled={saving} onClick={() => setEditingId(null)}>
              Cancelar
            </button>
          </div>
          {editError ? <span role="alert" className="text-xs text-[var(--hm-attention)]">{editError}</span> : null}
        </form>
      )
    }
    if (!canChangeListedPrice(row)) return content
    // Única parada de teclado para o preço da linha: o botão da própria célula.
    return (
      <button
        type="button"
        disabled={blocked}
        aria-label={`Alterar preço de ${item.sku}`}
        onClick={() => openEditor(row)}
        className="hm-price-btn relative z-[2] flex min-h-11 w-full cursor-pointer items-start justify-between gap-2 rounded-lg text-left hover:bg-[var(--hm-surface-subtle)] disabled:cursor-not-allowed"
      >
        <span className="min-w-0">{content}</span>
        <TagIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hm-text-muted)]" />
      </button>
    )
  }

  function rowActions(row: InventoryListItem): ReactNode {
    const { item } = row
    const selectable = canReleaseFromTriage(row, service) || canChangeListedPrice(row)
    return (
      <div className="hm-inv-actions flex flex-wrap items-center gap-2">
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
        {service?.changeInventoryStatus && page && <InventoryStatusAction
          item={item} companyId={companyId} businessDate={page.businessDate} inList locked={blocked}
          change={service.changeInventoryStatus} onChanged={opts.onReload} onSessionExpired={opts.onSessionExpired} />}
      </div>
    )
  }

  return { bulkBar, rowActions, priceCell }
}
