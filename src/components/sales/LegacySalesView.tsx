import { PageHeader } from '../layout/PageHeader'
import { RecordRow, RecordsTable, RecordValue } from '../reservations/RecordsTable'
import { useEffect, useRef, useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import type { LegacySalesPage, SaleResult, SalesService } from '../../sales/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Indicator, FACTS_GRID, Notice, Panel } from '../reservations/reservationUi'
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
  return (
    <Panel id="history-totals" title="Totais do recorte">
      <dl className={FACTS_GRID}>
        <Indicator label="Vendas" value={totals.sales.toLocaleString('pt-BR')} note="Registros da planilha" />
        <Indicator label="Receita" value={money(totals.revenueCents)} />
        <Indicator label="Custo" value={money(totals.costCents)} />
        <Indicator label="Lucro" value={money(totals.profitCents)} />
      </dl>
      {totals.missingCost > 0 && (
        <Notice>
          {totals.missingCost === 1 ? '1 venda sem custo informado ficou' :
            `${totals.missingCost} vendas sem custo informado ficaram`} fora dos totais de custo e lucro.
          A receita inclui todas as vendas.
        </Notice>
      )}
    </Panel>
  )
}

function HistoryRows({ page }: { page: LegacySalesPage }) {
  const { items } = page
  if (!items.length) return <Notice>Nenhuma venda encontrada no histórico para este recorte.</Notice>
  const hasCost = items.some(({ costCents }) => costCents !== null)
  const columns = [
    { label: 'Produto' },
    { label: 'Competência' },
    { label: 'Quantidade', numeric: true },
    { label: 'Receita total', numeric: true },
    ...(hasCost ? [{ label: 'Custo total', numeric: true }, { label: 'Lucro', numeric: true }] : []),
  ]
  return (
    <Panel id="history-records" title="Vendas das planilhas">
      <RecordsTable label="Vendas das planilhas" columns={columns}>
        {items.map((item) => (
          <RecordRow key={item.id} columns={columns} values={[
            <RecordValue note={<>
              {item.fileName} · Lote de importação {item.batchId}
              {!hasCost ? <span className="block">Custo e lucro · Sem dado</span> : null}
            </>}>{item.product}</RecordValue>,
            formatCompetence(item.year, item.month),
            item.quantity.toLocaleString('pt-BR'),
            money(item.revenueCents),
            ...(hasCost ? [
              money(item.costCents),
              money(item.costCents === null ? null : item.revenueCents - item.costCents),
            ] : []),
          ]} />
        ))}
      </RecordsTable>
    </Panel>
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
      <PageHeader title="Histórico de vendas" headingRef={heading}
        context="Vendas das planilhas por competência, sem movimentar caixa ou estoque." />
      {result?.ok && result.data.items.length > 0 ? <HistoryTotals page={result.data} /> : null}
      <Panel id="history-filters" title="Filtros">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
          event.preventDefault()
          setQuery({ ...draft, cursors: [] })
        }}>
          <label className={`${FIELD_LABEL} flex min-w-0 flex-col gap-1.5`}>
            Competência
            <input type="month" min="1970-01" max="2100-12" className={FIELD} value={draft.month}
              onChange={(event) => setDraft({ ...draft, month: event.target.value })} />
          </label>
          <label className={`${FIELD_LABEL} flex min-w-0 flex-1 basis-52 flex-col gap-1.5`}>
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
