import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatIsoDatePtBr, generateIdempotencyKey, parseBrlInputToCents } from '../../domain/acquisitions'
import {
  fiscalMonthName, fiscalPercentage, fiscalRegimeLabels, fiscalRegimes,
  type FiscalChange, type FiscalRegime, type FiscalRevenue,
} from '../../finance/fiscalRevenue'
import type { FinanceService } from '../../finance/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './financeStyles'
import type { PendingFinanceController } from './pendingFinanceController'

interface Props {
  companyId: string
  query: NonNullable<FinanceService['queryFiscalRevenue']>
  controller: Pick<PendingFinanceController, 'submitFiscalSettings' | 'expireSession' | 'getSnapshot'>
  revision: number
  locked: boolean
  focusOnMount: boolean
  initialYear?: number
}

const heading = 'font-bold text-[var(--hm-text)]'
const muted = 'text-[var(--hm-text-secondary)]'
const row = 'flex min-w-0 flex-wrap items-center gap-2'
const label = FIELD_LABEL + ' flex min-w-0 flex-col gap-1.5'
const money = (cents: string) => formatBrlCents(BigInt(cents))
const shortcut = 'Usar R$ 110.000 para o MEI em 2027 (confirme com o contador)'
type Editor = 'regime' | 'limit' | 'mei' | 'mei-limit'

export function FiscalRevenuePanel(props: Props) {
  const [year, setYear] = useState<number | null>(props.initialYear ?? null)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (props.focusOnMount) title.current?.focus()
  }, [props.focusOnMount])
  return <section id="fiscal-revenue" aria-labelledby="fiscal-title"
    className="hm-surface grid min-w-0 gap-4 rounded-2xl p-4 text-sm sm:p-6 [overflow-wrap:anywhere]">
    <h2 ref={title} id="fiscal-title" tabIndex={-1} className={heading + ' text-base'}>Limite do regime</h2>
    <FiscalYear key={year ?? 'current'} {...props} year={year} selectYear={setYear} />
  </section>
}

function FiscalYear({ year, selectYear, companyId, query, controller, revision, locked }: Props & {
  year: number | null
  selectYear: (year: number) => void
}) {
  const [data, setData] = useState<FiscalRevenue | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [editor, setEditor] = useState<Editor | null>(null)
  useEffect(() => {
    let active = true
    void query(companyId, year).then(result => {
      if (!active) return
      if (result.ok && result.data) {
        setData(result.data)
        setFailed(false)
      } else {
        setFailed(true)
        if (!result.ok && result.code === 'session_expired') controller.expireSession()
      }
    })
    return () => { active = false }
  }, [companyId, query, year, retry, revision, controller])

  if (failed) return <div className={row}>
    <p role="alert">Não foi possível consultar o limite do regime.</p>
    <button type="button" className={SECONDARY_BUTTON} onClick={() => { setFailed(false); setRetry(retry + 1) }}>
      Tentar de novo
    </button>
  </div>
  if (!data) return <p role="status">Consultando faturamento…</p>

  const report = data
  async function save(change: FiscalChange) {
    await controller.submitFiscalSettings({ companyId, idempotencyKey: generateIdempotencyKey('manage_fiscal_settings'), change })
    const snapshot = controller.getSnapshot()
    if (snapshot.marker || snapshot.resolution?.tone === 'success') {
      setEditor(null)
      if (snapshot.resolution?.tone === 'success' && change.kind === 'regime') {
        const startYear = Number(change.startsOn.slice(0, 4))
        if (startYear > report.year) selectYear(startYear)
      }
    }
  }

  return <>
    <div className={row + ' justify-between'}>
      <p>{data.regime ? <><strong>{fiscalRegimeLabels[data.regime]}</strong> desde {formatIsoDatePtBr(data.startsOn!)}</>
        : 'Sem enquadramento cadastrado para o ano.'}</p>
      <div className={row} aria-label="Ano do faturamento">
        <button type="button" aria-label="Ano anterior" className={SECONDARY_BUTTON + ' min-w-11'} disabled={locked || data.year <= 1970}
          onClick={() => selectYear(data.year - 1)}>‹</button>
        <strong className="tabular-nums">{data.year}</strong>
        <button type="button" aria-label="Próximo ano" className={SECONDARY_BUTTON + ' min-w-11'} disabled={locked || data.year >= 2100}
          onClick={() => selectYear(data.year + 1)}>›</button>
      </div>
    </div>
    <dl className="grid gap-3 tabular-nums sm:grid-cols-3">
      <div><dt className={muted}>Faturado no ano</dt><dd className={heading + ' text-lg'}>{money(data.revenueCents)}</dd></div>
      {data.limitCents !== null && <>
        <div><dt className={muted}>{data.limitCents !== data.configuredLimitCents ? 'Limite proporcional' : 'Limite do ano'}</dt>
          <dd className={heading + ' text-lg'}>{money(data.limitCents)}</dd></div>
        <div><dt className={muted}>Restante até o limite</dt><dd className={heading + ' text-lg'}>{money(data.remainingCents!)}</dd></div>
      </>}
    </dl>
    <p className={muted}>Valor gerencial. A apuração oficial é com o contador.</p>
    {data.limitCents !== null && <FiscalUsage data={data} />}
    {data.regime && data.limitCents === null && <p>Cadastre o limite de {data.year} para acompanhar o percentual usado.</p>}
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Faturamento mês a mês</summary>
      {data.months.length ? <dl className="divide-y divide-[var(--hm-border)]">
        {data.months.map(month => <div key={month.month} className={row + ' justify-between py-2'}>
          <dt className="capitalize">{fiscalMonthName(month.month)}</dt>
          <dd className="tabular-nums">{money(month.revenueCents)}</dd>
        </div>)}
      </dl> : <p className={muted}>Nenhum mês no período.</p>}
    </details>
    <div className={row}>
      <button type="button" disabled={locked} className={SECONDARY_BUTTON}
        onClick={() => setEditor('regime')}>{data.regime ? 'Editar enquadramento' : 'Cadastrar enquadramento'}</button>
      {!data.regime && <button type="button" disabled={locked} className={SECONDARY_BUTTON}
        onClick={() => setEditor('mei')}>MEI desde 01/01/2027</button>}
      {data.regime && <button type="button" disabled={locked} className={SECONDARY_BUTTON}
        onClick={() => setEditor('limit')}>{data.limitCents === null ? 'Cadastrar limite' : 'Editar limite'}</button>}
      {data.regime === 'mei' && data.year === 2027 && data.limitCents === null &&
        <button type="button" disabled={locked} className={SECONDARY_BUTTON}
          onClick={() => setEditor('mei-limit')}>{shortcut}</button>}
    </div>
    {editor && <FiscalEditor key={editor} data={data} editor={editor} locked={locked} save={save}
      cancel={() => setEditor(null)} />}
  </>
}

function FiscalUsage({ data }: { data: FiscalRevenue }) {
  const tolerance = 10000 + (data.toleranceBasisPoints ?? 0)
  const used = BigInt(data.usedBasisPoints ?? '0')
  const clamped = Number(used < 0n ? 0n : used > BigInt(tolerance) ? BigInt(tolerance) : used)
  const width = (value: number) => (100 * value / tolerance) + '%'
  const marks = [7000, 8500, 10000, tolerance]
  const warning = {
    normal: '',
    attention: 'Atenção',
    near: 'Perto do limite',
    reached: data.regime === 'mei'
      ? 'Limite atingido. Até o teto de tolerância você sai do MEI no ano seguinte; acima dele o desenquadramento pode ser retroativo. Fale com o contador.'
      : 'Limite atingido. Fale com o contador.',
  }[data.warning]
  return <div className="grid min-w-0 gap-2">
    {data.usedBasisPoints !== null && <p className={heading}>{fiscalPercentage(data.usedBasisPoints)} do limite usado</p>}
    <div aria-hidden="true" className="relative h-2 rounded-full bg-[var(--hm-border)]">
      <div className={'h-full rounded-full ' + (data.warning === 'normal' ? 'bg-[var(--hm-action)]' : 'bg-[var(--hm-attention)]')}
        style={{ width: width(clamped) }} />
      {[...new Set(marks)].map(mark => <span key={mark} className="absolute inset-y-0 w-px bg-[var(--hm-text)]"
        style={{ left: width(mark) }} />)}
    </div>
    <ul aria-label="Marcas do limite" className={row + ' justify-between text-xs ' + muted}>
      {marks.map((mark, index) => <li key={index}>{index === 3 ? 'Teto ' : ''}{fiscalPercentage(String(mark))}</li>)}
    </ul>
    <p>Teto com tolerância <strong>{money(data.ceilingCents!)}</strong></p>
    {warning && <p className="font-semibold text-[var(--hm-attention)]">{warning}</p>}
    {data.nearCeiling && <p role="alert" className="hm-badge-attention rounded-lg px-3 py-2 font-bold">
      Mais de 95% do teto de tolerância usado. Fale com o contador.
    </p>}
    <p>Previsão de atingir o limite <strong>{data.forecastMonth ? fiscalMonthName(data.forecastMonth) : '—'}</strong></p>
    <p>Previsão de atingir o teto <strong>{data.ceilingForecastMonth ? fiscalMonthName(data.ceilingForecastMonth) : '—'}</strong></p>
  </div>
}

function FiscalEditor({ data, editor, locked, save, cancel }: {
  data: FiscalRevenue
  editor: Editor
  locked: boolean
  save: (change: FiscalChange) => Promise<void>
  cancel: () => void
}) {
  const [error, setError] = useState('')
  const editRegime = editor === 'regime' || editor === 'mei'
  const defaultDate = data.startsOn ?? data.year + '-01-01'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    if (editRegime) {
      const regime = String(values.get('regime')) as FiscalRegime
      const startsOn = String(values.get('startsOn'))
      if (!fiscalRegimes.includes(regime) || !startsOn) { setError('Confira o regime e a data de início.'); return }
      void save({ kind: 'regime', regime, startsOn })
      return
    }
    const amount = parseBrlInputToCents(String(values.get('limit')))
    const percent = String(values.get('tolerance'))
    const tolerance = /^\d{1,3}([,.]\d{1,2})?$/.test(percent) ? parseBrlInputToCents(percent) : null
    if (!amount.ok || amount.value === null || amount.value <= 0 ||
      !tolerance?.ok || tolerance.value === null || tolerance.value > 10000) {
      setError('Informe um limite maior que zero e uma tolerância de 0% a 100%.')
      return
    }
    void save({ kind: 'limit', regime: data.regime!, year: data.year,
      annualLimitCents: amount.value, toleranceBasisPoints: tolerance.value })
  }

  return <form onSubmit={submit} className="grid min-w-0 gap-3 rounded-xl border border-[var(--hm-border)] p-3 sm:p-4">
    <h3 className={heading}>{editRegime ? 'Enquadramento' : 'Limite anual de ' + data.year}</h3>
    {editor === 'mei-limit' && <p>{shortcut}.</p>}
    <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {editRegime ? <>
        <label className={label}>Regime
          <select name="regime" className={FIELD} defaultValue={editor === 'mei' ? 'mei' : data.regime ?? 'mei'}>
            {fiscalRegimes.map(regime => <option key={regime} value={regime}>{fiscalRegimeLabels[regime]}</option>)}
          </select>
        </label>
        <label className={label}>Início do regime
          <input type="date" name="startsOn" className={FIELD} min="1970-01-01" max="2100-12-31" required
            defaultValue={editor === 'mei' ? '2027-01-01' : defaultDate} />
        </label>
      </> : <>
        <label className={label}>Limite anual (R$)
          <input name="limit" className={FIELD} required inputMode="decimal" defaultValue={editor === 'mei-limit'
            ? '110000,00' : data.configuredLimitCents ? money(data.configuredLimitCents).replace(/^R\$\s*/, '') : ''} />
        </label>
        <label className={label}>Tolerância (%)
          <input name="tolerance" className={FIELD} required inputMode="decimal"
            defaultValue={fiscalPercentage(String(data.toleranceBasisPoints ?? 2000)).slice(0, -1)} />
        </label>
      </>}
    </fieldset>
    {error && <p role="alert" className="text-[var(--hm-attention)]">{error}</p>}
    <div className={row}>
      <button className={PRIMARY_BUTTON} disabled={locked} type="submit">Salvar configuração</button>
      <button className={SECONDARY_BUTTON} disabled={locked} type="button" onClick={cancel}>Cancelar</button>
    </div>
  </form>
}
