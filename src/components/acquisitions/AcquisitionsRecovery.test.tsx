import '../adjustments/dialogTestSetup'
import { render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Bi03AnalyticsService, Bi03PerformanceReport, LotProfitEntry } from '../../analytics'
import type { AcquisitionDetail, AcquisitionSummary, AcquisitionsService } from '../../acquisitions/types'
import type { AcquisitionRecord } from '../../domain/contracts'
import { parseMoneyCents } from '../../domain/contracts'
import { ToastProvider } from '../ui/Toast'
import { AcquisitionsSection } from './AcquisitionsSection'

type AnalyticsReturn = Awaited<ReturnType<Bi03AnalyticsService['queryPerformance']>>

function record(id: string, title: string, type: AcquisitionRecord['acquisition_type'] = 'lot'): AcquisitionRecord {
  return {
    id, company_id: 'comp-1', acquisition_type: type, title, status: 'open', competence_date: '2026-12-10',
    currency_code: 'BRL', contracted_amount_cents: parseMoneyCents(1500), cost_allocation_method: null,
    cost_allocated_at: null, notes: null, source_system: 'app', recorded_by_source: 'user', created_by: 'user-1',
    recorded_at: '2026-12-10T12:00:00Z', updated_at: '2026-12-10T12:00:00Z',
  } as AcquisitionRecord
}

const summary = (acquisition: AcquisitionRecord): AcquisitionSummary => ({
  acquisition, itemCount: 2, allocatedSumCents: null, allocationStatus: 'pending',
} as AcquisitionSummary)

function entry(id: string, over: Partial<LotProfitEntry> = {}): LotProfitEntry {
  return {
    kind: 'acquisition', id, title: id, goalCents: 150000n, recoveredCents: 150000n, remainingCents: 0n,
    profitCents: 0n, paidSince: '2026-12-12', closedOn: null, closedLossCents: null, closedLossDeducted: false,
    gaps: [], ...over,
  }
}

const ENTRIES = [
  entry('acq-paid'),
  entry('acq-missing', { goalCents: 200000n, recoveredCents: 50000n, remainingCents: 150000n, paidSince: null }),
  entry('acq-loss', {
    goalCents: 100000n, recoveredCents: 70000n, remainingCents: 30000n, paidSince: null,
    closedOn: '2026-12-14', closedLossCents: 30000n, closedLossDeducted: true,
  }),
  entry('acq-nogoal', {
    goalCents: null, recoveredCents: 20000n, remainingCents: null, profitCents: null, paidSince: null,
    gaps: ['contracted_amount_missing'],
  }),
]

const RECORDS = [
  record('acq-paid', 'Lote Pago'), record('acq-missing', 'Lote Falta'), record('acq-loss', 'Lote Prejuizo'),
  record('acq-nogoal', 'Lote Sem Meta'), record('acq-kit', 'Kit Avulso', 'kit'),
  record('acq-pc', 'PC Sintético', 'pc'),
]

function acquisitions(detail?: AcquisitionDetail) {
  return {
    listAcquisitions: vi.fn(async () => ({ ok: true as const, data: RECORDS.map(summary) })),
    getAcquisitionDetail: vi.fn(async () => detail
      ? { ok: true as const, data: detail }
      : { ok: false as const, code: 'not_found' as const, message: 'Não encontrada' }),
  } as unknown as AcquisitionsService
}

function bi03(result: () => Promise<AnalyticsReturn>) {
  const queryPerformance = vi.fn(result)
  return { service: { queryPerformance } as Bi03AnalyticsService, queryPerformance }
}

const ready = (entries = ENTRIES) => async (): Promise<AnalyticsReturn> => ({
  ok: true, data: { companyId: 'comp-1', lotProfit: { entries } } as unknown as Bi03PerformanceReport,
})

function show(service: AcquisitionsService, recoveryService?: Bi03AnalyticsService | null, recoveryServiceLoading = false) {
  return renderView(
    <AcquisitionsSection userId="user-1" companyId="comp-1" service={service} onSessionExpired={vi.fn()}
      recoveryService={recoveryService} recoveryServiceLoading={recoveryServiceLoading} />,
    { wrapper: ToastProvider },
  )
}

const cellOf = (title: string) => screen.getByText(title).closest('td') as HTMLElement

describe('LOT-01 · recuperação do lote em Aquisições', () => {
  it('mostra quanto voltou, a barra e a situação, e avisa quando não há apuração', async () => {
    show(acquisitions(), bi03(ready()).service)

    await waitFor(() => expect(within(cellOf('Lote Pago')).getByText(/Lote pago/)).toBeInTheDocument())
    expect(cellOf('Lote Pago')).toHaveTextContent(/Recuperado R\$\s?1\.500,00 de R\$\s?1\.500,00 \(100%\)/)
    expect(within(cellOf('Lote Pago')).getByRole('progressbar', { name: 'Recuperado do lote Lote Pago' })).toHaveAttribute('value', '100')

    expect(cellOf('Lote Falta')).toHaveTextContent(/Recuperado R\$\s?500,00 de R\$\s?2\.000,00 \(25%\)/)
    expect(cellOf('Lote Falta')).toHaveTextContent(/Faltam R\$\s?1\.500,00 para começar a dar lucro/)

    expect(cellOf('Lote Prejuizo')).toHaveTextContent(/Recuperado R\$\s?700,00 de R\$\s?1\.000,00 \(70%\)/)
    expect(cellOf('Lote Prejuizo')).toHaveTextContent(/Encerrou com prejuízo de R\$\s?300,00/)
    expect(cellOf('Lote Prejuizo')).not.toHaveTextContent(/Faltam/)

    expect(cellOf('Lote Sem Meta')).toHaveTextContent(/Recuperado R\$\s?200,00/)
    expect(cellOf('Lote Sem Meta')).toHaveTextContent('Meta sem prova')
    expect(cellOf('Lote Sem Meta')).toHaveTextContent('Falta o valor contratado da compra.')
    expect(within(cellOf('Lote Sem Meta')).queryByRole('progressbar')).toBeNull()

    expect(cellOf('Kit Avulso')).toHaveTextContent('Recuperação ainda não apurada.')
  })

  it('mostra a lista primeiro e "Calculando…" enquanto a leitura não termina', async () => {
    let finish: (value: AnalyticsReturn) => void = () => {}
    const { service } = bi03(() => new Promise<AnalyticsReturn>(resolve => { finish = resolve }))
    show(acquisitions(), service)

    expect(await screen.findByText('Lote Pago')).toBeInTheDocument()
    expect(within(cellOf('Lote Pago')).getByText('Calculando…')).toBeInTheDocument()
    expect(within(cellOf('Kit Avulso')).getByText('Calculando…')).toBeInTheDocument()

    finish((await ready()()))
    expect(await within(cellOf('Lote Pago')).findByText(/Lote pago/)).toBeInTheDocument()
    expect(within(cellOf('Lote Pago')).queryByText('Calculando…')).toBeNull()
  })

  it('espera o serviço de leitura carregar e depois calcula', () => {
    show(acquisitions(), null, true)
    return screen.findByText('Lote Pago').then(() => {
      expect(within(cellOf('Lote Pago')).getByText('Calculando…')).toBeInTheDocument()
    })
  })

  it.each([
    ['resposta com erro', async (): Promise<AnalyticsReturn> => ({ ok: false, code: 'network', message: 'x' })],
    ['exceção', async (): Promise<AnalyticsReturn> => { throw new Error('boom') }],
    ['empresa errada', async (): Promise<AnalyticsReturn> => ({
      ok: true, data: { companyId: 'outra', lotProfit: { entries: ENTRIES } } as unknown as Bi03PerformanceReport,
    })],
  ])('mantém a lista e avisa "Recuperação indisponível agora" (%s)', async (_name, result) => {
    show(acquisitions(), bi03(result).service)

    expect(await within(await waitForCell('Lote Pago')).findByText('Recuperação indisponível agora')).toBeInTheDocument()
    expect(screen.getByText('Lote Falta')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('sem serviço de leitura disponível, avisa que a recuperação está indisponível', async () => {
    show(acquisitions(), null, false)
    expect(await within(await waitForCell('Lote Pago')).findByText('Recuperação indisponível agora')).toBeInTheDocument()
  })

  it('sem a propriedade de recuperação, a lista continua como era', async () => {
    show(acquisitions())
    expect(await screen.findByText('Lote Pago')).toBeInTheDocument()
    expect(screen.queryByText(/Recuperado R\$|Calculando|Recuperação indisponível/)).toBeNull()
  })

  it('faz uma só leitura do BI-03 com várias compras, e o detalhe reaproveita a mesma leitura', async () => {
    const user = userEvent.setup()
    const { service, queryPerformance } = bi03(ready())
    const detail: AcquisitionDetail = {
      acquisition: RECORDS[0], items: [], events: [], allocatedSumCents: null, allocationStatus: 'pending',
    } as unknown as AcquisitionDetail
    show(acquisitions(detail), service)

    await waitFor(() => expect(within(cellOf('Lote Pago')).getByText(/Lote pago/)).toBeInTheDocument())
    expect(queryPerformance).toHaveBeenCalledTimes(1)
    expect(queryPerformance).toHaveBeenCalledWith('comp-1')

    await user.click(screen.getByRole('button', { name: 'Ver detalhe de Lote Pago' }))
    expect(await screen.findByRole('heading', { name: 'Lucro do lote' })).toBeInTheDocument()
    expect(queryPerformance).toHaveBeenCalledTimes(1)
  })

  it('no detalhe do lote mostra meta, recuperado, falta recuperar, lucro, data em que se pagou e lacunas', async () => {
    const user = userEvent.setup()
    const withGap = entry('acq-paid', { profitCents: 12000n, gaps: ['expense_payment_unproven'] })
    const detail = { acquisition: RECORDS[0], items: [], events: [], allocatedSumCents: null, allocationStatus: 'pending' } as unknown as AcquisitionDetail
    show(acquisitions(detail), bi03(ready([withGap])).service)

    await user.click(await screen.findByRole('button', { name: 'Ver detalhe de Lote Pago' }))
    const block = (await screen.findByRole('heading', { name: 'Lucro do lote' })).closest('section') as HTMLElement
    await waitFor(() => expect(within(block).getByText('Meta').nextElementSibling).toHaveTextContent(/R\$\s?1\.500,00/))
    expect(within(block).getByText('Recuperado').nextElementSibling).toHaveTextContent(/R\$\s?1\.500,00/)
    expect(within(block).getByText('Falta recuperar').nextElementSibling).toHaveTextContent(/R\$\s?0,00/)
    expect(within(block).getByText('Lucro do lote', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/R\$\s?120,00/)
    expect(within(block).getByText('Data em que se pagou').nextElementSibling).toHaveTextContent('12/12/2026')
    expect(block).toHaveTextContent('Dados parciais. Há despesa sem pagamento comprovado.')
  })

  it('no detalhe, mostra "Calculando…" e depois o erro sem quebrar a tela', async () => {
    const user = userEvent.setup()
    const detail = { acquisition: RECORDS[0], items: [], events: [], allocatedSumCents: null, allocationStatus: 'pending' } as unknown as AcquisitionDetail
    let fail: (value: AnalyticsReturn) => void = () => {}
    show(acquisitions(detail), bi03(() => new Promise<AnalyticsReturn>(resolve => { fail = resolve })).service)

    await user.click(await screen.findByRole('button', { name: 'Ver detalhe de Lote Pago' }))
    const block = (await screen.findByRole('heading', { name: 'Lucro do lote' })).closest('section') as HTMLElement
    expect(block).toHaveTextContent('Calculando…')
    fail({ ok: false, code: 'network', message: 'x' })
    await waitFor(() => expect(block).toHaveTextContent('Recuperação indisponível agora'))
  })

  it.each([RECORDS[4]!, RECORDS[5]!])('mostra a recuperação de compra $acquisition_type na lista e no detalhe', async acquisition => {
    const user = userEvent.setup()
    const detail = { acquisition, items: [], events: [], allocatedSumCents: null, allocationStatus: 'pending' } as unknown as AcquisitionDetail
    show(acquisitions(detail), bi03(ready([entry(acquisition.id)])).service)

    expect(await within(await waitForCell(acquisition.title)).findByText('Compra paga')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: `Ver detalhe de ${acquisition.title}` }))
    const block = (await screen.findByRole('heading', { name: 'Lucro do lote' })).closest('section') as HTMLElement
    expect(within(block).getByText('Recuperado').nextElementSibling).toHaveTextContent(/R\$\s?1\.500,00/)
  })

  it('avisa no detalhe da compra quando a leitura não traz a entrada da aquisição', async () => {
    const user = userEvent.setup()
    const detail = { acquisition: RECORDS[4], items: [], events: [], allocatedSumCents: null, allocationStatus: 'pending' } as unknown as AcquisitionDetail
    show(acquisitions(detail), bi03(ready()).service)

    await user.click(await screen.findByRole('button', { name: 'Ver detalhe de Kit Avulso' }))
    await screen.findByRole('region', { name: 'Resumo da aquisição' })
    expect(await screen.findByText('Recuperação ainda não apurada.')).toBeInTheDocument()
  })
})

async function waitForCell(title: string) {
  await screen.findByText(title)
  return cellOf(title)
}
