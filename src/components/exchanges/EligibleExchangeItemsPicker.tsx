import { DataTable } from '../ui/DataTable'
import { useEffect, useState, type FormEvent } from 'react'
import { ITEM_CONDITION_LABELS, formatBrlCents } from '../../domain/acquisitions'
import { EXCHANGE_PAGE_SIZE } from '../../domain/exchanges'
import type { EligibleExchangeItemsPage, ExchangesService } from '../../exchanges/types'
import type { InventoryListItem } from '../../inventory/types'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon } from '../Icons'
import { plural } from '../reservations/reservationFormat'
import { Notice, Panel, TextField } from '../reservations/reservationUi'
import type { PendingExchangeController } from './pendingExchangeController'

interface PickerLoad {
  readonly queryKey: string
  readonly requestKey: string
  readonly page: EligibleExchangeItemsPage | null
  readonly error: string | null
}

interface EligibleExchangeItemsPickerProps {
  readonly companyId: string
  readonly service: ExchangesService
  readonly controller: PendingExchangeController
  readonly revision: number
  readonly selectedIds: ReadonlySet<string>
  /** Motivo pelo qual a unidade não pode entrar na seleção atual, ou `null`. */
  readonly blockReasonFor: (row: InventoryListItem) => string | null
  readonly onToggle: (row: InventoryListItem) => void
  /** Entrega cada página consultada, para atualizar versões e a data da empresa. */
  readonly onPageLoaded: (page: EligibleExchangeItemsPage) => void
}

export function EligibleExchangeItemsPicker({
  companyId,
  service,
  controller,
  revision,
  selectedIds,
  blockReasonFor,
  onToggle,
  onPageLoaded,
}: EligibleExchangeItemsPickerProps) {
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<PickerLoad | null>(null)

  const queryKey = `${search}|${pageIndex}`
  const requestKey = `${queryKey}#${reloadToken}#${revision}`

  useEffect(() => {
    let active = true
    async function run() {
      const res = await service.queryEligibleItems(companyId, {
        search: search || undefined,
        page: pageIndex,
        limit: EXCHANGE_PAGE_SIZE,
      })
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      if (res.ok) {
        if (res.data.items.length === 0 && res.data.totalCount > 0 && pageIndex > 0) {
          setPageIndex(Math.max(0, Math.ceil(res.data.totalCount / res.data.limit) - 1))
          return
        }
        onPageLoaded(res.data)
      }
      setLoad((previous) => ({
        queryKey,
        requestKey,
        page: res.ok ? res.data : previous?.queryKey === queryKey ? previous.page : null,
        error: res.ok ? null : res.message,
      }))
    }
    void run()
    return () => {
      active = false
    }
  }, [companyId, controller, onPageLoaded, pageIndex, queryKey, requestKey, search, service])

  const current = load?.queryKey === queryKey ? load : null
  const page = current?.page ?? null
  const loading = current === null || current.requestKey !== requestKey
  const error = loading ? null : current.error
  const pageCount = page ? Math.max(1, Math.ceil(page.totalCount / page.limit)) : 1

  function applySearch(event: FormEvent) {
    event.preventDefault()
    const next = searchDraft.trim()
    if (next === search && pageIndex === 0) {
      setReloadToken((previous) => previous + 1)
      return
    }
    setPageIndex(0)
    setSearch(next)
  }

  return (
    <Panel compact
      id="titulo-unidades-troca"
      title="Unidades a entregar"
      note="Somente unidades disponíveis com custo de entrada conhecido. Várias unidades exigem a mesma aquisição; unidade sem aquisição vinculada sai sozinha, em troca 1:1."
    >
      <form onSubmit={applySearch} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
        <TextField
          id="exchange-item-search"
          label="Buscar unidade disponível"
          type="search"
          value={searchDraft}
          onChange={setSearchDraft}
          placeholder="SKU ou nome"
        />
        <button type="submit" className={SECONDARY_BUTTON}>
          Buscar
        </button>
      </form>

      {!page && !error ? (
        <p role="status" className="text-sm text-[var(--hm-text-secondary)]">
          Carregando unidades disponíveis...
        </p>
      ) : null}

      {error ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Não foi possível carregar as unidades disponíveis. {error}
          </p>
          <button
            type="button"
            onClick={() => setReloadToken((previous) => previous + 1)}
            className={SECONDARY_BUTTON}
          >
            Tentar novamente
          </button>
        </div>
      ) : null}

      {page && page.items.length === 0 ? (
        <Notice>
          {search
            ? 'Nenhuma unidade disponível corresponde à busca.'
            : 'Não há unidades disponíveis com custo de entrada conhecido para trocar.'}
        </Notice>
      ) : null}

      {page && page.items.length > 0 ? (
        <DataTable label="Unidades disponíveis" rows={page.items} rowKey={(row) => row.item.id}
          columns={[{ label: 'Selecionar unidade', cell: (row) => {
            const selected = selectedIds.has(row.item.id)
            const reason = selected ? null : blockReasonFor(row)
            const reasonId = `exchange-block-${row.item.id}`
            return (
                <label
                  className={`hm-surface-subtle flex min-h-11 items-start gap-3 rounded-xl p-3 ${
                    reason ? 'opacity-70' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={reason !== null}
                    aria-describedby={reason ? reasonId : undefined}
                    onChange={() => onToggle(row)}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--hm-action)]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold break-words text-[var(--hm-text)]">
                      {row.item.sku} · {row.item.title}
                    </span>
                    <span className="block text-xs break-words text-[var(--hm-text-secondary)]">
                      {row.item.category} · {ITEM_CONDITION_LABELS[row.item.condition]} · Origem:{' '}
                      {row.origin?.title ?? 'sem aquisição vinculada'}
                    </span>
                    <span className="block text-xs tabular-nums text-[var(--hm-text-secondary)]">
                      Custo de entrada {formatBrlCents(row.item.allocated_cost_cents, 'não informado')}
                      {row.directCostCents != null && row.directCostCents > 0
                        ? ` + custos diretos ${formatBrlCents(row.directCostCents)}`
                        : ''}
                    </span>
                    {reason ? (
                      <span id={reasonId} className="mt-1 block text-xs font-semibold text-[var(--hm-attention)]">
                        {reason}
                      </span>
                    ) : null}
                  </span>
                </label>
            )
          } }]}
        />
      ) : null}

      {page && pageCount > 1 ? (
        <nav
          aria-label="Paginação de unidades disponíveis"
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <button
            type="button"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex(pageIndex - 1)}
            className={SECONDARY_BUTTON}
          >
            <ChevronLeftIcon className="h-4 w-4 shrink-0" />
            <span>Anterior</span>
          </button>
          <span className="text-xs font-semibold tabular-nums text-[var(--hm-text-secondary)]">
            Página {pageIndex + 1} de {pageCount} · {plural(page.totalCount, 'unidade', 'unidades')}
          </span>
          <button
            type="button"
            disabled={!page.hasMore}
            onClick={() => setPageIndex(pageIndex + 1)}
            className={SECONDARY_BUTTON}
          >
            <span>Próxima</span>
            <ChevronRightIcon className="h-4 w-4 shrink-0" />
          </button>
        </nav>
      ) : null}

      <p aria-live="polite" className="text-sm font-bold text-[var(--hm-text)]">
        {selectedIds.size === 0
          ? 'Nenhuma unidade selecionada'
          : plural(selectedIds.size, 'unidade selecionada', 'unidades selecionadas')}
      </p>
    </Panel>
  )
}
