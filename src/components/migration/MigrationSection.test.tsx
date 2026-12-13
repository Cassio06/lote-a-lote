import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { act, fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseBrowserMigrationBatch,
  type BatchParseResult,
  type ParseLocalMigrationBatchOptions,
} from '../../migration'
import type { ParseBrowserMigrationBatch } from './migrationModel'
import { MigrationSection } from './MigrationSection'
import {
  SALES_ROWS_MARCH,
  csvFile,
  manyRowsCsvFile,
  monthlyWorkbook,
  salesCsvFile,
  stockCsvFile,
} from './migrationTestFixtures'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

type User = ReturnType<typeof userEvent.setup>

function setup() {
  // `applyAccept: false` permite exercitar arquivos fora de .xlsx/.csv, que o leitor deve recusar.
  return userEvent.setup({ applyAccept: false })
}

function renderSection(
  parse: ParseBrowserMigrationBatch | null = vi.fn(parseBrowserMigrationBatch),
  props: { userId?: string; companyId?: string } = {},
) {
  const view = render(
    <MigrationSection
      userId={props.userId ?? 'user-1'}
      companyId={props.companyId ?? 'comp-1'}
      parseBrowserMigrationBatch={parse ?? undefined}
    />,
  )
  return { ...view, parse }
}

async function addFiles(user: User, ...files: File[]) {
  await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), files)
}

async function goToMapping(user: User) {
  await user.click(screen.getByRole('button', { name: /Avançar para o mapeamento/ }))
}

async function goToPreview(user: User) {
  await goToMapping(user)
  await user.click(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' }))
  await screen.findByRole('region', { name: /Prévia da aba/ })
}

function rowCheckbox(line: number, product: string) {
  return screen.getByRole('checkbox', {
    name: new RegExp(`Incluir na revisão: linha ${line} · ${product}`),
  })
}

function statValue(label: string): string {
  const term = screen.getAllByText(label).find((node) => node.tagName === 'DT')
  return term?.nextElementSibling?.textContent ?? ''
}

describe('MigrationSection · leitura e arquivos', () => {
  it('avisa quando o ambiente não oferece a leitura local', () => {
    renderSection(null)
    expect(screen.getByRole('alert')).toHaveTextContent('A leitura local de planilhas não está disponível')
  })

  it('mostra o estado vazio e não oferece efetivação', () => {
    renderSection()
    expect(screen.getByText(/Nenhum arquivo na sessão ainda/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /efetivar|gravar|salvar|confirmar importação/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Avançar para o mapeamento/ })).toBeDisabled()
  })

  it('lê vários arquivos pelo callback injetado, isola o recusado e preserva os válidos', async () => {
    const user = setup()
    const { parse } = renderSection()
    await addFiles(
      user,
      salesCsvFile('vendas_marco_2026.csv'),
      csvFile('notas.txt', 'não é planilha'),
      stockCsvFile('estoque_inicial.csv'),
    )

    expect(await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /estoque_inicial\.csv/ })).toBeInTheDocument()
    const rejected = screen.getByRole('region', { name: 'Arquivos recusados' })
    expect(within(rejected).getByText(/Arquivo recusado: notas\.txt/)).toBeInTheDocument()
    expect(within(rejected).getByText('Tipo de arquivo não aceito', { exact: false })).toBeInTheDocument()

    // Cada aba válida entra por padrão; a seleção dos válidos não se perde pelo erro de um arquivo.
    expect(screen.getByRole('button', { name: /Avançar para o mapeamento \(2 aba\(s\)\)/ })).toBeEnabled()

    const [files, options] = (parse as ReturnType<typeof vi.fn>).mock.calls[0] as [
      File[],
      ParseLocalMigrationBatchOptions,
    ]
    expect(files.map((file) => file.name)).toEqual(['vendas_marco_2026.csv', 'notas.txt', 'estoque_inicial.csv'])
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.sessionContext?.existingFileCount).toBe(0)
  })

  it('mostra erro por arquivo com file_read_failed sem bloquear os válidos', async () => {
    const user = setup()
    const real = await parseBrowserMigrationBatch([salesCsvFile('vendas_marco_2026.csv')])
    const failing: BatchParseResult = {
      ...real,
      outcomes: [
        ...real.outcomes,
        {
          ok: false,
          fileId: 'mig-b1-rejected-1',
          fileName: 'revogado.csv',
          sizeBytes: 10,
          contentSha256: null,
          error: {
            code: 'file_read_failed',
            message: 'Não foi possível ler os bytes locais deste arquivo no navegador.',
            detail: 'NotReadableError',
          },
        },
      ],
    }
    renderSection(vi.fn(async () => failing))
    await addFiles(user, salesCsvFile('vendas_marco_2026.csv'), csvFile('revogado.csv', 'x'))

    expect(await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })).toBeInTheDocument()
    const rejected = screen.getByRole('region', { name: 'Arquivos recusados' })
    expect(within(rejected).getByText(/Não foi possível ler os bytes locais/)).toBeInTheDocument()
    expect(within(rejected).getByText('NotReadableError')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Avançar para o mapeamento \(1 aba\(s\)\)/ })).toBeEnabled()
  })

  it('sinaliza conteúdo idêntico sem descartar e não reaproveita a identidade de uma ocorrência removida', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile('vendas_marco_2026.csv'), salesCsvFile('copia_vendas.csv'))
    await screen.findByRole('heading', { name: /copia_vendas\.csv/ })

    const notice = screen.getByRole('region', { name: 'Arquivos com conteúdo idêntico' })
    expect(notice).toHaveTextContent('vendas_marco_2026.csv e copia_vendas.csv')
    expect(screen.getAllByText('Conteúdo idêntico a outro arquivo da sessão')).toHaveLength(2)
    expect(screen.getByText(/-occ1$/)).toBeInTheDocument()
    expect(screen.getByText(/-occ2$/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Remover arquivo vendas_marco_2026\.csv/ }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remover arquivo' }))
    expect(screen.queryByRole('region', { name: 'Arquivos com conteúdo idêntico' })).toBeNull()

    await addFiles(user, salesCsvFile('vendas_marco_2026_de_novo.csv'))
    await screen.findByRole('heading', { name: /vendas_marco_2026_de_novo\.csv/ })
    // occ1 foi removida, occ2 segue na sessão: a nova leitura recebe occ3, não repete occ2.
    expect(screen.getByText(/-occ3$/)).toBeInTheDocument()
    expect(screen.getAllByText(/-occ2$/)).toHaveLength(1)
  })

  it('mostra leitura em andamento e cancela sem perder o que já estava na sessão', async () => {
    const user = setup()
    let seenSignal: AbortSignal | undefined
    const parse: ParseBrowserMigrationBatch = vi.fn((files, options) => {
      seenSignal = options?.signal
      if (files[0]?.name === 'primeiro.csv') {
        return parseBrowserMigrationBatch(files, options)
      }
      return new Promise<BatchParseResult>((resolve) => {
        options?.signal?.addEventListener('abort', () =>
          resolve({
            outcomes: [
              {
                ok: false,
                fileId: 'mig-b2-rejected-1',
                fileName: files[0]!.name,
                sizeBytes: files[0]!.size,
                contentSha256: null,
                error: { code: 'cancelled', message: 'Leitura cancelada antes de processar este arquivo.' },
              },
            ],
            batchErrors: [
              { code: 'cancelled', severity: 'warning', message: 'Leitura do lote interrompida por cancelamento.' },
            ],
            duplicateContentGroups: [],
            usage: { filesCount: 1, totalBytes: 0, totalCells: 0 },
          }),
        )
      })
    })
    renderSection(parse)

    await addFiles(user, salesCsvFile('primeiro.csv'))
    await screen.findByRole('heading', { name: /primeiro\.csv/ })

    await addFiles(user, salesCsvFile('segundo.csv', ['Item;1,00;1;1,00;2,00;2,00']), salesCsvFile('terceiro.csv'))
    expect(await screen.findByText(/Lendo 2 arquivo\(s\) no navegador/)).toBeInTheDocument()
    expect(screen.getByLabelText('Leitura em andamento')).toBeInTheDocument()
    expect(screen.getByLabelText('Selecionar arquivos XLSX ou CSV')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Remover arquivo primeiro\.csv/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Cancelar leitura' }))
    expect(seenSignal?.aborted).toBe(true)

    expect(await screen.findByText(/Leitura do lote interrompida por cancelamento/)).toBeInTheDocument()
    expect(screen.getByText(/1 arquivo\(s\) não foram lidos: terceiro\.csv/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /primeiro\.csv/ })).toBeInTheDocument()
    expect(screen.queryByText(/Lendo 2 arquivo/)).toBeNull()
    expect(screen.getByLabelText('Selecionar arquivos XLSX ou CSV')).toBeEnabled()
  })

  it('Limpar preparação durante a leitura descarta por inteiro o resultado parcial que chega depois', async () => {
    const user = setup()
    let releaseSecond: (result: BatchParseResult) => void = () => undefined
    let secondSignal: AbortSignal | undefined
    let calls = 0
    const parse: ParseBrowserMigrationBatch = vi.fn((files, options) => {
      calls += 1
      if (calls === 2) {
        secondSignal = options?.signal
        return new Promise<BatchParseResult>((resolve) => {
          releaseSecond = resolve
        })
      }
      return parseBrowserMigrationBatch(files, options)
    })
    renderSection(parse)

    await addFiles(user, salesCsvFile('primeiro.csv'))
    await screen.findByRole('heading', { name: /primeiro\.csv/ })

    await addFiles(user, salesCsvFile('segundo.csv', ['Item;1,00;1;1,00;2,00;2,00']), csvFile('notas.txt', 'x'))
    await screen.findByText(/Lendo 2 arquivo\(s\) no navegador/)
    await user.click(screen.getByRole('button', { name: 'Limpar preparação' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Descartar preparação' }))
    expect(secondSignal?.aborted).toBe(true)
    expect(screen.queryByText(/Lendo 2 arquivo/)).toBeNull()
    expect(screen.getByText(/Nenhum arquivo na sessão ainda/)).toBeInTheDocument()

    // O leitor ainda devolve progresso parcial: um arquivo lido, uma recusa e um aviso.
    const partial = await parseBrowserMigrationBatch([
      salesCsvFile('segundo.csv', ['Item;1,00;1;1,00;2,00;2,00']),
      csvFile('notas.txt', 'x'),
    ])
    await act(async () => {
      releaseSecond({
        ...partial,
        batchErrors: [{ code: 'cancelled', severity: 'warning', message: 'Leitura do lote interrompida (parcial).' }],
      })
    })

    expect(screen.queryByRole('heading', { name: /segundo\.csv/ })).toBeNull()
    expect(screen.queryByRole('heading', { name: /primeiro\.csv/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Arquivos recusados' })).toBeNull()
    expect(screen.queryByText(/interrompida \(parcial\)/)).toBeNull()
    expect(screen.getByText(/Nenhum arquivo na sessão ainda/)).toBeInTheDocument()
    expect(screen.getByLabelText('Selecionar arquivos XLSX ou CSV')).toBeEnabled()

    // A seleção seguinte funciona normalmente, com identidades recomeçando do zero.
    await addFiles(user, salesCsvFile('terceiro.csv'))
    expect(await screen.findByRole('heading', { name: /terceiro\.csv/ })).toBeInTheDocument()
    expect(screen.getByText(/-occ1$/)).toBeInTheDocument()
    expect(screen.queryByText(/Lendo \d+ arquivo/)).toBeNull()
  })

  it('Limpar durante a leitura não interfere numa nova leitura iniciada logo depois', async () => {
    const user = setup()
    const pendingCalls: { files: readonly File[]; resolve: (result: BatchParseResult) => void }[] = []
    const parse: ParseBrowserMigrationBatch = vi.fn(
      (files) => new Promise<BatchParseResult>((resolve) => pendingCalls.push({ files, resolve })),
    )
    renderSection(parse)
    await addFiles(user, salesCsvFile('primeiro.csv'))
    await screen.findByText(/Lendo 1 arquivo\(s\) no navegador/)
    await user.click(screen.getByRole('button', { name: 'Limpar preparação' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Descartar preparação' }))
    await addFiles(user, salesCsvFile('segundo.csv', ['Item;1,00;1;1,00;2,00;2,00']))
    await screen.findByText(/Lendo 1 arquivo\(s\) no navegador/)

    // A leitura descartada termina antes da vigente e não pode encerrar nem preencher o estado dela.
    const first = await parseBrowserMigrationBatch(pendingCalls[0]!.files)
    await act(async () => {
      pendingCalls[0]!.resolve(first)
    })
    expect(screen.queryByRole('heading', { name: /primeiro\.csv/ })).toBeNull()
    expect(screen.getByText(/Lendo 1 arquivo\(s\) no navegador/)).toBeInTheDocument()

    const second = await parseBrowserMigrationBatch(pendingCalls[1]!.files)
    await act(async () => {
      pendingCalls[1]!.resolve(second)
    })
    expect(await screen.findByRole('heading', { name: /segundo\.csv/ })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /primeiro\.csv/ })).toBeNull()
    expect(screen.queryByText(/Lendo \d+ arquivo/)).toBeNull()
  })

  it('preserva os arquivos já lidos quando o callback falha', async () => {
    const user = setup()
    let calls = 0
    const parse: ParseBrowserMigrationBatch = vi.fn(async (files, options) => {
      calls += 1
      if (calls === 2) {
        throw new Error('falha simulada')
      }
      return parseBrowserMigrationBatch(files, options)
    })
    renderSection(parse)
    await addFiles(user, salesCsvFile('primeiro.csv'))
    await screen.findByRole('heading', { name: /primeiro\.csv/ })

    await addFiles(user, salesCsvFile('segundo.csv', ['Item;1,00;1;1,00;2,00;2,00']))
    expect(await screen.findByText(/Não foi possível ler este lote: falha simulada/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /primeiro\.csv/ })).toBeInTheDocument()
    expect(screen.getByLabelText('Selecionar arquivos XLSX ou CSV')).toBeEnabled()
  })

  it('não atualiza estado nem lança erro quando a seção é desmontada durante a leitura', async () => {
    const user = setup()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let release: (result: BatchParseResult) => void = () => undefined
    let aborted = false
    const parse: ParseBrowserMigrationBatch = vi.fn(
      (_files, options) =>
        new Promise<BatchParseResult>((resolve) => {
          release = resolve
          options?.signal?.addEventListener('abort', () => {
            aborted = true
          })
        }),
    )
    const { unmount } = renderSection(parse)
    await addFiles(user, salesCsvFile())
    await screen.findByText(/Lendo 1 arquivo\(s\) no navegador/)
    unmount()
    expect(aborted).toBe(true)
    await act(async () => {
      release({ outcomes: [], batchErrors: [], duplicateContentGroups: [], usage: { filesCount: 0, totalBytes: 0, totalCells: 0 } })
    })
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('descarta todo o estado quando a empresa muda', async () => {
    const user = setup()
    const parse = vi.fn(parseBrowserMigrationBatch)
    const { rerender } = renderSection(parse)
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })

    rerender(<MigrationSection userId="user-1" companyId="comp-2" parseBrowserMigrationBatch={parse} />)
    expect(screen.queryByRole('heading', { name: /vendas_marco_2026\.csv/ })).toBeNull()
    expect(screen.getByText(/Nenhum arquivo na sessão ainda/)).toBeInTheDocument()
  })

  it('mostra aba oculta desmarcada e aceita XLSX com TOTAL no meio', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, monthlyWorkbook())
    await screen.findByRole('heading', { name: /Lucro_Abril_2026\.xlsx/ })

    expect(screen.getByRole('checkbox', { name: /Planilha de Lucro por Venda/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Rascunho oculto/ })).not.toBeChecked()
    expect(screen.getByText('Aba oculta')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Avançar para o mapeamento \(1 aba\(s\)\)/ })).toBeEnabled()
  })
})

describe('MigrationSection · mapeamento e competência', () => {
  it('sugere o mês de referência do nome do arquivo, permite editar, remover e restaurar', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToMapping(user)

    const month = screen.getByLabelText('Mês de referência')
    expect(month).toHaveValue('2026-03')
    expect(screen.getByText(/Mês sugerido pela detecção/)).toBeInTheDocument()

    fireEvent.change(month, { target: { value: '2026-05' } })
    expect(month).toHaveValue('2026-05')
    expect(screen.getByText(/Mês informado por você/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sem mês de referência' }))
    expect(month).toHaveValue('')
    expect(screen.getByText(/Mês de referência ausente por escolha sua/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Usar a sugerida' }))
    expect(month).toHaveValue('2026-03')
  })

  it('exige o produto mapeado, aponta o motivo e libera a prévia ao corrigir', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToMapping(user)

    const product = screen.getByLabelText('Produto vendido (obrigatório)')
    await user.selectOptions(product, '')
    expect(screen.getByRole('alert')).toHaveTextContent('Mapeie a coluna de produto')
    expect(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' })).toBeDisabled()
    // Etapa ainda não liberada: aparece como texto do indicador, sem cara nem papel de botão.
    expect(screen.queryByRole('button', { name: /3\. Prévia/ })).toBeNull()
    expect(screen.getByText(/3\. Prévia \(não grava nada\)/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Restaurar a detecção automática' }))
    expect(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' })).toBeEnabled()
  })

  it('avisa quando a mesma coluna é usada em dois campos e mostra a nota sobre separador de CSV', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToMapping(user)

    expect(screen.getByText(/Separador detectado: ;/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Quantidade'), '1')
    expect(screen.getByText(/mapeada para mais de um campo/)).toBeInTheDocument()
  })

  it('leva o foco ao título da etapa ao navegar', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToMapping(user)
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Conferir o mapeamento e a competência' })).toHaveFocus(),
    )
  })
})

function cellOf(row: HTMLElement, label: string): HTMLElement {
  const cell = row.querySelector<HTMLElement>(`td[data-label="${label}"]`)
  if (!cell) throw new Error(`Coluna ausente: ${label}`)
  return cell
}

describe('MigrationSection · prévia e seleção', () => {
  it('parte só com as linhas prontas e não converte ausente em zero', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    expect(rowCheckbox(2, 'Placa de vídeo Alfa')).toBeChecked()
    expect(rowCheckbox(3, 'Memória Beta 16GB')).toBeChecked()
    expect(rowCheckbox(4, 'Fonte Gama')).not.toBeChecked()
    expect(rowCheckbox(5, 'Cabo Delta')).not.toBeChecked()
    expect(rowCheckbox(6, '12345')).not.toBeChecked()

    expect(statValue('Linhas candidatas')).toBe('5')
    expect(statValue('Incluídas na revisão')).toBe('2')
    expect(statValue('Pendentes fora')).toBe('3')

    const gamma = rowCheckbox(4, 'Fonte Gama').closest('tr')!
    expect(cellOf(gamma, 'Quantidade')).toHaveTextContent('Sem dado')
    expect(cellOf(gamma, 'Custo unitário')).toHaveTextContent('Sem dado')
    expect(within(gamma).getByText('Pendente de confirmação')).toBeInTheDocument()
    expect(within(gamma).getByText(/Fonte: vendas_marco_2026\.csv · aba “CSV” · linha 4/)).toBeInTheDocument()

    const delta = rowCheckbox(5, 'Cabo Delta').closest('tr')!
    expect(cellOf(delta, 'Custo unitário')).toHaveTextContent('(zero informado)')

    const numeric = rowCheckbox(6, '12345').closest('tr')!
    expect(within(numeric).getByText('Nome numérico preservado')).toBeInTheDocument()

    // Competência vem do nome do arquivo e não vira data de venda.
    expect(cellOf(gamma, 'Mês de referência')).toHaveTextContent('somente mês')
  })

  it('só inclui uma pendente por ação explícita e a ação é reversível', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    expect(statValue('Pendentes incluídas')).toBe('0')
    await user.click(rowCheckbox(4, 'Fonte Gama'))
    expect(rowCheckbox(4, 'Fonte Gama')).toBeChecked()
    expect(statValue('Pendentes incluídas')).toBe('1')
    expect(screen.getByText('Incluída por você')).toBeInTheDocument()

    // "Incluir todas as prontas" nunca marca pendentes, mas mantém a que o usuário incluiu.
    await user.click(screen.getByRole('button', { name: 'Limpar seleção da aba' }))
    expect(statValue('Incluídas na revisão')).toBe('0')
    await user.click(screen.getByRole('button', { name: 'Incluir todas as prontas' }))
    expect(rowCheckbox(2, 'Placa de vídeo Alfa')).toBeChecked()
    expect(rowCheckbox(5, 'Cabo Delta')).not.toBeChecked()
    expect(rowCheckbox(4, 'Fonte Gama')).not.toBeChecked()

    await user.click(rowCheckbox(4, 'Fonte Gama'))
    await user.click(screen.getByRole('button', { name: 'Incluir todas as prontas' }))
    expect(rowCheckbox(4, 'Fonte Gama')).toBeChecked()
    await user.click(rowCheckbox(4, 'Fonte Gama'))
    expect(rowCheckbox(4, 'Fonte Gama')).not.toBeChecked()
    expect(statValue('Pendentes incluídas')).toBe('0')
  })

  it('soma só o que é calculável e informa as linhas sem valor', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    await user.click(rowCheckbox(4, 'Fonte Gama'))
    expect(statValue('Custo total calculável')).toMatch(/R\$\s1\.500,00/)
    expect(statValue('Linhas sem valor calculável')).toBe('1 no custo · 1 na receita')
    expect(screen.getByText(/ausência não vira zero/)).toBeInTheDocument()
  })

  it('mostra cobertura, controle TOTAL e reconciliação sem tratá-los como registros', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    const coverage = screen.getByRole('region', { name: 'Cobertura da leitura da aba' })
    expect(within(coverage).getByText(/7 linha\(s\) lida\(s\) na aba/)).toBeInTheDocument()
    expect(within(coverage).getByText('Controle TOTAL')).toBeInTheDocument()
    expect(within(coverage).getByText(/Linha 7 · Total/)).toBeInTheDocument()
    expect(within(coverage).getAllByText(/TOTAL da planilha:/)).toHaveLength(2)
    // O TOTAL não aparece como linha da lista de registros.
    expect(screen.getAllByRole('checkbox').filter((box) => /linha 7 ·/.test(box.getAttribute('aria-label') ?? ''))).toHaveLength(0)
  })

  it('prepara estoque inicial em prévia própria, com datas preservadas e sem competência de venda', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, stockCsvFile())
    await screen.findByRole('heading', { name: /estoque_inicial\.csv/ })
    await goToPreview(user)

    expect(screen.getByText(/Estoque inicial: revisão antes de qualquer efetivação/)).toBeInTheDocument()
    expect(screen.getByText('Não se aplica ao estoque')).toBeInTheDocument()
    const first = rowCheckbox(2, 'RTX 4070 Sintética').closest('tr')!
    expect(cellOf(first, 'Data de entrada')).toHaveTextContent('15/11/2026')
    const second = rowCheckbox(3, 'Memória DDR5 32GB').closest('tr')!
    expect(cellOf(second, 'Custo unitário')).toHaveTextContent('Sem dado')
    expect(cellOf(second, 'Data de entrada')).toHaveTextContent('Sem dado')
    expect(rowCheckbox(3, 'Memória DDR5 32GB')).not.toBeChecked()
  })

  it('redefine a seleção ao mudar o mapeamento, mas mantém ao mudar só o mês de referência', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)
    await user.click(rowCheckbox(4, 'Fonte Gama'))

    await user.click(screen.getByRole('button', { name: 'Ajustar mapeamento' }))
    await screen.findByLabelText('Mês de referência')
    fireEvent.change(screen.getByLabelText('Mês de referência'), { target: { value: '2026-07' } })
    await user.click(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' }))
    await screen.findByRole('region', { name: /Prévia da aba/ })
    expect(rowCheckbox(4, 'Fonte Gama')).toBeChecked()
    expect(screen.getAllByText(/Julho\/2026/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Ajustar mapeamento' }))
    await user.selectOptions(await screen.findByLabelText('Preço de venda unitário'), '')
    await user.click(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' }))
    await screen.findByRole('region', { name: /Prévia da aba/ })
    expect(rowCheckbox(4, 'Fonte Gama')).not.toBeChecked()
  })

  it('filtra por busca e status e pagina muitas linhas', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, manyRowsCsvFile(60))
    await screen.findByRole('heading', { name: /vendas_junho_2026\.csv/ })
    await goToPreview(user)

    expect(screen.getByText('Mostrando 1 a 25 de 60 linha(s).')).toBeInTheDocument()
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Anterior/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /Próxima/ }))
    expect(screen.getByText('Mostrando 26 a 50 de 60 linha(s).')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Buscar por produto ou número da linha'), 'sintetico 042')
    expect(screen.getByText('Mostrando 1 a 1 de 1 linha(s).')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Buscar por produto ou número da linha'))
    await user.type(screen.getByLabelText('Buscar por produto ou número da linha'), 'inexistente')
    expect(screen.getByText('Nenhuma linha corresponde à busca ou ao filtro.')).toBeInTheDocument()

    await user.clear(screen.getByLabelText('Buscar por produto ou número da linha'))
    await user.selectOptions(screen.getByLabelText('Mostrar'), 'pending')
    expect(screen.getByText('Nenhuma linha corresponde à busca ou ao filtro.')).toBeInTheDocument()
  })

  it('lê XLSX com fórmula em cache como valor a conferir e mantém a aba oculta fora', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, monthlyWorkbook())
    await screen.findByRole('heading', { name: /Lucro_Abril_2026\.xlsx/ })
    await goToPreview(user)

    expect(screen.queryByRole('tab', { name: /Rascunho oculto/ })).toBeNull()
    const ssd = rowCheckbox(9, 'SSD Zeta 1TB').closest('tr')!
    expect(within(ssd).getByText(/cache de fórmula, a conferir/)).toBeInTheDocument()
    const coverage = screen.getByRole('region', { name: 'Cobertura da leitura da aba' })
    expect(within(coverage).getByText(/Linha 10 · TOTAL/)).toBeInTheDocument()
  })

  it('renderiza textos de entrada como texto, sem interpretar HTML', async () => {
    const user = setup()
    renderSection()
    await addFiles(
      user,
      salesCsvFile('vendas_marco_2026.csv', [
        '<img src=x onerror=alert(1)>;10,00;1;10,00;20,00;20,00',
        '=HYPERLINK("http://exemplo.invalid");10,00;1;10,00;20,00;20,00',
      ]),
    )
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    expect(screen.getAllByText('<img src=x onerror=alert(1)>').length).toBeGreaterThan(0)
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('a[href]')).toBeNull()
  })
})

describe('MigrationSection · teclado, foco e abas', () => {
  it('navega entre abas pelas setas, Home e End com foco acompanhando a seleção', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile('vendas_marco_2026.csv'), stockCsvFile('estoque_inicial.csv'))
    await screen.findByRole('heading', { name: /estoque_inicial\.csv/ })
    await goToPreview(user)

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(2)
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveAttribute('tabindex', '0')
    expect(tabs[1]).toHaveAttribute('tabindex', '-1')

    tabs[0]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveFocus()
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(/estoque_inicial\.csv/)
    expect(screen.getByRole('region', { name: /Prévia da aba CSV do arquivo estoque_inicial\.csv/ })).toBeInTheDocument()

    await user.keyboard('{ArrowRight}')
    expect(screen.getAllByRole('tab')[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getAllByRole('tab')[1]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getAllByRole('tab')[0]).toHaveFocus()
  })

  it('alcança o seletor de arquivos e marca linhas só pelo teclado', async () => {
    const user = setup()
    renderSection()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Sobre a preparação local' })).toHaveFocus()
    await user.tab()
    expect(screen.getByLabelText('Selecionar arquivos XLSX ou CSV')).toHaveFocus()

    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    await goToPreview(user)

    const pending = rowCheckbox(4, 'Fonte Gama')
    pending.focus()
    await user.keyboard(' ')
    expect(pending).toBeChecked()
    expect(pending).toHaveAccessibleDescription(/confirma que você revisou as pendências/)
  })
})

describe('MigrationSection · isolamento de efeitos', () => {
  let setItem: ReturnType<typeof vi.spyOn>
  let removeItem: ReturnType<typeof vi.spyOn>
  let fetchSpy: ReturnType<typeof vi.fn>
  let xhrOpen: ReturnType<typeof vi.spyOn>
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    setItem = vi.spyOn(Storage.prototype, 'setItem')
    removeItem = vi.spyOn(Storage.prototype, 'removeItem')
    fetchSpy = vi.fn(() => Promise.reject(new Error('rede não deve ser usada')))
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    xhrOpen = vi.spyOn(XMLHttpRequest.prototype, 'open')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    globalThis.fetch = originalFetch
  })

  it('ler, mapear, revisar e selecionar não escreve em armazenamento nem usa a rede', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile(), stockCsvFile(), monthlyWorkbook())
    await screen.findByRole('heading', { name: /Lucro_Abril_2026\.xlsx/ })
    await goToMapping(user)
    fireEvent.change(screen.getAllByLabelText('Mês de referência')[0]!, { target: { value: '2026-08' } })
    await user.click(screen.getByRole('button', { name: 'Gerar prévia (não grava nada)' }))
    await screen.findByRole('region', { name: /Prévia da aba/ })
    await user.click(rowCheckbox(4, 'Fonte Gama'))
    await user.click(screen.getByRole('button', { name: 'Limpar seleção da aba' }))
    await user.click(screen.getByRole('button', { name: 'Incluir todas as prontas' }))
    await user.click(screen.getByRole('button', { name: 'Limpar preparação' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Descartar preparação' }))

    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhrOpen).not.toHaveBeenCalled()
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(screen.queryByRole('button', { name: /efetivar|gravar|salvar|confirmar importação/i })).toBeNull()
  })

  it('mantém os dados de teste usados como entrada sem alteração', async () => {
    const user = setup()
    renderSection()
    const original = SALES_ROWS_MARCH.join('\n')
    const file = salesCsvFile()
    const before = await file.text()
    await addFiles(user, file)
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })
    expect(await file.text()).toBe(before)
    expect(before).toContain(original)
  })
})

describe('AUD-D · indicador de etapas da importação', () => {
  function stepItems() {
    const nav = screen.getByRole('navigation', { name: 'Etapas da preparação' })
    return within(nav).getAllByRole('listitem')
  }

  it('é uma lista com a etapa atual em aria-current="step" e sem botão onde não dá para clicar', async () => {
    const user = setup()
    renderSection()
    await addFiles(user, salesCsvFile())
    await screen.findByRole('heading', { name: /vendas_marco_2026\.csv/ })

    const items = stepItems()
    const current = items.filter((item) => item.getAttribute('aria-current') === 'step')
    expect(current).toHaveLength(1)
    expect(current[0]).toHaveTextContent('1. Arquivos e abas')
    expect(within(current[0]!).queryByRole('button')).toBeNull()

    const nav = screen.getByRole('navigation', { name: 'Etapas da preparação' })
    // Etapas que ainda não podem ser abertas viram texto, nunca botão desabilitado.
    expect(within(nav).queryAllByRole('button').every((button) => !button.hasAttribute('disabled'))).toBe(true)
    expect(within(nav).getByText(/3\. Prévia \(não grava nada\)/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/em memória/i)

    await goToMapping(user)
    const afterNext = stepItems()
    expect(afterNext.find((item) => item.getAttribute('aria-current') === 'step')).toHaveTextContent('2. Mapeamento')
    // A etapa já concluída continua clicável para voltar.
    expect(within(afterNext[0]!).getByRole('button', { name: /1\. Arquivos e abas/ })).toBeEnabled()
  })
})
