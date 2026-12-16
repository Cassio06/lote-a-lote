/**
 * Fila de avisos: faixas, filtro por categoria (enviado ao serviço, nunca aplicado no cliente),
 * abas de estado, lista paginada e ações. As contagens das abas e das faixas são da empresa inteira
 * (`counts`); o total do recorte filtrado (`total`) aparece à parte e identificado como tal.
 */
import type { FormEvent } from 'react'
import { DataTable } from '../ui/DataTable'
import { FilterBar } from '../ui/FilterBar'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import type { AlertableAgingBand, StockAlertListItem, StockAlertListPage } from '../../alerts'
import { ChevronLeftIcon, ChevronRightIcon } from '../Icons'
import { ReadError } from '../exchanges/exchangeUi'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertActions, AlertFacts, AlertIdentity, type AlertActionOutcome } from './AlertRow'
import { EmptyNote, LoadingBlock, TabList, type TabDefinition } from './alertsUi'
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
  readonly onRemoveCategory: () => void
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
  onRemoveCategory,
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
  const page = load.kind === 'ready' ? load.page : null
  const hasFilter = filters.category !== '' || filters.band !== 'all'
  // Só diz "nenhuma peça parada" com a contagem em mãos: sem resposta do servidor o dado é indisponível, não zero.
  const noStalledItems = page !== null && ALERT_BANDS_DESC.every((band) => page.counts.actionableByBand[band] === 0)
  const tabs: readonly TabDefinition<AlertStatusTabId>[] = STATUS_TABS.map((tab) => ({
    id: tab.id,
    label: tab.label,
    hint: tab.hint,
    count: tabCount(tab.id, page),
  }))
  const activeTab = STATUS_TABS.find((tab) => tab.id === filters.status)!

  function submitCategory(event: FormEvent) {
    event.preventDefault()
    if (categoryDraft.trim() !== filters.category) onApplyCategory()
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section aria-label="Fila por faixa" className="flex flex-col gap-2">
        {noStalledItems ? (
          <p
            data-testid="no-stalled-items"
            className="hm-surface flex items-center justify-between gap-2 rounded-xl py-1 pl-4 pr-1 text-sm font-semibold text-[var(--hm-text)]"
          >
            Nenhuma peça parada
            <InfoHint label="Sobre a fila por faixa">
              Nenhuma unidade está em atenção, parada ou crítica na empresa inteira. As contagens não mudam com a busca por categoria.
            </InfoHint>
          </p>
        ) : <StatStrip items={ALERT_BANDS_DESC.map((band, index) => ({
          label: BAND_META[band].label,
          value: page?.counts.actionableByBand[band],
          note: BAND_META[band].rangeHint,
          hint: index === 0 ? <InfoHint label="Sobre a fila por faixa">
            Fila da empresa inteira, por faixa. As contagens não mudam com a busca por categoria.
          </InfoHint> : undefined,
        }))} />}
      </section>

      <FilterBar
        search={categoryDraft}
        searchLabel="Categoria"
        onSearchChange={(value) => onCategoryDraftChange(value.slice(0, CATEGORY_MAX_LENGTH))}
        chips={[
          ...(filters.category ? [{ id: 'category', label: `Categoria ${filters.category}` }] : []),
          ...(filters.band !== 'all' ? [{ id: 'band', label: BAND_META[filters.band].label }] : []),
        ]}
        onRemove={(id) => id === 'band' ? onBandChange('all') : onRemoveCategory()}
        onClear={onClearFilters}
        onApply={submitCategory}
      >
        <label className={FIELD_LABEL}>
          Categorias cadastradas
          <select className={FIELD} value={categoryOptions.includes(categoryDraft) ? categoryDraft : ''}
            onChange={(event) => onCategoryDraftChange(event.target.value)}>
            <option value="">Selecionar categoria</option>
            {categoryOptions.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label className={FIELD_LABEL}>
          Faixa
          <select className={FIELD} value={filters.band}
            onChange={(event) => onBandChange(event.target.value as QueueFilters['band'])}>
            <option value="all">Todas</option>
            {ALERT_BANDS_DESC.map((band) => <option key={band} value={band}>{BAND_META[band].label}</option>)}
          </select>
        </label>
        <InfoHint label="Sobre a busca por categoria">
          Nome da categoria (sem diferenciar maiúsculas). A busca é feita pelo servidor sobre todos os avisos.
        </InfoHint>
      </FilterBar>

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
        {load.kind === 'loading' ? <LoadingBlock label="Carregando avisos…" /> : null}

        {load.kind === 'error' ? (
          <ReadError title="Não foi possível carregar os avisos" message={load.message} onRetry={onRetry} />
        ) : null}

        {load.kind === 'ready' ? (
          <div aria-busy={load.refreshing} className="hm-alt-busy flex min-w-0 flex-col gap-3">
            <div className="flex items-center gap-1">
              <p role="status" data-testid="slice-total" className="text-sm font-semibold text-[var(--hm-text)]">
                {hasFilter
                  ? `${plural(load.page.total, 'aviso', 'avisos')} neste recorte`
                  : `${plural(load.page.total, 'aviso', 'avisos')} nesta aba`}
                {load.refreshing ? <span className="ml-2 text-xs font-normal text-[var(--hm-text-secondary)]">Atualizando…</span> : null}
              </p>
              <InfoHint label={activeTab.label}>{activeTab.hint}</InfoHint>
            </div>

            {load.page.items.length === 0 ? (
              <EmptyNote>{emptyMessageFor(filters.status, hasFilter)}</EmptyNote>
            ) : (
              <DataTable
                label={`Avisos: ${activeTab.label}`}
                rows={ALERT_BANDS_DESC.flatMap((band) => load.page.items.filter((item) => item.band === band))}
                rowKey={(item) => item.id}
                openRow={onOpenInventoryItem ? (item) => ({
                  label: `Abrir unidade: ${item.itemSku} · ${item.itemTitle}`,
                  onClick: () => onOpenInventoryItem(item.itemId),
                }) : undefined}
                columns={[
                  { label: 'Unidade', cell: (item) => <AlertIdentity item={item} /> },
                  { label: 'Aviso', cell: (item) => <AlertFacts item={item} /> },
                ]}
                rowActions={(item) => (
                  <AlertActions
                    item={item}
                    businessDate={load.page.businessDate}
                    busy={load.refreshing}
                    onMarkRead={onMarkRead}
                    onSnooze={onSnooze}
                    onResolve={onResolve}
                  />
                )}
              />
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
