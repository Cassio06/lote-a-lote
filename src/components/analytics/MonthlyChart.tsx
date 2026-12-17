/**
 * Série mensal: faturamento, lucro por competência e caixa efetivo no mesmo eixo, mas com formas
 * distintas (barra larga clara, barra estreita e losango) e uma legenda que define cada conceito.
 * Cada mês é um botão com rótulo falado completo. As mesmas informações aparecem na tabela mensal.
 */
import { useRef, type KeyboardEvent } from 'react'
import type { AggregateMoneyCents } from '../../domain/contracts'
import { formatBrlCents } from '../../domain/acquisitions'
import type { CompetenceMonthKey } from '../../analytics'
import {
  describeMoney,
  formatBrlCompact,
  metricGeometryValue,
  type MonthRow,
  type StateTag,
} from './analyticsModel'
import { StateBadge } from './analyticsUi'

export type ChartCashMode = 'available' | 'omitted' | 'not_applicable'

export interface MonthlyChartProps {
  readonly rows: readonly MonthRow[]
  readonly selectedKey: CompetenceMonthKey | null
  readonly onSelect: (key: CompetenceMonthKey) => void
  readonly cashMode: ChartCashMode
  /** Meses que dividem o recorde fechado (um só, ou vários em caso de empate). */
  readonly recordKeys: ReadonlySet<CompetenceMonthKey>
  readonly recordIsTie: boolean
}

interface Geometry {
  readonly bottomPct: number
  readonly heightPct: number
}

function pct(value: bigint, span: bigint): number {
  return Number((value * 10000n) / span) / 100
}

/** Posição e altura em % do eixo; só geometria, sem efeito em nenhum total exibido. */
function geometry(value: AggregateMoneyCents, span: bigint, zeroPct: number): Geometry {
  const magnitude = value < 0n ? -value : value
  const height = Math.max(magnitude === 0n ? 0 : 1.5, pct(magnitude, span))
  return value < 0n ? { bottomPct: Math.max(0, zeroPct - height), heightPct: height } : { bottomPct: zeroPct, heightPct: height }
}

function signedMoney(value: AggregateMoneyCents): string {
  return formatBrlCents(value)
}

function spokenLabel(row: MonthRow, cashMode: ChartCashMode, isRecord: boolean, isTie: boolean): string {
  const parts = [
    row.longLabel,
    row.tags.map((tag) => tag.label).join(', '),
    isRecord ? (isTie ? 'Recorde de lucro, em empate' : 'Recorde de lucro') : '',
    `Faturamento: ${describeMoney(row.revenue).spoken}`,
    `Resultado das peças vendidas: ${describeMoney(row.profit).spoken}`,
  ]
  if (cashMode === 'available') {
    parts.push(row.cash && row.cash.entryCount > 0 ? `Caixa efetivo, saldo do mês: ${signedMoney(row.cash.netCashFlowCents)}` : 'Caixa efetivo: sem movimento registrado')
  }
  return parts.filter(Boolean).join('. ')
}

function chartTags(row: MonthRow): readonly StateTag[] {
  // No gráfico, a coluna é estreita: mostra no máximo as duas etiquetas mais informativas.
  return row.tags.filter((tag) => tag.id !== 'month_only').slice(0, 2)
}

export function MonthlyChart({ rows, selectedKey, onSelect, cashMode, recordKeys, recordIsTie }: MonthlyChartProps) {
  const refs = useRef(new Map<CompetenceMonthKey, HTMLButtonElement>())

  const values: AggregateMoneyCents[] = []
  for (const row of rows) {
    const revenue = metricGeometryValue(row.revenue)
    const profit = metricGeometryValue(row.profit)
    if (revenue !== null) values.push(revenue)
    if (profit !== null) values.push(profit)
    if (cashMode === 'available' && row.cash && row.cash.entryCount > 0) values.push(row.cash.netCashFlowCents)
  }
  let positive = 0n
  let negative = 0n
  for (const value of values) {
    if (value > positive) positive = value
    if (-value > negative) negative = -value
  }
  const span = positive + negative === 0n ? 1n : positive + negative
  const zeroPct = pct(negative, span)

  const tabbableKey =
    selectedKey && rows.some((row) => row.key === selectedKey) ? selectedKey : (rows[0]?.key ?? null)

  function focusKey(key: CompetenceMonthKey | undefined) {
    if (key) refs.current.get(key)?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = rows.length - 1
    const target =
      event.key === 'ArrowRight' ? Math.min(last, index + 1)
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null
    if (target === null) return
    event.preventDefault()
    focusKey(rows[target]?.key)
  }

  if (rows.length === 0) return null

  return (
    <>
    <div
      role="group"
      aria-label="Meses da janela. Use as setas para percorrer e Enter para ver as evidências do mês."
      className="hm-bi-chart"
    >
      <div className="hm-bi-axis" aria-hidden="true">
        <span className="relative block h-full w-full">
          {positive > 0n ? <span className="absolute top-0 right-1 -translate-y-1/2">{formatBrlCompact(positive)}</span> : null}
          <span className="absolute right-1 translate-y-1/2" style={{ bottom: `${zeroPct}%` }}>
            R$ 0
          </span>
          {negative > 0n && zeroPct >= 9 ? <span className="absolute bottom-0 right-1 translate-y-1/2">{formatBrlCompact(-negative)}</span> : null}
        </span>
      </div>
      {rows.map((row, index) => {
        const revenue = metricGeometryValue(row.revenue)
        const profit = metricGeometryValue(row.profit)
        const isRecord = recordKeys.has(row.key)
        const revenuePartial = row.revenue.status === 'partial'
        const profitPartial = row.profit.status === 'partial'
        const profitLoss = profit !== null && profit < 0n
        const zeroConfirmed = row.profit.status === 'available' && row.profit.value === 0n
        const noData = revenue === null && profit === null
        const cashValue = cashMode === 'available' && row.cash && row.cash.entryCount > 0 ? row.cash.netCashFlowCents : null
        const revenueGeometry = revenue !== null && revenue !== 0n ? geometry(revenue, span, zeroPct) : null
        const profitGeometry = profit !== null && profit !== 0n ? geometry(profit, span, zeroPct) : null
        const cashGeometry = cashValue !== null ? geometry(cashValue, span, zeroPct) : null
        return (
          <button
            key={row.key}
            ref={(node) => {
              if (node) refs.current.set(row.key, node)
              else refs.current.delete(row.key)
            }}
            type="button"
            className="hm-bi-col"
            aria-pressed={row.key === selectedKey}
            aria-label={spokenLabel(row, cashMode, isRecord, recordIsTie)}
            tabIndex={row.key === tabbableKey ? 0 : -1}
            data-month-key={row.key}
            onClick={() => onSelect(row.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {isRecord ? (
              <span className="hm-badge-gain absolute top-1 left-1/2 -translate-x-1/2 rounded-full px-1.5 py-px text-xs font-bold whitespace-nowrap" aria-hidden="true">
                {recordIsTie ? 'Recorde · empate' : 'Recorde'}
              </span>
            ) : null}
            <span className="hm-bi-plot" aria-hidden="true">
              <span className="hm-bi-zero" style={{ bottom: `${zeroPct}%` }} />
              {revenueGeometry ? (
                <span
                  className="hm-bi-bar hm-bi-bar-revenue"
                  data-partial={revenuePartial}
                  style={{ bottom: `${revenueGeometry.bottomPct}%`, height: `${revenueGeometry.heightPct}%` }}
                />
              ) : null}
              {profitGeometry ? (
                <span
                  className="hm-bi-bar hm-bi-bar-profit"
                  data-tone={profitLoss ? 'loss' : 'gain'}
                  data-partial={profitPartial}
                  style={{ bottom: `${profitGeometry.bottomPct}%`, height: `${profitGeometry.heightPct}%` }}
                />
              ) : null}
              {zeroConfirmed ? <span className="hm-bi-zero-mark" style={{ bottom: `${zeroPct}%` }} /> : null}
              {noData ? <span className="hm-bi-nodata-mark" style={{ bottom: `${zeroPct}%` }} /> : null}
              {cashGeometry ? (
                <span
                  className="hm-bi-cash"
                  style={{ bottom: `${cashGeometry.heightPct > 0 && cashValue !== null && cashValue < 0n ? cashGeometry.bottomPct : cashGeometry.bottomPct + cashGeometry.heightPct}%` }}
                />
              ) : null}
            </span>
            <span className="text-xs font-bold text-[var(--hm-text)]">{row.label}</span>
            <span className="flex flex-col items-center gap-1" aria-hidden="true">
              {chartTags(row).map((tag) => (
                <StateBadge key={tag.id} tag={tag} compact />
              ))}
            </span>
          </button>
        )
      })}
    </div>
    {rows.length > 3 ? (
      <p className="text-xs text-[var(--hm-text-secondary)] md:hidden">Deslize para os lados ou use as setas para ver os outros meses.</p>
    ) : null}
    </>
  )
}

export interface ChartLegendProps {
  readonly cashMode: ChartCashMode
}

/** Define os três conceitos que a tela nunca mistura: faturamento, lucro por competência e caixa efetivo. */
export function ChartLegend({ cashMode }: ChartLegendProps) {
  return (
    <div className="flex flex-col gap-3">
      <dl aria-label="Legenda do gráfico" className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3">
          <dt className="flex items-center gap-2 text-sm font-bold text-[var(--hm-text)]">
            <span className="hm-bi-swatch hm-bi-swatch-revenue" aria-hidden="true" />
            Faturamento
          </dt>
          <dd className="text-xs text-[var(--hm-text-secondary)]">
            Receita líquida das vendas do mês, já com os ajustes pós-venda. Barra larga e clara. Não é lucro nem dinheiro recebido.
          </dd>
        </div>
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3">
          <dt className="flex items-center gap-2 text-sm font-bold text-[var(--hm-text)]">
            <span className="hm-bi-swatch hm-bi-swatch-profit" aria-hidden="true" />
            Resultado das peças vendidas
          </dt>
          <dd className="text-xs text-[var(--hm-text-secondary)]">
            Resultado gerencial do mês da venda, antes de despesas gerais. Barra estreita: verde no ganho, vermelha no prejuízo.
          </dd>
        </div>
        <div className="hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3">
          <dt className="flex items-center gap-2 text-sm font-bold text-[var(--hm-text)]">
            <span className="hm-bi-swatch hm-bi-swatch-cash" aria-hidden="true" />
            Caixa efetivo
          </dt>
          <dd className="text-xs text-[var(--hm-text-secondary)]">
            {cashMode === 'available'
              ? 'Saldo de entradas menos saídas de dinheiro na data em que ocorreram. Losango. Não redistribui o lucro.'
              : cashMode === 'omitted'
                ? 'Omitido nesta consulta. Só o mês de referência está no gráfico.'
                : 'Não se aplica ao histórico legado: ele não cria movimentos de caixa.'}
          </dd>
        </div>
      </dl>
      <ul aria-label="Marcas do gráfico" className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-[var(--hm-text-secondary)]">
        <li className="flex items-center gap-1.5">
          <span className="hm-bi-swatch hm-bi-swatch-partial" aria-hidden="true" />
          Hachurada e tracejada: parcial, soma só o conhecido
        </li>
        <li className="flex items-center gap-1.5">
          <span className="hm-bi-swatch hm-bi-swatch-loss" aria-hidden="true" />
          Vermelha: prejuízo
        </li>
        <li className="flex items-center gap-1.5">
          <span className="hm-bi-swatch hm-bi-swatch-nodata" aria-hidden="true" />
          Tracejada vazia: sem dados (não é zero)
        </li>
        <li className="flex items-center gap-1.5">
          <span className="inline-block h-0 w-5 border-t-[3px] border-[var(--hm-text)]" aria-hidden="true" />
          Traço sobre a linha de zero: zero confirmado
        </li>
      </ul>
    </div>
  )
}
