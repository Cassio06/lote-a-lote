import { fireEvent, act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  BI03_EXCLUSION_REASON_LABELS,
  BI03_GAP_REASON_LABELS,
  type AnalyticsResult,
  type Bi03AnalyticsService,
  type Bi03PerformanceReport,
} from '../../../analytics'
import { Bi03AcquisitionPerformancePanel, type Bi03AcquisitionPerformancePanelProps } from './index'
import {
  FIXTURE_COMPANY_ID,
  FIXTURE_OTHER_COMPANY_ID,
  FIXTURE_USER_ID,
  LOTS,
  createFixtureBi03Service,
  createFixtureReport,
} from './performanceFixtures'

type Result = AnalyticsResult<Bi03PerformanceReport>

/** O DOM usa espaço sem quebra em BRL; as comparações usam espaço comum. */
const text = (element: Element) => (element.textContent ?? '').replace(/\u00A0/g, ' ')

function renderPanel(
  props: Partial<Bi03AcquisitionPerformancePanelProps> = {},
  service: Bi03AnalyticsService | null = createFixtureBi03Service(),
) {
  const onSessionExpired = vi.fn()
  const all: Bi03AcquisitionPerformancePanelProps = {
    companyId: FIXTURE_COMPANY_ID,
    userId: FIXTURE_USER_ID,
    service,
    onSessionExpired,
    ...props,
  }
  const view = render(<Bi03AcquisitionPerformancePanel {...all} />)
  const rerender = (next: Partial<Bi03AcquisitionPerformancePanelProps>) =>
    view.rerender(<Bi03AcquisitionPerformancePanel {...all} {...next} />)
  const filters = screen.queryByRole('button', { name: /^Filtros(?: \(\d+\))?$/ })
  if (filters) fireEvent.click(filters)
  return { ...view, rerender, onSessionExpired, user: userEvent.setup() }
}

const loaded = () => screen.findByRole('region', { name: 'Resumo do recorte' })

function deferred() {
  let resolve!: (result: Result) => void
  const promise = new Promise<Result>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const ok = (report = createFixtureReport()): Result => ({ ok: true, data: report })

const rankedIds = () => Array.from(document.querySelectorAll('[data-ranked]')).map((node) => node.getAttribute('data-ranked'))
const excluded = (id: string) => document.querySelector(`[data-excluded="${id}"]`) as HTMLElement

function ficha(title: string) {
  return screen.getByRole('article', { name: `Ficha · ${title}` })
}

async function openFicha(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(screen.getByRole('button', { name: `Ver ficha de ${title}` }))
  return ficha(title)
}

function statValue(scope: HTMLElement, label: string) {
  const term = within(scope).getByText(label, { selector: 'dt' })
  return text(term.nextElementSibling!)
}

function cellValue(row: HTMLElement, label: string) {
  const cell = row.querySelector(`td[data-label="${label}"]`)
  if (!cell) throw new Error(`Célula ausente: ${label}`)
  return text(cell as HTMLElement)
}

describe('BI-03 · desempenho das aquisições', () => {
  it('sem serviço, avisa em vez de montar uma tela vazia', () => {
    renderPanel({}, null)
    expect(screen.getByRole('alert')).toHaveTextContent('não está disponível')
  })

  it('mostra carregamento, consulta a empresa do escopo e resume recorte e completude', async () => {
    const service = createFixtureBi03Service()
    renderPanel({}, service)
    expect(screen.getByRole('status')).toHaveTextContent('Carregando o desempenho')
    const summary = await loaded()
    expect(service.calls).toEqual([{ companyId: FIXTURE_COMPANY_ID, query: {} }])
    expect(text(summary)).toContain('Até 30/06/2026')
    expect(text(summary)).toContain('8 aquisições')
    expect(text(summary)).toContain('Leitura completa')
  })

  describe('rankings', () => {
    it('segue a ordem e as exclusões do contrato, com lucro, ROI, prazo e capital juntos', async () => {
      renderPanel()
      await loaded()
      expect(rankedIds()).toEqual([LOTS.trade, LOTS.quick, LOTS.mixedA, LOTS.mixedB])
      const first = document.querySelector(`[data-ranked="${LOTS.trade}"]`)?.closest('tr') as HTMLElement
      expect(first).toHaveTextContent('1º')
      expect(text(first)).toContain('Kit com troca')
      expect(text(first)).toContain('R$ 975,00')
      expect(cellValue(first, 'ROI conhecido')).toContain('102,63%')
      expect(cellValue(first, 'Dias até cobrir o contratado')).toContain('69 dias')
      expect(cellValue(first, 'Principal pago')).toContain('R$ 1.500,00')
      expect(text(excluded(LOTS.term))).toContain(BI03_EXCLUSION_REASON_LABELS.not_financially_closed)
    })

    it('troca de métrica por setas, Home e End e titula o prazo como cobertura do contratado', async () => {
      const { user } = renderPanel()
      await loaded()
      const profit = screen.getByRole('tab', { name: 'Lucro' })
      profit.focus()
      await user.keyboard('{ArrowRight}')
      expect(screen.getByRole('tab', { name: 'ROI' })).toHaveFocus()
      await user.keyboard('{ArrowRight}')
      const coverage = screen.getByRole('tab', { name: 'Cobertura do contratado' })
      expect(coverage).toHaveFocus()
      expect(coverage).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('heading', { name: 'Prazo de cobertura do contratado' })).toBeInTheDocument()
      expect(rankedIds()).toEqual([LOTS.quick, LOTS.trade])
      // O motivo é o que o domínio declarar (versões mais novas apontam o caixa sem atribuição).
      const declared = createFixtureReport().rankings.recoveryDays.excluded.find((entry) => entry.acquisitionId === LOTS.mixedA)!
      expect(text(excluded(LOTS.mixedA))).toContain(BI03_EXCLUSION_REASON_LABELS[declared.reason])

      await user.keyboard('{End}')
      expect(screen.getByRole('tab', { name: 'Encerramento' })).toHaveFocus()
      const tied = document.querySelector(`[data-ranked="${LOTS.mixedA}"]`)?.closest('tr') as HTMLElement
      expect(text(tied)).toContain('2º')
      expect(text(tied)).toContain('Empate com Peça mista B')
      await user.keyboard('{Home}')
      expect(screen.getByRole('tab', { name: 'Lucro' })).toHaveFocus()
    })
  })

  describe('ficha do lote', () => {
    it('separa o principal pago do contratado, com duas datas rotuladas e a perda por nova parcela', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('tab', { name: /Em andamento/ }))
      const detail = await openFicha(user, 'Lote parcelado')
      const profit = within(detail).getByRole('region', { name: 'Lucro do lote' })
      expect(profit).toHaveTextContent('Meta')
      expect(profit).toHaveTextContent('Recuperado')

      await waitFor(() => expect(screen.getByRole('heading', { name: 'Ficha · Lote parcelado' })).toHaveFocus())
      expect(statValue(detail, 'Valor contratado')).toContain('R$ 1.000,00')
      expect(statValue(detail, 'Desembolso pago (principal)')).toContain('R$ 1.000,00')
      expect(statValue(detail, 'Recuperação líquida')).toContain('R$ 700,00')
      expect(statValue(detail, 'Saldo de principal a pagar')).toContain('R$ 0,00')

      const paid = within(detail).getByRole('region', { name: 'Recuperação do principal pago' })
      expect(statValue(paid, 'Data em que cobriu o principal pago')).toContain('01/02/2026')
      expect(statValue(paid, 'Situação hoje (principal pago)')).toBe('Não coberto')
      expect(text(paid)).toContain('perda de cobertura do principal pago')
      const history = within(paid).getByRole('list', { name: 'Cruzamentos do principal pago' })
      expect(text(history)).toContain('01/02/2026: passou a cobrir · líquido R$ 700,00 · principal pago R$ 500,00')
      expect(text(history)).toContain('01/03/2026: deixou de cobrir · líquido R$ 700,00 · principal pago R$ 1.000,00')

      const contracted = within(detail).getByRole('region', { name: 'Cobertura do contratado' })
      expect(statValue(contracted, 'Data em que cobriu o contratado')).toContain('Indisponível')
      expect(statValue(contracted, 'Data em que cobriu o contratado')).toContain(BI03_GAP_REASON_LABELS.not_yet_covered)
    })

    it('mostra a perda depois de uma devolução e as referências da negociação', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('tab', { name: /Em andamento/ }))
      const detail = await openFicha(user, 'Lote com devolução')
      const history = within(detail).getByRole('list', { name: 'Cruzamentos do principal pago' })
      expect(text(history)).toContain('20/02/2026: deixou de cobrir · líquido R$ 800,00')
      expect(statValue(detail, 'Devoluções a clientes')).toContain('R$ 400,00')
      const entries = within(detail).getByRole('list', { name: 'Lançamentos de caixa da aquisição' })
      expect(text(entries)).toContain('Devolução que reduz a recuperação')
      expect(text(entries)).toContain('Pagamento de principal')
      expect(entries.querySelector('[data-cash="cx-estorno"]')).not.toBeNull()
    })

    it('torna a linhagem da troca visível', async () => {
      const { user } = renderPanel()
      await loaded()
      const detail = await openFicha(user, 'Kit com troca')
      const lineage = within(detail).getByRole('region', { name: 'Origens e referências' })
      expect(within(lineage).getByRole('list', { name: 'Unidades de origem' }).children).toHaveLength(2)
      expect(text(within(lineage).getByRole('list', { name: 'Unidades recebidas em troca' }))).toContain('1ª geração')
      expect(text(within(lineage).getByRole('list', { name: 'Trocas' }))).toContain('troca-1')
    })

    it('distingue estoque encerrado de saldo financeiro aberto', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('tab', { name: /Em andamento/ }))
      const detail = await openFicha(user, 'Lote vendido a prazo')
      expect(statValue(detail, 'Fechamento físico')).toContain('Encerrado em 15/02/2026')
      expect(statValue(detail, 'Saldo financeiro')).toContain('Em aberto')
      expect(text(within(detail).getByRole('list', { name: 'Pendências financeiras' }))).toContain('Valor de venda a receber· R$ 1.400,00')
    })

    it('preserva custo zero, custo desconhecido e sinal devolvível, sem tratar dados faltantes como zero', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('tab', { name: /Em andamento/ }))
      const detail = await openFicha(user, 'Lote com custo pendente')
      const premises = text(within(detail).getByRole('list', { name: 'Premissas da projeção' }))
      expect(premises).toContain('custo R$ 0,00')
      expect(premises).toContain('custo desconhecido')
      expect(premises).toContain('saída estimada não informada')
      expect(statValue(detail, 'Custo das unidades em estoque')).toContain('parcial')
      expect(statValue(detail, 'Resultado projetado')).toContain('Indisponível')
      expect(statValue(detail, 'Sinal devolvível em aberto')).toContain('R$ 100,00')
      expect(statValue(detail, 'Recuperação líquida')).toContain('R$ 200,00')
      expect(statValue(detail, 'ROI sobre o custo das unidades vendidas')).toContain('Custo zero')
    })

    it('mostra o caixa compartilhado sem atribuição como valor fora do lote', async () => {
      const { user } = renderPanel()
      await loaded()
      const detail = await openFicha(user, 'Kit misto A')
      expect(statValue(detail, 'Recuperação líquida')).toContain('parcial')
      expect(text(detail)).toContain('entradas R$ 900,00 e saídas R$ 0,00')
      // Com caixa incompleto a tela nunca afirma "Não coberto": ou o domínio deixa sem prova, ou é só o conhecido.
      const declared = createFixtureReport().lots.find((lot) => lot.acquisitionId === LOTS.mixedA)!.recovery.currentlyCovered
      expect(statValue(within(detail).getByRole('region', { name: 'Cobertura do contratado' }), 'Situação hoje (contratado)')).toBe(
        declared === null ? 'Sem prova para afirmar' : 'Não coberto nos fatos conhecidos',
      )
    })

    it('volta à lista devolvendo o foco a quem abriu, pelo botão ou por Escape', async () => {
      const { user } = renderPanel()
      await loaded()
      const opener = screen.getByRole('button', { name: 'Ver ficha de PC de giro rápido' })
      await user.click(opener)
      await user.click(screen.getByRole('button', { name: 'Voltar à lista' }))
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
      await waitFor(() => expect(opener).toHaveFocus())

      await user.click(opener)
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Ficha · PC de giro rápido' })).toHaveFocus())
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
      await waitFor(() => expect(opener).toHaveFocus())
    })

    it('só oferece abrir a aquisição quando o App passa o callback', async () => {
      const { user, unmount } = renderPanel()
      await loaded()
      await openFicha(user, 'Kit com troca')
      expect(screen.queryByRole('button', { name: 'Abrir aquisição' })).not.toBeInTheDocument()
      unmount()

      const onOpenAcquisition = vi.fn()
      const second = renderPanel({ onOpenAcquisition })
      await loaded()
      await openFicha(second.user, 'Kit com troca')
      await second.user.click(screen.getByRole('button', { name: 'Abrir aquisição' }))
      expect(onOpenAcquisition).toHaveBeenCalledExactlyOnceWith(LOTS.trade)
    })

    it('distingue a data do caixa da liberação do sinal na ficha', async () => {
      const service = createFixtureBi03Service({
        reservations: [{
          reservationId: 'reserva-1',
          status: 'cancelled',
          retentionConfirmed: true,
          releaseDate: '2026-05-12',
          itemIds: ['zero-2'],
        }],
      })
      const { user } = renderPanel({}, service)
      await loaded()
      await user.click(screen.getByRole('tab', { name: /^Em andamento/ }))
      const detail = await openFicha(user, 'Lote com custo pendente')
      const entries = within(detail).getByRole('list', { name: 'Lançamentos de caixa da aquisição' })
      const signal = entries.querySelector('[data-cash="cx-sinal"]')
      expect(signal).toHaveTextContent('02/05/2026')
      expect(signal).toHaveTextContent('Disponível para recuperação a partir de 12/05/2026')
    })
  })

  it('mantém os lotes em andamento com a projeção em área própria, fora do realizado', async () => {
    const { user } = renderPanel()
    await loaded()
    await user.click(screen.getByRole('tab', { name: 'Em andamento (4)' }))
    const card = document.querySelector(`[data-in-progress="${LOTS.installment}"]`)?.closest('tr') as HTMLElement
    const realized = within(card).getByRole('region', { name: 'Realizado' })
    const projection = within(card).getByRole('region', { name: 'Projeção · não é lucro realizado' })
    expect(projection).toHaveAttribute('data-variant', 'projected')
    expect(statValue(realized, 'Resultado das peças vendidas')).toContain('R$ 200,00')
    expect(statValue(projection, 'Resultado projetado')).toContain('R$ 150,00')
    expect(text(realized)).not.toContain('R$ 150,00')
  })

  it('lista o que ficou excluído ou sem atribuição e os critérios do contrato', async () => {
    renderPanel()
    await loaded()
    const card = screen.getByRole('region', { name: 'Excluídos e sem atribuição' })
    expect(text(card)).toContain('entradas R$ 900,00 e saídas R$ 0,00')
    expect(text(card)).toContain(BI03_GAP_REASON_LABELS.shared_cash_without_proven_attribution)
    expect(text(card)).toContain('volta')
  })

  it('com leitura incompleta, avisa, marca valores conhecidos e não ranqueia ninguém', async () => {
    const { user } = renderPanel({}, createFixtureBi03Service({ readCompleteness: 'partial' }))
    await loaded()
    expect(screen.getByRole('note')).toHaveTextContent('apenas os conhecidos')
    expect(rankedIds()).toEqual([])
    expect(text(excluded(LOTS.quick))).toContain(BI03_EXCLUSION_REASON_LABELS.dataset_completeness_unproven)
    await user.click(screen.getByRole('button', { name: 'Ver ficha de PC de giro rápido' }))
    const detail = ficha('PC de giro rápido')
    expect(statValue(detail, 'Recuperação líquida')).toContain('parcial')
    expect(statValue(detail, 'Desembolso pago (principal)')).toContain('parcial')
  })

  it('mostra o estado vazio e permite limpar o recorte', async () => {
    const service = createFixtureBi03Service()
    const { user } = renderPanel({}, service)
    await loaded()
    await user.type(screen.getByLabelText('Adquiridas a partir de'), '2026-06-01')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(await screen.findByText(/Nenhuma aquisição no recorte consultado/)).toBeInTheDocument()
    expect(service.calls.at(-1)?.query).toEqual({ acquiredFrom: '2026-06-01' })
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => expect(rankedIds()).toHaveLength(4))
  })

  it('filtra por tipo e recusa período invertido sem consultar', async () => {
    const service = createFixtureBi03Service()
    const { user } = renderPanel({}, service)
    await loaded()
    await user.selectOptions(screen.getByLabelText('Tipo de aquisição'), 'pc')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    await waitFor(() => expect(rankedIds()).toEqual([LOTS.quick]))
    const calls = service.calls.length

    await user.type(screen.getByLabelText('Adquiridas a partir de'), '2026-03-01')
    await user.type(screen.getByLabelText('Adquiridas até'), '2026-02-01')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(screen.getByRole('alert')).toHaveTextContent('não pode ser posterior')
    expect(screen.getByLabelText('Adquiridas a partir de')).toHaveFocus()
    expect(service.calls).toHaveLength(calls)
  })

  describe('erros e sessão', () => {
    it('mostra o erro e tenta novamente', async () => {
      const service = createFixtureBi03Service({}, (call) =>
        call === 1 ? Promise.resolve({ ok: false, code: 'network', message: 'Sem conexão.' }) : undefined,
      )
      const { user } = renderPanel({}, service)
      expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão.')
      await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
      await loaded()
    })

    it('trata serviço que rejeita como erro, sem quebrar a tela', async () => {
      const service = createFixtureBi03Service({}, () => Promise.reject(new Error('falha')))
      renderPanel({}, service)
      expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível consultar')
    })

    it('numa atualização falha, mantém os números e diz que são da última consulta', async () => {
      const service = createFixtureBi03Service({}, (call) =>
        call === 2 ? Promise.resolve({ ok: false, code: 'network', message: 'Sem conexão.' }) : undefined,
      )
      const { user } = renderPanel({}, service)
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('são da última consulta')
      expect(rankedIds()).toHaveLength(4)
    })

    it.each(['session_expired', 'forbidden'] as const)('em %s retira os dados que estavam na tela', async (code) => {
      const service = createFixtureBi03Service({}, (call) =>
        call === 2 ? Promise.resolve({ ok: false, code, message: 'Acesso encerrado.' }) : undefined,
      )
      const { user, onSessionExpired } = renderPanel({}, service)
      await loaded()
      await openFicha(user, 'Kit com troca')
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Acesso encerrado.')
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
      expect(rankedIds()).toEqual([])
      expect(onSessionExpired).toHaveBeenCalledTimes(code === 'session_expired' ? 1 : 0)
    })

    it('descarta um relatório de outra empresa', async () => {
      const foreign = { ...createFixtureReport(), companyId: FIXTURE_OTHER_COMPANY_ID }
      renderPanel({}, createFixtureBi03Service({}, () => Promise.resolve(ok(foreign))))
      expect(await screen.findByRole('alert')).toHaveTextContent('outra empresa')
      expect(rankedIds()).toEqual([])
    })
  })

  describe('resposta tardia e escopo', () => {
    it('durante a atualização, segura os controles e sinaliza que os números são da consulta anterior', async () => {
      const slow = deferred()
      const service = createFixtureBi03Service({}, (call) => (call === 2 ? slow.promise : undefined))
      const { user } = renderPanel({}, service)
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))
      // Enquanto a atualização está pendente, o botão fica indisponível e o recorte anterior segue na tela.
      expect(screen.getByRole('button', { name: 'Atualizando…' })).toBeDisabled()
      expect(screen.getByText(/ainda são da consulta anterior/)).toBeInTheDocument()
      await act(async () => slow.resolve(ok(createFixtureReport({}, { acquisitionTypes: ['pc'] }))))
      await waitFor(() => expect(rankedIds()).toEqual([LOTS.quick]))
    })

    it('não deixa a resposta nem a ficha de um escopo atravessarem para outro', async () => {
      const slow = deferred()
      const service = createFixtureBi03Service({}, (call) =>
        call === 2
          ? slow.promise
          : call === 3
            ? Promise.resolve(ok({ ...createFixtureReport({}, { acquisitionTypes: ['pc'] }), companyId: FIXTURE_OTHER_COMPANY_ID }))
            : undefined,
      )
      const { user, rerender, onSessionExpired } = renderPanel({}, service)
      await loaded()
      await openFicha(user, 'Kit com troca')
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))

      rerender({ companyId: FIXTURE_OTHER_COMPANY_ID })
      await loaded()
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
      await act(async () => slow.resolve({ ok: false, code: 'session_expired', message: 'antiga' }))
      expect(onSessionExpired).not.toHaveBeenCalled()
      expect(screen.queryByText('antiga')).not.toBeInTheDocument()
      expect(rankedIds()).toEqual([LOTS.quick])
    })

    it('ignora a resposta tardia do serviço anterior e não mostra seus dados pelo novo', async () => {
      const late = deferred()
      const old = createFixtureBi03Service({}, (call) => (call === 2 ? late.promise : undefined))
      const slow = deferred()
      const next = createFixtureBi03Service({}, () => slow.promise)
      const { user, rerender } = renderPanel({}, old)
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))

      rerender({ service: next })
      expect(screen.queryByRole('region', { name: 'Resumo do recorte' })).not.toBeInTheDocument()
      await act(async () => slow.resolve(ok(createFixtureReport({}, { acquisitionTypes: ['pc'] }))))
      await loaded()
      await act(async () => late.resolve(ok()))
      expect(rankedIds()).toEqual([LOTS.quick])
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('restaura a visão só no mesmo usuário e empresa', async () => {
      const view = {
        scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`,
        query: {},
        section: 'in_progress',
        metric: 'knownRoi',
        selectedAcquisitionId: LOTS.term,
      } as const
      const onViewChange = vi.fn()
      const first = renderPanel({ initialView: view, onViewChange })
      await loaded()
      expect(ficha('Lote vendido a prazo')).toBeInTheDocument()
      expect(onViewChange).toHaveBeenLastCalledWith(view)
      first.unmount()

      renderPanel({ initialView: { ...view, scopeKey: `outro:${FIXTURE_COMPANY_ID}` } })
      await loaded()
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
      expect(screen.getByRole('tab', { name: 'Lucro' })).toHaveAttribute('aria-selected', 'true')
    })
  })

  it('mostra lacunas de leitura e pendências que versões mais novas do contrato declaram', async () => {
    const report = createFixtureReport()
    const altered = {
      ...report,
      datasetCompleteness: 'partial' as const,
      dataQuality: {
        ...report.dataQuality,
        readGaps: [{ code: 'sale_receipt_without_cash', count: 2, sampleIds: ['recibo-1'] }],
      },
      lots: report.lots.map((lot) =>
        lot.acquisitionId === LOTS.term
          ? {
              ...lot,
              financial: {
                ...lot.financial,
                pending: [{ kind: 'sale_charge_open' as never, amountCents: 1_500n, refs: ['encargo-1'] }],
              },
            }
          : lot,
      ),
    }
    const { user } = renderPanel({}, createFixtureBi03Service({}, () => Promise.resolve(ok(altered))))
    await loaded()
    expect(text(screen.getByRole('list', { name: 'Dados indisponíveis' }))).toContain(
      'Recebimento de venda sem lançamento de caixa: 2 registros (amostra: recibo-1)',
    )
    await user.click(screen.getByRole('tab', { name: /Em andamento/ }))
    expect(text(screen.getByRole('list', { name: 'Pendências de Lote vendido a prazo' }))).toContain('Encargo de venda em aberto')
  })

  it('um motivo que a tela não conhece aparece como código, sem virar outro estado', async () => {
    const report = createFixtureReport()
    const altered: Bi03PerformanceReport = {
      ...report,
      rankings: {
        ...report.rankings,
        realizedProfit: {
          ...report.rankings.realizedProfit,
          excluded: [{ acquisitionId: LOTS.term, reason: 'motivo_novo' as never }],
        },
      },
    }
    renderPanel({}, createFixtureBi03Service({}, () => Promise.resolve(ok(altered))))
    await loaded()
    expect(text(excluded(LOTS.term))).toContain('Motivo não reconhecido pela tela (motivo_novo)')
  })
})

it('mostra a recuperação de R$ 340 sobre R$ 970 antes do capital e caixa', async () => {
  const report = createFixtureReport()
  const entries = report.lotProfit.entries.map(entry => entry.id !== LOTS.installment ? entry : {
    ...entry, goalCents: 97000n, recoveredCents: 34000n, remainingCents: 63000n, profitCents: 0n, paidSince: null,
  })
  const service = createFixtureBi03Service({}, async () => ok({ ...report, lotProfit: { ...report.lotProfit, entries } }))
  const { user } = renderPanel({}, service)
  await loaded()
  const detail = await openFicha(user, 'Lote parcelado')
  const profit = within(detail).getByRole('region', { name: 'Lucro do lote' })
  expect(statValue(profit, 'Meta')).toContain('R$ 970,00')
  expect(statValue(profit, 'Recuperado')).toContain('R$ 340,00')
  expect(statValue(profit, 'Falta recuperar')).toContain('R$ 630,00')
  expect(statValue(profit, 'Lucro do lote')).toContain('R$ 0,00')
  expect(text(detail).indexOf('Lucro do lote')).toBeLessThan(text(detail).indexOf('Capital e caixa'))
})
