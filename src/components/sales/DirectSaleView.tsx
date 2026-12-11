import { useCallback, useEffect, useState } from 'react'
import type { InventoryListItem } from '../../inventory/types'
import type { EligibleSaleItemsPage, SalesService } from '../../sales/types'
import { PRIMARY_BUTTON } from '../finance/financeStyles'
import { plural } from '../reservations/reservationFormat'
import { EligibleSaleItemsPicker } from './EligibleSaleItemsPicker'
import type { PendingSaleController, PendingSaleSnapshot } from './pendingSaleController'
import { SaleComposer } from './SaleComposer'
import { unitFromInventory } from './saleDraft'

/** Máximo de IDs distintos por consulta pontual. */
const IDS_PER_LOOKUP = 100

/** Consulta pontual a fazer: o atalho do Estoque ou a releitura após um resultado definitivo. */
interface LookupRequest {
  readonly ids: readonly string[]
  /** SKU conhecido no momento do pedido, para nomear o que ficou indisponível. */
  readonly labels: ReadonlyMap<string, string>
  /** `add` acrescenta à seleção; `refresh` só atualiza o que continua selecionado. */
  readonly mode: 'add' | 'refresh'
  readonly token: number
}

interface LookupOutcome {
  readonly token: number
  readonly error: string | null
  readonly unavailable: readonly string[]
}

interface DirectSaleViewProps {
  readonly companyId: string
  readonly service: SalesService
  readonly controller: PendingSaleController
  readonly snapshot: PendingSaleSnapshot
  readonly initialItemIds: readonly string[]
  readonly onCompanyDay: (businessDate: string, timezone: string) => void
  readonly businessDate: string | null
}

export function DirectSaleView({
  companyId,
  service,
  controller,
  snapshot,
  initialItemIds,
  onCompanyDay,
  businessDate,
}: DirectSaleViewProps) {
  const [selected, setSelected] = useState<ReadonlyMap<string, InventoryListItem>>(new Map())
  const [seenRevision, setSeenRevision] = useState(snapshot.revision)
  const [lookup, setLookup] = useState<LookupRequest | null>(() =>
    initialItemIds.length > 0
      ? { ids: initialItemIds, labels: new Map(), mode: 'add', token: 0 }
      : null,
  )
  const [outcome, setOutcome] = useState<LookupOutcome | null>(null)

  // Um resultado definitivo relê as versões das unidades selecionadas.
  if (seenRevision !== snapshot.revision) {
    setSeenRevision(snapshot.revision)
    if (selected.size > 0) {
      setLookup({
        ids: [...selected.keys()],
        labels: new Map([...selected].map(([id, row]) => [id, row.item.sku])),
        mode: 'refresh',
        token: (lookup?.token ?? 0) + 1,
      })
    }
  }

  const lookingUp = lookup !== null && outcome?.token !== lookup.token
  const lookupError = lookingUp ? null : (outcome?.error ?? null)
  const unavailable = lookingUp ? [] : (outcome?.unavailable ?? [])

  useEffect(() => {
    if (!lookup) return
    let active = true
    async function run({ ids, labels, mode, token }: LookupRequest) {
      const distinct = [...new Set(ids)]
      const items: InventoryListItem[] = []
      const missing: string[] = []
      let day: { businessDate: string; timezone: string } | null = null
      for (let start = 0; start < distinct.length; start += IDS_PER_LOOKUP) {
        const res = await service.getEligibleItemsByIds(
          companyId,
          distinct.slice(start, start + IDS_PER_LOOKUP),
        )
        if (!active) return
        if (!res.ok) {
          if (res.code === 'session_expired') {
            controller.expireSession()
            return
          }
          // Falha de consulta não diz nada sobre disponibilidade: a seleção fica como está.
          setOutcome({ token, error: res.message, unavailable: [] })
          return
        }
        items.push(...res.data.items)
        missing.push(...res.data.unavailableItemIds)
        day = res.data
      }
      if (day) onCompanyDay(day.businessDate, day.timezone)
      setSelected((previous) => {
        // Preserva a ordem pedida; o que a pessoa marcou nesse meio tempo vem depois.
        const next = new Map(mode === 'refresh' ? previous : [])
        for (const row of items) {
          if (mode === 'add' || next.has(row.item.id)) {
            next.set(row.item.id, row)
          }
        }
        if (mode === 'add') {
          for (const [id, row] of previous) {
            if (!next.has(id)) next.set(id, row)
          }
        }
        for (const id of missing) {
          next.delete(id)
        }
        return next
      })
      setOutcome({ token, error: null, unavailable: missing.map((id) => labels.get(id) ?? id) })
    }
    void run(lookup)
    return () => {
      active = false
    }
  }, [companyId, controller, lookup, onCompanyDay, service])

  const handlePageLoaded = useCallback(
    (page: EligibleSaleItemsPage) => {
      onCompanyDay(page.businessDate, page.timezone)
      setSelected((previous) => {
        const next = new Map(previous)
        for (const row of page.items) {
          if (next.has(row.item.id)) {
            next.set(row.item.id, row)
          }
        }
        return next
      })
    },
    [onCompanyDay],
  )

  function toggleItem(row: InventoryListItem) {
    controller.dismissResolution()
    setSelected((previous) => {
      const next = new Map(previous)
      if (!next.delete(row.item.id)) {
        next.set(row.item.id, row)
      }
      return next
    })
  }

  function removeItem(itemId: string) {
    setSelected((previous) => {
      const next = new Map(previous)
      next.delete(itemId)
      return next
    })
  }

  return (
    <SaleComposer
      companyId={companyId}
      controller={controller}
      snapshot={snapshot}
      units={[...selected.values()].map(unitFromInventory)}
      businessDate={businessDate}
      reservation={null}
      outdated={lookingUp || lookupError !== null}
      onRemoveUnit={removeItem}
    >
      {lookingUp ? (
        <p role="status" className="text-sm text-[var(--hm-text-secondary)]">
          Conferindo as unidades escolhidas...
        </p>
      ) : null}

      {lookupError ? (
        <div role="alert" className="hm-surface flex flex-col items-start gap-2 rounded-xl p-3.5 text-sm">
          <p className="font-semibold text-[var(--hm-text)]">
            Não foi possível conferir as unidades escolhidas.
          </p>
          <p className="break-words text-[var(--hm-text-secondary)]">
            {lookupError} A consulta falhou; isso não indica que elas estejam indisponíveis.
          </p>
          <button
            type="button"
            onClick={() => setLookup(lookup && { ...lookup, token: lookup.token + 1 })}
            className={PRIMARY_BUTTON}
          >
            Conferir novamente
          </button>
        </div>
      ) : null}

      {unavailable.length > 0 ? (
        <div role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          <p>
            {plural(
              unavailable.length,
              'unidade não está mais disponível e ficou',
              'unidades não estão mais disponíveis e ficaram',
            )}{' '}
            fora da seleção:
          </p>
          <ul aria-label="Unidades indisponíveis" className="mt-1 list-disc pl-5">
            {unavailable.map((label) => (
              <li key={label} className="break-all">
                {label}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <EligibleSaleItemsPicker
        companyId={companyId}
        service={service}
        controller={controller}
        revision={snapshot.revision}
        selected={selected}
        onToggle={toggleItem}
        onPageLoaded={handlePageLoaded}
      />
    </SaleComposer>
  )
}
