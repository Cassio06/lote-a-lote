import { useCallback, useEffect, useRef, useState } from 'react'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import type { BoxStatement } from '../../finance/cashBoxes'
import type { FiscalRevenue } from '../../finance/fiscalRevenue'
import type { FinanceService } from '../../finance/types'
import {
  cashIndicator, meiIndicator, stockIndicator, taxReserveIndicator,
  type HomeStockFeed, type IndicatorTone, type StockIndicatorData, type IndicatorView,
} from './homeIndicatorsModel'

export type HomeIndicatorTarget = 'cash' | 'taxReserve' | 'meiLimit' | 'stock'

const FAILURE = 'Não foi possível carregar'
const TONE: Record<IndicatorTone, string> = {
  neutral: 'border-[var(--hm-border)] bg-[var(--hm-surface)]',
  attention: 'border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)]',
  risk: 'border-[var(--hm-risk-border)] bg-[var(--hm-risk-soft)]',
}
const VALUE_TONE: Record<IndicatorTone, string> = {
  neutral: 'text-[var(--hm-text)]',
  attention: 'text-[var(--hm-attention)]',
  risk: 'text-[var(--hm-risk)]',
}
const CARD = 'flex min-h-[4.5rem] min-w-0 flex-col gap-0.5 rounded-xl border p-2 text-left sm:p-3 [overflow-wrap:anywhere]'

type Result<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly code: string }
type Read<T> = { readonly status: 'loading' } |
  { readonly status: 'error'; readonly retry: () => void; readonly message?: string; readonly note?: string } |
  { readonly status: 'ready'; readonly data: T }

/** Uma leitura por cartão: carrega, falha e tenta de novo sem depender das outras. */
function useIndicatorRead<T>(
  enabled: boolean, scope: string, read: (() => Promise<Result<T>>), onSessionExpired: () => void,
): Read<T> {
  const [attempt, setAttempt] = useState(0)
  const [done, setDone] = useState<{ key: string; data: T | null } | null>(null)
  const expired = useRef(onSessionExpired)
  const reader = useRef(read)
  useEffect(() => {
    expired.current = onSessionExpired
    reader.current = read
  })
  const key = scope + '|' + attempt
  useEffect(() => {
    if (!enabled) return
    let active = true
    const finish = (data: T | null) => { if (active) setDone({ key, data }) }
    Promise.resolve().then(() => reader.current()).then(result => {
      if (!active) return
      if (result.ok) return finish(result.data)
      finish(null)
      if (result.code === 'session_expired') expired.current()
    }).catch(() => finish(null))
    return () => { active = false }
  }, [enabled, key])
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  if (done?.key !== key) return { status: 'loading' }
  return done.data === null ? { status: 'error', retry } : { status: 'ready', data: done.data }
}

function Card({ view, href, onOpen }: { view: IndicatorView; href: string; onOpen: () => void }) {
  return <a href={href} aria-label={view.spoken} className={CARD + ' hover:border-[var(--hm-border-strong)] ' + TONE[view.tone]}
    onClick={event => { event.preventDefault(); onOpen() }}>
    <span className="text-xs font-semibold text-[var(--hm-text-secondary)]" aria-hidden="true">{view.label}</span>
    <strong className={'text-[15px] leading-snug font-bold tabular-nums min-[400px]:text-base sm:text-lg ' + VALUE_TONE[view.tone]} aria-hidden="true">{view.value}</strong>
    {view.note ? <span className="text-xs leading-snug text-[var(--hm-text-secondary)]" aria-hidden="true">{view.note}</span> : null}
  </a>
}

function Pending({ label, read }: { label: string; read: Read<unknown> }) {
  return <div role="group" aria-label={label} aria-busy={read.status === 'loading'} className={CARD + ' ' + TONE.neutral}>
    <span className="text-xs font-semibold text-[var(--hm-text-secondary)]">{label}</span>
    {read.status === 'error' ? <>
      <span role="alert" className="text-xs leading-snug text-[var(--hm-risk)]">{read.message ?? FAILURE}</span>
      {read.note && <span className="text-xs leading-snug text-[var(--hm-text-secondary)]">{read.note}</span>}
      <button type="button" onClick={read.retry}
        className="-mt-1 inline-flex min-h-11 w-fit items-center rounded-lg text-xs font-semibold underline">Tentar de novo</button>
    </> : <span role="status" className="text-xs text-[var(--hm-text-muted)]">Carregando…</span>}
  </div>
}

function Indicator<T>({ label, read, build, href, onOpen }: {
  label: string; read: Read<T>; build: (data: T) => IndicatorView; href: string; onOpen: () => void
}) {
  if (read.status !== 'ready') return <Pending label={label} read={read} />
  return <Card view={build(read.data)} href={href} onOpen={onOpen} />
}

/** Faixa de até quatro indicadores no topo do Início (INI-01): leituras que já existem, sem banco novo. */
export function HomeIndicators({
  companyId, timezone, queryCashBoxes, queryFiscalRevenue, stockFeed, openingCashConfirmed = false, onOpen, onSessionExpired,
}: {
  companyId: string
  timezone?: string | null
  queryCashBoxes?: FinanceService['queryCashBoxes']
  queryFiscalRevenue?: FinanceService['queryFiscalRevenue']
  openingCashConfirmed?: boolean
  /** Estoque lido pelo Painel; ausente quando o Painel não está disponível. */
  stockFeed?: HomeStockFeed
  onOpen: (target: HomeIndicatorTarget) => void
  onSessionExpired: () => void
}) {
  const today = resolveCompanyBusinessDate(timezone)
  const month = today.slice(0, 7)
  const boxes = useIndicatorRead<BoxStatement>(Boolean(queryCashBoxes), companyId + '|' + month,
    () => queryCashBoxes!(companyId, month), onSessionExpired)
  const fiscal = useIndicatorRead<FiscalRevenue | { readonly none: true }>(Boolean(queryFiscalRevenue), companyId + '|fiscal',
    async () => {
      const result = await queryFiscalRevenue!(companyId, null, false)
      return result.ok ? { ok: true, data: result.data ?? { none: true } } : result
    }, onSessionExpired)
  let stock: Read<StockIndicatorData> = { status: 'loading' }
  if (stockFeed?.companyId === companyId) {
    if (stockFeed.status === 'error') stock = stockFeed
    if (stockFeed.status === 'ready') {
      if (stockFeed.stock.costCapital === null) {
        const { value, note } = stockIndicator(stockFeed.stock)
        stock = { status: 'error', retry: stockFeed.retry, message: value, note }
      } else stock = { status: 'ready', data: stockFeed.stock }
    }
  }
  if (!queryCashBoxes && !queryFiscalRevenue && !stockFeed) return null
  const open = (target: HomeIndicatorTarget) => () => onOpen(target)
  return <section aria-label="Indicadores da empresa" className="mb-4 grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
    {queryCashBoxes && <Indicator label="Caixa" read={boxes} build={data => cashIndicator(data, openingCashConfirmed)}
      href="#financeiro" onOpen={open('cash')} />}
    {stockFeed && <Indicator label="Estoque" read={stock} build={stockIndicator} href="#estoque" onOpen={open('stock')} />}
    {queryCashBoxes && <Indicator label="Reserva de imposto" read={boxes} build={taxReserveIndicator}
      href="#financeiro" onOpen={open('taxReserve')} />}
    {queryFiscalRevenue && <Indicator label="Limite do MEI" read={fiscal}
      build={data => meiIndicator('none' in data ? null : data)} href="#financeiro" onOpen={open('meiLimit')} />}
  </section>
}
