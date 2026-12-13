import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { formatBrlCents } from '../../../domain/acquisitions'
import {
  BI02_UNAVAILABLE_REASON_LABELS,
  type Bi02AnalyticsService,
  type Bi02RankingQuery,
} from '../../../analytics'
import { Bi02RankingsPanel, type Bi02RankingsPanelProps } from './index'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_DEFAULT_QUERY,
  createFixtureBi02Service,
} from './rankingsFixtures'

/** O DOM normaliza o espaço sem quebra de `formatBrlCents`; o texto esperado precisa ser igual. */
const money = (cents: number) => formatBrlCents(BigInt(cents)).replace(/\u00A0/g, ' ')

function renderPanel(
  props: Partial<Bi02RankingsPanelProps> = {},
  service: Bi02AnalyticsService | null = createFixtureBi02Service(),
) {
  const onSessionExpired = vi.fn()
  const view = render(
    <Bi02RankingsPanel
      companyId={FIXTURE_COMPANY_ID}
      service={service}
      businessDate={FIXTURE_BUSINESS_DATE}
      initialQuery={FIXTURE_DEFAULT_QUERY}
      onSessionExpired={onSessionExpired}
      {...props}
    />,
  )
  const filters = screen.queryByRole('button', { name: /^Filtros(?: \(\d+\))?$/ })
  if (filters) fireEvent.click(filters)
  return { ...view, service, onSessionExpired, user: userEvent.setup() }
}

async function loaded() {
  await screen.findByRole('heading', { name: 'Rankings' })
}

function table(metric: string) {
  const element = document.querySelector(`[data-ranking="${metric}"] table`)
  if (!element) throw new Error(`Sem tabela do ranking ${metric}`)
  return element as HTMLElement
}

function rowOf(metric: string, label: string) {
  const row = Array.from(table(metric).querySelectorAll('tbody tr')).find(
    (candidate) => candidate.querySelector('td[data-label="Grupo"]')?.textContent?.startsWith(label),
  )
  if (!row) throw new Error(`Sem linha ${label} em ${metric}`)
  return row as HTMLElement
}

async function openTab(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('tab', { name }))
}

function unrankedItem(key: string) {
  const item = document.querySelector(`[data-unranked-key="${key}"]`)
  if (!item) throw new Error(`Sem item fora do ranking ${key}`)
  return item as HTMLElement
}

describe('BI-02 · rankings de Inteligência', () => {
  describe('montagem e estados de carregamento', () => {
    it('sem serviço, avisa em vez de montar uma tela vazia', () => {
      renderPanel({}, null)
      expect(screen.getByRole('alert')).toHaveTextContent('serviço de rankings não está disponível')
    })

    it('consulta o serviço com a consulta inicial e mostra o resumo do recorte', async () => {
      const { service } = renderPanel()
      await loaded()
      expect((service as ReturnType<typeof createFixtureBi02Service>).calls).toEqual([FIXTURE_DEFAULT_QUERY])
      const summary = screen.getByRole('region', { name: 'Resumo do recorte' })
      expect(summary).toHaveTextContent('13/06/2026 a 12/07/2026')
      expect(summary).toHaveTextContent('Só operação')
      expect(summary).toHaveTextContent('sem filtros')
      expect(summary).toHaveTextContent('amostra mínima 3')
      expect(within(summary).getByText('Verificada', { exact: false })).toBeInTheDocument()
    })

    it('usa a janela padrão dos últimos 30 dias quando não há consulta inicial', async () => {
      const { service } = renderPanel({ initialQuery: undefined })
      await loaded()
      const calls = (service as ReturnType<typeof createFixtureBi02Service>).calls
      expect(calls[0]).toMatchObject({ source: 'operational', groupBy: 'category', startDate: '2026-06-13', endDate: '2026-07-12' })
    })

    it('encaminha session_expired ao integrador sem mostrar erro', async () => {
      const service: Bi02AnalyticsService = {
        queryRankings: async () => ({ ok: false, code: 'session_expired', message: 'Sessão expirada.' }),
      }
      const { onSessionExpired } = renderPanel({}, service)
      await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('mostra o erro e permite tentar de novo', async () => {
      const fixture = createFixtureBi02Service()
      let failing = true
      const service: Bi02AnalyticsService = {
        async queryRankings(companyId, query) {
          if (failing) return { ok: false, code: 'unknown', message: 'Falha de rede.' }
          return fixture.queryRankings(companyId, query)
        },
      }
      const { user } = renderPanel({}, service)
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Não foi possível carregar os rankings')
      expect(alert).toHaveTextContent('Falha de rede.')
      failing = false
      await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
      await loaded()
      expect(screen.queryByText('Falha de rede.')).not.toBeInTheDocument()
    })

    it('mantém os números anteriores e avisa enquanto consulta um novo recorte', async () => {
      const fixture = createFixtureBi02Service()
      const gate: { release: (() => void) | null } = { release: null }
      let hold = false
      const service: Bi02AnalyticsService = {
        async queryRankings(companyId, query) {
          const result = await fixture.queryRankings(companyId, query)
          if (hold) await new Promise<void>((resolve) => (gate.release = resolve))
          return result
        },
      }
      const { user } = renderPanel({}, service)
      await loaded()
      hold = true
      await user.click(screen.getByRole('button', { name: 'Atualizar' }))
      expect(await screen.findByText(/ainda são da consulta anterior/)).toBeInTheDocument()
      expect(table('volume')).toBeInTheDocument()
      hold = false
      gate.release?.()
      await waitFor(() => expect(screen.queryByText(/ainda são da consulta anterior/)).not.toBeInTheDocument())
    })

    it('trocar de empresa ou usuário reinicia o painel e refaz a consulta', async () => {
      const service = createFixtureBi02Service()
      const { rerender } = renderPanel({ userId: 'u1' }, service)
      await loaded()
      expect(service.calls).toHaveLength(1)
      rerender(
        <Bi02RankingsPanel
          companyId={FIXTURE_COMPANY_ID}
          userId="u2"
          service={service}
          businessDate={FIXTURE_BUSINESS_DATE}
          initialQuery={FIXTURE_DEFAULT_QUERY}
          onSessionExpired={() => undefined}
        />,
      )
      await waitFor(() => expect(service.calls).toHaveLength(2))
    })
  })

  describe('rankings, posições e empates (CA-38/39)', () => {
    it('mostra o ranking de volume com posições de competição 1, 2, 3, 3, 3, 3, 7', async () => {
      renderPanel()
      await loaded()
      const rows = Array.from(table('volume').querySelectorAll('tbody tr'))
      expect(rows.map((row) => row.querySelector('[data-rank]')?.getAttribute('data-rank'))).toEqual(['1', '2', '3', '3', '3', '3', '7'])
      expect(rows[0]?.querySelector('[data-group-key]')).toHaveAttribute('data-group-key', 'category:GPU')
      expect(rowOf('volume', 'GPU')).toHaveTextContent('9 un.')
    })

    it('marca os empatados e diz com quem empatam, sem inventar desempate visual', async () => {
      renderPanel()
      await loaded()
      const tied = rowOf('volume', 'CPU')
      expect(within(tied).getByText('Empate')).toBeInTheDocument()
      expect(tied).toHaveTextContent('Empata com')
      for (const other of ['CASE', 'MOBO', 'SSD']) expect(tied).toHaveTextContent(other)
      expect(within(rowOf('volume', 'GPU')).queryByText('Empate')).not.toBeInTheDocument()
      expect(screen.getByText(/a seguinte salta \(1º, 1º, 3º\)/)).toBeInTheDocument()
    })

    it('grupo sem vendas fica fora do ranking com o motivo do contrato, não como zero', async () => {
      renderPanel()
      await loaded()
      const item = unrankedItem('category:FONTE')
      expect(item).toHaveTextContent('Sem vendas')
      expect(item).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.no_sales_in_period)
      expect(within(table('volume')).queryByText('FONTE')).not.toBeInTheDocument()
    })

    it('cada ranking informa unidade, base e regra de amostra', async () => {
      const { user } = renderPanel()
      await loaded()
      const volumePanel = screen.getByRole('tabpanel')
      expect(volumePanel).toHaveTextContent('Unidade')
      expect(volumePanel).toHaveTextContent('unidades físicas por ciclo')
      expect(volumePanel).toHaveTextContent('Base: coorte de vendas')
      expect(volumePanel).toHaveTextContent('Não se aplica')

      await openTab(user, 'Maior lucro total')
      const profitPanel = screen.getByRole('tabpanel')
      expect(profitPanel).toHaveTextContent('Base: mês de referência')
      expect(profitPanel).toHaveTextContent('R$ (centavos exatos)')

      await openTab(user, 'Sell-through')
      const sellPanel = screen.getByRole('tabpanel')
      expect(sellPanel).toHaveTextContent('coorte de estoque')
      expect(sellPanel).toHaveTextContent('ficam fora do ranking, com a amostra visível')
    })
  })

  describe('amostra mínima, parcial e exclusões (CA-39/40)', () => {
    it('grupos abaixo da amostra mínima saem do ranking de giro e mostram a amostra', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Giro mais rápido')
      const ranked = Array.from(table('turnover').querySelectorAll('tbody tr')).map((row) => row.querySelector('[data-group-key]')?.getAttribute('data-group-key'))
      expect(ranked).toEqual(['category:RAM', 'category:GPU', 'category:CPU', 'category:CASE', 'category:MOBO'])
      const cooler = unrankedItem('category:COOLER')
      expect(cooler).toHaveTextContent('Amostra pequena')
      expect(cooler).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.below_minimum_sample)
    })

    it('a amostra aparece na linha: elegíveis, excluídas e mínimo', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Giro mais rápido')
      expect(rowOf('turnover', 'GPU')).toHaveTextContent(/9 elegível\(is\), 0 excluída\(s\), mínimo 3/)
      expect(rowOf('turnover', 'RAM')).toHaveTextContent(/excluída\(s\)/)
    })

    it('volume e lucro total não são filtrados pela amostra: o grupo de 1 unidade segue ranqueado', async () => {
      const { user } = renderPanel()
      await loaded()
      expect(rowOf('volume', 'COOLER').querySelector('[data-rank]')).toHaveAttribute('data-rank', '7')
      await openTab(user, 'Maior lucro total')
      expect(rowOf('total_profit', 'COOLER')).toBeInTheDocument()
      expect(rowOf('total_profit', 'COOLER')).toHaveTextContent(money(6000))
    })

    it('resultado parcial não é ordenado junto com resultados completos', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Maior lucro total')
      const ram = unrankedItem('category:RAM')
      expect(ram).toHaveTextContent('Resultado parcial')
      expect(ram).toHaveTextContent(/não é comparável/)
      expect(within(table('total_profit')).queryByText('RAM')).not.toBeInTheDocument()
    })

    it('ROI e margem usam o motivo do contrato para custo zero e custo incompleto', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Melhor ROI')
      expect(unrankedItem('category:CASE')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.zero_confirmed_cost_denominator)
      expect(unrankedItem('category:RAM')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.incomplete_cost_coverage)
      await openTab(user, 'Maior margem')
      expect(rowOf('margin', 'CASE')).toBeInTheDocument()
      expect(unrankedItem('category:RAM')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.incomplete_cost_coverage)
    })

    it('prejuízo continua visível com sinal e destaque textual', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Maior lucro total')
      const mobo = rowOf('total_profit', 'MOBO')
      expect(mobo).toHaveTextContent(money(-70000))
      expect(within(mobo).getAllByText('Resultado negativo:', { exact: false }).length).toBeGreaterThan(0)
      expect(mobo.querySelector('[data-rank]')).toHaveAttribute('data-rank', '6')
    })

    it('sell-through mostra só coortes comprovadas e justifica as demais', async () => {
      const { user } = renderPanel()
      await loaded()
      await openTab(user, 'Sell-through')
      expect(rowOf('sell_through', 'GPU')).toHaveTextContent('60')
      expect(unrankedItem('category:RAM')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.empty_cohort)
    })
  })

  describe('detalhe do cálculo', () => {
    it('abre o detalhe do grupo, leva o foco ao título e mostra volume, giro e sell-through', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de GPU' }))
      const heading = await screen.findByRole('heading', { name: 'Cálculo de GPU' })
      await waitFor(() => expect(heading).toHaveFocus())
      expect(rowOf('volume', 'GPU').querySelector('[data-selected]')).toHaveAttribute('data-selected', 'true')

      const volume = screen.getByRole('region', { name: 'Volume de vendas' })
      expect(volume).toHaveTextContent('Vendidas (brutas)')
      expect(volume).toHaveTextContent('Elegibilidade (unidades)')
      const giro = screen.getByRole('region', { name: 'Giro' })
      expect(giro).toHaveTextContent('Dias observados: 2, 3, 4, 5, 6, 7, 8, 9, 20')
      expect(giro).toHaveTextContent('Mediana de dias6 dias')
      const sell = screen.getByRole('region', { name: 'Sell-through' })
      expect(sell).toHaveTextContent('60')
      expect(sell).toHaveTextContent('Coorte (denominador)')
      expect(sell).toHaveTextContent('Saídas por troca ou descarte')
    })

    it('separa o lucro da coorte de vendas do lucro por competência e mostra o ajuste de venda anterior', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de CPU' }))
      await screen.findByRole('heading', { name: 'Cálculo de CPU' })

      const cohort = screen.getByRole('region', { name: 'Rentabilidade · coorte de vendas' })
      const competence = screen.getByRole('region', { name: 'Lucro por mês de referência' })
      expect(cohort).not.toBe(competence)

      expect(cohort).toHaveTextContent(money(63000))
      expect(competence).toHaveTextContent('Lucro da coorte de vendas')
      expect(competence).toHaveTextContent('Ajustes de vendas anteriores à janela')
      expect(competence).toHaveTextContent(money(-30000))
      expect(competence).toHaveTextContent('Lucro total por mês de referência')
      expect(competence).toHaveTextContent(money(33000))
      expect(competence).toHaveTextContent('1 linha(s) efetiva(s) na janela')
      expect(screen.getByTestId('prior-adjustment-refs').getAttribute('title')).toContain('AJ-CPU-MAIO:CPU-MAIO')
    })

    it('explica as devoluções de vendas anteriores sem mexer no volume da janela', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de CPU' }))
      const note = await screen.findByTestId('prior-returns-note')
      expect(note).toHaveTextContent(/não alteram o volume, o giro nem as médias/)
    })

    it('mostra a elegibilidade e a exclusão por devolução física com a referência', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de CPU' }))
      const cohort = await screen.findByRole('region', { name: 'Rentabilidade · coorte de vendas' })
      expect(cohort).toHaveTextContent('Elegibilidade (unidades): 4 considerado(s), 3 elegível(is), 1 excluído(s)')
      const exclusion = cohort.querySelector('[data-exclusion="physical_return_reversed"]')
      expect(exclusion).not.toBeNull()
      expect(exclusion).toHaveTextContent('CPU-4')
    })

    it('mostra o caixa líquido atribuído em uma seção própria', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de CPU' }))
      const cash = await screen.findByRole('region', { name: 'Caixa líquido atribuído' })
      expect(cash).toHaveTextContent('Recebimentos e estornos pelas datas efetivas de caixa')
      expect(cash).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.no_data)
      const competence = screen.getByRole('region', { name: 'Lucro por mês de referência' })
      expect(competence).not.toHaveTextContent('Caixa líquido')
    })

    it('custo pendente e custo zero confirmado aparecem como estados distintos de zero', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de RAM' }))
      const ram = await screen.findByRole('region', { name: 'Rentabilidade · coorte de vendas' })
      expect(ram).toHaveTextContent('1 pendente')
      expect(ram).toHaveTextContent('parcial')
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de CASE' }))
      const caseGroup = await screen.findByRole('region', { name: 'Rentabilidade · coorte de vendas' })
      expect(caseGroup).toHaveTextContent('3 zero confirmado')
    })

    it('troca o detalhe ao escolher outro grupo e ao reiniciar a consulta', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de GPU' }))
      await screen.findByRole('heading', { name: 'Cálculo de GPU' })
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de MOBO' }))
      await screen.findByRole('heading', { name: 'Cálculo de MOBO' })
      expect(screen.queryByRole('heading', { name: 'Cálculo de GPU' })).not.toBeInTheDocument()
    })

    it('abre o detalhe de um grupo fora do ranking pelo botão Cálculo', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(within(unrankedItem('category:FONTE')).getByRole('button', { name: 'Ver cálculo de FONTE' }))
      const heading = await screen.findByRole('heading', { name: 'Cálculo de FONTE' })
      expect(heading).toBeInTheDocument()
      expect(screen.getByRole('region', { name: 'Volume de vendas' })).toHaveTextContent('Reserva')
    })
  })

  describe('cobertura e lacunas (CA-44/45)', () => {
    it('mostra a lacuna dos ajustes da empresa sem atribuição e não os soma aos grupos', async () => {
      renderPanel()
      await loaded()
      const gap = screen.getByTestId('unattributed-gap')
      expect(gap).toHaveTextContent('Valor sem origem identificada')
      expect(gap).toHaveTextContent('pode estar incompleto')
      expect(gap).not.toHaveTextContent('recorte filtrado')
    })

    it('com filtro estreito, o rótulo da lacuna diz que não dá para afirmar a que corte pertencem', async () => {
      renderPanel({
        initialQuery: { ...FIXTURE_DEFAULT_QUERY, filters: { ...FIXTURE_DEFAULT_QUERY.filters, category: 'GPU' } },
      })
      await loaded()
      const gap = await screen.findByTestId('unattributed-gap')
      expect(gap).toHaveTextContent('não é possível dizer se pertencem ao recorte filtrado')
      expect(gap).toHaveTextContent('empresa inteira')
    })

    it('mostra o valor e as referências dos ajustes sem atribuição', async () => {
      renderPanel()
      await loaded()
      const cobertura = screen.getByRole('region', { name: 'Cobertura e contabilidade do recorte' })
      expect(cobertura).toHaveTextContent(money(-5000))
      expect(screen.getByTestId('unattributed-refs')).toHaveTextContent('AJ-SEM-LINHA')
      expect(cobertura).toHaveTextContent('Efetivos fora da janela')
      expect(cobertura).toHaveTextContent('Linhas em vendas anteriores à janela')
    })

    it('mostra o efeito da amostra mínima nomeando os grupos abaixo do mínimo', async () => {
      renderPanel()
      await loaded()
      const effect = screen.getByTestId('sample-effect')
      expect(effect).toHaveTextContent('6 de 8 grupo(s) atingem o mínimo')
      expect(effect).toHaveTextContent('2 ficam abaixo (COOLER, SSD)')
      expect(effect).toHaveTextContent('não retira unidades do volume nem do lucro total')
    })

    it('sem evidência de cobertura, nada é apresentado como completo', async () => {
      const service = createFixtureBi02Service({ coverage: null })
      const { user } = renderPanel({}, service)
      await loaded()
      expect(screen.getAllByText('Cobertura não verificada').length).toBeGreaterThan(0)
      expect(screen.getByTestId('coverage-description')).toHaveTextContent('Nenhuma evidência de cobertura')
      expect(screen.getByRole('tabpanel')).toHaveTextContent('A cobertura do recorte não está verificada')
      await openTab(user, 'Maior margem')
      expect(screen.getByText(/Nenhum grupo tem resultado comparável/)).toBeInTheDocument()
      expect(unrankedItem('category:GPU')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.missing_period_coverage_evidence)
    })

    it('cobertura parcial declarada aparece como parcial, com totais parciais', async () => {
      const service = createFixtureBi02Service({ coverage: { declared: 'partial' } })
      const { user } = renderPanel({}, service)
      await loaded()
      expect(screen.getAllByText('Cobertura parcial').length).toBeGreaterThan(0)
      expect(screen.getByTestId('coverage-description')).toHaveTextContent('declarada parcial')
      await openTab(user, 'Maior lucro total')
      expect(screen.getByText(/Nenhum grupo tem resultado comparável/)).toBeInTheDocument()
    })

    it('mostra o mês de referência e o motivo da cobertura parcial ou ausente', async () => {
      const service = createFixtureBi02Service({
        coverage: {
          declared: 'partial',
          note: 'O fechamento mudou durante a leitura.',
          intervals: [{
            source: 'operational',
            competenceKey: '2026-06',
            startDate: '2026-06-01',
            endDate: '2026-06-30',
            declared: 'missing',
            basis: 'closing_invalidated_by_retroactive_change',
            closingId: 'fixture-closing',
            closingSequence: 1,
          }],
        },
      })
      const { user } = renderPanel({}, service)
      await loaded()
      expect(screen.getByText('O fechamento mudou durante a leitura.')).toBeVisible()
      await user.click(screen.getByText('Cobertura por mês de referência'))
      expect(screen.getByText('06/2026 · Fechamento invalidado por alteração retroativa')).toBeVisible()
    })

    it('identifica os números e posições de um recorte que atingiu o limite de leitura', async () => {
      const fixture = createFixtureBi02Service({ coverage: { declared: 'partial' } })
      const service: Bi02AnalyticsService = {
        async queryRankings(companyId, query) {
          const result = await fixture.queryRankings(companyId, query)
          if (!result.ok || !result.data.available) return result
          return {
            ok: true,
            data: {
              ...result.data,
              retrieval: {
                pageSize: 2,
                maxPagesPerSection: 1,
                maxRowsPerSection: 2,
                truncated: true,
                sections: [{ section: 'sale_facts', pages: 1, rows: 2, pageSize: 2, truncated: true }],
              },
            },
          }
        },
      }
      renderPanel({}, service)
      await loaded()
      expect(screen.getByText(/atingiu o limite de leitura/)).toHaveTextContent('apenas os registros carregados')
    })
  })

  describe('fonte legada e conciliada', () => {
    const legacyQuery: Bi02RankingQuery = {
      ...FIXTURE_DEFAULT_QUERY,
      source: 'legacy',
      startDate: '2026-05-01',
      endDate: '2026-06-30',
    }

    it('o legado sem alias fica no grupo de classificação pendente, sem categoria sintetizada', async () => {
      renderPanel({ initialQuery: legacyQuery })
      await loaded()
      const rows = Array.from(table('volume').querySelectorAll('tbody tr'))
      expect(rows).toHaveLength(1)
      expect(rows[0]?.querySelector('[data-group-key]')).toHaveAttribute('data-group-key', 'pending_classification')
      expect(rows[0]).toHaveTextContent('Classificação pendente')
      expect(screen.queryByText('GPU')).not.toBeInTheDocument()
    })

    it('o legado não tem giro nem sell-through e diz o motivo do contrato', async () => {
      const { user } = renderPanel({ initialQuery: legacyQuery })
      await loaded()
      await openTab(user, 'Giro mais rápido')
      expect(unrankedItem('pending_classification')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.legacy_without_exact_dates)
      await openTab(user, 'Sell-through')
      expect(unrankedItem('pending_classification')).toHaveTextContent(BI02_UNAVAILABLE_REASON_LABELS.legacy_cohort_unknown)
    })

    it('o legado não mostra lacuna de atribuição de ajustes que ele não tem', async () => {
      renderPanel({ initialQuery: legacyQuery })
      await loaded()
      expect(screen.queryByTestId('unattributed-gap')).not.toBeInTheDocument()
      expect(screen.getByTestId('fully-attributed')).toHaveTextContent('Histórico legado')
    })

    it('a visão conciliada fora de Produto orienta a mudar o agrupamento', async () => {
      renderPanel({ initialQuery: { ...FIXTURE_DEFAULT_QUERY, source: 'reconciled', filters: undefined } })
      expect(await screen.findByText('Rankings conciliados indisponíveis')).toBeInTheDocument()
      expect(screen.getByText('Nenhum ranking foi calculado.')).toBeInTheDocument()
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
      expect(document.querySelector('table')).toBeNull()
    })

    it('não oferece configuração de alias nem inventa dimensões ausentes ao agrupar por modelo', async () => {
      const { user } = renderPanel({ initialQuery: { ...FIXTURE_DEFAULT_QUERY, groupBy: 'model' } })
      await loaded()
      expect(screen.queryByText(/configurar alias|novo alias|cadastrar alias/i)).not.toBeInTheDocument()
      const first = document.querySelector('td[data-label="Grupo"]')
      expect(first).toHaveTextContent('capacidade não informada')
      expect(first).not.toHaveTextContent('undefined')
      await user.click(screen.getAllByRole('button', { name: /^Ver cálculo de/ })[0]!)
      expect(await screen.findByRole('list', { name: 'Descrições originais' })).toBeInTheDocument()
    })
  })

  describe('controles da consulta', () => {
    it('aplicar uma nova consulta reenvia ao serviço e preserva o contrato de filtros', async () => {
      const service = createFixtureBi02Service()
      const { user } = renderPanel({}, service)
      await loaded()
      await user.selectOptions(screen.getByLabelText('Agrupar por'), 'brand')
      expect(screen.getByText('Alterações ainda não aplicadas.')).toBeInTheDocument()
      expect(service.calls).toHaveLength(1)
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      await waitFor(() => expect(service.calls).toHaveLength(2))
      expect(service.calls[1]).toMatchObject({ groupBy: 'brand', source: 'operational' })
      await waitFor(() => expect(document.querySelector('td[data-label="Grupo"]')).toHaveTextContent(/AMD|Intel|NVIDIA|Marca Sintética/))
    })

    it('valida a amostra mínima com mensagem acessível e não consulta o serviço', async () => {
      const service = createFixtureBi02Service()
      const { user } = renderPanel({}, service)
      await loaded()
      await user.type(screen.getByLabelText('Amostra mínima (unidades elegíveis)'), '0')
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/amostra/i)
      expect(service.calls).toHaveLength(1)
    })

    it('na fonte legada os filtros operacionais ficam desativados e explicados', async () => {
      const { user } = renderPanel()
      await loaded()
      await user.click(screen.getByRole('radio', { name: /Só histórico/ }))
      expect(screen.getByRole('group', { name: 'Filtros' })).toBeDisabled()
      expect(screen.getByText(/Estes filtros ficam indisponíveis nesta fonte/)).toBeInTheDocument()
      expect(screen.getByText(/só nomes idênticos/)).toBeInTheDocument()
      expect(screen.getByLabelText('Agrupar por')).toHaveValue('product')
    })

    it('oferece a soma por produto e mostra o nome original das vendas mensais', async () => {
      const { user } = renderPanel({ initialQuery: { ...FIXTURE_DEFAULT_QUERY, startDate: '2026-05-01' } })
      await loaded()
      await user.click(screen.getByRole('radio', { name: /Operação \+ histórico/ }))
      expect(screen.getByLabelText('Agrupar por')).toHaveValue('product')
      expect(screen.getByRole('group', { name: 'Filtros' })).toBeDisabled()
      await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
      await waitFor(() => expect(rowOf('volume', 'Placa de vídeo 3060 12g')).toBeInTheDocument())
      expect(screen.getByRole('region', { name: 'Resumo do recorte' })).toHaveTextContent('Operação + histórico')
    })

    it('oferece categorias e marcas reveladas pelos grupos já carregados', async () => {
      renderPanel({ categoryOptions: ['Monitor'] })
      await loaded()
      const options = Array.from(document.querySelectorAll('datalist option')).map((option) => option.getAttribute('value'))
      expect(options).toContain('Monitor')
      expect(options).toContain('GPU')
      expect(options).toContain('CPU')
    })
  })

  describe('teclado e acessibilidade', () => {
    it('as abas seguem o padrão de abas: seta, Home e End movem a seleção e o foco', async () => {
      const { user } = renderPanel()
      await loaded()
      const tabs = screen.getAllByRole('tab')
      expect(tabs).toHaveLength(7)
      expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
      expect(tabs.filter((tab) => tab.getAttribute('tabindex') === '0')).toHaveLength(1)

      tabs[0]!.focus()
      await user.keyboard('{ArrowRight}')
      expect(screen.getByRole('tab', { name: 'Giro mais rápido' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('tab', { name: 'Giro mais rápido' })).toHaveFocus()
      expect(table('turnover')).toBeInTheDocument()

      await user.keyboard('{End}')
      expect(screen.getByRole('tab', { name: 'Melhor ROI' })).toHaveFocus()
      await user.keyboard('{ArrowRight}')
      expect(screen.getByRole('tab', { name: 'Mais vendidos' })).toHaveFocus()
      await user.keyboard('{ArrowLeft}')
      expect(screen.getByRole('tab', { name: 'Melhor ROI' })).toHaveFocus()
      await user.keyboard('{Home}')
      expect(screen.getByRole('tab', { name: 'Mais vendidos' })).toHaveAttribute('aria-selected', 'true')
    })

    it('o painel da aba é rotulado pela aba e a tabela tem legenda', async () => {
      renderPanel()
      await loaded()
      const panel = screen.getByRole('tabpanel')
      expect(panel).toHaveAccessibleName('Mais vendidos')
      expect(table('volume')).toHaveAccessibleName(/Empates dividem a mesma posição/)
    })

    it('a tabela é navegável por teclado: o botão Cálculo é alcançável pela tecla Tab e aciona com Enter', async () => {
      const { user } = renderPanel()
      await loaded()
      const button = screen.getByRole('button', { name: 'Ver cálculo de SSD' })
      button.focus()
      await user.keyboard('{Enter}')
      expect(await screen.findByRole('heading', { name: 'Cálculo de SSD' })).toBeInTheDocument()
    })

    it('chama onViewChange com consulta, ranking e grupo escolhidos', async () => {
      const onViewChange = vi.fn()
      const { user } = renderPanel({ onViewChange })
      await loaded()
      await openTab(user, 'Maior lucro total')
      await user.click(screen.getByRole('button', { name: 'Ver cálculo de GPU' }))
      await waitFor(() =>
        expect(onViewChange).toHaveBeenLastCalledWith({
          query: FIXTURE_DEFAULT_QUERY,
          metric: 'total_profit',
          selectedGroupKey: 'category:GPU',
        }),
      )
    })
  })

  describe('recorte vazio', () => {
    it('um recorte sem grupos mostra estado vazio explícito', async () => {
      const fixture = createFixtureBi02Service()
      const service: Bi02AnalyticsService = {
        async queryRankings(companyId, query) {
          const result = await fixture.queryRankings(companyId, query)
          if (!result.ok || !result.data.available) return result
          const rankings = Object.fromEntries(
            Object.entries(result.data.rankings).map(([metric, ranking]) => [metric, { ...ranking, ranked: [], unranked: [] }]),
          ) as unknown as typeof result.data.rankings
          return { ok: true, data: { ...result.data, groups: [], rankings } }
        },
      }
      renderPanel({}, service)
      await loaded()
      expect(screen.getByText(/Nenhum grupo no recorte consultado/)).toBeInTheDocument()
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    })
  })
})
