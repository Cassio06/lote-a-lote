import { ToastProvider } from '../ui/Toast'
import { fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { formatBrlCents } from '../../domain/acquisitions'
import type { AnalyticsResult, AnalyticsService, MonthlyAnalyticsQuery, MonthlyAnalyticsResponse } from '../../analytics'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_OPERATIONAL_QUERY,
  createFixtureAnalyticsService,
} from './analyticsFixtures'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

/** O DOM normaliza o espaço sem quebra de `formatBrlCents`; o texto esperado precisa ser igual. */
const money = (cents: number) => formatBrlCents(BigInt(cents)).replace(/\u00A0/g, ' ')

function renderSection(props: Partial<AnalyticsSectionProps> = {}, service = createFixtureAnalyticsService()) {
  const callbacks = {
    onSessionExpired: vi.fn(),
    onOpenSale: vi.fn(),
    onOpenInventoryItem: vi.fn(),
    onOpenAcquisition: vi.fn(),
  }
  const view = render(
    <AnalyticsSection
      companyId={FIXTURE_COMPANY_ID}
      service={service}
      businessDate={FIXTURE_BUSINESS_DATE}
      initialQuery={FIXTURE_OPERATIONAL_QUERY}
      {...callbacks}
      {...props}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: /^Filtros(?: \(\d+\))?$/ }))
  return { ...view, service, ...callbacks, user: userEvent.setup() }
}

async function loaded() {
  await screen.findByRole('heading', { name: 'Série mensal' })
}

function ledger() {
  return screen.getByRole('table', { name: /Meses da janela/ })
}

function ledgerRow(label: string) {
  return within(ledger()).getByRole('row', { name: new RegExp(`^${label}`) })
}

function stateOf(label: string) {
  return within(ledgerRow(label)).getByRole('list', { name: `Estado de ${label}` })
}

function chartButton(longLabel: string) {
  return screen.getByRole('button', { name: new RegExp(`^${longLabel}\\.`) })
}

describe('BI-01 · tela de Inteligência', () => {
  describe('estados distintos na série mensal', () => {
    it('mostra cada estado do mês com texto próprio e sem transformar ausência em zero', async () => {
      renderSection()
      await loaded()

      // Ausência: dezembro não tem registro nenhum.
      const dez = ledgerRow('dez/2025')
      expect(within(stateOf('dez/2025')).getByText('Sem dados')).toBeInTheDocument()
      expect(within(dez).queryByText(money(0))).not.toBeInTheDocument()

      // Zero confirmado: fevereiro fechou dizendo que não houve vendas.
      const fev = ledgerRow('fev/2026')
      expect(within(stateOf('fev/2026')).getByText('Zero confirmado')).toBeInTheDocument()
      expect(within(fev).getAllByText(money(0)).length).toBeGreaterThan(0)

      // Prejuízo continua visível, com sinal e etiqueta.
      const mai = ledgerRow('mai/2026')
      expect(within(stateOf('mai/2026')).getByText('Prejuízo')).toBeInTheDocument()
      expect(within(mai).getByText(money(-47000))).toBeInTheDocument()

      // Fechamento pendente e cobertura parcial não viram mês fechado.
      const jun = ledgerRow('jun/2026')
      expect(within(stateOf('jun/2026')).getByText('Fechamento pendente')).toBeInTheDocument()
      expect(within(stateOf('jun/2026')).getByText('Cobertura não verificada')).toBeInTheDocument()
      expect(within(jun).getAllByText('parcial').length).toBeGreaterThan(0)

      expect(within(stateOf('jul/2026')).getByText('Em andamento')).toBeInTheDocument()
      expect(within(stateOf('jul/2026')).getByText('Parcial e custo incompleto')).toBeInTheDocument()

      // Fechado sem evidência de cobertura não é apresentado como completo.
      expect(within(stateOf('jan/2026')).getByText('Fechado')).toBeInTheDocument()
      expect(within(stateOf('jan/2026')).getByText('Cobertura não verificada')).toBeInTheDocument()
    })

    it('mostra os valores exatamente como o contrato os devolveu', async () => {
      const service = createFixtureAnalyticsService()
      renderSection({}, service)
      await loaded()
      const response = await service.queryMonthlyMetrics(FIXTURE_COMPANY_ID, FIXTURE_OPERATIONAL_QUERY)
      if (!response.ok || response.data.source !== 'operational') throw new Error('fixture inválida')
      for (const point of response.data.competenceSeries) {
        if (point.realizedProfit.status === 'unavailable') continue
        const value = point.realizedProfit.status === 'available' ? point.realizedProfit.value : point.realizedProfit.knownValue
        const key = point.competenceKey.split('-')
        const label = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(key[1]) - 1]
        expect(ledgerRow(`${label}/${key[0]}`)).toHaveTextContent(formatBrlCents(value).replace(/\u00A0/g, ' '))
      }
    })

    it('mostra margem e retorno só quando o contrato os fornece', async () => {
      renderSection()
      await loaded()
      const mar = ledgerRow('mar/2026')
      expect(within(mar).getByText('37,38%')).toBeInTheDocument()
      expect(within(mar).getByText('59,7%')).toBeInTheDocument()
      const fev = ledgerRow('fev/2026')
      expect(within(fev).getAllByText('Sem vendas').length).toBe(2)
    })
  })

  describe('legenda e conceitos', () => {
    it('diferencia faturamento, lucro por competência e caixa efetivo', async () => {
      renderSection()
      await loaded()
      const legend = screen.getByLabelText('Legenda do gráfico')
      expect(within(legend).getByText('Faturamento', { selector: 'dt' })).toBeInTheDocument()
      expect(within(legend).getByText('Resultado das peças vendidas', { selector: 'dt' })).toBeInTheDocument()
      expect(within(legend).getByText('Caixa efetivo', { selector: 'dt' })).toBeInTheDocument()
      expect(within(legend).getByText(/Não é lucro nem dinheiro recebido/)).toBeInTheDocument()
      expect(within(legend).getByText(/Não redistribui o lucro/)).toBeInTheDocument()
    })

    it('explica por que o caixa não aparece no histórico legado e quando foi omitido', async () => {
      const { user } = renderSection({
        initialQuery: { source: 'legacy', startMonth: '2025-07', endMonth: '2025-12', includeCashSeries: false },
      })
      await loaded()
      expect(screen.getByText(/Não se aplica ao histórico legado: ele não cria movimentos de caixa/)).toBeInTheDocument()

      await user.click(screen.getByRole('radio', { name: /Operações do aplicativo/ }))
      expect(screen.getByRole('checkbox', { name: /Incluir caixa efetivo/ })).not.toBeChecked()
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      expect(await screen.findByText('Caixa omitido nesta consulta.')).toBeInTheDocument()
    })
  })

  describe('recorde com empate', () => {
    it('destaca os dois meses empatados e mantém os parciais e sem cobertura fora do recorde', async () => {
      const { user } = renderSection()
      await loaded()
      const panel = screen.getByRole('region', { name: 'Recorde de lucro mensal' })
      expect(within(panel).getByText(/Empate\./)).toBeInTheDocument()
      expect(within(panel).getByText(money(240000), { selector: 'p' })).toBeInTheDocument()
      const tied = within(panel).getByRole('list', { name: 'Meses empatados no recorde' })
      expect(within(tied).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        expect.stringContaining('mar/2026'),
        expect.stringContaining('abr/2026'),
      ])

      // Mês parcial não vira recorde: aparece à parte, com o motivo.
      const partial = within(panel).getByRole('list', { name: 'Meses parciais' })
      expect(within(partial).getByText('jul/2026')).toBeInTheDocument()
      const excluded = within(panel).getByRole('list', { name: 'Meses fora da comparação' })
      expect(within(excluded).getByText('dez/2025')).toBeInTheDocument()
      expect(within(excluded).getByText(/sem dados/)).toBeInTheDocument()

      // A etiqueta de recorde acompanha os dois meses no gráfico e na tabela.
      expect(within(ledgerRow('mar/2026')).getByText('Recorde · empate')).toBeInTheDocument()
      expect(within(ledgerRow('abr/2026')).getByText('Recorde · empate')).toBeInTheDocument()
      expect(within(ledgerRow('mai/2026')).queryByText(/Recorde/)).not.toBeInTheDocument()

      // O atalho do recorde abre as evidências do mês.
      await user.click(within(tied).getByRole('button', { name: /abril de 2026/ }))
      expect(await screen.findByRole('heading', { name: 'Evidências de abril de 2026' })).toBeInTheDocument()
    })

    it('declara o recorde indisponível quando nenhum mês tem fechamento e cobertura', async () => {
      renderSection({
        initialQuery: { ...FIXTURE_OPERATIONAL_QUERY, startMonth: '2026-06', endMonth: '2026-07' },
      })
      await loaded()
      const panel = screen.getByRole('region', { name: 'Recorde de lucro mensal' })
      expect(within(panel).getByText('Recorde indisponível.')).toBeInTheDocument()
    })
  })

  describe('evidências por mês', () => {
    it('abre o mês escolhido com contagens, referência de despesas e vínculo com a origem', async () => {
      const { user, onOpenSale, onOpenInventoryItem, onOpenAcquisition } = renderSection()
      await loaded()

      await user.click(within(ledgerRow('mar/2026')).getByRole('button', { name: /Ver evidências de março de 2026/ }))
      const heading = await screen.findByRole('heading', { name: 'Evidências de março de 2026' })
      await waitFor(() => expect(heading).toHaveFocus())

      const panel = heading.closest('section')!
      expect(within(panel).getByText('Fechado')).toBeInTheDocument()
      // Despesa geral aparece só como referência, com a política pendente explícita.
      const expenses = within(panel).getByText('Despesas gerais registradas').closest('div')!
      expect(expenses).toHaveTextContent(money(60000))
      expect(expenses).toHaveTextContent(/não são deduzidas do resultado das peças vendidas/i)

      const units = within(panel).getByRole('list', { name: 'Unidades vendidas no mês' })
      expect(within(units).getAllByRole('listitem')).toHaveLength(4)
      await user.click(within(units).getByRole('button', { name: 'Ver venda de HW-GPU-3060' }))
      expect(onOpenSale).toHaveBeenCalledWith('s-mar-1')
      await user.click(within(units).getByRole('button', { name: 'Ver unidade HW-GPU-3060' }))
      expect(onOpenInventoryItem).toHaveBeenCalledWith('gpu-3060')
      await user.click(within(units).getByRole('button', { name: 'Ver aquisição de origem de HW-GPU-3060' }))
      expect(onOpenAcquisition).toHaveBeenCalledWith('acq-lote-gpu-02')
    })

    it('mostra custo sem apuração como pendência e o caixa do mês com a origem de cada movimento', async () => {
      const { user } = renderSection()
      await loaded()
      await user.click(chartButton('julho de 2026'))
      const panel = (await screen.findByRole('heading', { name: 'Evidências de julho de 2026' })).closest('section')!
      expect(within(panel).getByText('Unidades sem custo apurado')).toBeInTheDocument()
      expect(within(panel).getByText(/Custo ainda não apurado em parte dos registros/)).toBeInTheDocument()
      expect(within(panel).getByText('Recebimento líquido de venda')).toBeInTheDocument()
    })

    it('mostra a ausência de fatos sem inventar zero', async () => {
      const { user } = renderSection()
      await loaded()
      await user.click(chartButton('dezembro de 2025'))
      const panel = (await screen.findByRole('heading', { name: 'Evidências de dezembro de 2025' })).closest('section')!
      expect(within(panel).getByText('Nenhum fato de venda, ajuste ou descarte neste mês de referência.')).toBeInTheDocument()
      expect(within(panel).getByText('Nenhum registro operacional vinculado a dezembro de 2025.')).toBeInTheDocument()
      expect(within(panel).getByText('Sem movimento de caixa neste mês.')).toBeInTheDocument()
    })
  })

  describe('caixa efetivo com janela e escopo', () => {
    it('declara a janela, o escopo e as lacunas de atribuição', async () => {
      renderSection()
      await loaded()
      const cash = screen.getByRole('region', { name: 'Caixa efetivo' })
      expect(within(cash).getByText('dez/2025 a jul/2026')).toBeInTheDocument()
      expect(within(cash).getByText('Empresa inteira')).toBeInTheDocument()
      expect(within(cash).getByText(money(1322500))).toBeInTheDocument()
      expect(within(cash).getByText('Nenhum movimento ficou sem atribuição neste escopo.')).toBeInTheDocument()
      // A janela e o escopo também ficam no cabeçalho da consulta exibida.
      const scope = screen.getByRole('region', { name: 'Escopo da consulta exibida' })
      expect(within(scope).getByText('Caixa: dez/2025 a jul/2026')).toBeInTheDocument()
    })

    it('com aquisição filtrada, separa o caixa verificável do total da empresa e mostra a venda mista', async () => {
      const { user, service } = renderSection()
      await loaded()
      const origin = screen.getByRole('region', { name: 'Resultado por aquisição de origem' })
      const row = within(origin).getByText('PC Gamer Ryzen 5 (compra Campinas)').closest('li')!
      await user.click(within(row).getByRole('button', { name: /Filtrar a tela por PC Gamer/ }))

      await waitFor(() => expect(service.calls.at(-1)?.acquisitionId).toBe('acq-pc-gamer-01'))
      const cash = await screen.findByText('Só o que é verificável para a aquisição filtrada')
      const panel = cash.closest('section')!
      expect(within(panel).getByText('Total da empresa na mesma janela')).toBeInTheDocument()
      expect(within(panel).getByText(money(382500))).toBeInTheDocument()
      expect(within(panel).getByText(/1 movimento\(s\) de venda mista ou sem vínculo verificável/)).toBeInTheDocument()

      const gaps = screen.getByRole('region', { name: 'Valores sem origem identificada' })
      expect(within(gaps).getByText('Movimentos de caixa sem atribuição')).toBeInTheDocument()
      expect(within(gaps).getByText(/permanecem no nível da empresa/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Filtrando por PC Gamer/ })).toBeDisabled()
    })

    it('avisa que filtros por peça não se aplicam ao caixa', async () => {
      const { user, service } = renderSection()
      await loaded()
      await user.selectOptions(screen.getByLabelText('Categoria'), 'GPU')
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      await waitFor(() => expect(service.calls.at(-1)?.category).toBe('GPU'))
      expect(await screen.findByText(/Filtro de categoria não se aplica ao caixa/)).toBeInTheDocument()
      expect(screen.getByText('Empresa inteira (filtros por peça não se aplicam ao caixa)')).toBeInTheDocument()
    })

    it('mostra o caixa omitido e permite incluí-lo sem perder a janela', async () => {
      const { user, service } = renderSection({ initialQuery: { ...FIXTURE_OPERATIONAL_QUERY, includeCashSeries: false } })
      await loaded()
      const cash = screen.getByRole('region', { name: 'Caixa efetivo' })
      expect(within(cash).getByText('Caixa omitido nesta consulta.')).toBeInTheDocument()
      expect(within(ledger()).queryByRole('columnheader', { name: /Caixa efetivo/ })).not.toBeInTheDocument()

      await user.click(within(cash).getByRole('button', { name: 'Incluir caixa efetivo' }))
      await waitFor(() => expect(service.calls.at(-1)?.includeCashSeries).toBe(true))
      expect(service.calls.at(-1)).toMatchObject({ startMonth: '2025-12', endMonth: '2026-07' })
      expect(await screen.findByText('Janela do caixa')).toBeInTheDocument()
      expect(within(ledger()).getByRole('columnheader', { name: /Caixa efetivo/ })).toBeInTheDocument()
    })
  })

  describe('fonte, janela e filtros', () => {
    it('histórico legado: sem filtros operacionais, só o mês e custos distintos', async () => {
      const { user, service } = renderSection()
      await loaded()
      await user.selectOptions(screen.getByLabelText('Aquisição de origem'), 'acq-pc-gamer-01')
      await user.click(screen.getByRole('radio', { name: /Histórico legado/ }))

      expect(screen.getByLabelText('Aquisição de origem')).toBeDisabled()
      expect(screen.getByLabelText('Categoria')).toBeDisabled()
      expect(screen.getByLabelText('Canal de venda')).toBeDisabled()
      expect(screen.getByText(/O histórico legado não tem aquisição, categoria, condição nem canal/)).toBeInTheDocument()

      await user.selectOptions(screen.getByLabelText('Mês inicial'), '2025-07')
      await user.selectOptions(screen.getByLabelText('Mês final'), '2025-12')
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))

      await screen.findByText('Fonte: Histórico legado')
      // O contrato rejeita filtro operacional no legado; a tela nem o envia.
      expect(service.calls.at(-1)).toMatchObject({ source: 'legacy', acquisitionId: null, category: null, condition: 'all', salesChannel: 'all' })

      // Histórico só com mês não é comparável por dia.
      expect(within(stateOf('jul/2025')).getByText('Só o mês')).toBeInTheDocument()
      // Custo desconhecido, custo zero confirmado e prejuízo permanecem distintos.
      expect(within(stateOf('set/2025')).getByText('Parcial e custo incompleto')).toBeInTheDocument()
      expect(within(stateOf('nov/2025')).getByText('Prejuízo')).toBeInTheDocument()
      expect(within(ledgerRow('nov/2025')).getByText(money(-20000))).toBeInTheDocument()
      expect(within(ledgerRow('out/2025')).getAllByText(money(15000)).length).toBe(2)

      // Custo zero confirmado é contado à parte do custo desconhecido.
      await user.click(within(ledgerRow('out/2025')).getByRole('button', { name: /Ver evidências/ }))
      const october = (await screen.findByRole('heading', { name: 'Evidências de outubro de 2025' })).closest('section')!
      expect(within(october).getByText('Registros com custo zero confirmado').nextElementSibling).toHaveTextContent('1')
      expect(within(october).getByText('Registros sem custo apurado').nextElementSibling).toHaveTextContent('0')

      // Despesa histórica fica como referência, sem entrar no lucro.
      await user.click(within(ledgerRow('set/2025')).getByRole('button', { name: /Ver evidências/ }))
      const panel = (await screen.findByRole('heading', { name: 'Evidências de setembro de 2025' })).closest('section')!
      expect(within(panel).getByText('Despesas históricas registradas')).toBeInTheDocument()
      expect(within(panel).getByText(money(18500))).toBeInTheDocument()
      expect(within(panel).getByText(/Sem dia, a comparação entre frações do mês não se aplica/)).toBeInTheDocument()
      expect(screen.getByRole('region', { name: 'Caixa efetivo' })).toHaveTextContent('Não se aplica ao histórico legado')
    })

    it('visão conciliada: indisponível, sem totais e com diagnóstico de sobreposição', async () => {
      const { user } = renderSection()
      await loaded()
      await user.click(screen.getByRole('radio', { name: /Consolidado conciliado/ }))
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))

      const panel = await screen.findByRole('region', { name: 'Consolidado conciliado no Painel' })
      expect(within(panel).getByText('Nenhum total foi calculado.')).toBeInTheDocument()
      expect(within(panel).getByText(/No Painel, escolha Consolidado conciliado/)).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Série mensal' })).not.toBeInTheDocument()
      expect(screen.queryByRole('table', { name: /Meses da janela/ })).not.toBeInTheDocument()
      expect(within(panel).getByText('Possíveis sobreposições entre as fontes')).toBeInTheDocument()
    })

    it('valida a janela antes de consultar', async () => {
      const { user, service } = renderSection()
      await loaded()
      const calls = service.calls.length
      await user.selectOptions(screen.getByLabelText('Mês inicial'), '2026-07')
      await user.selectOptions(screen.getByLabelText('Mês final'), '2026-03')
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/começar em um mês anterior ou igual/)
      expect(screen.getByLabelText('Mês inicial')).toHaveFocus()
      expect(screen.getByLabelText('Mês inicial')).toBeInvalid()
      expect(service.calls).toHaveLength(calls)
    })

    it('janelas rápidas aplicam a consulta com o mês da data de negócio', async () => {
      const { user, service } = renderSection()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Este ano' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ startMonth: '2026-01', endMonth: '2026-07' }))
      await user.click(screen.getByRole('button', { name: 'Ano anterior' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ startMonth: '2025-01', endMonth: '2025-12' }))
      await user.click(screen.getByRole('button', { name: 'Últimos 6 meses' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ startMonth: '2026-02', endMonth: '2026-07' }))
    })

    it('avisa alterações ainda não aplicadas e mantém o resultado da consulta anterior até aplicar', async () => {
      const { user } = renderSection()
      await loaded()
      await user.selectOptions(screen.getByLabelText('Condição'), 'new_sealed')
      expect(screen.getByText('Alterações ainda não aplicadas.')).toBeInTheDocument()
      expect(screen.getByRole('region', { name: 'Escopo da consulta exibida' })).not.toHaveTextContent('Condição')
    })
  })

  describe('exceções vazias', () => {
    it('diz que não há exceções quando a janela só tem meses fechados e completos', async () => {
      renderSection({ initialQuery: { ...FIXTURE_OPERATIONAL_QUERY, startMonth: '2026-03', endMonth: '2026-04' } })
      await loaded()
      const record = screen.getByRole('region', { name: 'Recorde de lucro mensal' })
      expect(within(record).getByText('Nenhum mês parcial ou sem verificação disputa o recorde nesta janela.')).toBeInTheDocument()
      expect(within(record).getByText('Todos os meses da janela entraram na comparação.')).toBeInTheDocument()
      expect(screen.getByText('Nenhum valor sem origem identificada no período.')).toBeInTheDocument()
    })

    it('mostra o estado vazio da origem quando nada foi vendido na janela', async () => {
      renderSection({ initialQuery: { ...FIXTURE_OPERATIONAL_QUERY, startMonth: '2025-12', endMonth: '2025-12' } })
      await loaded()
      expect(screen.getByText('Nenhuma aquisição de origem nesta janela e neste filtro.')).toBeInTheDocument()
      expect(screen.getByText('Recorde indisponível.')).toBeInTheDocument()
    })
  })

  describe('carregamento, erro e sessão', () => {
    function stubService(handler: AnalyticsService['queryMonthlyMetrics']): AnalyticsService {
      return { queryMonthlyMetrics: vi.fn(handler) }
    }

    it('mostra o carregamento e depois o erro com nova tentativa', async () => {
      const real = createFixtureAnalyticsService()
      let fail = true
      const service = stubService(async (companyId, query) =>
        fail ? { ok: false, code: 'network', message: 'Sem conexão com o servidor.' } : real.queryMonthlyMetrics(companyId, query),
      )
      const { user } = renderSection({}, service as ReturnType<typeof createFixtureAnalyticsService>)
      expect(screen.getByText('Carregando a inteligência mensal…')).toBeInTheDocument()
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Sem conexão com o servidor.')
      fail = false
      await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
      await loaded()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('mantém a última consulta boa e avisa quando a atualização falha', async () => {
      const real = createFixtureAnalyticsService()
      let fail = false
      const service = stubService(async (companyId, query) =>
        fail ? { ok: false, code: 'network', message: 'Falha temporária.' } : real.queryMonthlyMetrics(companyId, query),
      )
      const { user } = renderSection({}, service as ReturnType<typeof createFixtureAnalyticsService>)
      await loaded()
      fail = true
      await user.click(screen.getByRole('button', { name: /Atualizar/ }))
      expect(await screen.findByText(/Os números abaixo são da última consulta/)).toBeInTheDocument()
      expect(within(ledger()).getByText('mai/2026')).toBeInTheDocument()
    })

    it('encerra a sessão quando o serviço a declara expirada', async () => {
      const service = stubService(async () => ({ ok: false, code: 'session_expired', message: 'Sessão expirada.' }))
      const { onSessionExpired } = renderSection({}, service as ReturnType<typeof createFixtureAnalyticsService>)
      await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('ignora uma resposta antiga que chega depois da consulta nova', async () => {
      const real = createFixtureAnalyticsService()
      const pending: Array<() => void> = []
      const service = stubService(
        (companyId, query) =>
          new Promise<AnalyticsResult<MonthlyAnalyticsResponse>>((resolve) => {
            pending.push(() => void real.queryMonthlyMetrics(companyId, query).then(resolve))
          }),
      )
      const { user } = renderSection({}, service as ReturnType<typeof createFixtureAnalyticsService>)
      await user.click(screen.getByRole('button', { name: 'Este ano' }))
      expect(pending).toHaveLength(2)
      pending[1]!()
      await loaded()
      pending[0]!()
      await new Promise((resolve) => setTimeout(resolve, 20))
      const scope = screen.getByRole('region', { name: 'Escopo da consulta exibida' })
      expect(within(scope).getByText('Janela: jan/2026 a jul/2026')).toBeInTheDocument()
    })

    it('indica que a janela anterior ainda está na tela enquanto a nova carrega', async () => {
      const real = createFixtureAnalyticsService()
      let release: (() => void) | null = null
      let hold = false
      const service = stubService(async (companyId, query) => {
        if (hold) await new Promise<void>((resolve) => (release = resolve))
        return real.queryMonthlyMetrics(companyId, query)
      })
      const { user } = renderSection({}, service as ReturnType<typeof createFixtureAnalyticsService>)
      await loaded()
      hold = true
      await user.click(screen.getByRole('button', { name: 'Este ano' }))
      expect(await screen.findByText(/os números abaixo ainda são da consulta anterior/)).toBeInTheDocument()
      release!()
      await waitFor(() => expect(screen.queryByText(/ainda são da consulta anterior/)).not.toBeInTheDocument())
    })

    it('avisa quando o serviço não existe no ambiente', () => {
      render(
        <AnalyticsSection companyId="c" service={null} businessDate={FIXTURE_BUSINESS_DATE} onSessionExpired={() => undefined} />,
      )
      expect(screen.getByRole('alert')).toHaveTextContent('O serviço de inteligência não está disponível neste ambiente.')
    })
  })

  describe('teclado e acessibilidade', () => {
    it('percorre os meses do gráfico com setas, Home e End e seleciona com Enter', async () => {
      const { user } = renderSection()
      await loaded()
      const group = screen.getByRole('group', { name: /Meses da janela/ })
      const buttons = within(group).getAllByRole('button')
      expect(buttons).toHaveLength(8)

      // Apenas um mês é parada de Tab: o selecionado.
      expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1)
      expect(buttons.at(-1)).toHaveAttribute('tabindex', '0')

      buttons.at(-1)!.focus()
      await user.keyboard('{ArrowLeft}')
      expect(buttons.at(-2)).toHaveFocus()
      await user.keyboard('{Home}')
      expect(buttons[0]).toHaveFocus()
      await user.keyboard('{ArrowLeft}')
      expect(buttons[0]).toHaveFocus()
      await user.keyboard('{End}')
      expect(buttons.at(-1)).toHaveFocus()
      await user.keyboard('{Home}{ArrowRight}{ArrowRight}')
      expect(buttons[2]).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(buttons[2]).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('heading', { name: 'Evidências de fevereiro de 2026' })).toBeInTheDocument()
    })

    it('cada mês do gráfico tem rótulo falado com estado, faturamento, lucro e caixa', async () => {
      renderSection()
      await loaded()
      const label = chartButton('maio de 2026').getAttribute('aria-label')!
      expect(label).toContain('Prejuízo')
      expect(label).toContain(`Faturamento: ${formatBrlCents(85000n)}`)
      expect(label).toContain(`Resultado das peças vendidas: ${formatBrlCents(-47000n)} (resultado negativo)`)
      expect(label).toContain('Caixa efetivo, saldo do mês')
      expect(chartButton('dezembro de 2025').getAttribute('aria-label')).toContain('Indisponível. Sem dados no período')
      expect(chartButton('março de 2026').getAttribute('aria-label')).toContain('Recorde de lucro, em empate')
    })

    it('usa títulos e regiões nomeados e nenhum estado depende só da cor', async () => {
      renderSection()
      await loaded()
      expect(screen.getByRole('heading', { level: 1, name: 'Inteligência' })).toBeInTheDocument()
      for (const name of ['Série mensal', 'Recorde de lucro mensal', 'Meses, fechamento e cobertura', 'Caixa efetivo']) {
        expect(screen.getByRole('region', { name })).toBeInTheDocument()
      }
      // Todo estado tem texto: cada etiqueta do mês traz rótulo legível além do ícone e da cor.
      for (const tag of document.querySelectorAll('[data-tag]')) {
        expect(tag.textContent?.trim().length).toBeGreaterThan(0)
      }
      // Os controles têm nome acessível.
      for (const control of screen.getAllByRole('combobox')) {
        expect(control).toHaveAccessibleName()
      }
    })
  })

  describe('contrato consumido', () => {
    it('envia ao serviço somente a consulta tipada da empresa e nenhum filtro vazio', async () => {
      const { service } = renderSection()
      await loaded()
      expect(service.calls[0]).toEqual({
        source: 'operational',
        startMonth: '2025-12',
        endMonth: '2026-07',
        acquisitionId: null,
        category: null,
        condition: 'all',
        salesChannel: 'all',
        includeCashSeries: true,
        includeAcquisitionRollups: true,
        includeUnitOrigins: true,
      } satisfies MonthlyAnalyticsQuery)
    })

    it('abre com a janela padrão de seis meses quando não há consulta inicial', async () => {
      const { service } = renderSection({ initialQuery: undefined })
      await loaded()
      expect(service.calls[0]).toMatchObject({ source: 'operational', startMonth: '2026-02', endMonth: '2026-07' })
    })

    it('deixa claro o que está ativo na v1 e o que a tela ainda não decide', async () => {
      renderSection()
      await loaded()
      expect(
        screen.getByText(
          /fechamento mensal explícito \(v1\) e o resultado após despesas gerais operacional já estão disponíveis como indicador separado/i,
        ),
      ).toBeInTheDocument()
      expect(
        screen.getByText(/O Painel consolida o histórico e a operação/i),
      ).toBeInTheDocument()
    })
  })
})
