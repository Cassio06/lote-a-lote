import { useEffect, useRef, useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import type { LegacySalesPage, SaleResult, SalesService } from '../../sales/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Fact, FACTS_GRID, Notice, Panel } from '../reservations/reservationUi'
import type { PendingSaleController } from './pendingSaleController'
import { formatCompetence } from './saleFormat'
import { ReadError } from './saleUi'

interface Props {
  companyId: string
  read: NonNullable<SalesService['listLegacySales']>
  controller: PendingSaleController
}

const initial = { month: '', search: '' }
type Query = typeof initial & { cursors: string[] }

function money(value: bigint | null) {
  return formatBrlCents(value, 'Sem dado')
}

function HistoryRows({ page }: { page: LegacySalesPage }) {
  const { totals, items } = page
  if (!items.length) return <Notice>Nenhuma venda encontrada no histórico para este recorte.</Notice>
  return (
    <>
      <Panel id="history-totals" title="Totais do recorte">
        <dl className={FACTS_GRID}>
          <Fact label="Vendas" value={totals.sales.toLocaleString('pt-BR')} note="Registros da planilha" />
          <Fact label="Receita" value={money(totals.revenueCents)} />
          <Fact label="Custo" value={money(totals.costCents)} />
          <Fact label="Lucro" value={money(totals.profitCents)} />
        </dl>
        {totals.missingCost > 0 && (
          <Notice>
            {totals.missingCost === 1 ? '1 venda sem custo informado ficou' :
              `${totals.missingCost} vendas sem custo informado ficaram`} fora dos totais de custo e lucro.
            A receita inclui todas as vendas.
          </Notice>
        )}
      </Panel>
      <ul aria-label="Vendas das planilhas" className="flex min-w-0 flex-col gap-3">
        {items.map((item) => (
          <li key={item.id} className="hm-surface min-w-0 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="min-w-0 break-words font-bold">{item.product}</h2>
              <span className="hm-badge-neutral rounded-full px-3 py-1 text-sm">
                {formatCompetence(item.year, item.month)}
              </span>
            </div>
            <dl className={`${FACTS_GRID} my-3`}>
              <Fact label="Quantidade" value={item.quantity.toLocaleString('pt-BR')} />
              <Fact label="Receita total" value={money(item.revenueCents)} />
              <Fact label="Custo total" value={money(item.costCents)} />
              <Fact label="Lucro" value={money(item.costCents === null ? null : item.revenueCents - item.costCents)} />
            </dl>
            <p className="break-words text-xs text-[var(--hm-text-secondary)]">
              {item.fileName} · Lote de importação {item.batchId}
            </p>
          </li>
        ))}
      </ul>
    </>
  )
}

export function LegacySalesView({ companyId, read, controller }: Props) {
  const [draft, setDraft] = useState(initial)
  const [query, setQuery] = useState<Query>({ ...initial, cursors: [] })
  const [load, setLoad] = useState<{ query: Query; result: SaleResult<LegacySalesPage> }>()
  const heading = useRef<HTMLHeadingElement>(null)

  function changePage(cursors: string[]) {
    setQuery({ ...query, cursors })
    heading.current?.focus()
  }

  useEffect(() => {
    let active = true
    const { month, search, cursors } = query
    void read(companyId, { month, search, after: cursors.at(-1) ?? null }).then((result) => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') controller.expireSession()
      else setLoad({ query, result })
    })
    return () => { active = false }
  }, [companyId, controller, query, read])

  const result = load?.query === query ? load.result : null
  const next = result?.ok ? result.data.nextAfter : null
  const { cursors } = query
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="text-xl font-bold tracking-tight sm:text-2xl">Histórico de vendas</h1>
      <Panel id="history-filters" title="Filtros" note="Vendas das planilhas por competência, sem movimentar caixa ou estoque.">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
          event.preventDefault()
          setQuery({ ...draft, cursors: [] })
        }}>
          <label className={FIELD_LABEL}>
            Competência
            <input type="month" min="1970-01" max="2100-12" className={FIELD} value={draft.month}
              onChange={(event) => setDraft({ ...draft, month: event.target.value })} />
          </label>
          <label className={`${FIELD_LABEL} min-w-0 flex-1 basis-52`}>
            Produto
            <input type="search" maxLength={2000} className={FIELD} value={draft.search}
              onChange={(event) => setDraft({ ...draft, search: event.target.value })} />
          </label>
          <button type="submit" className={PRIMARY_BUTTON}>Aplicar filtros</button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => {
            setDraft(initial)
            setQuery({ ...initial, cursors: [] })
          }}>Limpar filtros</button>
        </form>
      </Panel>
      {!result ? <p role="status">Carregando histórico…</p> : !result.ok ? (
        <ReadError title="Falha ao carregar o histórico" message={result.message} onRetry={() => setQuery({ ...query })} />
      ) : (
        <>
          <HistoryRows page={result.data} />
          {cursors.length || next ? (
            <nav aria-label="Páginas do histórico" className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={SECONDARY_BUTTON} disabled={!cursors.length}
                onClick={() => changePage(cursors.slice(0, -1))}>Anterior</button>
              <span role="status">Página {cursors.length + 1}</span>
              <button type="button" className={SECONDARY_BUTTON} disabled={!next}
                onClick={() => next && changePage([...cursors, next])}>Próxima</button>
            </nav>
          ) : null}
        </>
      )}
    </>
  )
}
