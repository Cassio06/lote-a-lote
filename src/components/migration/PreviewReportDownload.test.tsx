import { ToastProvider } from '../ui/Toast'
import { render as renderView, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadFile } from '../../app/downloadFile'
import {
  buildMigrationPreviewReportFile,
  parseBrowserMigrationBatch,
  type MigrationPreviewReportSheet,
} from '../../migration'
import { MigrationSection } from './MigrationSection'
import { buildPreviewForSheet, type RejectedFileEntry } from './migrationModel'
import { csvFile, monthlyWorkbook, salesCsvFile } from './migrationTestFixtures'
import { PreviewStep } from './PreviewStep'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

vi.mock('../../app/downloadFile', () => ({ downloadFile: vi.fn() }))
vi.mock('../../migration', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../migration')>()
  return { ...original, buildMigrationPreviewReportFile: vi.fn(original.buildMigrationPreviewReportFile) }
})
vi.mock('./migrationModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('./migrationModel')>()
  return { ...original, buildPreviewForSheet: vi.fn(original.buildPreviewForSheet) }
})

const REPORT_BUTTON = 'Baixar relatório da prévia (JSON)'

function setup() {
  return userEvent.setup({ applyAccept: false })
}

async function goToPreview(user: ReturnType<typeof setup>, ...files: File[]) {
  render(
    <MigrationSection
      userId="user-1"
      companyId="comp-1"
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
    />,
  )
  await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), files)
  await screen.findByRole('heading', { name: new RegExp(files[0]!.name.replace('.', '\\.')) })
  await user.click(screen.getByRole('button', { name: /Avançar para o mapeamento/ }))
  await user.click(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' }))
  await screen.findByRole('region', { name: /Prévia da aba/ })
}

function lastReportInput() {
  const calls = vi.mocked(buildMigrationPreviewReportFile).mock.calls
  return calls[calls.length - 1]![0]
}

function preparedSheet(sheets: readonly MigrationPreviewReportSheet[], sheetName: string) {
  const sheet = sheets.find((item) => item.status === 'prepared' && item.preview.sheetName === sheetName)
  if (!sheet || sheet.status !== 'prepared') {
    throw new Error(`aba preparada ${sheetName} ausente do relatório`)
  }
  return sheet
}

function statValue(label: string): string {
  const term = screen.getAllByText(label).find((node) => node.tagName === 'DT')
  return term?.nextElementSibling?.textContent ?? ''
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  // mockReset volta cada vi.fn à implementação original, mesmo quando uma asserção falha no meio do caso.
  vi.mocked(downloadFile).mockReset()
  vi.mocked(buildMigrationPreviewReportFile).mockReset()
  vi.mocked(buildPreviewForSheet).mockReset()
  vi.unstubAllGlobals()
})

describe('PreviewStep · download JSON local da prévia', () => {
  it('baixa o arquivo real do construtor: centavos em texto, zero distinto de ausente e sem células brutas', async () => {
    const user = setup()
    await goToPreview(user, monthlyWorkbook(), salesCsvFile(), csvFile('notas.txt', 'não é planilha'))
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))

    const file = vi.mocked(downloadFile).mock.calls[0]![0]
    expect(file.filename).toBe('relatorio-previa-migracao.json')
    expect(file.mimeType).toBe('application/json;charset=utf-8')
    const report = JSON.parse(file.content)
    expect(report).toMatchObject({ schemaVersion: 'migration-preview-report.v1', effect: 'preview_only' })
    expect(report.rejectedFiles).toEqual([
      { fileName: 'notas.txt', contentSha256: null, reasonCode: 'unsupported_extension' },
    ])
    expect(report.sheets.map((sheet: { status: string }) => sheet.status).sort()).toEqual([
      'prepared',
      'prepared',
      'skipped',
    ])

    const csv = report.sheets.find((sheet: { fileName: string }) => sheet.fileName === 'vendas_marco_2026.csv')
    expect(csv.salesRows).toHaveLength(5)
    // Zero informado (Cabo Delta, linha 5) é '0'; ausente (Fonte Gama, linha 4) é null.
    const byRow = new Map<number, { unitCostCents: string | null; isExplicitZeroCost: boolean }>(
      csv.salesRows.map((row: { rowNumber: number }) => [row.rowNumber, row]),
    )
    expect(byRow.get(5)).toMatchObject({ unitCostCents: '0', isExplicitZeroCost: true })
    expect(byRow.get(4)).toMatchObject({ unitCostCents: null, isExplicitZeroCost: false })
    // Subtotais: só as 2 linhas prontas na seleção inicial; Gama não tem valor conhecido e fica fora da contagem.
    expect(csv.selection).toMatchObject({
      selectedRowsCount: 2,
      cost: { subtotalCents: '150000', knownRows: 2, totalRows: 2 },
      revenue: { subtotalCents: '224000', knownRows: 2, totalRows: 2 },
    })
    expect(csv.totals.cost).toMatchObject({ knownRows: 4, totalRows: 5 })

    // Nenhuma célula bruta, descrição de produto, nome de aba de dados bruta ou identificador de sessão.
    for (const raw of ['Placa de vídeo Alfa', 'Memória Beta', 'Fonte Gama', 'Cabo Delta', '1.200,00']) {
      expect(file.content).not.toContain(raw)
    }
    expect(file.content).not.toContain('sheetKey')
    expect(file.content).not.toContain('fileId')
  })

  it('entrega ao construtor as abas preparadas, as fora da prévia como skipped e os arquivos recusados', async () => {
    const user = setup()
    await goToPreview(user, monthlyWorkbook(), salesCsvFile(), csvFile('notas.txt', 'não é planilha'))

    expect(screen.getByText(/gerado neste aparelho, sem envio/)).toBeInTheDocument()
    expect(downloadFile).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))

    const input = lastReportInput()
    const statuses = input.sheets.map((sheet) => sheet.status)
    expect(statuses.filter((status) => status === 'prepared')).toHaveLength(2)
    expect(statuses.filter((status) => status === 'skipped')).toHaveLength(1)
    expect(statuses).not.toContain('failed')

    const hidden = input.sheets.find((sheet) => sheet.status === 'skipped')
    expect(hidden).toMatchObject({
      status: 'skipped',
      fileName: 'Lucro_Abril_2026.xlsx',
      sheetName: 'Rascunho oculto',
      reason: expect.stringContaining('oculta'),
    })
    expect(hidden).toMatchObject({ contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/) })

    expect(input.rejectedFiles).toEqual([
      expect.objectContaining({ fileName: 'notas.txt', reasonCode: 'unsupported_extension' }),
    ])

    expect(downloadFile).toHaveBeenCalledTimes(1)
    const built = vi.mocked(buildMigrationPreviewReportFile).mock.results[0]!.value
    expect(vi.mocked(downloadFile).mock.calls[0]![0]).toBe(built)
    expect(screen.getByText('Relatório gerado neste aparelho.')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /efetivar|gravar|salvar|confirmar importação/i })).toBeNull()
  })

  it('usa a mesma seleção da tela, inclusive a pendente incluída por ação do usuário', async () => {
    const user = setup()
    await goToPreview(user, salesCsvFile())
    expect(statValue('Incluídas na revisão')).toBe('2')

    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))
    const before = preparedSheet(lastReportInput().sheets, 'CSV')
    expect(before.selection.selectedRowIds).toHaveLength(2)
    expect(before.selection.confirmedPendingRowIds).toEqual([])

    await user.click(screen.getByRole('checkbox', { name: /Incluir na revisão: linha 4 · Fonte Gama/ }))
    expect(statValue('Incluídas na revisão')).toBe('3')
    expect(statValue('Pendentes incluídas por você')).toBe('1')

    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))
    const after = preparedSheet(lastReportInput().sheets, 'CSV')
    const gammaId = after.preview.salesRows.find((row) => row.provenance.rowNumber === 4)!.id
    expect(after.selection.selectedRowIds).toHaveLength(3)
    expect(after.selection.selectedRowIds).toContain(gammaId)
    expect(after.selection.confirmedPendingRowIds).toEqual([gammaId])
    expect(downloadFile).toHaveBeenCalledTimes(2)
  })

  it('marca como failed só a aba cuja prévia falhou, sem confundir com as fora da prévia', async () => {
    const user = setup()
    const actual = await vi.importActual<typeof import('./migrationModel')>('./migrationModel')
    vi.mocked(buildPreviewForSheet).mockImplementation((ref) =>
      ref.file.fileName.endsWith('.csv')
        ? { ok: false, message: 'Falha simulada ao montar a prévia (detalhe interno).' }
        : actual.buildPreviewForSheet(ref),
    )
    await goToPreview(user, monthlyWorkbook(), salesCsvFile())
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))

    const sheets = lastReportInput().sheets
    expect(sheets.map((sheet) => sheet.status).sort()).toEqual(['failed', 'prepared', 'skipped'])
    const failed = sheets.find((sheet) => sheet.status === 'failed')
    expect(failed).toMatchObject({
      fileName: 'vendas_marco_2026.csv',
      reason: 'Prévia não preparada com o mapeamento atual.',
    })
    // Só a aba falha entra na checagem de texto: as preparadas carregam bigint e não serializam direto.
    expect(JSON.stringify(failed)).not.toContain('Falha simulada')
    expect(sheets.find((sheet) => sheet.status === 'skipped')).toMatchObject({ sheetName: 'Rascunho oculto' })
  })

  it.each([
    ['o download', () => vi.mocked(downloadFile).mockImplementationOnce(() => { throw new Error('bloqueado') })],
    ['a geração', () => vi.mocked(buildMigrationPreviewReportFile).mockImplementationOnce(() => { throw new Error('falha') })],
  ])('mostra aviso discreto quando %s falha e mantém prévia e seleção', async (_label, arrange) => {
    const user = setup()
    await goToPreview(user, salesCsvFile())
    arrange()
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))

    const notice = screen.getByText(/Não foi possível baixar o relatório agora/)
    expect(notice.closest('[role="status"]')).not.toBeNull()
    expect(within(notice.closest('[role="status"]') as HTMLElement).getByText(/Informação/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('region', { name: /Prévia da aba/ })).toBeInTheDocument()
    expect(statValue('Incluídas na revisão')).toBe('2')

    // Nova tentativa funciona e o aviso some.
    vi.mocked(downloadFile).mockImplementation(() => undefined)
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))
    expect(screen.queryByText(/Não foi possível baixar o relatório agora/)).toBeNull()
    expect(screen.getByText('Relatório gerado neste aparelho.')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sem abas na prévia ainda oferece o relatório quando há arquivo recusado', async () => {
    const user = setup()
    const rejected: RejectedFileEntry = {
      kind: 'rejected',
      entryId: 'entry-1',
      fileId: 'file-1',
      fileName: 'macro.xlsm',
      sizeBytes: 4,
      contentSha256: null,
      error: { code: 'active_content_rejected', message: 'Conteúdo ativo recusado.' },
    }
    render(
      <PreviewStep
        results={[]}
        allRefs={[]}
        rejectedFiles={[rejected]}
        selections={{}}
        onChangeSelection={() => undefined}
        onBackToMapping={() => undefined}
        onBackToFiles={() => undefined}
      />,
    )
    expect(screen.getByText(/Nenhuma aba para mostrar/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: REPORT_BUTTON }))
    expect(lastReportInput()).toEqual({
      sheets: [],
      rejectedFiles: [{ fileName: 'macro.xlsm', contentSha256: null, reasonCode: 'active_content_rejected' }],
    })
    expect(downloadFile).toHaveBeenCalledTimes(1)
  })
})
