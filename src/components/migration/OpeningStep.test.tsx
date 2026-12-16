import { ToastProvider } from '../ui/Toast'
import { fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPENING_CONTRACT_VERSION, OPENING_LIMITS, parseBrowserMigrationBatch } from '../../migration'
import { MigrationSection } from './MigrationSection'
import { csvFile, csvText, salesCsvFile, STOCK_HEADER, stockCsvFile } from './migrationTestFixtures'
import {
  OPENING_SERVER_CONTEXT,
  cents,
  createFakeOpeningService,
  existingUnit,
  legacySale,
  operationalSale,
  type FakeOpeningService,
} from './openingTestService'
import { resetAllPendingMigrationControllers } from './pendingMigrationController'
import type { OpeningReadService } from './useOpeningSession'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

type User = ReturnType<typeof userEvent.setup>

const setup = () => userEvent.setup({ applyAccept: false })

function renderSection(
  service: OpeningReadService | null,
  extra: { onSessionExpired?: () => void; initialStep?: 'opening' } = {},
) {
  return render(
    <MigrationSection
      userId="user-1"
      companyId="comp-1"
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
      openingService={service ?? undefined}
      initialStep={extra.initialStep}
      onSessionExpired={extra.onSessionExpired}
    />,
  )
}

async function openOpening(user: User, files: File[] = [stockCsvFile()], includeDdr5 = true, expectForm = true) {
  await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), files)
  const mapping = await screen.findByRole('button', { name: /Avançar para o mapeamento/ })
  await waitFor(() => expect(mapping).toBeEnabled())
  await user.click(mapping)
  const preview = await screen.findByRole('button', { name: 'Gerar prévia (não grava nada)' })
  await waitFor(() => expect(preview).toBeEnabled())
  await user.click(preview)
  await screen.findByRole('region', { name: /Prévia da aba/ })
  if (includeDdr5) {
    await user.click(screen.getByRole('checkbox', { name: /Incluir na revisão: linha 3 · Memória DDR5 32GB/ }))
  }
  await user.click(screen.getByRole('button', { name: /5\. Estoque e saldos iniciais \(só prévia\)/ }))
  if (expectForm) {
    await screen.findByRole('heading', { name: 'Data de referência e fonte' })
  }
}

function setDate(value: string) {
  fireEvent.change(screen.getByLabelText('Data de referência'), { target: { value } })
}

async function fillCutoff(user: User, date = '2026-12-10') {
  setDate(date)
  await user.type(screen.getByLabelText('Descrição da fonte conferida'), 'Conferência sintética')
}

async function fillBalances(user: User, modes: Partial<Record<'Caixa' | 'A receber' | 'A pagar', 'declared' | 'zero' | 'unknown'>> = {}) {
  for (const nature of ['Caixa', 'A receber', 'A pagar'] as const) {
    const group = within(screen.getByRole('group', { name: nature }))
    const mode = modes[nature] ?? (nature === 'A pagar' ? 'zero' : 'declared')
    if (mode === 'declared') {
      await user.click(group.getByRole('radio', { name: 'Informar valor' }))
      await user.type(group.getByLabelText(/^Valor de /), nature === 'Caixa' ? '2.500,00' : '800,00')
    } else if (mode === 'zero') {
      await user.click(group.getByRole('radio', { name: 'Zero confirmado' }))
    } else {
      await user.click(group.getByRole('radio', { name: 'Não sei o valor' }))
    }
    await user.click(group.getByRole('checkbox', { name: 'Conferi este saldo' }))
  }
}

/** Torna válidas as duas unidades do estoque sintético: custo e data da segunda ficam desconhecidos. */
async function completeUnits(user: User) {
  for (const select of screen.getAllByLabelText('Situação')) {
    if ((select as HTMLSelectElement).value === '') {
      await user.selectOptions(select, 'Disponível')
    }
  }
}

function unitItem(title: string, ordinal = 1): HTMLElement {
  const box = screen.getByRole('checkbox', { name: new RegExp(`Incluir na abertura: ${title} · unidade ${ordinal} `) })
  return box.closest('tr')!
}

async function runReview(user: User) {
  await user.click(screen.getByRole('button', { name: /Conferir a abertura|Conferir de novo/ }))
  await waitFor(() => expect(screen.queryByText(/Conferindo a abertura/)).toBeNull())
}

function lastReview(service: FakeOpeningService) {
  const call = service.calls.review.at(-1)
  if (!call) {
    throw new Error('nenhuma conferência')
  }
  return call
}

let service: FakeOpeningService

beforeEach(() => {
  sessionStorage.clear()
  service = createFakeOpeningService()
})

afterEach(() => {
  resetAllPendingMigrationControllers()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('MIG-03 · etapa de preparação da abertura', () => {
  it('só oferece a abertura quando o serviço de leitura é injetado e não oferece confirmação', async () => {
    const user = setup()
    const { unmount } = renderSection(null)
    await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), [stockCsvFile()])
    await screen.findByRole('button', { name: /Avançar para o mapeamento/ })
    expect(screen.queryByRole('button', { name: /5\. Estoque e saldos iniciais/ })).toBeNull()
    unmount()

    renderSection(service)
    await openOpening(user)
    expect(screen.queryByRole('button', { name: /Confirmar/ })).toBeNull()
    const status = screen.getByRole('list', { name: 'Estado da abertura' })
    expect(within(status).getByText('Indisponível nesta prévia')).toBeInTheDocument()
    expect(service.calls.review).toHaveLength(0)
  })

  it('expande a quantidade em unidades, preserva o original e nunca converte ausência em zero', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)

    expect(screen.getAllByRole('checkbox', { name: /Incluir na abertura:/ })).toHaveLength(3)
    const ddr = within(unitItem('Memória DDR5 32GB', 2))
    expect(ddr.getAllByText('Original da planilha:')[0]!.closest('p')).toHaveTextContent('quantidade “2”')
    expect(ddr.getByRole('radio', { name: 'Custo desconhecido' })).toBeChecked()
    expect(ddr.getByRole('radio', { name: 'Não sei a data' })).toBeChecked()
    expect(ddr.getByLabelText('Número de série (só se informado)')).toHaveValue('')

    const rtx = within(unitItem('RTX 4070 Sintética'))
    expect(rtx.getByRole('radio', { name: 'Custo conhecido' })).toBeChecked()
    expect(rtx.getByLabelText('Valor do custo')).toHaveValue('2.800,00')
    expect(rtx.getByLabelText('Dia da entrada')).toHaveValue('2026-11-15')
  })

  it('exige data de referência explícita e bloqueia a conferência sem ela', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    expect(screen.getAllByText('Informe a data de referência. Ela nunca é presumida.').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Data de referência')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()

    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeEnabled()
  })

  it('distingue custo desconhecido, zero confirmado e valor declarado no envio', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    await user.click(rtx.getByRole('radio', { name: 'Custo zero' }))
    expect(rtx.getByText(/Confirme que o custo desta unidade é realmente zero/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()
    await user.click(rtx.getByRole('checkbox', { name: 'Confirmo que o custo desta unidade é zero' }))
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeEnabled()

    await runReview(user)
    const sent = lastReview(service)
    const costs = Object.fromEntries(sent.stockUnits.map((unit) => [unit.unitKey, unit.unitCost.kind]))
    expect(Object.values(costs).sort()).toEqual(['confirmed_zero', 'unknown', 'unknown'])
    expect(sent.stockUnits.every((unit) => unit.provenance !== null && unit.origin.kind === 'spreadsheet_row')).toBe(true)
    expect(sent.stockUnits.filter((unit) => unit.entryDate.precision === 'unknown')).toHaveLength(2)
  })

  it('bloqueia custo declarado vazio ou zero sem converter em zero', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    const cost = rtx.getByLabelText('Valor do custo')
    await user.clear(cost)
    expect(rtx.getByText(/Vazio nunca vira zero/)).toBeInTheDocument()
    expect(cost).toHaveAttribute('aria-invalid', 'true')
    await user.type(cost, '0,00')
    expect(rtx.getByText(/Zero precisa ser confirmado/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()
  })

  it('mostra saldos ausentes, desconhecidos e zero confirmado como estados distintos', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    // Nada informado: a conferência é permitida, mas o servidor aponta as três naturezas como ausentes.
    await runReview(user)
    const summary = screen.getByRole('region', { name: 'Saldos conferidos' })
    expect(within(summary).getAllByText('Não informado')).toHaveLength(3)
    expect(lastReview(service).balances).toHaveLength(0)
    expect(screen.getByText('Estado e dependências').closest('fieldset')).toHaveTextContent('Vigente, com bloqueios')

    await fillBalances(user, { Caixa: 'declared', 'A receber': 'unknown', 'A pagar': 'zero' })
    await runReview(user)
    const result = screen.getByRole('region', { name: 'Saldos conferidos' })
    expect(within(result).getByText('Desconhecido')).toBeInTheDocument()
    expect(within(result).getByText('Zero confirmado')).toBeInTheDocument()
    expect(within(result).getByText('R$ 2.500,00')).toBeInTheDocument()
    const sent = lastReview(service).balances
    expect(sent.map((balance) => balance.amount.kind).sort()).toEqual(['confirmed_zero', 'declared', 'unknown'])
  })

  it('confere com sucesso e mostra estoque novo, pendências e dependências com copy curta', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const stock = screen.getByRole('region', { name: 'Estoque novo (unidades a criar)' })
    expect(within(stock).getByText('Unidades a criar').nextElementSibling).toHaveTextContent('3')
    expect(within(stock).getByText('Custo conhecido (soma)').nextElementSibling).toHaveTextContent('R$ 2.800,00')
    expect(within(stock).getByText('Custo desconhecido').nextElementSibling).toHaveTextContent('2')
    expect(within(stock).getByText('Entram em idade e giro').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByRole('list', { name: 'Pendências da abertura' })).toHaveTextContent('Custo desconhecido')
    expect(screen.getByRole('list', { name: 'Decisões em aberto' }).children.length).toBeGreaterThan(5)
    expect(screen.getByRole('list', { name: 'O que a abertura não faz' })).toHaveTextContent('Não presume dívida liquidada')
    expect(screen.getByText('Estado e dependências').closest('fieldset')).toHaveTextContent('Confirmação da abertura:Indisponível nesta prévia')
    expect(OPENING_CONTRACT_VERSION).toBe('mig-03-contract.v4')
  })
})

describe('MIG-03 · vínculo, estoque novo e cobertura da busca', () => {
  function withExisting(overrides = {}) {
    return createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingStockUnits: [existingUnit(overrides)],
      },
    })
  }

  it('lista unidades parecidas e exige a ciência antes de criar como estoque novo', async () => {
    service = withExisting()
    const user = setup()
    renderSection(service)
    await openOpening(user, [stockCsvFile()], false)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    expect(rtx.getByText('Confira as unidades parecidas')).toBeInTheDocument()
    expect(rtx.getByRole('list', { name: 'Unidades parecidas' })).toHaveTextContent('mesmo título e condição')
    await user.click(rtx.getByRole('checkbox', { name: /Conferi as 1 unidade/ }))
    await runReview(user)
    expect(within(unitItem('RTX 4070 Sintética')).getByText('Pronta para criar')).toBeInTheDocument()
    expect(lastReview(service).stockUnits[0]?.acknowledgedSuggestionItemIds).toEqual(['item-0000-aaaa'])
  })

  it('separa vínculo de estoque novo e mostra as diferenças sem aplicar valores da planilha', async () => {
    service = withExisting()
    const user = setup()
    renderSection(service)
    await openOpening(user, [stockCsvFile()], false)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    await user.selectOptions(rtx.getByLabelText('O que fazer com esta unidade'), 'Vincular a unidade já registrada')
    await user.selectOptions(rtx.getByLabelText('Vincular a qual unidade já registrada'), 'item-0000-aaaa')
    await runReview(user)

    const created = screen.getByRole('region', { name: 'Estoque novo (unidades a criar)' })
    expect(within(created).getByText('Unidades a criar').nextElementSibling).toHaveTextContent('0')
    expect(within(created).getByText('Custo conhecido (soma)').nextElementSibling).toHaveTextContent('R$ 0,00')
    const linked = screen.getByRole('region', { name: 'Unidades vinculadas (já no estoque)' })
    expect(within(linked).getByText('Unidades vinculadas').nextElementSibling).toHaveTextContent('1')
    expect(within(linked).getByText('Custo atual desconhecido').nextElementSibling).toHaveTextContent('1')
    expect(within(linked).getByText(/não entram como estoque novo/)).toBeInTheDocument()
    const differences = within(linked).getByRole('list', { name: /Diferenças entre a planilha e o item vinculado/ })
    expect(differences).toHaveTextContent('Custo')
    expect(lastReview(service).stockUnits[0]?.linkTargetItemId).toBe('item-0000-aaaa')
  })

  it('com busca parcial, bloqueia criar como estoque novo e oferece vincular ou manter em revisão', async () => {
    service = createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingStockUnits: [existingUnit()],
        lookupCoverage: { stock: 'partial_bounded', legacy: 'complete', operational: 'complete' },
      },
    })
    const user = setup()
    renderSection(service)
    await openOpening(user, [stockCsvFile()], false)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    expect(rtx.getByText('Busca parcial: só vincular ou manter')).toBeInTheDocument()
    expect(rtx.getByText(/Criar como estoque novo fica indisponível/)).toBeInTheDocument()
    expect(rtx.getByRole('option', { name: 'Vincular a unidade já registrada' })).toBeEnabled()
    expect(rtx.getByRole('option', { name: 'Manter em revisão' })).toBeEnabled()
    // Ao sair de "criar", a opção não pode ser retomada enquanto a busca for parcial.
    await user.selectOptions(rtx.getByLabelText('O que fazer com esta unidade'), 'Manter em revisão')
    expect(rtx.getByRole('option', { name: 'Criar como estoque novo' })).toBeDisabled()
  })

  it('com busca não feita, a ausência de candidatos não vale como evidência', async () => {
    service = createFakeOpeningService({ context: { ...OPENING_SERVER_CONTEXT, lookupCoverage: undefined } })
    const user = setup()
    renderSection(service)
    await openOpening(user, [stockCsvFile()], false)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const rtx = within(unitItem('RTX 4070 Sintética'))
    expect(rtx.getAllByText(/Busca não feita/).length).toBeGreaterThan(0)
    expect(rtx.getByText('Busca parcial: só vincular ou manter')).toBeInTheDocument()
    await user.selectOptions(rtx.getByLabelText('O que fazer com esta unidade'), 'Manter em revisão')
    expect(rtx.getByRole('option', { name: 'Criar como estoque novo' })).toBeDisabled()
    expect(rtx.getByRole('option', { name: 'Vincular a unidade já registrada' })).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' })).toHaveTextContent('Busca não feita')
  })
})

describe('MIG-03 · sobreposição e mês atravessado', () => {
  function overlapService(coverageLegacy: 'complete' | 'partial_bounded' = 'complete') {
    return createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingLegacyRecords: [legacySale('leg-0001-xxxx', 2026, 11, 180_000, { totalCostCents: cents(120_000) })],
        operationalSales: [operationalSale({ saleId: 'sale-0001-yyyy' })],
        lookupCoverage: { stock: 'complete', legacy: coverageLegacy, operational: 'complete' },
      },
    })
  }

  async function reviewed(user: User, svc: FakeOpeningService) {
    renderSection(svc)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)
  }

  it('só permite decidir depois de conferir todos os pares e envia a ciência por linha legada', async () => {
    service = overlapService()
    const user = setup()
    await reviewed(user, service)

    const group = within(screen.getByRole('group', { name: /Venda legada leg-0001/ }))
    const pair = group.getByRole('radio', { name: /É o mesmo fato/ })
    expect(pair).toBeDisabled()
    expect(group.getByText('Confira os pares da linha para decidir.')).toBeInTheDocument()
    await user.click(group.getByRole('checkbox', { name: /Conferi os 1 par/ }))
    await user.click(group.getByRole('radio', { name: /É o mesmo fato/ }))
    await runReview(user)

    const sent = lastReview(service).overlapDecisions
    expect(sent).toHaveLength(1)
    expect(sent[0]?.decision).toBe('link_same_fact')
    expect(sent[0]?.acknowledgedPairKeys).toEqual([sent[0]?.pairKey])
    const preview = screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' })
    expect(within(preview).getByText('Vinculados (contados uma vez)').nextElementSibling).toHaveTextContent('1')
  })

  it('par com custo não informado é rotulado à parte de “valores diferentes” e avisa que vincular bloqueia o mês', async () => {
    service = createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingLegacyRecords: [
          legacySale('leg-0001-xxxx', 2026, 11, 180_000, { unitCostCents: null, totalCostCents: null }),
        ],
        operationalSales: [operationalSale({ saleId: 'sale-0001-yyyy' })],
        lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
      },
    })
    const user = setup()
    await reviewed(user, service)

    const group = within(screen.getByRole('group', { name: /Venda legada leg-0001/ }))
    expect(group.getByText('Custo não informado')).toBeInTheDocument()
    expect(group.queryByText('Valores diferentes')).toBeNull()
    expect(group.queryByText('Valores iguais')).toBeNull()
    expect(group.getByText(/vincular este par bloqueia o mês no consolidado/)).toBeInTheDocument()
    await user.click(group.getByRole('checkbox', { name: /Conferi os 1 par/ }))
    await user.click(group.getByRole('radio', { name: /É o mesmo fato/ }))
    expect(group.getByText(/Vinculado com custo não informado em um dos lados: o mês fica bloqueado no consolidado/)).toBeInTheDocument()
    await runReview(user)
    const preview = screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' })
    expect(within(preview).queryByText('Vinculados (contados uma vez)')?.nextElementSibling).toHaveTextContent('0')
  })

  it('com busca parcial da linha legada, não aceita “ocorrências distintas” e avisa a lacuna', async () => {
    service = overlapService('partial_bounded')
    const user = setup()
    await reviewed(user, service)

    expect(screen.getByText(/ficam fora da prévia de abertura e não aceitam “ocorrências distintas”/)).toBeInTheDocument()
    const group = within(screen.getByRole('group', { name: /Venda legada leg-0001/ }))
    await user.click(group.getByRole('checkbox', { name: /Conferi os 1 par/ }))
    expect(group.getByRole('radio', { name: /São ocorrências distintas/ })).toBeDisabled()
    expect(group.getByRole('radio', { name: /Manter sem conciliação/ })).toBeEnabled()
    expect(screen.getByRole('list', { name: 'Pendências da abertura' })).toHaveTextContent('Busca de sobreposição incompleta')
  })

  it('desfaz a decisão quando a ciência é retirada e quando os candidatos mudam entre conferências', async () => {
    service = overlapService()
    const user = setup()
    await reviewed(user, service)
    const group = () => within(screen.getByRole('group', { name: /Venda legada leg-0001/ }))
    await user.click(group().getByRole('checkbox', { name: /Conferi os 1 par/ }))
    await user.click(group().getByRole('radio', { name: /Manter sem conciliação/ }))
    await user.click(group().getByRole('checkbox', { name: /Conferi os 1 par/ }))
    expect(group().getByRole('radio', { name: /Manter sem conciliação/ })).not.toBeChecked()

    await user.click(group().getByRole('checkbox', { name: /Conferi os 1 par/ }))
    await user.click(group().getByRole('radio', { name: /É o mesmo fato/ }))
    // O servidor passa a ver um segundo candidato: a ciência dada ao conjunto antigo não vale.
    service.context = {
      ...service.context,
      operationalSales: [operationalSale({ saleId: 'sale-0001-yyyy' }), operationalSale({ saleId: 'sale-0002-zzzz' })],
    }
    await runReview(user)
    await waitFor(() => expect(screen.getByRole('list', { name: 'Decisões desfeitas' })).toBeInTheDocument())
    expect(screen.getByRole('list', { name: 'Decisões desfeitas' })).toHaveTextContent('Decisão de sobreposição')
    expect(within(screen.getByRole('group', { name: /Venda legada leg-0001/ })).getByRole('checkbox', { name: /Conferi os 2 par/ })).not.toBeChecked()
  })

  it('registra mês atravessado só com atestação e justificativa e identifica a transição', async () => {
    service = createFakeOpeningService({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingLegacyRecords: [legacySale('leg-0009-mmmm', 2026, 12, 90_000)],
      },
    })
    const user = setup()
    await reviewed(user, service)

    const month = within(screen.getByRole('group', { name: /Mês 12\/2026/ }))
    expect(month.getByText('Mês de transição')).toBeInTheDocument()
    expect(month.getByText('Pendente')).toBeInTheDocument()
    await user.click(month.getByRole('radio', { name: 'Registrar conciliação explícita' }))
    expect(month.getByText('Informe a justificativa e marque a atestação.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Conferir/ })).toBeDisabled()
    await user.type(month.getByLabelText('Justificativa da conciliação'), 'Conferido com o extrato sintético')
    await user.click(month.getByRole('checkbox', { name: 'Atesto que conferi este mês' }))
    await runReview(user)

    const sent = lastReview(service).straddlingMonthDecisions
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ competenceYear: 2026, competenceMonth: 12 })
    expect(sent[0]?.decision).toMatchObject({ kind: 'explicit_reconciliation', userConfirmed: true })
    expect(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' })).toHaveTextContent('mês atravessado 1')
  })
})

describe('MIG-03 · resultados obsoletos, falhas e estados vazios', () => {
  async function ready(user: User, svc = service) {
    renderSection(svc)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
  }

  it('marca a conferência como antiga depois de qualquer edição e permite refazer', async () => {
    const user = setup()
    await ready(user)
    await runReview(user)
    expect(screen.getByText('Estado e dependências').closest('fieldset')).toHaveTextContent('Vigente')

    await user.type(within(unitItem('RTX 4070 Sintética')).getByLabelText('Número de série (só se informado)'), 'SN-1')
    await waitFor(() => expect(screen.getByText('A conferência não vale mais.')).toBeInTheDocument())
    expect(screen.getByText('Resultado da conferência anterior')).toBeInTheDocument()
    expect(within(unitItem('RTX 4070 Sintética')).getByText('Conferência anterior')).toBeInTheDocument()
    expect(screen.getByText('Estado e dependências').closest('fieldset')).toHaveTextContent('Antiga')

    await runReview(user)
    expect(screen.queryByText('A conferência não vale mais.')).toBeNull()
    expect(screen.getByText('Resultado da conferência')).toBeInTheDocument()
  })

  it('descarta o resultado tardio de uma conferência cancelada e de uma substituída', async () => {
    const user = setup()
    await ready(user)
    const held = service.holdNextReview()
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(await screen.findByText(/Conferindo a abertura no servidor/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Conferindo a abertura/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancelar conferência' }))
    expect(screen.getByText(/um resultado que chegue depois é descartado/)).toBeInTheDocument()
    held.release()
    await waitFor(() => expect(service.calls.review).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('Resultado da conferência')).toBeNull()

    // Nova conferência vigente: só o resultado dela aparece.
    await runReview(user)
    expect(screen.getByText('Resultado da conferência')).toBeInTheDocument()
    expect(service.calls.review).toHaveLength(2)
  })

  it('mostra erro de conferência acionável e não derruba a tela quando o serviço lança', async () => {
    const user = setup()
    await ready(user)
    service.failNextReview('validation', 'A conferência recusou o lote sintético.')
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('A conferência recusou o lote sintético.')

    service.throwNextReview()
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('só lê dados: nada foi gravado')
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeEnabled()
  })

  it('encerra a sessão quando a conferência devolve session_expired', async () => {
    const onSessionExpired = vi.fn()
    const user = setup()
    renderSection(service, { onSessionExpired })
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    service.failNextReview('session_expired', 'expirou')
    await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('mostra carregamento da abertura vigente e bloqueia a conferência até responder', async () => {
    const held = service.holdNextState()
    const user = setup()
    renderSection(service)
    await openOpening(user)
    expect(screen.getByText('Consultando a abertura vigente da empresa...', { selector: 'p[role="status"]' })).toBeInTheDocument()
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()
    held.release()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeEnabled())
  })

  it('mostra erro ao consultar a abertura vigente e permite tentar de novo', async () => {
    service.failNextState('network', 'Sem conexão sintética.')
    const user = setup()
    renderSection(service)
    await openOpening(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão sintética.')
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(service.calls.state).toHaveLength(2)
  })

  it('com abertura já confirmada, só consulta e não permite conferir', async () => {
    const state = {
      contractVersion: OPENING_CONTRACT_VERSION,
      opening: {
        openingId: 'op-1',
        cutoff: {
          companyId: 'comp-1',
          referenceDate: '2026-11-30',
          sourceKind: 'spreadsheet_conference' as const,
          sourceDescription: 'sintética',
          confirmedByUserId: 'user-1',
          confirmedAt: '2026-12-01T10:00:00.000Z',
          serverTimezone: 'America/Sao_Paulo',
        },
      },
      effectSummary: null,
      pendingItems: [],
      consolidated: null,
      persisted: null,
    }
    const user = setup()
    renderSection(createFakeOpeningService({ state }))
    await openOpening(user)
    expect(await screen.findByRole('region', { name: 'Abertura vigente' })).toHaveTextContent('2026-11-30')
    expect(screen.getByText(/Esta empresa já tem abertura confirmada/, { selector: 'p.text-xs' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Conferir a abertura' })).toBeDisabled()
  })

  it('sem aba de estoque na prévia, explica o vazio e volta à prévia', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user, [salesCsvFile()], false, false)
    expect(screen.queryByRole('heading', { name: 'Data de referência e fonte' })).toBeNull()
    expect(screen.getByText(/Nenhuma aba de estoque inicial na prévia/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar à prévia' }))
    expect(await screen.findByRole('region', { name: /Prévia da aba/ })).toBeInTheDocument()
  })

  it('filtra e pagina muitas unidades sem perder o contexto', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `Peça sintética ${String(i + 1).padStart(2, '0')};1;100,00;150,00;GPU;Usado;Disponível;10/11/2026`)
    const user = setup()
    renderSection(service)
    await openOpening(user, [csvFile('estoque_grande.csv', csvText(STOCK_HEADER, rows))], false)
    expect(screen.getByText('Mostrando 1 a 10 de 12 unidade(s).')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    expect(screen.getByText('Mostrando 11 a 12 de 12 unidade(s).')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Buscar por produto ou número da linha'), '03')
    expect(screen.getByText('Mostrando 1 a 1 de 1 unidade(s).')).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox', { name: /Incluir na abertura:/ })).toHaveLength(1)
  })

  it('permite operar os controles principais só pelo teclado', async () => {
    const user = setup()
    renderSection(service)
    await openOpening(user)
    const rtx = within(unitItem('RTX 4070 Sintética'))
    const known = rtx.getByRole('radio', { name: 'Custo conhecido' })
    known.focus()
    await user.keyboard('{ArrowDown}')
    expect(rtx.getByRole('radio', { name: 'Custo zero' })).toBeChecked()
    await user.keyboard('{ArrowDown}')
    expect(rtx.getByRole('radio', { name: 'Custo desconhecido' })).toBeChecked()
    const selected = screen.getByRole('checkbox', { name: /Incluir na abertura: RTX 4070 Sintética · unidade 1 / })
    selected.focus()
    await user.keyboard(' ')
    expect(selected).not.toBeChecked()
    expect(rtx.queryByRole('radio', { name: 'Custo conhecido' })).toBeNull()
    expect(rtx.getByText(/Fora da abertura/)).toBeInTheDocument()
  })
})

describe('MIG-03 v3 · contagem exata, limite inferior e agregados do histórico', () => {
  async function reviewedWith(context: Parameters<typeof createFakeOpeningService>[0], includeDdr5 = false) {
    service = createFakeOpeningService(context)
    const user = setup()
    renderSection(service)
    await openOpening(user, [stockCsvFile()], includeDdr5)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)
    return user
  }

  it('mostra a contagem exata de unidades parecidas quando a busca é completa', async () => {
    await reviewedWith({ context: { ...OPENING_SERVER_CONTEXT, existingStockUnits: [existingUnit()] } })
    const section = within(screen.getByRole('region', { name: /Unidades já registradas parecidas com/ }))
    expect(section.getByText(/Já registradas e parecidas: 1 · Busca completa/)).toBeInTheDocument()
    expect(section.queryByText(/pelo menos/)).toBeNull()
  })

  it('apresenta busca parcial como “pelo menos N”, nunca como total exato', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingStockUnits: [existingUnit()],
        lookupCoverage: { stock: 'partial_bounded', legacy: 'complete', operational: 'complete' },
      },
    })
    const section = within(screen.getByRole('region', { name: /Unidades já registradas parecidas com/ }))
    expect(section.getByText(/Já registradas e parecidas: pelo menos 1 \(mostrando 1\)/)).toBeInTheDocument()
    expect(section.queryByText(/parecidas: 1 /)).toBeNull()
  })

  it('com teto de exibição e busca completa, informa o total exato e quantas foram mostradas', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        limits: { ...OPENING_LIMITS, maxSuggestionsPerUnit: 1 },
        existingStockUnits: [existingUnit({ itemId: 'item-0000-aaaa' }), existingUnit({ itemId: 'item-0000-bbbb' })],
      },
    })
    const section = within(screen.getByRole('region', { name: /Unidades já registradas parecidas com/ }))
    expect(section.getByText(/Já registradas e parecidas: 2 \(mostrando 1\)/)).toBeInTheDocument()
    expect(section.getByText(/Busca parcial/)).toBeInTheDocument()
  })

  it('separa linhas legadas sem candidatos em verificadas e sem busca verificável', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingLegacyRecords: [
          legacySale('leg-0003-nnnn', 2026, 10, 55_000),
          legacySale('leg-0004-oooo', 2026, 9, 66_000, { competence: { precision: 'unknown', businessDate: null, competenceYear: null, competenceMonth: null } }),
        ],
        operationalSales: [operationalSale({ saleId: 'sale-0001-yyyy' })],
      },
    })
    const overlap = screen.getByRole('region', { name: 'Sobreposição entre histórico e operação' })
    expect(within(overlap).getByText(/sem candidatos:/)).toHaveTextContent('1 verificada(s) com busca completa · 1 sem busca verificável')
    expect(within(overlap).getByText(/Ausência de par só vale com busca completa/)).toBeInTheDocument()
    const digest = screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' })
    expect(within(digest).getByText('Legado verificado, sem par').nextElementSibling).toHaveTextContent('1')
    expect(within(digest).getByText('Legado sem busca verificável').nextElementSibling).toHaveTextContent('1')
    expect(within(digest).getByText('Vendas operacionais').nextElementSibling).toHaveTextContent('1')
  })

  it('com busca parcial de legado, mostra candidatos como limite inferior e a posição em relação ao corte', async () => {
    const user = await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        existingLegacyRecords: [legacySale('leg-0001-xxxx', 2026, 11, 180_000, { totalCostCents: cents(120_000) })],
        operationalSales: [operationalSale({ saleId: 'sale-0001-yyyy' })],
        lookupCoverage: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' },
      },
    })
    const list = screen.getByRole('list', { name: 'Cobertura da busca por linha legada' })
    expect(list).toHaveTextContent('pelo menos 1 candidato(s)')
    expect(list).toHaveTextContent('Antes do corte')
    expect(list).toHaveTextContent('Busca parcial')
    const group = within(screen.getByRole('group', { name: /Venda legada leg-0001/ }))
    await user.click(group.getByRole('checkbox', { name: /Conferi os 1 par/ }))
    expect(group.getByRole('radio', { name: /São ocorrências distintas/ })).toBeDisabled()
  })

  it('mês atravessado mostra a contagem exata mesmo quando a lista de ids é recortada', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        limits: { ...OPENING_LIMITS, maxStraddlingRecordIds: 1 },
        existingLegacyRecords: [legacySale('leg-0009-mmmm', 2026, 12, 90_000), legacySale('leg-0010-pppp', 2026, 12, 40_000)],
      },
    })
    const month = within(screen.getByRole('group', { name: /Mês 12\/2026 · 2 registro\(s\)/ }))
    expect(month.getByText(/São 2 registros no mês \(contagem exata\)\. A lista mostra só 1\./)).toBeInTheDocument()
    const digest = screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' })
    expect(within(digest).getByText('Registros no mês atravessado').nextElementSibling).toHaveTextContent('2')
    expect(within(digest).getByText(/As contagens são exatas/)).toBeInTheDocument()
  })

  it('identifica a base de entrega e avisa quando há ajuste pós-venda no recorte', async () => {
    service = createFakeOpeningService({ context: { ...OPENING_SERVER_CONTEXT, operationalSales: [operationalSale()] } })
    service.digestPatch = { operationalSalesWithAdjustmentsCount: 2 }
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Valor cobrado operacional (base entrega)')).toBeInTheDocument()
    expect(digest.getByText('Custo operacional (base entrega)')).toBeInTheDocument()
    expect(digest.getByText(/leitura na entrega, antes de devoluções e descontos pós-venda/)).toBeInTheDocument()
    expect(digest.getByText(/Não é valor líquido, caixa nem definitivo/)).toBeInTheDocument()
    expect(digest.getByText(/2 venda\(s\) operacional\(is\) com ajuste pós-venda no recorte: os valores abaixo não os descontam/)).toBeInTheDocument()

    const consolidated = within(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' }))
    expect(consolidated.getByText('Valor cobrado (base entrega)')).toBeInTheDocument()
    expect(consolidated.getByText('Custo conhecido (base entrega)')).toBeInTheDocument()
    expect(consolidated.getByText(/2 venda\(s\) operacional\(is\) com ajuste pós-venda/)).toBeInTheDocument()
    // A base já foi explicada no histórico lido: o consolidado repete só o estado dos ajustes.
    expect(consolidated.queryByText(/Base dos valores operacionais/)).toBeNull()
    expect(screen.queryByText(/Receita/)).toBeNull()
  })

  it('com contagem de ajustes ausente, mostra cobertura não informada e não presume zero', async () => {
    service = createFakeOpeningService({ context: { ...OPENING_SERVER_CONTEXT, operationalSales: [operationalSale()] } })
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Cobertura de ajustes pós-venda não informada: não vale como zero.')).toBeInTheDocument()
    expect(digest.queryByText('Nenhum ajuste pós-venda no recorte.')).toBeNull()
    const consolidated = within(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' }))
    expect(consolidated.getByText(/Cobertura de ajustes pós-venda não informada/)).toBeInTheDocument()
  })

  it('com contagem zero informada, diz que não há ajuste no recorte', async () => {
    service = createFakeOpeningService({ context: { ...OPENING_SERVER_CONTEXT, operationalSales: [operationalSale()] } })
    service.digestPatch = { operationalSalesWithAdjustmentsCount: 0 }
    const user = setup()
    renderSection(service)
    await openOpening(user)
    await fillCutoff(user)
    await completeUnits(user)
    await fillBalances(user)
    await runReview(user)

    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Nenhum ajuste pós-venda no recorte.')).toBeInTheDocument()
    expect(digest.queryByText(/não informada/)).toBeNull()
  })

  it('mostra custo indisponível (sem R$ 0,00) quando há vendas operacionais sem custo disponível', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        operationalSales: [operationalSale({ saleId: 'sale-no-cost', totalCostCents: null })],
      },
    })
    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Custo operacional (base entrega)').nextElementSibling).toHaveTextContent('Custo indisponível')
    expect(digest.getByText('Custo operacional (base entrega)').nextElementSibling).not.toHaveTextContent('R$ 0,00')
    expect(digest.getByText(/Custo operacional indisponível para as 1 venda\(s\)/)).toBeInTheDocument()

    const consolidated = within(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' }))
    expect(consolidated.getByText('Custo conhecido (base entrega)').nextElementSibling).toHaveTextContent('Custo indisponível')
    expect(consolidated.getByText('Custo conhecido (base entrega)').nextElementSibling).not.toHaveTextContent('R$ 0,00')
    expect(consolidated.getByText(/Custo consolidado indisponível/)).toBeInTheDocument()
  })

  it('com cobertura parcial de custo operacional, rotula custo conhecido e indica quantas vendas entram', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        operationalSales: [
          operationalSale({ saleId: 'sale-cost-ok', totalCostCents: cents(120_000) }),
          operationalSale({ saleId: 'sale-cost-null', totalCostCents: null }),
        ],
      },
    })
    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Custo operacional conhecido (base entrega)').nextElementSibling).toHaveTextContent('R$ 1.200,00')
    expect(digest.getByText(/entram 1 de 2 venda\(s\) com custo disponível/)).toBeInTheDocument()

    const consolidated = within(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' }))
    expect(consolidated.getByText('Custo conhecido (base entrega)').nextElementSibling).toHaveTextContent('R$ 1.200,00')
    expect(consolidated.getByText(/Custo conhecido parcial no consolidado/)).toBeInTheDocument()
  })

  it('preserva R$ 0,00 como valor válido quando houve custo zero confirmado', async () => {
    await reviewedWith({
      context: {
        ...OPENING_SERVER_CONTEXT,
        operationalSales: [operationalSale({ saleId: 'sale-zero-cost', totalCostCents: cents(0) })],
      },
    })
    const digest = within(screen.getByRole('region', { name: 'Histórico lido (agregados exatos)' }))
    expect(digest.getByText('Custo operacional (base entrega)').nextElementSibling).toHaveTextContent('R$ 0,00')
    expect(digest.queryByText(/Custo indisponível|indisponível/i)).toBeNull()

    const consolidated = within(screen.getByRole('region', { name: 'Prévia consolidada (cada fato uma vez)' }))
    expect(consolidated.getByText('Custo conhecido (base entrega)').nextElementSibling).toHaveTextContent('R$ 0,00')
    expect(consolidated.queryByText(/Custo indisponível|indisponível/i)).toBeNull()
  })
})

describe('BI-04 · entrada direta por initialStep no MigrationSection', () => {
  it('abre direto na etapa de abertura quando initialStep="opening" e openingService existe, exibindo abertura vigente e atalho para arquivos', async () => {
    const user = setup()
    const confirmedService = createFakeOpeningService({
      state: {
        contractVersion: OPENING_CONTRACT_VERSION,
        opening: {
          openingId: 'open-bi04-1',
          cutoff: {
            companyId: 'comp-1',
            referenceDate: '2026-11-30',
            sourceKind: 'spreadsheet_conference' as const,
            sourceDescription: 'Planilha sintética conferida',
            confirmedByUserId: 'user-1',
            confirmedAt: '2026-12-01T10:00:00Z',
            serverTimezone: 'America/Sao_Paulo',
          },
        },
        effectSummary: null,
        consolidated: null,
        pendingItems: [],
        persisted: null,
      },
    })

    renderSection(confirmedService, { initialStep: 'opening' })

    expect(
      screen.getByRole('heading', { level: 2, name: 'Preparar o estoque e os saldos iniciais' }),
    ).toBeInTheDocument()
    const openingStep = within(screen.getByRole('navigation', { name: 'Etapas da preparação' }))
      .getByText(/5\. Estoque e saldos iniciais/)
      .closest('li')
    expect(openingStep).toHaveAttribute('aria-current', 'step')

    const activeOpening = await screen.findByRole('region', { name: 'Abertura vigente' })
    expect(activeOpening).toHaveTextContent('2026-11-30')
    expect(confirmedService.calls.state).toEqual(['comp-1'])

    await user.click(screen.getByRole('button', { name: 'Selecionar arquivos' }))
    expect(
      screen.getByRole('heading', { level: 2, name: 'Selecionar arquivos e abas' }),
    ).toBeInTheDocument()
  })

  it('ignora initialStep="opening" quando openingService não está configurado e mantém etapa inicial de arquivos', () => {
    renderSection(null, { initialStep: 'opening' })

    expect(
      screen.getByRole('heading', { level: 2, name: 'Selecionar arquivos e abas' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /5\. Estoque e saldos iniciais/ })).toBeNull()
  })

  it('preserva os arquivos preparados se a entrada de abertura deixar de ser o destino inicial', async () => {
    const user = setup()
    const openingService = createFakeOpeningService()
    const props = { userId: 'user-1', companyId: 'comp-1', openingService, parseBrowserMigrationBatch }
    const { rerender } = render(<MigrationSection {...props} initialStep="opening" />)

    await user.click(screen.getByRole('button', { name: 'Selecionar arquivos' }))
    const file = stockCsvFile()
    await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), file)
    await screen.findByText(file.name)
    // O nome já aparece durante a leitura. Só troque de etapa depois da preparação.
    await waitFor(() => expect(screen.getByRole('button', { name: /Avançar para o mapeamento/ })).toBeEnabled())

    rerender(<MigrationSection {...props} />)

    expect(screen.getByText(file.name)).toBeVisible()
    expect(screen.getByRole('button', { name: /Avançar para o mapeamento/ })).toBeEnabled()
  })
})
