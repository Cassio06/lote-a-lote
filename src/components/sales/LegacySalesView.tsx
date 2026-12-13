import { PageHeader } from '../layout/PageHeader'
import { RecordValue } from '../reservations/RecordValue'
import { DataTable, type DataColumn } from '../ui/DataTable'
import { FilterBar } from '../ui/FilterBar'
import { InfoHint } from '../ui/InfoHint'
import { StatStrip } from '../ui/StatStrip'
import { useEffect, useRef, useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import type { LegacySalesPage, SaleResult, SalesService } from '../../sales/types'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Notice, Panel } from '../reservations/reservationUi'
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

function HistoryTotals({ page }: { page: LegacySalesPage }) {
  const { totals } = page
  const costNote = totals.missingCost === 0 ? undefined : (
    (totals.missingCost === 1 ? '1 venda sem custo informado ficou' :
      `${totals.missingCost} vendas sem custo informado ficaram`) +
    ' fora dos totais de custo e lucro. A receita inclui todas as vendas.'
  )
  return (
    <Panel compact id="history-totals" title="Totais do recorte" note={costNote}>
      <StatStrip items={[
        { label: 'Vendas', value: totals.sales.toLocaleString('pt-BR'), note: 'Registros da planilha' },
        { label: 'Receita', value: money(totals.revenueCents) },
        { label: 'Custo', value: money(totals.costCents) },
        { label: 'Lucro', value: money(totals.profitCents) },
      ]} />
    </Panel>
  )
}

function HistoryRows({ page }: { page: LegacySalesPage }) {
  const { items } = page
  if (!items.length) return <Notice>Nenhuma venda encontrada no histórico para este recorte.</Notice>
  const hasCost = items.some(({ costCents }) => costCents !== null)
  const columns: DataColumn<LegacySalesPage['items'][number]>[] = [
    { label: 'Produto', cell: (item) => (
      <RecordValue note={<>
        {item.fileName} · Lote de importação {item.batchId}
        {!hasCost ? <span className="block">Custo e lucro · Sem dado</span> : null}
      </>}>{item.product}</RecordValue>
    ) },
    { label: 'Mês da venda', cell: (item) => formatCompetence(item.year, item.month) },
    { label: 'Quantidade', numeric: true, cell: (item) => item.quantity.toLocaleString('pt-BR') },
    { label: 'Receita total', numeric: true, cell: (item) => money(item.revenueCents) },
  ]
  if (hasCost) columns.push(
    { label: 'Custo total', numeric: true, cell: (item) => money(item.costCents) },
    { label: 'Lucro', numeric: true, cell: (item) => money(item.costCents === null ? null : item.revenueCents - item.costCents) },
  )

  return <DataTable label="Vendas das planilhas" columns={columns} rows={items} rowKey={({ id }) => id} />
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
      <PageHeader title="Histórico de vendas" headingRef={heading}
        hint={<InfoHint label="Sobre o histórico">Vendas antigas agrupadas por mês. Consultá-las não altera o caixa nem o estoque.</InfoHint>} />
      {result?.ok && result.data.items.length > 0 ? <HistoryTotals page={result.data} /> : null}
      <FilterBar search={draft.search} searchLabel="Produto"
        onSearchChange={(search) => setDraft({ ...draft, search: search.slice(0, 2000) })}
        chips={[
          ...(query.month ? [{ id: 'month', label: `Mês da venda: ${query.month}` }] : []),
          ...(query.search ? [{ id: 'search', label: `Produto: ${query.search}` }] : []),
        ]}
        onApply={(event) => {
          event.preventDefault()
          if (event.currentTarget.reportValidity()) setQuery({ ...draft, cursors: [] })
        }}
        onRemove={(id) => {
          const field = id as keyof typeof initial
          setDraft({ ...draft, [field]: '' })
          setQuery({ ...query, [field]: '', cursors: [] })
        }}
        onClear={() => {
          setDraft(initial)
          setQuery({ ...initial, cursors: [] })
        }}
      >
        <label className={`${FIELD_LABEL} flex min-w-0 flex-col gap-1.5`}>
          Mês da venda
          <input type="month" min="1970-01" max="2100-12" className={FIELD} value={draft.month}
            onChange={(event) => setDraft({ ...draft, month: event.target.value })} />
        </label>
      </FilterBar>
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
