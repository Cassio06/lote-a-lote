import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { AcquisitionsService } from './acquisitions/types'
import type {
  ActionResult,
  AuthChangeEvent,
  AuthService,
  AuthSessionUser,
  AuthorizedCompany,
  CompanyAccessResult,
} from './auth/types'
import { stockCsvFile } from './components/migration/migrationTestFixtures'
import {
  OPENING_SERVER_CONTEXT,
  cents,
  createFakeOpeningService,
  existingUnit,
  legacySale,
  operationalSale,
  type FakeOpeningService,
} from './components/migration/openingTestService'
import { resetAllPendingMigrationControllers } from './components/migration/pendingMigrationController'
import type { ExchangesService } from './exchanges/types'
import type { FinanceService } from './finance/types'
import type { InventoryService } from './inventory/types'
import { clearAllPendingMigrationCommandMarkers } from './migration'
import type { ReservationsService } from './reservations/types'
import type { SalesService } from './sales/types'
import { DARK_MEDIA_QUERY, THEME_STORAGE_KEY } from './theme/theme'

type User = ReturnType<typeof userEvent.setup>

const setupUser = () => userEvent.setup({ applyAccept: false })

function mockMatchMedia(initialMatches = false) {
  let matches = initialMatches
  const listeners = new Set<(event: MediaQueryListEvent) => void>()

  const mediaQueryList: MediaQueryList = {
    get matches() {
      return matches
    },
    media: DARK_MEDIA_QUERY,
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.add(listener as (event: MediaQueryListEvent) => void)
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.delete(listener as (event: MediaQueryListEvent) => void)
      }
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }

  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      ...mediaQueryList,
      media: query,
      get matches() {
        return query === DARK_MEDIA_QUERY ? matches : false
      },
    })),
  )

  return {
    setMatches(next: boolean) {
      matches = next
      const event = { matches: next, media: DARK_MEDIA_QUERY } as MediaQueryListEvent
      for (const listener of listeners) {
        listener(event)
      }
    },
  }
}

interface FakeAuthOptions {
  readonly initialUser?: AuthSessionUser | null
  readonly company?: AuthorizedCompany
}

function createFakeAuthService(options: FakeAuthOptions = {}) {
  let currentUser: AuthSessionUser | null = options.initialUser ?? {
    id: 'user-1',
    email: 'owner@exemplo.invalid',
  }
  let currentCompanyAccess: CompanyAccessResult = {
    status: 'authorized',
    company: options.company ?? {
      companyId: 'comp-1',
      companyName: 'Loja Teste MIG-03',
      role: 'owner',
      timezone: 'America/Sao_Paulo',
    },
  }
  const listeners = new Set<(event: AuthChangeEvent, user: AuthSessionUser | null) => void>()

  const signOutLocal = vi.fn(async () => {
    currentUser = null
    for (const listener of listeners) {
      listener('SIGNED_OUT', null)
    }
  })

  const signInWithPassword = vi.fn(async (email: string, password: string): Promise<ActionResult> => {
    if (password === 'SenhaSegura123!') {
      currentUser = { id: currentUser?.id ?? 'user-2', email }
      return { ok: true }
    }
    return { ok: false, message: 'Credenciais inválidas.' }
  })

  const service: AuthService = {
    getSessionUser: vi.fn(async () => currentUser),
    getAuthorizedCompany: vi.fn(async () => currentCompanyAccess),
    signInWithPassword,
    requestPasswordReset: vi.fn(async () => ({ ok: true as const })),
    completeRecovery: vi.fn(async () => ({ ok: true as const })),
    updatePassword: vi.fn(async () => ({ ok: true as const })),
    signOutLocal,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    rejectPublicSignUp() {
      throw new Error('Cadastro público desabilitado.')
    },
  }

  return {
    service,
    setCompanyAccess(next: CompanyAccessResult) {
      currentCompanyAccess = next
    },
    setNextUser(user: AuthSessionUser) {
      currentUser = user
    },
    spies: { signOutLocal, signInWithPassword },
  }
}

function createOperationalSpies() {
  const acquisitions = {
    listAcquisitions: vi.fn(),
    getAcquisitionDetail: vi.fn(),
    createAcquisition: vi.fn(),
    completeInitialCostAllocation: vi.fn(),
  } as unknown as AcquisitionsService

  const inventory = {
    queryInventory: vi.fn(),
    listOriginOptions: vi.fn(),
    getItemDetail: vi.fn(),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  } as unknown as InventoryService

  const finance = {
    queryOverview: vi.fn(),
    getObligationDetail: vi.fn(),
    createObligation: vi.fn(),
    recordSettlement: vi.fn(),
  } as unknown as FinanceService

  const reservations = {
    listReservations: vi.fn(),
    getReservationDetail: vi.fn(),
    createReservation: vi.fn(),
  } as unknown as ReservationsService

  const sales = {
    listSales: vi.fn(),
    getSaleDetail: vi.fn(),
    confirmSale: vi.fn(),
  } as unknown as SalesService

  const exchanges = {
    listExchanges: vi.fn(),
    getExchangeDetail: vi.fn(),
    confirmExchange: vi.fn(),
  } as unknown as ExchangesService

  return {
    acquisitions,
    inventory,
    finance,
    reservations,
    sales,
    exchanges,
    assertZeroCalls() {
      expect(acquisitions.listAcquisitions).not.toHaveBeenCalled()
      expect(acquisitions.createAcquisition).not.toHaveBeenCalled()
      expect(inventory.queryInventory).not.toHaveBeenCalled()
      expect(inventory.changeListedPrice).not.toHaveBeenCalled()
      expect(finance.queryOverview).not.toHaveBeenCalled()
      expect(finance.createObligation).not.toHaveBeenCalled()
      expect(reservations.listReservations).not.toHaveBeenCalled()
      expect(reservations.createReservation).not.toHaveBeenCalled()
      expect(sales.listSales).not.toHaveBeenCalled()
      expect(sales.confirmSale).not.toHaveBeenCalled()
      expect(exchanges.listExchanges).not.toHaveBeenCalled()
      expect(exchanges.confirmExchange).not.toHaveBeenCalled()
    },
  }
}

async function openOpeningFromAppHome(user: User, files: File[] = [stockCsvFile()], includeDdr5 = true) {
  await user.click(await screen.findByRole('button', { name: 'Importar planilhas' }))
  await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' })
  const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
  expect(fileInput).not.toBeNull()
  fireEvent.change(fileInput, { target: { files } })
  await user.click(await screen.findByRole('button', { name: /Avançar para o mapeamento/i }))
  await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
  await screen.findByRole('region', { name: /Prévia da aba/i })
  if (includeDdr5) {
    await user.click(
      screen.getByRole('checkbox', { name: /Incluir na revisão: linha 3 · Memória DDR5 32GB/i }),
    )
  }
  await user.click(screen.getByRole('button', { name: /5\. Abertura \(prévia\)/i }))
  await screen.findByRole('heading', { name: 'Data de referência e fonte' })
}

async function fillRequiredOpeningDraft(user: User, referenceDate = '2026-12-10') {
  fireEvent.change(screen.getByLabelText('Data de referência'), { target: { value: referenceDate } })
  await user.type(screen.getByLabelText('Descrição da fonte conferida'), 'Conferência sintética MIG-03')

  for (const select of screen.getAllByLabelText('Situação')) {
    if ((select as HTMLSelectElement).value === '') {
      await user.selectOptions(select, 'Disponível')
    }
  }

  for (const nature of ['Caixa', 'A receber', 'A pagar'] as const) {
    const group = within(screen.getByRole('group', { name: nature }))
    if (nature === 'A pagar') {
      await user.click(group.getByRole('radio', { name: 'Zero confirmado' }))
    } else {
      await user.click(group.getByRole('radio', { name: 'Informar valor' }))
      await user.type(group.getByLabelText(/^Valor de /), nature === 'Caixa' ? '2.500,00' : '800,00')
    }
    await user.click(group.getByRole('checkbox', { name: 'Conferi este saldo' }))
  }
}

async function runOpeningReview(user: User) {
  await user.click(screen.getByRole('button', { name: /Conferir a abertura|Conferir de novo/i }))
  await waitFor(() => expect(screen.queryByText(/Conferindo a abertura/)).toBeNull())
}

function unitCard(title: string, ordinal = 1): HTMLElement {
  const checkbox = screen.getByRole('checkbox', {
    name: new RegExp(`Incluir na abertura: ${title} · unidade ${ordinal} `),
  })
  return checkbox.closest('li')!
}

describe('App · integração MIG-03 (etapa 5 somente leitura)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    clearAllPendingMigrationCommandMarkers()
    resetAllPendingMigrationControllers()
    window.history.replaceState(null, '', '/')
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
    document.documentElement.style.colorScheme = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('desliga a etapa 5 quando migrationOpeningReviewServiceOverride é null (injeção explícita em testes)', async () => {
    mockMatchMedia(false)
    const user = setupUser()
    const fakeAuth = createFakeAuthService()
    const ops = createOperationalSpies()

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={ops.acquisitions}
        inventoryServiceOverride={ops.inventory}
        financeServiceOverride={ops.finance}
        reservationsServiceOverride={ops.reservations}
        salesServiceOverride={ops.sales}
        exchangesServiceOverride={ops.exchanges}
        migrationConfirmationServiceOverride={null}
        migrationOpeningReviewServiceOverride={null}
        configurationIssueOverride={null}
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Importar planilhas' }))
    await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' })
    const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [stockCsvFile()] } })
    await user.click(await screen.findByRole('button', { name: /Avançar para o mapeamento/i }))
    await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
    await screen.findByRole('region', { name: /Prévia da aba/i })

    expect(screen.queryByRole('button', { name: /5\. Abertura/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirmar abertura/i })).toBeNull()
    ops.assertZeroCalls()
  })

  it('executa a etapa 5 no App sem mutações operacionais, com sugestão sem vínculo automático, mês atravessado sem inferência de dia e isolamento por empresa', async () => {
    mockMatchMedia(false)
    const user = setupUser()
    const fakeAuth = createFakeAuthService()
    const ops = createOperationalSpies()
    const openingService: FakeOpeningService = createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingStockUnits: [
          existingUnit({
            itemId: 'item-comp1-aaaa',
            companyId: 'comp-1',
            title: 'RTX 4070 Sintética',
            condition: 'used',
            allocatedCostCents: null,
            entryDate: null,
          }),
          // Registro de outra empresa com mesmo título e condição: jamais pode vazar.
          existingUnit({
            itemId: 'item-outra-empresa',
            companyId: 'comp-other',
            title: 'RTX 4070 Sintética',
            condition: 'used',
            allocatedCostCents: cents(250_000),
            entryDate: '2026-10-01',
          }),
        ],
        existingLegacyRecords: [
          legacySale('leg-12-straddling', 2026, 12, 95_000, { companyId: 'comp-1' }),
          legacySale('leg-outra-empresa', 2026, 11, 180_000, { companyId: 'comp-other' }),
        ],
        operationalSales: [
          operationalSale({ saleId: 'sale-outra-empresa', companyId: 'comp-other' }),
        ],
      },
    })

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={ops.acquisitions}
        inventoryServiceOverride={ops.inventory}
        financeServiceOverride={ops.finance}
        reservationsServiceOverride={ops.reservations}
        salesServiceOverride={ops.sales}
        exchangesServiceOverride={ops.exchanges}
        migrationConfirmationServiceOverride={null}
        migrationOpeningReviewServiceOverride={openingService}
        configurationIssueOverride={null}
      />,
    )

    // Navegação inferior preserva exatamente 6 destinos; Importação abre pelo Início e pela lateral.
    const bottomNav = await screen.findByRole('navigation', { name: 'Navegação inferior' })
    expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)
    expect(within(bottomNav).queryByRole('button', { name: 'Importação' })).toBeNull()

    // Etapas 1 a 3 (MIG-01 local em memória) não podem chamar getOpeningState nem reviewOpening.
    await user.click(await screen.findByRole('button', { name: 'Importar planilhas' }))
    await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' })
    const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [stockCsvFile()] } })
    await user.click(await screen.findByRole('button', { name: /Avançar para o mapeamento/i }))
    await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
    await screen.findByRole('region', { name: /Prévia da aba/i })
    expect(openingService.calls.state).toHaveLength(0)
    expect(openingService.calls.review).toHaveLength(0)

    await user.click(
      screen.getByRole('checkbox', { name: /Incluir na revisão: linha 3 · Memória DDR5 32GB/i }),
    )
    await user.click(screen.getByRole('button', { name: /5\. Abertura \(prévia\)/i }))
    await screen.findByRole('heading', { name: 'Data de referência e fonte' })
    expect(openingService.calls.state).toEqual(['comp-1'])
    expect(screen.queryByRole('button', { name: /Confirmar/i })).toBeNull()

    await fillRequiredOpeningDraft(user, '2026-12-10')
    await runOpeningReview(user)

    // 1. Sugestões sem vínculo automático e sem vazamento de outra empresa.
    const sentInitial = openingService.calls.review.at(-1)!
    expect(sentInitial.companyId).toBe('comp-1')
    expect(sentInitial.stockUnits.every((unit) => unit.linkTargetItemId === null)).toBe(true)

    const rtx = within(unitCard('RTX 4070 Sintética'))
    expect(rtx.getByText('Confira as unidades parecidas')).toBeInTheDocument()
    const suggestionsList = rtx.getByRole('list', { name: 'Unidades parecidas' })
    expect(suggestionsList).toHaveTextContent('mesmo título e condição')
    expect(suggestionsList).toHaveTextContent('item-com')
    expect(suggestionsList).not.toHaveTextContent('item-out')
    expect(rtx.getByLabelText('O que fazer com esta unidade')).toHaveValue('create_physical_unit')

    // 2. Vínculo explícito separa estoque novo das unidades já registradas e não aplica valores da planilha.
    await user.selectOptions(
      rtx.getByLabelText('O que fazer com esta unidade'),
      'Vincular a unidade já registrada',
    )
    await user.selectOptions(
      rtx.getByLabelText('Vincular a qual unidade já registrada'),
      'item-comp1-aaaa',
    )

    // 3. Mês atravessado (12/2026 com data de referência 2026-12-10): sem inferência de dia e fora do consolidado.
    const straddlingGroup = within(screen.getByRole('group', { name: /Mês 12\/2026 · 1 registro\(s\)/ }))
    expect(
      straddlingGroup.getByText(/Só o mês é conhecido\. O sistema não deduz o lado do corte/i),
    ).toBeInTheDocument()
    expect(straddlingGroup.getByText('Fora do consolidado')).toBeInTheDocument()
    expect(straddlingGroup.getByText('Pendente')).toBeInTheDocument()

    await user.click(straddlingGroup.getByRole('radio', { name: 'Registrar conciliação explícita' }))
    await user.type(
      straddlingGroup.getByLabelText('Justificativa da conciliação'),
      'Conferido com extrato sintético sem inferir dia',
    )
    await user.click(straddlingGroup.getByRole('checkbox', { name: 'Atesto que conferi este mês' }))

    await runOpeningReview(user)

    const newStock = screen.getByRole('region', { name: 'Estoque novo (unidades a criar)' })
    expect(within(newStock).getByText('Unidades a criar').nextElementSibling).toHaveTextContent('2')
    const linkedStock = screen.getByRole('region', { name: 'Unidades vinculadas (já no estoque)' })
    expect(within(linkedStock).getByText('Unidades vinculadas').nextElementSibling).toHaveTextContent('1')
    expect(
      within(linkedStock).getByText('Custo atual desconhecido').nextElementSibling,
    ).toHaveTextContent('1')
    expect(
      within(linkedStock).getByRole('list', { name: /Diferenças entre a planilha e o item vinculado/ }),
    ).toHaveTextContent('Custo')

    const straddlingAfter = within(screen.getByRole('group', { name: /Mês 12\/2026 · 1 registro\(s\)/ }))
    expect(straddlingAfter.getByText('Conciliação registrada')).toBeInTheDocument()
    expect(straddlingAfter.getByText('Fora do consolidado')).toBeInTheDocument()

    const consolidated = screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' })
    expect(consolidated).toHaveTextContent('mês atravessado 1')
    expect(screen.queryByText(/leg-outr|sale-out/i)).toBeNull()

    // 4. Zero alterações/chamadas em estoque, vendas, caixa, obrigações, reservas e trocas.
    expect(screen.getByRole('list', { name: 'O que a abertura não faz' })).toHaveTextContent(
      'Não presume dívida liquidada',
    )
    ops.assertZeroCalls()
  })

  it('rotula contagens truncadas como limite inferior (“pelo menos N”) em estoque e sobreposição sem autorizar criação distinta', async () => {
    mockMatchMedia(false)
    const user = setupUser()
    const fakeAuth = createFakeAuthService()
    const openingService = createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingStockUnits: [existingUnit({ itemId: 'item-trunc-0001', companyId: 'comp-1' })],
        existingLegacyRecords: [
          legacySale('leg-trunc-0001', 2026, 11, 180_000, {
            companyId: 'comp-1',
            totalCostCents: cents(120_000),
          }),
        ],
        operationalSales: [operationalSale({ saleId: 'sale-trunc-0001', companyId: 'comp-1' })],
        lookupCoverage: { stock: 'partial_bounded', legacy: 'partial_bounded', operational: 'complete' },
      },
    })

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={null}
        migrationConfirmationServiceOverride={null}
        migrationOpeningReviewServiceOverride={openingService}
        configurationIssueOverride={null}
      />,
    )

    await openOpeningFromAppHome(user, [stockCsvFile()], false)
    await fillRequiredOpeningDraft(user, '2026-12-10')
    await runOpeningReview(user)

    const stockSuggestions = within(
      screen.getByRole('region', { name: /Unidades já registradas parecidas com/i }),
    )
    expect(
      stockSuggestions.getByText(/Já registradas e parecidas: pelo menos 1 \(mostrando 1\)/i),
    ).toBeInTheDocument()
    expect(stockSuggestions.queryByText(/parecidas: 1 /i)).toBeNull()

    const rtx = within(unitCard('RTX 4070 Sintética'))
    expect(rtx.getByText('Busca parcial: só vincular ou manter')).toBeInTheDocument()
    await user.selectOptions(rtx.getByLabelText('O que fazer com esta unidade'), 'Manter em revisão')
    expect(rtx.getByRole('option', { name: 'Criar como estoque novo' })).toBeDisabled()

    const overlapCoverageList = screen.getByRole('list', {
      name: 'Cobertura da busca por linha legada',
    })
    expect(overlapCoverageList).toHaveTextContent('pelo menos 1 candidato(s)')
    expect(overlapCoverageList).toHaveTextContent('Busca parcial')

    const legacyGroup = within(screen.getByRole('group', { name: /Venda legada leg-trun/i }))
    await user.click(legacyGroup.getByRole('checkbox', { name: /Conferi os 1 par/i }))
    expect(legacyGroup.getByRole('radio', { name: /São ocorrências distintas/i })).toBeDisabled()
  })

  it('exercita carregamento, erro recuperável, conferência cancelada, saída/retorno de seção e tema claro/escuro', async () => {
    mockMatchMedia(false)
    const user = setupUser()
    const fakeAuth = createFakeAuthService()
    const openingService = createFakeOpeningService()

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={null}
        migrationConfirmationServiceOverride={null}
        migrationOpeningReviewServiceOverride={openingService}
        configurationIssueOverride={null}
      />,
    )

    // Aguarda a sessão autenticada no Início e troca o tema para Escuro antes de abrir a Importação.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Loja Teste MIG-03' }),
    ).toBeInTheDocument()
    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(themeGroup).getByRole('button', { name: 'Escuro' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    // Carregamento inicial de getOpeningState bloqueia conferência até responder.
    const heldState = openingService.holdNextState()
    await openOpeningFromAppHome(user, [stockCsvFile()], false)
    expect(
      screen.getByText('Consultando a abertura vigente da empresa...', { selector: 'p[role="status"]' }),
    ).toBeInTheDocument()
    await fillRequiredOpeningDraft(user, '2026-12-10')
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()

    heldState.release()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeEnabled(),
    )

    // Erro recuperável em reviewOpening exibe alerta acionável sem derrubar a tela.
    openingService.failNextReview('network', 'Falha sintética de rede na conferência.')
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Falha sintética de rede na conferência.',
    )

    // Carregamento + cancelamento de conferência descarta resultado tardio.
    const heldReview = openingService.holdNextReview()
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(
      await screen.findByText(/Conferindo a abertura no servidor\. Nada é gravado nesta etapa\./i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Conferindo a abertura/i })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Cancelar conferência' }))
    expect(screen.getByText(/um resultado que chegue depois é descartado/i)).toBeInTheDocument()

    heldReview.release()
    await waitFor(() => expect(openingService.calls.review).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(screen.queryByText('Resultado da conferência')).toBeNull()

    // Voltar à prévia (dentro do importador) e retornar à etapa 5 preserva o rascunho.
    await user.click(screen.getByRole('button', { name: 'Voltar à prévia' }))
    await screen.findByRole('region', { name: /Prévia da aba/i })
    await user.click(screen.getByRole('button', { name: /5\. Abertura \(prévia\)/i }))
    expect(await screen.findByLabelText('Data de referência')).toHaveValue('2026-12-10')

    // Saída da seção Importação para Aparência durante conferência em voo, troca de tema e retorno.
    const heldWhileLeaving = openingService.holdNextReview()
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    await screen.findByText(/Conferindo a abertura no servidor/i)

    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNav).getByRole('button', { name: 'Aparência' }))
    expect(await screen.findByRole('heading', { level: 1, name: /^Aparência$/i })).toBeInTheDocument()

    // Resposta tardia após sair da seção é descartada sem erro.
    heldWhileLeaving.release()
    await new Promise((resolve) => setTimeout(resolve, 25))

    // Alterna tema para Claro na tela de Aparência e retorna à Importação com estado limpo.
    const appearanceThemeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(appearanceThemeGroup).getByRole('button', { name: 'Claro' }))
    expect(document.documentElement.dataset.theme).toBe('light')

    openingService.failNextState('network', 'Erro temporário ao voltar para abertura.')
    await user.click(within(mainNav).getByRole('button', { name: 'Importação' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Nenhum arquivo na sessão ainda/i)).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('light')

    // Ao entrar na etapa 5 após o retorno, recupera do erro de getOpeningState com "Tentar de novo".
    const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [stockCsvFile()] } })
    await user.click(await screen.findByRole('button', { name: /Avançar para o mapeamento/i }))
    await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
    await screen.findByRole('region', { name: /Prévia da aba/i })
    await user.click(screen.getByRole('button', { name: /5\. Abertura \(prévia\)/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Erro temporário ao voltar para abertura.',
    )
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('isola sessão e empresa no logout, na troca de empresa e quando a conferência devolve session_expired', async () => {
    mockMatchMedia(false)
    const user = setupUser()
    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-alfa', email: 'alfa@exemplo.invalid' },
      company: {
        companyId: 'comp-alfa',
        companyName: 'Empresa Alfa MIG-03',
        role: 'owner',
        timezone: 'America/Sao_Paulo',
      },
    })
    const openingService = createFakeOpeningService()

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={null}
        migrationConfirmationServiceOverride={null}
        migrationOpeningReviewServiceOverride={openingService}
        configurationIssueOverride={null}
      />,
    )

    await openOpeningFromAppHome(user, [stockCsvFile()], false)
    await fillRequiredOpeningDraft(user, '2026-12-10')
    expect(openingService.calls.state).toEqual(['comp-alfa'])

    // Inicia conferência e faz logout antes da resposta chegar.
    const heldAlfa = openingService.holdNextReview()
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    await screen.findByText(/Conferindo a abertura no servidor/i)

    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(
      await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i }),
    ).toBeInTheDocument()

    // Resposta tardia da Empresa Alfa não vaza para o login nem para a Empresa Beta.
    heldAlfa.release()
    await new Promise((resolve) => setTimeout(resolve, 25))

    fakeAuth.setNextUser({ id: 'user-beta', email: 'beta@exemplo.invalid' })
    fakeAuth.setCompanyAccess({
      status: 'authorized',
      company: {
        companyId: 'comp-beta',
        companyName: 'Empresa Beta MIG-03',
        role: 'owner',
        timezone: 'America/Sao_Paulo',
      },
    })

    await user.type(screen.getByLabelText('E-mail'), 'beta@exemplo.invalid')
    await user.type(screen.getByLabelText('Senha'), 'SenhaSegura123!')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Empresa Beta MIG-03' })).toBeInTheDocument()

    await openOpeningFromAppHome(user, [stockCsvFile()], false)
    expect(openingService.calls.state).toEqual(['comp-alfa', 'comp-beta'])
    expect(screen.getByLabelText('Data de referência')).toHaveValue('')

    // session_expired durante conferência encerra sessão no App e retorna ao login.
    await fillRequiredOpeningDraft(user, '2026-12-10')
    openingService.failNextReview('session_expired', 'Sessão expirada.')
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i }),
    ).toBeInTheDocument()
    expect(fakeAuth.spies.signOutLocal).toHaveBeenCalledTimes(2)
    // A saída por expiração no meio do uso explica o motivo na tela de entrada.
    expect(screen.getByRole('status')).toHaveTextContent('Sua sessão expirou. Entre novamente para continuar.')
  })
})
