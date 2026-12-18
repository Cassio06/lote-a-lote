import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { cleanup, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  BI01_CLOSING_COMMAND_TYPE,
  type AnalyticsResult,
  type ConfirmPeriodClosingReceipt,
  type PeriodClosingHistoryEntry,
  type PeriodClosingReview,
} from '../../analytics'
import {
  PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX,
  loadPendingPeriodClosingCommandMarker,
  savePendingPeriodClosingCommandMarker,
} from '../../analytics/pendingPeriodClosingCommandStorage'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_OPERATIONAL_QUERY,
  createFixtureAnalyticsService,
} from './analyticsFixtures'
import {
  FIXTURE_USER_ID,
  createFixturePeriodClosingService,
  type FixturePeriodClosingService,
} from './periodClosingFixtures'
import {
  clearAllPendingPeriodClosingSessionState,
  resetAllPendingPeriodClosingControllers,
} from './pendingPeriodClosingController'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

const money = (cents: number) => formatBrlCents(BigInt(cents)).replace(/\u00A0/g, ' ')

function renderClosingSection(
  props: Partial<AnalyticsSectionProps> = {},
  service: FixturePeriodClosingService = createFixturePeriodClosingService(),
) {
  const callbacks = {
    onSessionExpired: vi.fn(),
    onOpenSale: vi.fn(),
    onOpenInventoryItem: vi.fn(),
    onOpenAcquisition: vi.fn(),
  }
  const view = render(
    <AnalyticsSection
      userId={FIXTURE_USER_ID}
      companyId={FIXTURE_COMPANY_ID}
      service={service}
      businessDate={FIXTURE_BUSINESS_DATE}
      initialQuery={FIXTURE_OPERATIONAL_QUERY}
      {...callbacks}
      {...props}
    />,
  )
  return { ...view, service, ...callbacks, user: userEvent.setup() }
}

async function waitLoaded() {
  await screen.findByRole('heading', { name: 'Série mensal' })
}

async function openMonthEvidence(user: ReturnType<typeof userEvent.setup>, label: string, longLabel: string) {
  const table = screen.getByRole('table', { name: /Meses da janela/ })
  const row = within(table).getByRole('row', { name: new RegExp(`^${label}`) })
  await user.click(within(row).getByRole('button', { name: new RegExp(`Ver evidências de ${longLabel}`) }))
  const heading = await screen.findByRole('heading', { name: `Evidências de ${longLabel}` })
  await waitFor(() => expect(heading).toHaveFocus())
  return heading.closest('section')!
}

afterEach(() => {
  cleanup()
  clearAllPendingPeriodClosingSessionState()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('FEC-01 · lista de conferência do fechamento', () => {
  const fingerprint = 'a'.repeat(64)

  async function openChecklist(blocked: boolean) {
    const service = createFixturePeriodClosingService()
    const original = service.reviewPeriodClosing.bind(service)
    // O dublê usa o tratador uma vez só; `arm` prepara a releitura de quem sai e volta.
    const arm = () => service.setNextReviewHandler(async (companyId, query) => {
      const result = await original(companyId, query)
      if (!result.ok) return result
      return { ok: true, data: { ...result.data, checklist: {
        fingerprint,
        blocked,
        items: [
          { key: 'purchase_allocation', status: blocked ? 'block' : 'ok', target: 'purchases', count: Number(blocked), detail: null },
          { key: 'sale_invoice', status: 'attention', target: 'sales', count: 2, detail: null },
          { key: 'das', status: 'ok', target: 'das', count: 0, detail: null },
        ],
      } } }
    })
    arm()
    const onOpenChecklistTarget = vi.fn()
    const { user } = renderClosingSection({ onOpenChecklistTarget }, service)
    await waitLoaded()
    const panel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
    await user.click(within(panel).getByRole('button', { name: 'Conferir e fechar mês' }))
    await screen.findByRole('region', { name: 'Vale conferir' })
    return { user, service, onOpenChecklistTarget, arm }
  }

  it('agrupa a lista, abre o destino do mês e impede confirmar com bloqueio', async () => {
    const { user, service, onOpenChecklistTarget } = await openChecklist(true)
    const blocked = screen.getByRole('region', { name: 'Precisa resolver' })
    expect(blocked).toHaveTextContent('Compras com custo a distribuir · 1')
    expect(screen.getByRole('region', { name: 'Vale conferir' })).toHaveTextContent('Vendas sem situação da nota fiscal · 2')
    expect(screen.getByRole('region', { name: 'Tudo certo' })).toHaveTextContent('DAS do mês · 0')
    await user.click(within(blocked).getByRole('button', { name: 'Abrir Aquisições' }))
    expect(onOpenChecklistTarget).toHaveBeenCalledWith('purchases', '2026-06')
    expect(screen.getByRole('button', { name: 'Confirmar fechamento' })).toBeDisabled()
    expect(service.confirmCalls).toHaveLength(0)
  })

  it.each([
    ['a leitura falha', false],
    ['a resposta vem sem a lista', true],
  ])('não deixa fechar quando %s', async (_case, answers) => {
    const service = createFixturePeriodClosingService()
    const original = service.reviewPeriodClosing.bind(service)
    service.setNextReviewHandler(async (companyId, query) => {
      const result = await original(companyId, query)
      if (!answers || !result.ok) return { ok: false, code: 'network', message: 'Servidor indisponível.' }
      const data = { ...result.data }
      Reflect.deleteProperty(data, 'checklist')
      return { ok: true, data }
    })
    const { user } = renderClosingSection({}, service)
    await waitLoaded()
    const panel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
    await user.click(within(panel).getByRole('button', { name: 'Conferir e fechar mês' }))

    expect(await screen.findByText('Não foi possível conferir o mês agora')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar fechamento' })).not.toBeInTheDocument()
    expect(service.confirmCalls).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Ler evidência atualizada' }))
    expect(await screen.findByRole('button', { name: 'Confirmar fechamento' })).toBeInTheDocument()
  })

  it('mantém a conferência e a justificativa ao seguir um atalho e voltar', async () => {
    const first = await openChecklist(false)
    await first.user.type(screen.getByRole('textbox', { name: /Justificativa do fechamento/ }), 'Vendas sem nota conferidas.')
    await first.user.click(screen.getByRole('button', { name: 'Abrir Vendas' }))
    cleanup()

    first.arm()
    const { user } = renderClosingSection({ initialSelectedMonth: '2026-06' }, first.service)
    expect(await screen.findByRole('textbox', { name: /Justificativa do fechamento/ })).toHaveValue('Vendas sem nota conferidas.')
    expect(screen.getByRole('checkbox', { name: 'Conferi e quero fechar assim' })).not.toBeChecked()

    // Fechar a conferência de propósito não a reabre, mas o texto continua guardado.
    await user.click(screen.getByRole('button', { name: 'Fechar conferência' }))
    cleanup()
    first.arm()
    const again = renderClosingSection({ initialSelectedMonth: '2026-06' }, first.service)
    await again.user.click(await screen.findByRole('button', { name: 'Conferir e fechar mês' }))
    expect(await screen.findByRole('textbox', { name: /Justificativa do fechamento/ })).toHaveValue('Vendas sem nota conferidas.')

    clearAllPendingPeriodClosingSessionState()
    expect(Object.keys(sessionStorage).some((key) => key.includes('closing-draft'))).toBe(false)
  })

  it('exige aceite explícito e justificativa não vazia e os envia com a revisão', async () => {
    const { user, service } = await openChecklist(false)
    const confirm = screen.getByRole('button', { name: 'Confirmar fechamento' })
    const note = screen.getByRole('textbox', { name: /Justificativa do fechamento/ })
    expect(note).toBeRequired()
    expect(confirm).toBeDisabled()
    await user.type(note, '  ')
    await user.click(screen.getByRole('checkbox', { name: 'Conferi e quero fechar assim' }))
    expect(confirm).toBeDisabled()
    await user.type(note, 'Conferi as duas vendas.')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => expect(service.confirmCalls).toHaveLength(1))
    expect(service.confirmCalls[0]).toMatchObject({
      checklistAcknowledged: true, checklistFingerprint: fingerprint, note: 'Conferi as duas vendas.',
    })
  })
})

describe('BI-01 · conferência, fechamento mensal e resultado após despesas gerais', () => {
  describe('superfície de evidências e separação de conceitos', () => {
    it('mostra resultado após despesas gerais separado do lucro por competência e preserva recorde com empate', async () => {
      const { user } = renderClosingSection()
      await waitLoaded()

      // Recorde continua baseado no lucro por competência (R$ 2.400,00 em mar e abr empatados),
      // mesmo com março tendo R$ 600,00 de despesas gerais atestadas.
      const recordPanel = screen.getByRole('region', { name: 'Recorde de lucro mensal' })
      expect(within(recordPanel).getByText(/Empate\./)).toBeInTheDocument()
      expect(within(recordPanel).getByText(money(240000), { selector: 'p' })).toBeInTheDocument()

      const marPanel = await openMonthEvidence(user, 'mar/2026', 'março de 2026')
      expect(within(marPanel).getByText(/Fonte:/)).toHaveTextContent('Operações do aplicativo')
      expect(within(marPanel).getByText(/Validade do fechamento:/)).toHaveTextContent('Válido')

      const profitCard = within(marPanel).getByText('Resultado das peças vendidas').closest('div')!
      expect(profitCard).toHaveTextContent(money(240000))
      expect(profitCard).toHaveTextContent(/Antes de despesas gerais/i)

      const expensesCard = within(marPanel).getByText('Despesas gerais registradas').closest('div')!
      expect(expensesCard).toHaveTextContent(money(60000))

      const afterExpensesCard = within(marPanel)
        .getByText('Resultado após despesas gerais')
        .closest('div')!
      expect(afterExpensesCard).toHaveTextContent(money(180000))
      expect(afterExpensesCard).toHaveTextContent(/1 despesa\(s\) geral\(is\) confirmada\(s\)/)

      // Abril está fechado sem atestação de despesas gerais: mostra motivo exato do contrato.
      const abrPanel = await openMonthEvidence(user, 'abr/2026', 'abril de 2026')
      const abrAfter = within(abrPanel).getByText('Resultado após despesas gerais').closest('div')!
      expect(abrAfter).toHaveTextContent('Despesas não atestadas')
      expect(abrAfter).toHaveTextContent(
        'Cobertura das despesas gerais não atestada no fechamento do mês de referência',
      )
      expect(within(abrPanel).getByRole('button', { name: 'Reconferir fechamento' })).toBeInTheDocument()
    })

    it('oculta ações de escrita quando o serviço é somente leitura (compatibilidade)', async () => {
      const readOnly = createFixtureAnalyticsService()
      render(
        <AnalyticsSection
          userId={FIXTURE_USER_ID}
          companyId={FIXTURE_COMPANY_ID}
          service={readOnly}
          businessDate={FIXTURE_BUSINESS_DATE}
          initialQuery={FIXTURE_OPERATIONAL_QUERY}
          onSessionExpired={() => undefined}
        />,
      )
      await waitLoaded()
      expect(screen.queryByRole('button', { name: /Conferir/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Ver histórico/ })).not.toBeInTheDocument()
    })
  })

  describe('jornada completa de revisão e confirmação (etapas 1 e 2)', () => {
    it('fecha mês passado com vendas e atestação de despesas gerais, mantendo filtros e limpando marcador', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))

      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })
      expect(screen.getByText(/Data de negócio:/)).toHaveTextContent('12/07/2026')
      expect(screen.getByText(/America\/Sao_Paulo/)).toBeInTheDocument()
      expect(screen.getByText('Resumo auditável de fingerprints (SHA-256)')).toBeInTheDocument()

      // Lucro de junho: (1900 - 1300) + (520 - 340) = R$ 780,00; despesas gerais: R$ 280,00; projeção: R$ 500,00.
      const projectionCard = screen.getByText('Projeção após despesas gerais').closest('div')!
      expect(projectionCard).toHaveTextContent(money(50000))

      await user.click(
        screen.getByRole('checkbox', {
          name: /Atesto a cobertura das despesas gerais confirmadas/,
        }),
      )
      await user.type(
        screen.getByLabelText('Observação do fechamento (opcional)'),
        'Conferido com extratos de junho',
      )
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      expect(await screen.findByText(/Fechamento confirmado: Fechamento #1 \(2026-06\)/)).toBeInTheDocument()
      expect(service.confirmCalls).toHaveLength(1)
      expect(service.confirmCalls[0]).toMatchObject({
        companyId: FIXTURE_COMPANY_ID,
        source: 'operational',
        competenceYear: 2026,
        competenceMonth: 6,
        zeroActivityVerified: false,
        generalExpensesCoverageAttested: true,
        note: 'Conferido com extratos de junho',
      })
      expect(service.confirmCalls[0]!.idempotencyKey.length).toBeGreaterThan(10)

      // Marcador opaco limpo após sucesso.
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).toBeNull()

      // Tela recarregada mostra junho fechado com resultado após despesas gerais = R$ 500,00.
      await waitFor(() => {
        const refreshedJun = screen
          .getByRole('heading', { name: 'Evidências de junho de 2026' })
          .closest('section')!
        const afterCard = within(refreshedJun)
          .getByText('Resultado após despesas gerais')
          .closest('div')!
        expect(afterCard).toHaveTextContent(money(50000))
      })
    })

    it('exige atestação expressa de zero para fechar mês vazio e distingue zero confirmado de ausência', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const dezPanel = await openMonthEvidence(user, 'dez/2025', 'dezembro de 2025')
      const dezTags = within(dezPanel).getByRole('list', { name: 'Estado do mês' })
      expect(within(dezTags).getByText('Sem dados')).toBeInTheDocument()

      await user.click(within(dezPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · dezembro de 2025' })

      const confirmButton = screen.getByRole('button', { name: 'Confirmar fechamento' })
      expect(confirmButton).toBeDisabled()

      const zeroCheckbox = screen.getByRole('checkbox', {
        name: /Confirmo expressamente que não houve vendas nem atividade/,
      })
      await user.click(zeroCheckbox)
      expect(confirmButton).toBeEnabled()

      await user.click(confirmButton)
      expect(await screen.findByText(/zero de atividade verificado/)).toBeInTheDocument()
      expect(service.confirmCalls[0]).toMatchObject({
        competenceYear: 2025,
        competenceMonth: 12,
        zeroActivityVerified: true,
      })

      await waitFor(() => {
        const refreshedDez = screen
          .getByRole('heading', { name: 'Evidências de dezembro de 2025' })
          .closest('section')!
        expect(within(refreshedDez).getByText('Zero confirmado')).toBeInTheDocument()
      })
    })

    it('bloqueia confirmação no mês em curso com explicação temporal do servidor', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const julPanel = await openMonthEvidence(user, 'jul/2026', 'julho de 2026')
      await user.click(within(julPanel).getByRole('button', { name: 'Conferir e fechar mês' }))

      await screen.findByRole('heading', { name: 'Conferência de fechamento · julho de 2026' })
      expect(screen.getByText(/Mês em curso ou futuro não pode ser fechado/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Confirmar fechamento' })).toBeDisabled()
      expect(service.confirmCalls).toHaveLength(0)
    })

    it('preserva histórico legado sem dedução automática de despesas na evidência e na conferência', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection(
        {
          initialQuery: {
            source: 'legacy',
            startMonth: '2025-07',
            endMonth: '2025-12',
            includeCashSeries: false,
          },
        },
        service,
      )
      await waitLoaded()

      const dezPanel = await openMonthEvidence(user, 'dez/2025', 'dezembro de 2025')
      expect(within(dezPanel).queryByText('Resultado após despesas gerais')).not.toBeInTheDocument()
      expect(within(dezPanel).getByText('Despesas históricas registradas').closest('div')!).toHaveTextContent(
        'Despesas do histórico entram no resultado do consolidado no Painel',
      )

      await user.click(within(dezPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · dezembro de 2025' })
      expect(
        screen.queryByRole('checkbox', { name: /Atesto a cobertura das despesas gerais/ }),
      ).not.toBeInTheDocument()
      expect(
        screen.getByText(/O Painel deduz as despesas gerais/),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      expect(await screen.findByText(/histórico legado sem dedução automática de despesas/)).toBeInTheDocument()
      expect(service.confirmCalls[0]).toMatchObject({
        source: 'legacy',
        generalExpensesCoverageAttested: false,
      })
    })

    it('preserva filtro operacional ativo ao confirmar e exibe motivo de filtro estreito no cartão separado', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection(
        {
          initialQuery: {
            ...FIXTURE_OPERATIONAL_QUERY,
            category: 'Notebook',
          },
        },
        service,
      )
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      const afterCard = within(junPanel).getByText('Resultado após despesas gerais').closest('div')!
      expect(afterCard).toHaveTextContent('Indisponível com filtro')
      expect(afterCard).toHaveTextContent(
        'Despesas gerais pertencem à empresa e não são deduzidas em recortes filtrados',
      )

      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      await screen.findByText(/Fechamento confirmado/)

      // A recarga após fechamento manteve exatamente o filtro de categoria.
      expect(service.queryCalls.at(-1)?.category).toBe('Notebook')
      expect(screen.getByRole('region', { name: 'Escopo da consulta exibida' })).toHaveTextContent(
        'Categoria: Notebook',
      )
    })
  })

  describe('marcador opaco indisponível, conflito, resultado incerto, F5 e abandono', () => {
    it('bloqueia o envio antes de chamar o servidor quando sessionStorage está indisponível', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Blocked')
      })

      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      expect(
        await screen.findByText(/Não foi possível gravar o marcador opaco de segurança.*Nada foi enviado/),
      ).toBeInTheDocument()
      expect(service.confirmCalls).toHaveLength(0)
    })

    it('sob conflito (closing_evidence_stale), descarta revisão antiga, lê evidência nova e exige nova conferência', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })

      const firstReviewCalls = service.reviewCalls.length
      // Marca despesas gerais antes do conflito.
      const expensesBox = screen.getByRole('checkbox', {
        name: /Atesto a cobertura das despesas gerais confirmadas/,
      })
      await user.click(expensesBox)
      expect(expensesBox).toBeChecked()

      // Simula alteração concorrente no servidor antes da confirmação + atraso controlado na releitura.
      service.addOperationalGeneralExpense(2026, 6, 120, 'Embalagens extras')
      let releaseFreshReview: (() => void) | null = null
      const originalReview = service.reviewPeriodClosing.bind(service)
      service.setNextReviewHandler(
        (companyId, input) =>
          new Promise<AnalyticsResult<PeriodClosingReview>>((resolve) => {
            releaseFreshReview = () => {
              void originalReview(companyId, input).then(resolve)
            }
          }),
      )

      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      // Enquanto a evidência nova ainda não chegou, a confirmação permanece bloqueada!
      expect(
        await screen.findByText(/Conferindo evidências do mês de referência no servidor/),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Confirmar fechamento' }),
      ).not.toBeInTheDocument()

      // Libera a evidência nova (agora despesas = R$ 280 + R$ 120 = R$ 400; projeção = R$ 380).
      releaseFreshReview!()

      await waitFor(() => {
        expect(service.reviewCalls.length).toBeGreaterThan(firstReviewCalls)
      })
      const freshProjection = (await screen.findByText('Projeção após despesas gerais')).closest('div')!
      expect(freshProjection).toHaveTextContent(money(38000))
      expect(screen.getAllByText(/evidências do mês de referência mudaram/i).length).toBeGreaterThan(0)

      // Checkbox foi reiniciado após conflito: exige nova atestação consciente.
      const freshExpensesBox = screen.getByRole('checkbox', {
        name: /Atesto a cobertura das despesas gerais confirmadas/,
      })
      expect(freshExpensesBox).not.toBeChecked()
      await user.click(freshExpensesBox)
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      expect(await screen.findByText(/Fechamento confirmado: Fechamento #1 \(2026-06\)/)).toBeInTheDocument()
      expect(service.confirmCalls).toHaveLength(2)
      expect(service.confirmCalls[0]!.expectedEvidenceFingerprint).not.toBe(
        service.confirmCalls[1]!.expectedEvidenceFingerprint,
      )
    })

    it('em resultado incerto de rede, preserva marcador opaco sem dados financeiros, diferencia in_progress/not_found e reenvia com mesma chave', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })

      service.setNextConfirmHandler(async () => ({
        ok: false,
        code: 'network',
        message: 'Falha de rede.',
      }))

      await user.type(
        screen.getByLabelText('Observação do fechamento (opcional)'),
        'Nota sigilosa de teste',
      )
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      const pendingHeading = await screen.findByRole('heading', {
        name: /Confirmação de fechamento pendente · junho de 2026/,
      })
      const pendingPanel = pendingHeading.closest('section')!
      expect(pendingPanel).toHaveTextContent(/A resposta do servidor não chegou ou foi incerta/)

      // Verifica que o sessionStorage contém APENAS o marcador opaco, sem valores nem notas.
      const storageKey = `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`
      const rawStorage = sessionStorage.getItem(storageKey)
      expect(rawStorage).not.toBeNull()
      expect(rawStorage).not.toContain('Nota sigilosa')
      expect(rawStorage).not.toContain('78000')
      expect(rawStorage).not.toContain('28000')

      const firstKey = service.confirmCalls[0]!.idempotencyKey

      // Verifica `in_progress`
      service.seedIdempotencyState(firstKey, { status: 'in_progress', executionId: 'exec-1' })
      await user.click(within(pendingPanel).getByRole('button', { name: 'Verificar no servidor' }))
      expect(await within(pendingPanel).findByText(/ainda está em processamento/)).toBeInTheDocument()

      // Verifica `not_found` (não afirma falha definitiva)
      service.setNextCheckHandler(async () => ({ ok: true, data: { status: 'not_found' } }))
      await user.click(within(pendingPanel).getByRole('button', { name: 'Verificar no servidor' }))
      expect(
        await within(pendingPanel).findByText(/Isso não prova que o fechamento falhou/),
      ).toBeInTheDocument()

      // Reenvio manual usa EXATAMENTE a mesma idempotencyKey!
      service.setNextConfirmHandler(null)
      // Remove estado artificial in_progress para permitir conclusão real no reenvio.
      const freshServiceConfirm = service.confirmPeriodClosing.bind(service)
      service.setNextConfirmHandler(async (input) => {
        // Limpa a chave no ledger só para simular que o primeiro pacote nunca chegou ao servidor.
        expect(input.idempotencyKey).toBe(firstKey)
        service.setNextConfirmHandler(null)
        const receipt: ConfirmPeriodClosingReceipt = {
          replayed: false,
          executionId: 'exec-resent',
          closingId: 'closing-resent-1',
          companyId: input.companyId,
          source: input.source,
          competenceYear: input.competenceYear,
          competenceMonth: input.competenceMonth,
          competenceKey: '2026-06',
          closingSequence: 1,
          closedAt: '2026-07-12T16:00:00.000Z',
          closedBy: FIXTURE_USER_ID,
          zeroActivityVerified: false,
          emptyActivitySetVerified: false,
          generalExpensesCoverageAttested: false,
          generalExpensesPolicyVersion: 'operational_v1_unattested_reference_only',
          companyTimezone: 'America/Sao_Paulo',
          businessDateAtClosing: FIXTURE_BUSINESS_DATE,
          activityFingerprint: input.expectedEvidenceFingerprint,
          generalExpensesFingerprint: input.expectedEvidenceFingerprint,
          evidenceFingerprint: input.expectedEvidenceFingerprint,
          activityFactCount: 2,
          incompleteCostFactCount: 0,
          realizedProfitCents: 78000n,
          generalExpensesCount: 1,
          generalExpensesTotalCents: 28000n,
          resultAfterGeneralExpensesCents: null,
          snapshotSummary: {},
          note: input.note ?? null,
        }
        return { ok: true, data: receipt }
      })
      expect(freshServiceConfirm).toBeDefined()

      await user.click(
        within(pendingPanel).getByRole('button', { name: 'Reenviar com a mesma chave' }),
      )
      expect(await screen.findByText(/Fechamento confirmado: Fechamento #1 \(2026-06\)/)).toBeInTheDocument()
      expect(service.confirmCalls).toHaveLength(2)
      expect(service.confirmCalls[1]!.idempotencyKey).toBe(firstKey)
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).toBeNull()
    })

    it('recupera tentativa pendente após F5 sem reenviar sozinho e permite verificar ou abandonar', async () => {
      const service = createFixturePeriodClosingService()
      const key = 'bi01-key-after-reload-001'
      savePendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID, {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: key,
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: 'c'.repeat(64),
        startedAt: '2026-07-12T12:00:00.000Z',
      })
      // Simula perda total da memória da aba (F5).
      resetAllPendingPeriodClosingControllers()

      const { user, unmount } = renderClosingSection({}, service)
      await waitLoaded()

      const pendingHeading = await screen.findByRole('heading', {
        name: /Confirmação de fechamento pendente · junho de 2026/,
      })
      const pendingPanel = pendingHeading.closest('section')!
      expect(pendingPanel).toHaveTextContent(/Retomada após recarga/)
      // Após F5 não existe reenvio manual nem automático!
      expect(
        within(pendingPanel).queryByRole('button', { name: 'Reenviar com a mesma chave' }),
      ).not.toBeInTheDocument()
      expect(service.confirmCalls).toHaveLength(0)

      // Abandono explícito limpa marcador e impede gravação futura com a mesma chave.
      await user.click(within(pendingPanel).getByRole('button', { name: 'Abandonar tentativa' }))
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
      expect(
        await screen.findByText(/Tentativa anterior abandonada no servidor/),
      ).toBeInTheDocument()
      expect(service.abandonCalls).toEqual([key])
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).toBeNull()
      unmount()

      // Segundo cenário de F5: abandonar quando o servidor JÁ havia concluído recupera o recibo!
      const key2 = 'bi01-key-after-reload-completed'
      savePendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID, {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: key2,
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: 'd'.repeat(64),
        startedAt: '2026-07-12T12:05:00.000Z',
      })
      resetAllPendingPeriodClosingControllers()
      service.seedIdempotencyState(key2, {
        status: 'completed',
        executionId: 'exec-already-done',
        receipt: {
          replayed: true,
          executionId: 'exec-already-done',
          closingId: 'closing-already-done',
          companyId: FIXTURE_COMPANY_ID,
          source: 'operational',
          competenceYear: 2026,
          competenceMonth: 6,
          competenceKey: '2026-06',
          closingSequence: 1,
          closedAt: '2026-07-12T12:05:01.000Z',
          closedBy: FIXTURE_USER_ID,
          zeroActivityVerified: false,
          emptyActivitySetVerified: false,
          generalExpensesCoverageAttested: true,
          generalExpensesPolicyVersion: 'operational_v1_attested_once_per_competence',
          companyTimezone: 'America/Sao_Paulo',
          businessDateAtClosing: FIXTURE_BUSINESS_DATE,
          activityFingerprint: 'd'.repeat(64),
          generalExpensesFingerprint: 'd'.repeat(64),
          evidenceFingerprint: 'd'.repeat(64),
          activityFactCount: 2,
          incompleteCostFactCount: 0,
          realizedProfitCents: 78000n,
          generalExpensesCount: 1,
          generalExpensesTotalCents: 28000n,
          resultAfterGeneralExpensesCents: 50000n,
          snapshotSummary: {},
          note: null,
        },
      })

      const second = renderClosingSection({}, service)
      await waitLoaded()
      const panel2 = (
        await screen.findByRole('heading', {
          name: /Confirmação de fechamento pendente · junho de 2026/,
        })
      ).closest('section')!
      await second.user.click(within(panel2).getByRole('button', { name: 'Abandonar tentativa' }))
      await second.user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
      expect(
        await screen.findByText(/Fechamento já registrado e recuperado sem duplicação/),
      ).toBeInTheDocument()
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).toBeNull()
    })
  })

  describe('invalidação retroativa, histórico auditável e estados de atraso', () => {
    it('destaca fechamento invalidado com motivos, reconferencia gerando sequência #2 e histórico imutável', async () => {
      const service = createFixturePeriodClosingService({
        seedRetroactiveInvalidationOnMarch: true,
      })
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const marPanel = await openMonthEvidence(user, 'mar/2026', 'março de 2026')
      const marTags = within(marPanel).getByRole('list', { name: 'Estado do mês' })
      expect(within(marTags).getByText('Fechamento invalidado')).toBeInTheDocument()
      expect(
        within(marPanel).getByText(/Fechamento invalidado por alteração retroativa\./),
      ).toBeInTheDocument()
      expect(
        within(marPanel).getByText(/Alteração retroativa nas despesas gerais confirmadas/),
      ).toBeInTheDocument()

      // Resultado após despesas gerais volta a indisponível por invalidação retroativa.
      const afterCard = within(marPanel).getByText('Resultado após despesas gerais').closest('div')!
      expect(afterCard).toHaveTextContent('Fechamento invalidado')

      // Abre histórico antes da reconferência: mostra sequência #1 invalidada.
      await user.click(within(marPanel).getByRole('button', { name: /Ver histórico/ }))
      const historyList = await within(marPanel).findByRole('list', {
        name: 'Sequências de fechamento de março de 2026',
      })
      expect(within(historyList).getByText('Sequência #1')).toBeInTheDocument()
      expect(
        within(historyList).getByText('Invalidado por alteração retroativa'),
      ).toBeInTheDocument()
      // Nenhuma ação de editar/excluir existe no histórico.
      expect(within(historyList).queryByRole('button')).not.toBeInTheDocument()

      // Reconferencia cria sequência #2 com despesas atestadas (600 + 150 = 750 -> líquido 1650).
      await user.click(within(marPanel).getByRole('button', { name: 'Reconferir fechamento' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · março de 2026' })
      await user.click(
        screen.getByRole('checkbox', {
          name: /Atesto a cobertura das despesas gerais confirmadas/,
        }),
      )
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      expect(
        await screen.findByText(/Fechamento confirmado: Fechamento #2 \(2026-03\)/),
      ).toBeInTheDocument()

      // Histórico aberto recarrega automaticamente e mostra #2 (Válido) + #1 (Substituído).
      await waitFor(() => {
        const refreshedMar = screen
          .getByRole('heading', { name: 'Evidências de março de 2026' })
          .closest('section')!
        const list = within(refreshedMar).getByRole('list', {
          name: 'Sequências de fechamento de março de 2026',
        })
        expect(within(list).getByText('Sequência #2')).toBeInTheDocument()
        expect(within(list).getByText('Sequência #1')).toBeInTheDocument()
        expect(within(list).getByText('Substituído por conferência posterior')).toBeInTheDocument()
        const updatedAfter = within(refreshedMar)
          .getByText('Resultado após despesas gerais')
          .closest('div')!
        expect(updatedAfter).toHaveTextContent(money(165000))
      })
    })

    it('diferencia carregamento, erro e ausência no histórico e ignora respostas atrasadas ao trocar de mês', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      // Erro de leitura no histórico com recuperação via Tentar novamente.
      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      service.setNextListHandler(async () => ({
        ok: false,
        code: 'network',
        message: 'Falha ao ler histórico.',
      }))
      await user.click(within(junPanel).getByRole('button', { name: /Ver histórico/ }))
      expect(await within(junPanel).findByText('Falha ao ler histórico.')).toBeInTheDocument()

      await user.click(within(junPanel).getByRole('button', { name: 'Tentar novamente' }))
      expect(
        await within(junPanel).findByText(/Nenhum fechamento registrado para junho de 2026/),
      ).toBeInTheDocument()

      // Resposta atrasada de reviewPeriodClosing do mês A é ignorada após trocar para o mês B.
      let releaseSlowReview: ((res: AnalyticsResult<PeriodClosingReview>) => void) | null = null
      service.setNextReviewHandler(
        () =>
          new Promise<AnalyticsResult<PeriodClosingReview>>((resolve) => {
            releaseSlowReview = resolve
          }),
      )
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      expect(
        await screen.findByText(/Conferindo evidências do mês de referência no servidor/),
      ).toBeInTheDocument()

      // Troca para abril antes da revisão de junho responder.
      const abrPanel = await openMonthEvidence(user, 'abr/2026', 'abril de 2026')
      // Resposta atrasada de junho chega depois: não deve abrir nem poluir abril.
      const delayedJunReview = await createFixturePeriodClosingService().reviewPeriodClosing(
        FIXTURE_COMPANY_ID,
        { source: 'operational', competenceYear: 2026, competenceMonth: 6 },
      )
      releaseSlowReview!(delayedJunReview)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(
        screen.queryByRole('heading', { name: 'Conferência de fechamento · junho de 2026' }),
      ).not.toBeInTheDocument()
      expect(within(abrPanel).getByRole('heading', { name: 'Evidências de abril de 2026' })).toBeInTheDocument()

      // Resposta atrasada de listPeriodClosings também é ignorada ao trocar de mês.
      let releaseSlowHistory:
        | ((res: AnalyticsResult<readonly PeriodClosingHistoryEntry[]>) => void)
        | null = null
      service.setNextListHandler(
        () =>
          new Promise<AnalyticsResult<readonly PeriodClosingHistoryEntry[]>>((resolve) => {
            releaseSlowHistory = resolve
          }),
      )
      await user.click(within(abrPanel).getByRole('button', { name: /Ver histórico/ }))
      expect(await screen.findByText(/Carregando histórico de fechamentos de abril/)).toBeInTheDocument()
      await openMonthEvidence(user, 'mar/2026', 'março de 2026')
      releaseSlowHistory!({ ok: true, data: [] })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(screen.queryByText(/abril de 2026/)).not.toBeInTheDocument()
    })

    it('bloqueia duplo clique enquanto confirmação está em trânsito e limpa estado na expiração de sessão', async () => {
      const service = createFixturePeriodClosingService()
      const { user, onSessionExpired } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })

      let releaseConfirm: ((res: AnalyticsResult<ConfirmPeriodClosingReceipt>) => void) | null = null
      service.setNextConfirmHandler(
        () =>
          new Promise<AnalyticsResult<ConfirmPeriodClosingReceipt>>((resolve) => {
            releaseConfirm = resolve
          }),
      )

      const confirmBtn = screen.getByRole('button', { name: 'Confirmar fechamento' })
      await user.click(confirmBtn)
      expect(confirmBtn).toBeDisabled()
      await user.click(confirmBtn)
      expect(service.confirmCalls).toHaveLength(1)

      // Expiração de sessão limpa marcadores opacos e notifica o App.
      releaseConfirm!({
        ok: false,
        code: 'session_expired',
        message: 'Sessão expirada.',
      })
      await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).toBeNull()
    })

    it('clearAllPendingPeriodClosingSessionState remove marcadores de todos os escopos e reinicia controladores', () => {
      savePendingPeriodClosingCommandMarker('user-a', 'company-a', {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: 'k-a',
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: 'a'.repeat(64),
        startedAt: '2026-07-12T10:00:00.000Z',
      })
      savePendingPeriodClosingCommandMarker('user-b', 'company-b', {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: 'k-b',
        source: 'legacy',
        competenceKey: '2025-12',
        evidenceFingerprint: 'b'.repeat(64),
        startedAt: '2026-07-12T10:00:00.000Z',
      })

      clearAllPendingPeriodClosingSessionState()

      expect(loadPendingPeriodClosingCommandMarker('user-a', 'company-a')).toBeNull()
      expect(loadPendingPeriodClosingCommandMarker('user-b', 'company-b')).toBeNull()
    })

    it('exibe resultado negativo válido após despesas gerais e permite fechar a conferência com Escape retornando o foco', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      // Maio/2026 tem prejuízo de -R$ 470,00 e despesa geral de R$ 600,00 -> projeção após despesas: -R$ 1.070,00.
      const maiPanel = await openMonthEvidence(user, 'mai/2026', 'maio de 2026')
      const trigger = within(maiPanel).getByRole('button', { name: 'Conferir fechamento' })
      await user.click(trigger)
      const conferenceHeading = await screen.findByRole('heading', {
        name: 'Conferência de fechamento · maio de 2026',
      })
      await waitFor(() => expect(conferenceHeading).toHaveFocus())

      const projection = screen.getByText('Projeção após despesas gerais').closest('div')!
      expect(projection).toHaveTextContent(money(-107000))

      // Escape fecha a conferência e devolve o foco ao botão de abertura.
      await user.keyboard('{Escape}')
      await waitFor(() => {
        expect(conferenceHeading).not.toBeInTheDocument()
        expect(trigger).toHaveFocus()
      })

      // Reabre e confirma com despesas atestadas -> cartão separado exibe -R$ 1.070,00 (resultado negativo).
      await user.click(trigger)
      await screen.findByRole('heading', { name: 'Conferência de fechamento · maio de 2026' })
      await user.click(
        screen.getByRole('checkbox', {
          name: /Atesto a cobertura das despesas gerais confirmadas/,
        }),
      )
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      await screen.findByText(/Fechamento confirmado/)

      await waitFor(() => {
        const refreshedMai = screen
          .getByRole('heading', { name: 'Evidências de maio de 2026' })
          .closest('section')!
        const afterCard = within(refreshedMai)
          .getByText('Resultado após despesas gerais')
          .closest('div')!
        expect(afterCard).toHaveTextContent(money(-107000))
        expect(afterCard).toHaveTextContent(/Resultado negativo:/)
      })
    })

    it('em idempotency_conflict mantém o marcador pendente para verificação segura no servidor', async () => {
      const service = createFixturePeriodClosingService()
      const { user } = renderClosingSection({}, service)
      await waitLoaded()

      const junPanel = await openMonthEvidence(user, 'jun/2026', 'junho de 2026')
      await user.click(within(junPanel).getByRole('button', { name: 'Conferir e fechar mês' }))
      await screen.findByRole('heading', { name: 'Conferência de fechamento · junho de 2026' })

      service.setNextConfirmHandler(async () => ({
        ok: false,
        code: 'conflict',
        message: 'idempotency_conflict: chave já em execução.',
      }))

      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      const pendingPanel = (
        await screen.findByRole('heading', {
          name: /Confirmação de fechamento pendente · junho de 2026/,
        })
      ).closest('section')!
      expect(pendingPanel).toHaveTextContent(/Verifique no servidor antes de qualquer outra ação/)
      expect(loadPendingPeriodClosingCommandMarker(FIXTURE_USER_ID, FIXTURE_COMPANY_ID)).not.toBeNull()
    })
  })
})
