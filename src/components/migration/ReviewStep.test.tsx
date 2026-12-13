import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { createFakeOpeningService } from './openingTestService'
import { act, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBrowserMigrationBatch, type MigrationConfirmationService } from '../../migration'
import { MigrationSection } from './MigrationSection'
import {
  createFakeMigrationService,
  existingSameOrigin,
  existingSimilar,
  type FakeMigrationService,
} from './migrationReviewTestService'
import { expenseWorkbook, salesCsvFile, stockCsvFile } from './migrationTestFixtures'
import { resetAllPendingMigrationControllers } from './pendingMigrationController'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

type User = ReturnType<typeof userEvent.setup>

const USER_ID = 'user-1'
const COMPANY_ID = 'comp-1'
const MARKER_KEY = `hm.mig02.pending-command.v1:${USER_ID}:${COMPANY_ID}`

function setup() {
  return userEvent.setup({ applyAccept: false })
}

function renderSection(
  service: MigrationConfirmationService | null,
  extra: { readonly onSessionExpired?: () => void; readonly openingService?: ReturnType<typeof createFakeOpeningService> } = {},
) {
  return render(
    <MigrationSection
      userId={USER_ID}
      companyId={COMPANY_ID}
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
      confirmationService={service ?? undefined}
      onSessionExpired={extra.onSessionExpired}
      openingService={extra.openingService}
    />,
  )
}

async function addFiles(user: User, ...files: File[]) {
  await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), files)
}

async function goToPreview(user: User) {
  const mapping = screen.getByRole('button', { name: /Avançar para o mapeamento/ })
  await waitFor(() => expect(mapping).toBeEnabled())
  await user.click(mapping)
  await user.click(await screen.findByRole('button', { name: 'Gerar prévia (não grava nada)' }))
  await screen.findByRole('region', { name: /Prévia da aba/ })
}

async function includeInPreview(user: User, line: number, product: string) {
  await user.click(screen.getByRole('checkbox', { name: new RegExp(`Incluir na revisão: linha ${line} · ${product}`) }))
}

async function goToReview(user: User) {
  await user.click(screen.getByRole('button', { name: 'Continuar para a revisão' }))
  await screen.findByRole('heading', { name: 'Revisar, corrigir e confirmar o histórico' })
}

async function openReview(
  user: User,
  files: File[] = [salesCsvFile()],
  include: readonly [number, string][] = [],
) {
  await addFiles(user, ...files)
  await goToPreview(user)
  for (const [line, product] of include) {
    await includeInPreview(user, line, product)
  }
  await goToReview(user)
}

function rowItem(line: number, product: string | RegExp = /.*/): HTMLElement {
  const boxes = screen.getAllByRole('checkbox', {
    name: (name) =>
      name.startsWith(`Incluir no lote: linha ${line} · `) &&
      (typeof product === 'string' ? name.endsWith(product) : product.test(name)),
  })
  return boxes[0]!.closest('tr')!
}

async function chooseDisposition(user: User, row: HTMLElement, label: string) {
  await user.selectOptions(within(row).getByLabelText(/O que fazer com esta (linha|despesa)/), label)
}

function preflightButton() {
  return screen.getByRole('button', { name: /Conferir o lote/ })
}

async function runPreflight(user: User) {
  await user.click(preflightButton())
  await waitFor(() => expect(screen.queryByText(/Conferindo o lote/)).toBeNull())
}

async function acknowledgeAndConfirm(user: User) {
  await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar este lote/ }))
  await user.click(screen.getByRole('button', { name: 'Confirmar lote no histórico legado' }))
}

function input(service: FakeMigrationService, index: number) {
  const call = service.calls.review[index]
  if (!call) {
    throw new Error(`pré-voo ${index} não aconteceu`)
  }
  return call
}

let service: FakeMigrationService

beforeEach(() => {
  sessionStorage.clear()
  service = createFakeMigrationService()
})

afterEach(() => {
  resetAllPendingMigrationControllers()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('MIG-02 · etapa de revisão e confirmação', () => {
  it('só oferece a revisão quando o serviço de confirmação é injetado', async () => {
    const { unmount } = renderSection(null)
    expect(screen.queryByRole('button', { name: /4\. Revisão e confirmação/ })).toBeNull()
    unmount()
    renderSection(service)
    // Sem arquivos a etapa existe, mas ainda não pode ser aberta: texto do indicador, não botão.
    expect(screen.getByText(/4\. Revisão e confirmação/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /4\. Revisão e confirmação/ })).toBeNull()
  })

  it('vai para a abertura pelo recibo da etapa 4 quando há uma aba de estoque', async () => {
    const user = setup()
    renderSection(service, { openingService: createFakeOpeningService() })
    await openReview(user, [salesCsvFile(), stockCsvFile()])

    expect(screen.queryByRole('button', { name: 'Ir para 5. Estoque e saldos iniciais' })).toBeNull()
    await runPreflight(user)
    await acknowledgeAndConfirm(user)
    await user.click(await screen.findByRole('button', { name: 'Ir para 5. Estoque e saldos iniciais' }))

    const steps = within(screen.getByRole('navigation', { name: 'Etapas da preparação' }))
    expect(steps.getByText(/5\. Estoque e saldos iniciais/).closest('li')).toHaveAttribute('aria-current', 'step')
    expect(steps.getByRole('button', { name: /4\. Revisão/ })).toHaveAccessibleDescription('Etapa concluída')
    expect(screen.getByRole('heading', { name: /Preparar o estoque e os saldos iniciais/ })).toHaveFocus()
  })

  it('mostra o valor original ao lado de cada campo editável e conta as candidatas fora da seleção', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)

    const row = within(rowItem(2, 'Placa de vídeo Alfa'))
    expect(row.getByLabelText('Produto')).toHaveValue('Placa de vídeo Alfa')
    expect(row.getByLabelText('Custo unitário')).toHaveValue('1.200,00')
    expect(row.getAllByText(/Original da planilha:/).length).toBeGreaterThanOrEqual(5)
    expect(row.getByText(/“1\.200,00”/)).toBeInTheDocument()
    // Fonte Gama, Cabo Delta e 12345 não foram incluídas na prévia.
    const stat = screen.getByText('Candidatas fora da seleção da prévia')
    expect(stat.nextElementSibling).toHaveTextContent('3')
    expect(screen.queryByRole('checkbox', { name: /Fonte Gama/ })).toBeNull()
  })

  it('valida cada campo localmente e bloqueia a conferência até corrigir', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)

    const row = within(rowItem(2, 'Placa de vídeo Alfa'))
    const quantity = row.getByLabelText('Quantidade')
    await user.clear(quantity)
    await user.type(quantity, 'abc')
    expect(quantity).toHaveAttribute('aria-invalid', 'true')
    expect(row.getByText(/Corrija este campo: Informe uma quantidade inteira/)).toBeInTheDocument()
    expect(preflightButton()).toBeDisabled()
    expect(screen.getByText(/Corrija 1 campo\(s\) com valor ilegível/)).toBeInTheDocument()

    await user.clear(quantity)
    await user.type(quantity, '1')
    expect(quantity).not.toHaveAttribute('aria-invalid')
    expect(preflightButton()).toBeEnabled()

    const cost = row.getByLabelText('Custo unitário')
    await user.clear(cost)
    await user.type(cost, '12,345')
    expect(row.getByText(/no máximo duas casas decimais/)).toBeInTheDocument()
    await user.click(row.getByRole('button', { name: /Restaurar valores originais da linha 2/ }))
    expect(row.getByLabelText('Custo unitário')).toHaveValue('1.200,00')
    expect(row.queryByText(/duas casas decimais/)).toBeNull()
  })

  it('mostra erros por campo do servidor e só libera a confirmação depois de corrigir e conferir de novo', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user, [salesCsvFile()], [[4, 'Fonte Gama']])

    // Linha pendente parte em revisão: confirmar como histórico é um gesto da pessoa.
    expect(within(rowItem(4, 'Fonte Gama')).getByLabelText('O que fazer com esta linha')).toHaveValue('keep_in_review')
    await chooseDisposition(user, rowItem(4, 'Fonte Gama'), 'Confirmar no histórico legado')
    await runPreflight(user)
    const row = within(rowItem(4, 'Fonte Gama'))
    expect(row.getByText(/Quantidade ausente não pode ser presumida como 0 ou 1/)).toBeInTheDocument()
    expect(row.getByText(/Custo unitário não informado/)).toBeInTheDocument()
    expect(row.getByLabelText('Quantidade')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('list', { name: 'Pendências que impedem a confirmação' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()
    expect(screen.getByText(/O lote ainda tem pendências/)).toBeInTheDocument()

    await user.type(row.getByLabelText('Quantidade'), '1')
    await screen.findByText(/A conferência não vale mais/)
    expect(row.getByText(/Conferência anterior: Quantidade ausente/)).toBeInTheDocument()
    await user.type(row.getByLabelText('Custo unitário'), '200,00')
    await runPreflight(user)
    await waitFor(() => expect(screen.queryByText(/A conferência não vale mais/)).toBeNull())
    expect(screen.getByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeDisabled()
    expect(screen.getByText(/O que esta confirmação faz/)).toBeInTheDocument()
  })

  it('permite confirmar venda sem custo só por escolha explícita, nunca como zero, por linha e em lote', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user, [salesCsvFile()], [[4, 'Fonte Gama']])

    await chooseDisposition(user, rowItem(4, 'Fonte Gama'), 'Confirmar no histórico legado')
    const row = within(rowItem(4, 'Fonte Gama'))
    await user.type(row.getByLabelText('Quantidade'), '1')

    // Em branco sem escolha continua pendente.
    await runPreflight(user)
    expect(row.getByText(/Custo unitário não informado/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()

    // Escolha por linha: o custo fica vazio (nunca zero) e a marca vai no pedido.
    const absent = row.getByRole('checkbox', { name: 'Não sei quanto custou' })
    expect(absent).not.toBeChecked()
    await user.click(absent)
    expect(row.getByLabelText('Custo unitário')).toHaveValue('')
    await runPreflight(user)
    expect(row.queryByText(/Custo unitário não informado/)).toBeNull()
    const sentRow = input(service, 1).salesRows.find((r) => r.provenance.rowNumber === 4)
    expect(sentRow?.revised.unitCostCents).toBeNull()
    expect(sentRow?.revised.zeroConfirmations).toEqual({
      unitCostZeroConfirmed: false,
      unitSalePriceZeroConfirmed: false,
      unitCostAbsentConfirmed: true,
    })
    expect(screen.getByText('Vendas com custo desconhecido').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText(/1 venda\(s\) ficam com custo desconhecido/)).toBeInTheDocument()

    // Digitar um custo desfaz a escolha; apagar não volta a valer sozinho.
    const cost = row.getByLabelText('Custo unitário')
    await user.type(cost, '10,00')
    expect(row.queryByRole('checkbox', { name: 'Não sei quanto custou' })).toBeNull()
    await user.clear(cost)
    expect(row.getByRole('checkbox', { name: 'Não sei quanto custou' })).not.toBeChecked()

    // Em lote: marca e desfaz todas as vendas incluídas sem custo.
    const group = screen.getByRole('group', { name: 'Vendas sem custo informado' })
    await user.click(within(group).getByRole('button', { name: /marcar as 1 vendas sem custo/ }))
    expect(row.getByRole('checkbox', { name: 'Não sei quanto custou' })).toBeChecked()
    await user.click(within(group).getByRole('button', { name: /Desfazer a marca nas 1 vendas/ }))
    expect(row.getByRole('checkbox', { name: 'Não sei quanto custou' })).not.toBeChecked()
  })

  it('custo total informado na planilha: o lote pula a linha e a escolha por linha exige ciência de que o total será ignorado', async () => {
    const user = setup()
    renderSection(service)
    const file = salesCsvFile('vendas_total_informado.csv', [
      'Fonte Com Total;;1;450,00;350,00;350,00',
      'Cabo Sem Total;;2;;20,00;40,00',
    ])
    await openReview(user, [file], [
      [2, 'Fonte Com Total'],
      [3, 'Cabo Sem Total'],
    ])
    await chooseDisposition(user, rowItem(2, 'Fonte Com Total'), 'Confirmar no histórico legado')
    await chooseDisposition(user, rowItem(3, 'Cabo Sem Total'), 'Confirmar no histórico legado')

    // O lote marca só a linha sem total informado e diz quantas ficaram de fora e por quê.
    const group = screen.getByRole('group', { name: 'Vendas sem custo informado' })
    expect(within(group).getByText(/1 delas ficam de fora da marcação em lote porque a planilha informa um custo total/)).toBeInTheDocument()
    await user.click(within(group).getByRole('button', { name: /marcar as 1 vendas sem custo/ }))
    const withoutTotal = within(rowItem(3, 'Cabo Sem Total'))
    const withTotal = within(rowItem(2, 'Fonte Com Total'))
    expect(withoutTotal.getByRole('checkbox', { name: 'Não sei quanto custou' })).toBeChecked()
    expect(withTotal.getByRole('checkbox', { name: 'Não sei quanto custou' })).not.toBeChecked()
    expect(withoutTotal.queryByRole('checkbox', { name: /custo total informado na planilha será ignorado/ })).toBeNull()

    // Por linha: mostra o total informado e só segue com a ciência explícita.
    await user.click(withTotal.getByRole('checkbox', { name: 'Não sei quanto custou' }))
    expect(withTotal.getAllByText(/A planilha informa custo total de R\$\s*450,00/).length).toBeGreaterThanOrEqual(2)
    const aware = withTotal.getByRole('checkbox', { name: /Estou ciente de que o custo total informado na planilha será ignorado/ })
    expect(aware).not.toBeChecked()
    await runPreflight(user)
    expect(withTotal.getByText(/esse total será ignorado\. Confirme que está ciente/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()
    await user.click(aware)
    await runPreflight(user)
    expect(withTotal.queryByText(/Confirme que está ciente/)).toBeNull()
    const sent = input(service, 1).salesRows.find((r) => r.provenance.rowNumber === 2)
    expect(sent?.revised.subtotalDivergenceConfirmed).toBe(true)
    expect(sent?.revised.unitCostCents).toBeNull()
  })

  it('exige zero explícito por linha e campo e derruba a confirmação quando o valor muda', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user, [salesCsvFile()], [[5, 'Cabo Delta']])

    await chooseDisposition(user, rowItem(5, 'Cabo Delta'), 'Confirmar no histórico legado')
    const row = within(rowItem(5, 'Cabo Delta'))
    expect(row.getByLabelText('Custo unitário')).toHaveValue('0,00')
    const zero = row.getByRole('checkbox', { name: /Confirmo que o custo unitário é R\$ 0,00 nesta linha/ })
    expect(zero).not.toBeChecked()
    // O preço de venda não é zero: não há confirmação de zero para ele.
    expect(row.queryByRole('checkbox', { name: /preço de venda unitário é R\$ 0,00/ })).toBeNull()

    await runPreflight(user)
    expect(row.getByText(/Custo R\$ 0,00 exige confirmação explícita/)).toBeInTheDocument()

    await user.click(zero)
    await runPreflight(user)
    expect(row.queryByText(/Custo R\$ 0,00 exige confirmação explícita/)).toBeNull()
    expect(input(service, 1).salesRows.find((r) => r.provenance.rowNumber === 5)?.revised.zeroConfirmations).toEqual({
      unitCostZeroConfirmed: true,
      unitSalePriceZeroConfirmed: false,
    })

    const cost = row.getByLabelText('Custo unitário')
    await user.clear(cost)
    await user.type(cost, '1,00')
    await user.clear(cost)
    await user.type(cost, '0,00')
    expect(row.getByRole('checkbox', { name: /Confirmo que o custo unitário é R\$ 0,00/ })).not.toBeChecked()
  })

  it('envia a seleção parcial e a contagem das candidatas deixadas de fora', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)

    await user.click(screen.getByRole('checkbox', { name: /Incluir no lote: linha 3 · Memória Beta 16GB/ }))
    expect(within(rowItem(3, 'Memória Beta 16GB')).getByText('Fora do lote')).toBeInTheDocument()
    expect(within(rowItem(3, 'Memória Beta 16GB')).queryByLabelText('Quantidade')).toBeNull()

    await runPreflight(user)
    const sent = input(service, 0)
    expect(sent.unselectedCandidateRowsCount).toBe(3)
    expect(sent.salesRows.map((r) => [r.provenance.rowNumber, r.selected])).toEqual([
      [2, true],
      [3, false],
    ])
    expect(screen.getByText('Vendas a gravar no histórico').nextElementSibling).toHaveTextContent('1')
  })

  it('invalida a revisão a cada mudança e a restaura se o conteúdo volta a ser idêntico', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    expect(screen.getByRole('checkbox', { name: /Entendo o efeito/ })).toBeInTheDocument()

    const product = within(rowItem(2, 'Placa de vídeo Alfa')).getByLabelText('Produto')
    await user.type(product, 'X')
    await waitFor(() => expect(screen.getByText(/A conferência não vale mais/)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()

    await user.type(product, '{Backspace}')
    await waitFor(() => expect(screen.queryByText(/A conferência não vale mais/)).toBeNull())
    expect(screen.getByRole('checkbox', { name: /Entendo o efeito/ })).toBeInTheDocument()
  })

  it('só confirma depois da ciência explícita e mostra o relatório auditável por linha e por arquivo', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    await runPreflight(user)

    const confirm = screen.getByRole('button', { name: 'Confirmar lote no histórico legado' })
    expect(confirm).toBeDisabled()
    expect(screen.getByText(/apenas no histórico legado/)).toBeInTheDocument()
    await acknowledgeAndConfirm(user)

    const report = await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(report).toHaveFocus()
    expect(service.calls.confirm).toHaveLength(1)
    const sent = service.calls.confirm[0]!
    expect(sent.userConfirmedEffect).toBe(true)
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(sent.expectedReviewVersion).toBe(service.lastReview()?.reviewVersion)

    const region = within(screen.getByRole('region', { name: 'Resultado por venda' }))
    expect(region.getAllByText('Gravada no histórico legado')).toHaveLength(2)
    expect(region.getByText('Placa de vídeo Alfa')).toBeInTheDocument()
    expect(region.getAllByText(/Registro criado:/)).toHaveLength(2)
    const files = within(screen.getByRole('region', { name: 'Arquivos de origem' }))
    expect(files.getByText(/vendas_marco_2026\.csv/)).toBeInTheDocument()
    expect(screen.getByText('Lote').nextElementSibling).toHaveTextContent('lote-1')
    expect(screen.getByText(/Não cria entrada nem saída de caixa/)).toBeInTheDocument()
    expect(screen.getByText(/Desfazer este lote:/)).toBeInTheDocument()
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
    // Sem operações pendentes de decisão: nada de vincular, mesclar ou reverter.
    expect(screen.queryByRole('button', { name: /vincular|mesclar|reverter|desfazer|exportar/i })).toBeNull()
    expect(screen.queryByRole('radio', { name: /vincular|mesclar/i })).toBeNull()
  })

  it('guarda só um marcador opaco enquanto a resposta não chega', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    const gate = service.holdNextConfirm()
    await acknowledgeAndConfirm(user)

    await screen.findByRole('heading', { name: 'Enviando o lote ao histórico legado' })
    const raw = sessionStorage.getItem(MARKER_KEY)!
    const stored = JSON.parse(raw) as Record<string, string>[]
    expect(Object.keys(stored[0]!).sort()).toEqual(['commandType', 'idempotencyKey', 'reviewVersion', 'startedAt'])
    expect(raw).not.toMatch(/Placa|Memória|1\.200|120000|vendas_marco/)

    await act(async () => gate.release())
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
  })

  it('mantém a mesma chave quando a resposta se perde e recupera o recibo só por verificação manual', async () => {
    const user = setup()
    service.script.push('commit_then_lose')
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    await acknowledgeAndConfirm(user)

    const panel = await screen.findByRole('heading', { name: 'Confirmação do lote pendente' })
    expect(panel).toBeInTheDocument()
    expect(screen.getByText(/A resposta do servidor não chegou/)).toBeInTheDocument()
    const key = service.calls.confirm[0]!.idempotencyKey
    expect(JSON.parse(sessionStorage.getItem(MARKER_KEY)!)[0].idempotencyKey).toBe(key)
    // Nenhum reenvio automático.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(service.calls.confirm).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeDisabled?.()

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(service.calls.check).toEqual([key])
    expect(service.calls.confirm).toHaveLength(1)
    expect(screen.getByText(/já estava gravado e foi recuperado sem duplicação/)).toBeInTheDocument()
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
    expect(service.commands).toHaveLength(1)
  })

  it('reenvia o mesmo lote só por gesto manual, com a mesma chave e sem duplicar', async () => {
    const user = setup()
    service.script.push('lose_before_commit')
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Confirmação do lote pendente' })
    expect(service.commands).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Reenviar o mesmo lote' }))
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(service.calls.confirm).toHaveLength(2)
    expect(service.calls.confirm[1]!.idempotencyKey).toBe(service.calls.confirm[0]!.idempotencyKey)
    expect(service.commands).toHaveLength(1)
  })

  it('depois de F5 só verifica ou cancela: sem conteúdo em memória e sem reenvio automático', async () => {
    const user = setup()
    service.script.push('lose_before_commit')
    const first = renderSection(service)
    await openReview(user)
    await runPreflight(user)
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Confirmação do lote pendente' })
    const key = service.calls.confirm[0]!.idempotencyKey

    first.unmount()
    resetAllPendingMigrationControllers() // simula a perda da memória da página
    renderSection(service)
    await screen.findByRole('heading', { name: 'Confirmação do lote pendente' })
    expect(screen.getByText(/Conteúdo indisponível/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reenviar o mesmo lote' })).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(service.calls.confirm).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    await screen.findByText(/ainda não tem recibo desta tentativa/)
    expect(screen.getByRole('heading', { name: 'Confirmação do lote pendente' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    await screen.findByText(/Tentativa anterior cancelada no servidor/)
    expect(service.calls.abandon).toEqual([key])
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
    expect(service.commands.at(-1)?.status).toBe('abandoned')
    expect(service.calls.confirm).toHaveLength(1)
  })

  it('bloqueia o envio quando o navegador não guarda o marcador opaco', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    await acknowledgeAndConfirm(user)
    await screen.findByText(/Não foi possível salvar o marcador de segurança/)
    expect(service.calls.confirm).toHaveLength(0)
  })

  it('cancela a conferência em andamento e descarta a resposta tardia', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    const gate = service.holdNextReview()
    await user.click(preflightButton())
    await screen.findByText(/Conferindo o lote no servidor/)
    await user.click(screen.getByRole('button', { name: 'Cancelar conferência' }))
    expect(screen.getByText(/Conferência cancelada/)).toBeInTheDocument()

    await act(async () => gate.release())
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByText(/O que esta confirmação faz/)).toBeNull()
    expect(preflightButton()).toHaveTextContent('Conferir o lote')
    await runPreflight(user)
    expect(screen.getByText(/O que esta confirmação faz/)).toBeInTheDocument()
  })

  it('não falha nem grava nada quando a tela é desmontada durante a conferência', async () => {
    const user = setup()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const view = renderSection(service)
    await openReview(user)
    const gate = service.holdNextReview()
    await user.click(preflightButton())
    await screen.findByText(/Conferindo o lote no servidor/)
    view.unmount()
    await act(async () => gate.release())
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(errors).not.toHaveBeenCalled()
    expect(service.calls.confirm).toHaveLength(0)
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
  })

  it('resolve o marcador mesmo se a tela for desmontada antes da resposta da confirmação', async () => {
    const user = setup()
    const view = renderSection(service)
    await openReview(user)
    await runPreflight(user)
    const gate = service.holdNextConfirm()
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Enviando o lote ao histórico legado' })
    expect(sessionStorage.getItem(MARKER_KEY)).not.toBeNull()

    view.unmount()
    await act(async () => gate.release())
    await waitFor(() => expect(sessionStorage.getItem(MARKER_KEY)).toBeNull())
    expect(service.commands).toHaveLength(1)
    expect(service.calls.confirm).toHaveLength(1)
  })

  it('trata a recusa por versão de revisão como definitiva: nada gravado, revisão inválida e nova chave', async () => {
    const user = setup()
    service.script.push({ error: 'review_version_mismatch', message: 'A seleção mudou no servidor.' })
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    await acknowledgeAndConfirm(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('A seleção mudou no servidor. Nada foi gravado.')
    expect(sessionStorage.getItem(MARKER_KEY)).toBeNull()
    expect(screen.getByText(/A conferência não vale mais/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()

    await runPreflight(user)
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(service.calls.confirm).toHaveLength(2)
    expect(service.calls.confirm[1]!.idempotencyKey).not.toBe(service.calls.confirm[0]!.idempotencyKey)
  })

  it('destaca as linhas em conflito concorrente e preserva as decisões ao refazer a conferência', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    const rowId = service.lastReview()!.salesRows[0]!.rowId
    service.script.push({ error: 'concurrent_conflict_detected', conflictingRowIds: [rowId], message: 'Contexto mudou.' })
    await acknowledgeAndConfirm(user)

    await screen.findByRole('alert')
    expect(rowItem(2, 'Placa de vídeo Alfa').className).toContain('ring-2')
    expect(screen.getByText(/A conferência não vale mais/)).toBeInTheDocument()
    await runPreflight(user)
    expect(rowItem(2, 'Placa de vídeo Alfa').className).not.toContain('ring-2')
  })

  it('avisa a sessão expirada durante a conferência', async () => {
    const user = setup()
    const onSessionExpired = vi.fn()
    const expired: FakeMigrationService = {
      ...service,
      reviewBatch: async () => ({ ok: false, code: 'session_expired', message: 'Sessão encerrada.' }),
    }
    renderSection(expired, { onSessionExpired })
    await openReview(user)
    await user.click(preflightButton())
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
  })
})

describe('MIG-02 · identidade de origem e similaridade', () => {
  it('trata origem idêntica com outro nome de arquivo como histórico existente, sem duplicar', async () => {
    const user = setup()
    service = createFakeMigrationService({
      existing: (sent) => {
        const row = sent.salesRows.find((r) => r.provenance.rowNumber === 2)
        return row ? [existingSameOrigin(COMPANY_ID, row)] : []
      },
    })
    renderSection(service)
    await openReview(user)
    await runPreflight(user)

    const row = within(rowItem(2, 'Placa de vídeo Alfa'))
    expect(row.getByRole('heading', { name: 'Mesma origem já importada' })).toBeInTheDocument()
    expect(row.getAllByText(/nome-antigo-do-arquivo\.csv/).length).toBeGreaterThan(0)
    expect(row.getByText('Origem já importada')).toBeInTheDocument()
    expect(row.queryByRole('radio')).toBeNull()

    await user.click(row.getByRole('checkbox', { name: /Manter o histórico já confirmado/ }))
    await runPreflight(user)
    expect(input(service, 1).salesRows[0]!.conflictResolution).toEqual({ action: 'keep_existing_history' })
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    const report = within(screen.getByRole('region', { name: 'Resultado por venda' }))
    expect(report.getByText('Origem já importada: nada duplicado')).toBeInTheDocument()
    expect(report.getByText(/Decisão: manteve o histórico existente/)).toBeInTheDocument()
  })

  it('não deixa sobrescrever em silêncio origem idêntica com valores revisados diferentes', async () => {
    const user = setup()
    service = createFakeMigrationService({
      existing: (sent) => {
        const row = sent.salesRows.find((r) => r.provenance.rowNumber === 2)
        return row ? [existingSameOrigin(COMPANY_ID, row, { quantity: 1, productOrLabel: 'Placa de vídeo Alfa' })] : []
      },
    })
    renderSection(service)
    await openReview(user)
    const quantity = within(rowItem(2, 'Placa de vídeo Alfa')).getByLabelText('Quantidade')
    await user.clear(quantity)
    await user.type(quantity, '2')
    await runPreflight(user)

    const row = within(rowItem(2, 'Placa de vídeo Alfa'))
    expect(row.getByText(/só é possível manter o histórico existente/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()
  })

  it('amarra a decisão de similaridade exatamente aos candidatos que o servidor mostrou', async () => {
    const user = setup()
    service = createFakeMigrationService({
      existing: (sent) => {
        const row = sent.salesRows.find((r) => r.provenance.rowNumber === 3)
        return row ? [existingSimilar(COMPANY_ID, row, 'rec-parecido-1')] : []
      },
    })
    renderSection(service)
    await openReview(user)
    await runPreflight(user)

    const row = within(rowItem(3, 'Memória Beta 16GB'))
    expect(row.getByRole('heading', { name: 'Registro parecido em outro arquivo' })).toBeInTheDocument()
    expect(row.getAllByText('Igual').length).toBeGreaterThan(0)
    expect(row.getAllByText(/vendas-outro-arquivo\.xlsx/).length).toBeGreaterThan(0)
    const serverCandidates = service.lastReview()!.salesRows[1]!.conflict!.candidateIds
    expect(serverCandidates).toEqual(['existing:rec-parecido-1'])
    // Sem decisão, o servidor bloqueia a confirmação.
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()
    expect(row.getByText(/Linha semelhante encontrada em outro arquivo/)).toBeInTheDocument()
    expect(row.getByText(/Vincular ou mesclar com um registro existente não está disponível/)).toBeInTheDocument()

    await user.click(row.getByRole('radio', { name: 'É outra ocorrência legítima' }))
    await runPreflight(user)
    const resolution = input(service, 1).salesRows[1]!.conflictResolution
    expect(resolution).toEqual({
      action: 'import_as_distinct_occurrence',
      acknowledgedCandidateIds: serverCandidates,
    })
    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    expect(screen.getByText(/Decisão: importou como ocorrência distinta \(1 candidato/)).toBeInTheDocument()
  })

  it('mostra cobertura parcial vinda do servidor e envia a decisão só com os candidatos vistos', async () => {
    const user = setup()
    const seenIds = Array.from({ length: 200 }, (_, index) => `existing:rec-parcial-${String(index).padStart(3, '0')}`)
    service = createFakeMigrationService({
      existing: (sent) => {
        const row = sent.salesRows.find((r) => r.provenance.rowNumber === 3)
        return row ? [existingSimilar(COMPANY_ID, row, 'rec-parecido-1')] : []
      },
      transformReview: (review) => ({
        ...review,
        salesRows: review.salesRows.map((row) =>
          row.conflict
            ? {
                ...row,
                conflict: {
                  ...row.conflict,
                  allowedActions: ['discard_as_same_record', 'keep_in_review_decide_later'],
                  candidateIds: seenIds,
                  candidateCoverage: 'partial_bounded',
                  totalCandidateCount: 231,
                  omittedCandidateCount: 31,
                },
              }
            : row,
        ),
      }),
    })
    renderSection(service)
    await openReview(user)
    await runPreflight(user)

    const row = within(rowItem(3, 'Memória Beta 16GB'))
    expect(row.getByRole('alert')).toHaveTextContent('Você está vendo 200 de 231 candidato(s) semelhantes; 31 ficaram fora da lista')
    expect(row.queryByRole('radio', { name: 'É outra ocorrência legítima' })).toBeNull()

    await user.click(row.getByRole('radio', { name: /É o mesmo registro/ }))
    await runPreflight(user)
    expect(input(service, 1).salesRows[1]!.conflictResolution).toEqual({
      action: 'discard_as_same_record',
      acknowledgedCandidateIds: seenIds,
    })
    // A decisão sobrevive à nova conferência, porque o conjunto visto não mudou.
    expect(within(rowItem(3, 'Memória Beta 16GB')).getByRole('radio', { name: /É o mesmo registro/ })).toBeChecked()
  })

  it('desfaz a decisão quando o conjunto de candidatos muda e exige decidir de novo', async () => {
    const user = setup()
    let calls = 0
    service = createFakeMigrationService({
      existing: (sent) => {
        calls += 1
        const row = sent.salesRows.find((r) => r.provenance.rowNumber === 3)
        if (!row) {
          return []
        }
        const records = [existingSimilar(COMPANY_ID, row, 'rec-parecido-1')]
        if (calls > 2) {
          records.push(existingSimilar(COMPANY_ID, row, 'rec-parecido-2'))
        }
        return records
      },
    })
    renderSection(service)
    await openReview(user)
    await runPreflight(user)
    await user.click(within(rowItem(3, 'Memória Beta 16GB')).getByRole('radio', { name: 'É outra ocorrência legítima' }))
    await runPreflight(user)
    expect(screen.getByRole('checkbox', { name: /Entendo o efeito/ })).toBeInTheDocument()

    await runPreflight(user)
    const row = within(rowItem(3, 'Memória Beta 16GB'))
    expect(row.getByRole('radio', { name: 'É outra ocorrência legítima' })).not.toBeChecked()
    expect(screen.getByRole('list', { name: 'Decisões desfeitas' })).toHaveTextContent(
      'Memória Beta 16GB: o conjunto de candidatos mudou, então a decisão foi desfeita.',
    )
    expect(row.getByText(/2 candidato\(s\) reconhecido\(s\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar lote no histórico legado' })).toBeNull()
  })

  it('resolve por linha a similaridade entre arquivos selecionados no mesmo lote', async () => {
    const user = setup()
    renderSection(service)
    const rowsB = ['Placa de vídeo Alfa;1.200,00;1;1.200,00;1.800,00;1.800,00', 'Gabinete Épsilon;300,00;1;300,00;450,00;450,00']
    await openReview(user, [salesCsvFile('vendas_marco_2026.csv'), salesCsvFile('vendas_marco_2026_v2.csv', rowsB)])
    await runPreflight(user)

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(2)
    const first = within(rowItem(2, 'Placa de vídeo Alfa'))
    expect(first.getByRole('heading', { name: 'Registro parecido em outro arquivo' })).toBeInTheDocument()
    expect(first.getAllByText('Outro arquivo selecionado neste lote').length).toBeGreaterThan(0)
    expect(first.getAllByText(/vendas_marco_2026_v2\.csv/).length).toBeGreaterThan(0)
    const lastFirst = service.lastReview()!
    const firstConflict = lastFirst.salesRows.find((r) => r.conflict)!.conflict!
    expect(firstConflict.sourceScope).toBe('intra_batch_cross_file')
    expect(firstConflict.candidateIds[0]).toMatch(/^batch:/)

    await user.click(first.getByRole('radio', { name: 'É outra ocorrência legítima' }))
    await user.click(tabs[1]!)
    const second = within(rowItem(2, 'Placa de vídeo Alfa'))
    await user.click(second.getByRole('radio', { name: 'É outra ocorrência legítima' }))
    await runPreflight(user)

    const sent = input(service, 1)
    const decided = sent.salesRows.filter((r) => r.conflictResolution)
    expect(decided).toHaveLength(2)
    for (const row of decided) {
      expect(row.conflictResolution?.action).toBe('import_as_distinct_occurrence')
      expect(row.conflictResolution?.acknowledgedCandidateIds).toHaveLength(1)
      expect(row.conflictResolution?.acknowledgedCandidateIds?.[0]).toMatch(/^batch:/)
    }
    expect(screen.getByRole('checkbox', { name: /Entendo o efeito/ })).toBeInTheDocument()
  })
})

describe('MIG-02 · conferência de despesas', () => {
  it('exige aceite por despesa, base explícita e um único registro por despesa', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user, [expenseWorkbook()])

    const commission = within(screen.getByRole('checkbox', { name: /Incluir despesa no lote: linha 12/ }).closest('tr')!)
    expect(commission.getByText('Percentual na planilha').nextElementSibling).toHaveTextContent('10,00%')
    expect(commission.getByRole('radio', { name: /Percentual sobre uma base/ })).toBeChecked()
    expect(commission.getByText(/Um único registro calculado pelo percentual/)).toBeInTheDocument()

    await runPreflight(user)
    expect(commission.getByText(/A conferência da despesa exige aceite explícito/)).toBeInTheDocument()

    // Despesa com divergência parte fora do lote e pede confirmação própria.
    await user.click(screen.getByRole('checkbox', { name: /Incluir despesa no lote: linha 13/ }))
    const machineItem = screen.getByRole('checkbox', { name: /Incluir despesa no lote: linha 13/ }).closest('tr')!
    await chooseDisposition(user, machineItem, 'Confirmar no histórico legado')
    const machine = within(machineItem)
    expect(machine.getByRole('checkbox', { name: /Confirmo a divergência de valor desta despesa/ })).toBeInTheDocument()

    await user.click(commission.getByRole('checkbox', { name: /Conferi esta despesa/ }))
    await user.click(machine.getByRole('checkbox', { name: /Conferi esta despesa/ }))
    await user.click(machine.getByRole('checkbox', { name: /Confirmo a divergência de valor/ }))
    const base = machine.getByLabelText('Base de cálculo (escolha explícita)')
    await user.selectOptions(base, '')
    // Mudar o valor-base derruba o aceite e a divergência confirmados: valem só para o valor visto.
    expect(machine.getByRole('checkbox', { name: /Conferi esta despesa/ })).not.toBeChecked()
    await runPreflight(user)
    expect(machine.getByText(/Escolha explicitamente a base de cálculo/)).toBeInTheDocument()

    await user.selectOptions(base, 'sheet_calculated_revenue')
    await user.click(machine.getByRole('checkbox', { name: /Conferi esta despesa/ }))
    await user.click(machine.getByRole('checkbox', { name: /Confirmo a divergência de valor/ }))
    await runPreflight(user)
    expect(machine.queryByText(/Escolha explicitamente a base/)).toBeNull()
    const sentExpense = input(service, 2).expenseRows.find((r) => r.provenance.rowNumber === 13)!
    expect(sentExpense.revised.inputMode).toBe('percentage_of_base')
    expect(sentExpense.revised.fixedAmountCents).toBeNull()
    expect(sentExpense.revised.scopeRequest).toBe('legacy_period_history')

    await acknowledgeAndConfirm(user)
    await screen.findByRole('heading', { name: 'Relatório do lote confirmado' })
    const expenses = within(screen.getByRole('region', { name: 'Resultado por despesa' }))
    expect(expenses.getAllByText('Gravada no histórico legado')).toHaveLength(2)
    expect(expenses.getAllByText(/não pago, sem caixa/)).toHaveLength(2)
  })

  it('troca para valor fixo sem percentual nem base e exige zero explícito', async () => {
    const user = setup()
    renderSection(service)
    await openReview(user, [expenseWorkbook()])
    const commission = within(screen.getByRole('checkbox', { name: /Incluir despesa no lote: linha 12/ }).closest('tr')!)

    await user.click(commission.getByRole('radio', { name: /Valor fixo em R\$/ }))
    expect(commission.queryByLabelText('Percentual')).toBeNull()
    expect(commission.queryByLabelText('Base de cálculo (escolha explícita)')).toBeNull()
    const fixed = commission.getByLabelText('Valor em R$')
    await user.type(fixed, '0')
    const zero = commission.getByRole('checkbox', { name: /Confirmo que o valor é R\$ 0,00 nesta despesa/ })
    await user.click(commission.getByRole('checkbox', { name: /Conferi esta despesa/ }))
    await runPreflight(user)
    expect(commission.getByText(/Despesa com valor R\$ 0,00 exige confirmação explícita/)).toBeInTheDocument()
    await user.click(zero)
    await runPreflight(user)
    expect(commission.queryByText(/exige confirmação explícita/)).toBeNull()
    const sent = input(service, 1).expenseRows.find((r) => r.provenance.rowNumber === 12)!
    expect(sent.revised.percentBasisPoints).toBeNull()
    expect(sent.revised.baseKind).toBeNull()
    expect(sent.revised.fixedAmountCents).toBe(0)
  })
})
