/**
 * Fila de avisos: faixas, filtro por categoria (enviado ao serviço, nunca aplicado no cliente),
 * abas de estado, lista paginada e ações. As contagens das abas e das faixas são da empresa inteira
 * (`counts`); o total do recorte filtrado (`total`) aparece à parte e identificado como tal.
 */
import { useId, type FormEvent } from 'react'
import type { AlertableAgingBand, StockAlertListItem, StockAlertListPage } from '../../alerts'
import { SearchIcon, ChevronLeftIcon, ChevronRightIcon } from '../Icons'
import { ReadError } from '../exchanges/exchangeUi'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertRow, type AlertActionOutcome } from './AlertRow'
import { BandBadge, EmptyNote, LoadingBlock, TabList, type TabDefinition } from './alertsUi'
import {
  ALERT_BANDS_DESC,
  BAND_META,
  CATEGORY_MAX_LENGTH,
  STATUS_TABS,
  emptyMessageFor,
  plural,
  type AlertStatusTabId,
} from './alertsModel'

export type QueueLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly page: StockAlertListPage; readonly refreshing: boolean }

export interface QueueFilters {
  readonly status: AlertStatusTabId
  readonly band: 'all' | AlertableAgingBand
  /** Categoria já enviada ao serviço (vazia = empresa inteira). */
  readonly category: string
  readonly page: number
}

export interface AlertQueueProps {
  readonly filters: QueueFilters
  readonly categoryDraft: string
  readonly categoryOptions: readonly string[]
  readonly load: QueueLoad
  readonly onCategoryDraftChange: (value: string) => void
  readonly onApplyCategory: () => void
  readonly onClearFilters: () => void
  readonly onStatusChange: (status: AlertStatusTabId) => void
  readonly onBandChange: (band: 'all' | AlertableAgingBand) => void
  readonly onPageChange: (page: number) => void
  readonly onRetry: () => void
  readonly onMarkRead: (item: StockAlertListItem) => Promise<AlertActionOutcome>
  readonly onSnooze: (item: StockAlertListItem, until: string) => Promise<AlertActionOutcome>
  readonly onResolve: (item: StockAlertListItem, note: string) => Promise<AlertActionOutcome>
  readonly onOpenInventoryItem?: (itemId: string) => void
}

export const QUEUE_PANEL_PREFIX = 'alt-status'

function tabCount(status: AlertStatusTabId, page: StockAlertListPage | null): number | null {
  if (!page) return null
  const { counts } = page
  switch (status) {
    case 'actionable':
      return counts.actionableCount
    case 'unread':
      return counts.unreadCount
    case 'snoozed':
      return counts.snoozedCount
    case 'suspended':
      return counts.suspendedCount
    case 'resolved':
      return counts.resolvedCount
    case 'all':
      return counts.totalCount
  }
}

export function AlertQueue({
  filters,
  categoryDraft,
  categoryOptions,
  load,
  onCategoryDraftChange,
  onApplyCategory,
  onClearFilters,
  onStatusChange,
  onBandChange,
  onPageChange,
  onRetry,
  onMarkRead,
  onSnooze,
  onResolve,
  onOpenInventoryItem,
}: AlertQueueProps) {
  const listId = useId()
  const page = load.kind === 'ready' ? load.page : null
  const hasFilter = filters.category !== '' || filters.band !== 'all'
  const draftDiffers = categoryDraft.trim() !== filters.category
  const tabs: readonly TabDefinition<AlertStatusTabId>[] = STATUS_TABS.map((tab) => ({
    id: tab.id,
    label: tab.label,
    hint: tab.hint,
    count: tabCount(tab.id, page),
  }))
  const activeTab = STATUS_TABS.find((tab) => tab.id === filters.status)!

  function submitCategory(event: FormEvent) {
    event.preventDefault()
    onApplyCategory()
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section aria-label="Fila por faixa" className="flex flex-col gap-2">
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Fila da empresa inteira, por faixa. As contagens não mudam com a busca por categoria.
        </p>
        <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3 lg:gap-6">
          {ALERT_BANDS_DESC.map((band) => {
            const count = page ? page.counts.actionableByBand[band] : null
            const active = filters.band === band
            return (
              <li key={band}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onBandChange(active ? 'all' : band)}
                  className={`flex min-h-11 w-full cursor-pointer flex-wrap items-center justify-between gap-4 rounded-2xl border p-4 text-left sm:p-6 ${
                    active
                      ? 'border-[var(--hm-action-soft-border)] bg-[var(--hm-action-soft)]'
                      : 'border-[var(--hm-control-border)] bg-[var(--hm-surface)] hover:border-[var(--hm-border-strong)]'
                  }`}
                >
                  <span className="flex min-w-0 flex-col gap-1">
                    <BandBadge band={band} className="w-fit" />
                    <span className="text-xs text-[var(--hm-text-secondary)]">{BAND_META[band].rangeHint}</span>
                  </span>
                  <span className="text-xl font-semibold text-[var(--hm-text)] tabular-nums sm:text-2xl">
                    {count === null ? 'Sem dado' : count}
                    <span className="sr-only"> na fila</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>

      <form onSubmit={submitCategory} role="search" aria-label="Buscar avisos por categoria" className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:flex-row sm:p-6 sm:items-end">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={`${listId}-categoria`} className={FIELD_LABEL}>
            Categoria
          </label>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--hm-text-muted)]" />
            <input
              id={`${listId}-categoria`}
              type="search"
              list={`${listId}-categorias`}
              value={categoryDraft}
              maxLength={CATEGORY_MAX_LENGTH}
              onChange={(event) => onCategoryDraftChange(event.target.value)}
              placeholder="Ex.: GPU, SSD, Fonte"
              autoComplete="off"
              className={`${FIELD} pl-9`}
              aria-describedby={`${listId}-categoria-ajuda`}
            />
            <datalist id={`${listId}-categorias`}>
              {categoryOptions.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </div>
          <p id={`${listId}-categoria-ajuda`} className="text-xs text-[var(--hm-text-secondary)]">
            Nome da categoria (sem diferenciar maiúsculas). A busca é feita pelo servidor sobre todos os avisos.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={PRIMARY_BUTTON} disabled={!draftDiffers}>
            Buscar
          </button>
          {hasFilter || categoryDraft !== '' ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={onClearFilters}>
              Limpar filtros
            </button>
          ) : null}
        </div>
      </form>

      {hasFilter ? (
        <p data-testid="active-filters" className="flex flex-wrap items-center gap-2 text-xs text-[var(--hm-text-secondary)]">
          <span className="font-semibold">Recorte ativo:</span>
          {filters.category !== '' ? <span className="hm-alt-neutral rounded-full px-2 py-0.5 font-semibold">Categoria {filters.category}</span> : null}
          {filters.band !== 'all' ? <BandBadge band={filters.band} /> : null}
        </p>
      ) : null}

      <TabList
        idPrefix={QUEUE_PANEL_PREFIX}
        label="Estado dos avisos (contagens da empresa inteira)"
        tabs={tabs}
        selected={filters.status}
        onSelect={onStatusChange}
      />

      <div
        role="tabpanel"
        id={`${QUEUE_PANEL_PREFIX}-panel`}
        aria-labelledby={`${QUEUE_PANEL_PREFIX}-tab-${filters.status}`}
        className="flex min-w-0 flex-col gap-3"
      >
        <p className="text-xs text-[var(--hm-text-secondary)]">{activeTab.hint}</p>

        {load.kind === 'loading' ? <LoadingBlock label="Carregando avisos…" /> : null}

        {load.kind === 'error' ? (
          <ReadError title="Não foi possível carregar os avisos" message={load.message} onRetry={onRetry} />
        ) : null}

        {load.kind === 'ready' ? (
          <div aria-busy={load.refreshing} className="hm-alt-busy flex min-w-0 flex-col gap-3">
            <p role="status" data-testid="slice-total" className="text-sm font-semibold text-[var(--hm-text)]">
              {hasFilter
                ? `${plural(load.page.total, 'aviso', 'avisos')} neste recorte`
                : `${plural(load.page.total, 'aviso', 'avisos')} nesta aba`}
              {load.refreshing ? <span className="ml-2 text-xs font-normal text-[var(--hm-text-secondary)]">Atualizando…</span> : null}
            </p>

            {load.page.items.length === 0 ? (
              <EmptyNote>{emptyMessageFor(filters.status, hasFilter)}</EmptyNote>
            ) : (
              <ul aria-label={"Avisos: " + activeTab.label} className="flex min-w-0 flex-col gap-6">
                {ALERT_BANDS_DESC.map((band) => {
                  const items = load.page.items.filter((item) => item.band === band)
                  if (items.length === 0) return null
                  const headingId = [listId, "faixa", band].join("-")
                  return (
                    <li key={band} aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
                      <h2 id={headingId}>
                        <BandBadge band={band} />
                      </h2>
                      <ul className="flex flex-col gap-4">
                        {items.map((item) => (
                          <AlertRow
                            key={item.id}
                            item={item}
                            businessDate={load.page.businessDate}
                            busy={load.refreshing}
                            onMarkRead={onMarkRead}
                            onSnooze={onSnooze}
                            onResolve={onResolve}
                            onOpenInventoryItem={onOpenInventoryItem}
                          />
                        ))}
                      </ul>
                    </li>
                  )
                })}
              </ul>
            )}

            {load.page.pageCount > 1 ? (
              <nav aria-label="Paginação dos avisos" className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={load.page.page <= 1}
                  onClick={() => onPageChange(load.page.page - 1)}
                  className={SECONDARY_BUTTON}
                >
                  <ChevronLeftIcon className="h-4 w-4 shrink-0" />
                  <span>Anterior</span>
                </button>
                <span className="text-xs font-semibold text-[var(--hm-text-secondary)] tabular-nums" aria-live="polite">
                  Página {load.page.page} de {load.page.pageCount}
                </span>
                <button
                  type="button"
                  disabled={load.page.page >= load.page.pageCount}
                  onClick={() => onPageChange(load.page.page + 1)}
                  className={SECONDARY_BUTTON}
                >
                  <span>Próxima</span>
                  <ChevronRightIcon className="h-4 w-4 shrink-0" />
                </button>
              </nav>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
