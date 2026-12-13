import { describeExchangeRestriction } from './exchangeFormat'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PendingDecisionBadge } from './exchangeUi'
import type {
  EligibleExchangeItemsPage,
  ExchangesService,
  IneligibleExchangeItem,
} from '../../exchanges/types'
import type { InventoryListItem } from '../../inventory/types'
import { PRIMARY_BUTTON } from '../finance/financeStyles'
import { plural } from '../reservations/reservationFormat'
import { EligibleExchangeItemsPicker } from './EligibleExchangeItemsPicker'
import { ExchangeComposer } from './ExchangeComposer'
import { selectionBlockReason, unitFromInventory } from './exchangeDraft'
import type { PendingExchangeController, PendingExchangeSnapshot } from './pendingExchangeController'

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

interface RejectedUnit {
  readonly label: string
  readonly reason: string
}

interface LookupOutcome {
  readonly token: number
  readonly error: string | null
  readonly ineligible: readonly IneligibleExchangeItem[]
  readonly ineligibleLabels: ReadonlyMap<string, string>
  readonly rejected: readonly RejectedUnit[]
}

interface ExchangeCreateViewProps {
  readonly companyId: string
  readonly service: ExchangesService
  readonly controller: PendingExchangeController
  readonly snapshot: PendingExchangeSnapshot
  readonly initialItemIds: readonly string[]
  readonly onCompanyDay: (businessDate: string, timezone: string) => void
  readonly businessDate: string | null
}

export function ExchangeCreateView({
  companyId,
  service,
  controller,
  snapshot,
  initialItemIds,
  onCompanyDay,
  businessDate,
}: ExchangeCreateViewProps) {
  const [selected, setSelected] = useState<ReadonlyMap<string, InventoryListItem>>(new Map())
  const [seenRevision, setSeenRevision] = useState(snapshot.revision)
  const [lookup, setLookup] = useState<LookupRequest | null>(() =>
    initialItemIds.length > 0
      ? { ids: initialItemIds, labels: new Map(), mode: 'add', token: 0 }
      : null,
  )
  const [outcome, setOutcome] = useState<LookupOutcome | null>(null)
  const selectedRef = useRef(selected)

  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  function refreshSelected(token: number) {
    setLookup({
      ids: [...selected.keys()],
      labels: new Map([...selected].map(([id, row]) => [id, row.item.sku])),
      mode: 'refresh',
      token,
    })
  }

  // Um resultado definitivo relê as versões das unidades selecionadas.
  if (seenRevision !== snapshot.revision) {
    setSeenRevision(snapshot.revision)
    if (selected.size > 0) {
      refreshSelected((lookup?.token ?? 0) + 1)
    }
  }

  const lookingUp = lookup !== null && outcome?.token !== lookup.token
  const lookupError = lookingUp ? null : (outcome?.error ?? null)
  const ineligible = lookingUp ? [] : (outcome?.ineligible ?? [])
  const rejected = lookingUp ? [] : (outcome?.rejected ?? [])

  useEffect(() => {
    if (!lookup) return
    let active = true
    async function run({ ids, labels, mode, token }: LookupRequest) {
      const distinct = [...new Set(ids)]
      const items: InventoryListItem[] = []
      const blocked: IneligibleExchangeItem[] = []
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
          setOutcome({
            token,
            error: res.message,
            ineligible: [],
            ineligibleLabels: labels,
            rejected: [],
          })
          return
        }
        items.push(...res.data.items)
        blocked.push(...res.data.ineligibleItems)
        day = res.data
      }
      if (day) onCompanyDay(day.businessDate, day.timezone)

      const previous = selectedRef.current
      const next = new Map(mode === 'refresh' ? previous : [])
      const refused: RejectedUnit[] = []
      for (const row of items) {
        if (mode === 'refresh') {
          if (next.has(row.item.id)) next.set(row.item.id, row)
          continue
        }
        // Atalho do Estoque: as regras de seleção valem também para os IDs recebidos.
        const reason = selectionBlockReason(
          [...next.values()].map(unitFromInventory),
          unitFromInventory(row),
        )
        if (reason) {
          refused.push({ label: row.item.sku, reason })
        } else {
          next.set(row.item.id, row)
        }
      }
      if (mode === 'add') {
        for (const [id, row] of previous) {
          if (!next.has(id)) next.set(id, row)
        }
      }
      for (const item of blocked) {
        next.delete(item.itemId)
      }
      setSelected(next)
      setOutcome({
        token,
        error: null,
        ineligible: blocked,
        ineligibleLabels: labels,
        rejected: refused,
      })
    }
    void run(lookup)
    return () => {
      active = false
    }
  }, [companyId, controller, lookup, onCompanyDay, service])

  const handlePageLoaded = useCallback(
    (page: EligibleExchangeItemsPage) => {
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

  const units = [...selected.values()].map(unitFromInventory)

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
    <ExchangeComposer
      companyId={companyId}
      service={service}
      controller={controller}
      snapshot={snapshot}
      units={units}
      businessDate={businessDate}
      outdated={lookingUp || lookupError !== null}
      onRemoveUnit={removeItem}
      onRefreshUnits={() => refreshSelected((lookup?.token ?? 0) + 1)}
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

      {ineligible.length > 0 ? (
        <div role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          <p>
            {plural(
              ineligible.length,
              'unidade não pode sair em troca e ficou',
              'unidades não podem sair em troca e ficaram',
            )}{' '}
            fora da seleção:
          </p>
          <ul aria-label="Unidades inelegíveis" className="mt-1 flex flex-col gap-1.5 pl-1">
            {ineligible.map((item) => (
              <li key={item.itemId} className="flex flex-wrap items-center gap-x-2 gap-y-1 break-words">
                <span className="font-semibold break-all">
                  {item.sku ?? outcome?.ineligibleLabels.get(item.itemId) ?? item.itemId}
                </span>
                <span>{describeExchangeRestriction(item.message)}</span>
                {item.pendingDecisionId ? (
                  <PendingDecisionBadge />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {rejected.length > 0 ? (
        <div role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
          <p>Estas unidades não entraram na seleção:</p>
          <ul aria-label="Unidades fora da regra de seleção" className="mt-1 list-disc pl-5">
            {rejected.map((item) => (
              <li key={item.label} className="break-words">
                <span className="font-semibold break-all">{item.label}</span>: {describeExchangeRestriction(item.reason)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <EligibleExchangeItemsPicker
        companyId={companyId}
        service={service}
        controller={controller}
        revision={snapshot.revision}
        selectedIds={new Set(selected.keys())}
        blockReasonFor={(row) =>
          selectionBlockReason(units, unitFromInventory(row))
        }
        onToggle={toggleItem}
        onPageLoaded={handlePageLoaded}
      />
    </ExchangeComposer>
  )
}
