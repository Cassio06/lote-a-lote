import { DataTable } from '../ui/DataTable'
/**
 * Tabela mensal: o equivalente textual do gráfico e a leitura de fechamento e cobertura de cada mês.
 */
import type { CompetenceMonthKey } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { describeMoney, describePercent, type MonthRow } from './analyticsModel'
import { MetricText, TagList } from './analyticsUi'

export interface MonthLedgerProps {
  readonly rows: readonly MonthRow[]
  readonly selectedKey: CompetenceMonthKey | null
  readonly showCash: boolean
  readonly recordKeys: ReadonlySet<CompetenceMonthKey>
  readonly recordIsTie: boolean
  readonly onSelect: (key: CompetenceMonthKey) => void
}

export function MonthLedger({ rows, selectedKey, showCash, recordKeys, recordIsTie, onSelect }: MonthLedgerProps) {
  if (rows.length === 0) {
    return <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">Nenhum mês na janela consultada.</p>
  }
  return (
    <DataTable
      label={`Meses da janela, com fechamento, cobertura, faturamento, resultado das peças vendidas, margem, retorno sobre o custo${showCash ? ' e saldo de caixa efetivo' : ''}.`}
      rows={rows}
      rowKey={(row) => row.key}
      openRow={(row) => ({ label: `Ver evidências de ${row.longLabel}`, onClick: () => onSelect(row.key) })}
      columns={[
        { label: "Mês", cell: (row) => (
          <span data-month-key={row.key} data-selected={row.key === selectedKey} className="flex flex-wrap items-center gap-1.5">
            {row.label}
            {recordKeys.has(row.key) ? (
              <span className="hm-badge-gain rounded-full px-2 py-0.5 text-xs font-bold">{recordIsTie ? 'Recorde · empate' : 'Recorde'}</span>
            ) : null}
          </span>
        ) },
        { label: "Fechamento e cobertura", cell: (row) => <TagList tags={row.tags} label={`Estado de ${row.label}`} /> },
        { label: "Faturamento", numeric: true, cell: (row) => <MetricText display={describeMoney(row.revenue)} /> },
        { label: "Resultado das peças vendidas", numeric: true, cell: (row) => <MetricText display={describeMoney(row.profit)} /> },
        { label: "Margem", numeric: true, cell: (row) => <MetricText display={describePercent(row.margin)} /> },
        { label: "Retorno sobre custo", numeric: true, cell: (row) => <MetricText display={describePercent(row.roi)} /> },
        ...(showCash ? [{ label: "Caixa efetivo (saldo)", numeric: true, cell: (row: MonthRow) => (
          row.cash && row.cash.entryCount > 0 ? (
            <span className="tabular-nums">
              {formatBrlCents(row.cash.netCashFlowCents)}
              <span className="block text-xs text-[var(--hm-text-secondary)]">{row.cash.entryCount} movimento(s)</span>
            </span>
          ) : (
            <span className="text-[var(--hm-text-secondary)] italic">Sem movimento</span>
          )
        ) }] : []),
      ]}
    />
  )
}
