/**
 * Tabela mensal: o equivalente textual do gráfico e a leitura de fechamento e cobertura de cada mês.
 * A partir de `lg` é uma tabela; abaixo disso cada mês vira um cartão com os rótulos de cada valor.
 */
import type { CompetenceMonthKey } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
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
    <div className="hm-bi-table-wrap">
      <table className="hm-bi-table text-sm">
        <caption className="sr-only">
          Meses da janela, com fechamento, cobertura, faturamento, lucro por competência, margem, retorno sobre o custo
          {showCash ? ' e saldo de caixa efetivo' : ''}.
        </caption>
        <thead>
          <tr>
            <th scope="col">Mês</th>
            <th scope="col">Fechamento e cobertura</th>
            <th scope="col" data-numeric="true">Faturamento</th>
            <th scope="col" data-numeric="true">Lucro por competência</th>
            <th scope="col" data-numeric="true">Margem</th>
            <th scope="col" data-numeric="true">Retorno sobre custo</th>
            {showCash ? (
              <th scope="col" data-numeric="true">Caixa efetivo (saldo)</th>
            ) : null}
            <th scope="col">
              <span className="sr-only">Ações</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const selected = row.key === selectedKey
            const isRecord = recordKeys.has(row.key)
            return (
              <tr key={row.key} data-selected={selected} data-month-key={row.key}>
                <th scope="row" className="font-bold text-[var(--hm-text)]">
                  <span className="flex flex-wrap items-center gap-1.5">
                    {row.label}
                    {isRecord ? (
                      <span className="hm-badge-gain rounded-full px-2 py-0.5 text-xs font-bold">{recordIsTie ? 'Recorde · empate' : 'Recorde'}</span>
                    ) : null}
                  </span>
                </th>
                <td data-label="Fechamento e cobertura">
                  <TagList tags={row.tags} label={`Estado de ${row.label}`} />
                </td>
                <td data-label="Faturamento" data-numeric="true">
                  <MetricText display={describeMoney(row.revenue)} />
                </td>
                <td data-label="Lucro por competência" data-numeric="true" className="font-semibold">
                  <MetricText display={describeMoney(row.profit)} />
                </td>
                <td data-label="Margem" data-numeric="true">
                  <MetricText display={describePercent(row.margin)} />
                </td>
                <td data-label="Retorno sobre custo" data-numeric="true">
                  <MetricText display={describePercent(row.roi)} />
                </td>
                {showCash ? (
                  <td data-label="Caixa efetivo (saldo)" data-numeric="true">
                    {row.cash && row.cash.entryCount > 0 ? (
                      <span className="tabular-nums">
                        {formatBrlCents(row.cash.netCashFlowCents)}
                        <span className="block text-xs text-[var(--hm-text-secondary)]">{row.cash.entryCount} movimento(s)</span>
                      </span>
                    ) : (
                      <span className="text-[var(--hm-text-secondary)] italic">Sem movimento</span>
                    )}
                  </td>
                ) : null}
                <td data-label="">
                  <button
                    type="button"
                    onClick={() => onSelect(row.key)}
                    aria-pressed={selected}
                    aria-label={`Ver evidências de ${row.longLabel}`}
                    className={`${SECONDARY_BUTTON} w-full lg:w-auto`}
                  >
                    {selected ? 'Mês aberto' : 'Evidências'}
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
