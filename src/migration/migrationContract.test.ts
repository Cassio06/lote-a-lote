import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MIGRATION_LIMITS,
  MIGRATION_CONTRACT_VERSION,
  MIGRATION_MAPPING_VERSION,
  MIGRATION_PREPARATION_DEFAULTS,
  buildMigrationPreviewReportFile,
  buildSheetPreview,
  calculatePercentOfCents,
  clearSheetSelection,
  createInitialSheetSelection,
  detectSheetProfile,
  formatCompetencePeriod,
  parseBrowserMigrationBatch,
  parseLocalMigrationBatch,
  parseLocalMigrationPayload,
  parsePtBrMoneyCell,
  parsePtBrPercentCell,
  parseQuantityCell,
  selectSheetCandidateRows,
  summarizeSheetSelection,
  toggleRowSelection,
  type LocalFilePayload,
  type MigrationLimits,
  type PreparedSheetPreview,
} from './index'
import { parseMoneyCents } from '../domain/contracts'

interface SyntheticCellSpec {
  readonly ref: string
  readonly value?: string | number
  readonly formula?: string
  readonly cached?: string | number
  readonly styleIndex?: number
  readonly type?: 'inlineStr' | 'number' | 'error'
}

interface SyntheticSheetSpec {
  readonly name: string
  readonly state?: 'visible' | 'hidden' | 'veryHidden'
  readonly rows: readonly {
    readonly rowNumber: number
    readonly cells: readonly SyntheticCellSpec[]
  }[]
  readonly trailingEmptyRows?: number
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function buildWorksheetXml(spec: SyntheticSheetSpec): string {
  const rowXmls: string[] = []
  let maxRowNumber = 0

  for (const row of spec.rows) {
    if (row.rowNumber > maxRowNumber) {
      maxRowNumber = row.rowNumber
    }
    const cellXmls = row.cells.map((cell) => {
      const styleAttr = cell.styleIndex !== undefined ? ` s="${cell.styleIndex}"` : ''
      if (cell.formula !== undefined) {
        const valXml =
          cell.cached !== undefined ? `<v>${escapeXml(String(cell.cached))}</v>` : ''
        const tAttr = typeof cell.cached === 'string' ? ' t="str"' : ''
        return `<c r="${cell.ref}"${styleAttr}${tAttr}><f>${escapeXml(cell.formula)}</f>${valXml}</c>`
      }
      if (cell.type === 'error') {
        return `<c r="${cell.ref}"${styleAttr} t="e"><v>${escapeXml(String(cell.value ?? '#REF!'))}</v></c>`
      }
      if (typeof cell.value === 'number' || cell.type === 'number') {
        return `<c r="${cell.ref}"${styleAttr}><v>${String(cell.value ?? 0)}</v></c>`
      }
      return `<c r="${cell.ref}"${styleAttr} t="inlineStr"><is><t>${escapeXml(String(cell.value ?? ''))}</t></is></c>`
    })
    rowXmls.push(`<row r="${row.rowNumber}">${cellXmls.join('')}</row>`)
  }

  const extraEmpty = spec.trailingEmptyRows ?? 0
  for (let i = 1; i <= extraEmpty; i += 1) {
    const r = maxRowNumber + i
    rowXmls.push(`<row r="${r}"><c r="A${r}" s="0"/><c r="B${r}" s="0"/></row>`)
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXmls.join('')}</sheetData>
</worksheet>`
}

/**
 * Gera uma fixture .xlsx sintética, mínima e benigna em memória usando fflate.zipSync.
 * Estilo 0 = geral, estilo 1 = percentual (numFmtId=9), estilo 2 = moeda (numFmtId=5), estilo 3 = data (numFmtId=14).
 */
function createSyntheticXlsxBytes(options: {
  readonly sheets: readonly SyntheticSheetSpec[]
  readonly date1904?: boolean
  readonly extraZipEntries?: Readonly<Record<string, string | Uint8Array>>
  readonly customContentTypesXml?: string
}): Uint8Array {
  const sheetDefsXml = options.sheets
    .map((sheet, idx) => {
      const stateAttr = sheet.state ? ` state="${sheet.state}"` : ''
      return `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"${stateAttr}/>`
    })
    .join('')

  const workbookRelsXml = options.sheets
    .map(
      (_sheet, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join('')

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      options.customContentTypesXml ??
        `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="${options.date1904 ? '1' : '0'}"/>
  <sheets>${sheetDefsXml}</sheets>
</workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRelsXml}
</Relationships>`,
    ),
    'xl/styles.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cellXfs count="4">
    <xf numFmtId="0"/>
    <xf numFmtId="9"/>
    <xf numFmtId="5"/>
    <xf numFmtId="14"/>
  </cellXfs>
</styleSheet>`,
    ),
  }

  options.sheets.forEach((sheet, idx) => {
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(buildWorksheetXml(sheet))
  })

  if (options.extraZipEntries) {
    for (const [entryPath, data] of Object.entries(options.extraZipEntries)) {
      files[entryPath] = typeof data === 'string' ? strToU8(data) : data
    }
  }

  return zipSync(files)
}

function assertLedgerInvariant(preview: PreparedSheetPreview): void {
  const sum = Object.values(preview.ledger.countsByKind).reduce((acc, value) => acc + value, 0)
  expect(sum).toBe(preview.ledger.totalRowsRead)
}

describe('MIG-01 · Contrato compilável e limites de preparação local', () => {
  it('expõe versões de contrato e padrões reversíveis verificáveis', () => {
    expect(MIGRATION_CONTRACT_VERSION).toBe('mig-01-contract.v1')
    expect(MIGRATION_MAPPING_VERSION).toBe('mig-01.v1')
    expect(MIGRATION_PREPARATION_DEFAULTS.pendingRowsSelectedByDefault).toBe(false)
    expect(DEFAULT_MIGRATION_LIMITS.maxFilesPerSelection).toBe(24)
    expect(DEFAULT_MIGRATION_LIMITS.maxTotalSelectionBytes).toBe(40 * 1024 * 1024)
    expect(DEFAULT_MIGRATION_LIMITS.maxCellsPerWorkbook).toBe(150_000)
    expect(DEFAULT_MIGRATION_LIMITS.maxCellsPerBatch).toBe(300_000)
    expect(DEFAULT_MIGRATION_LIMITS.maxQuantityPerRow).toBe(1_000_000)
    expect(DEFAULT_MIGRATION_LIMITS.maxUnitAmountCents).toBe(100_000_000_000)
  })

  it('isola arquivos inválidos no lote, aplica limites acumulados da sessão e detecta conteúdo duplicado', async () => {
    const validCsvBytes = new TextEncoder().encode(
      'Produto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário\nSSD 1TB Sintético;200,00;2;320,00\n',
    )
    const payloads: readonly LocalFilePayload[] = [
      { fileName: 'vendas_marco_2026.csv', bytes: validCsvBytes },
      { fileName: 'planilha_com_macro.xlsm', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) },
      { fileName: 'documento.pdf', bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) },
      { fileName: 'vendas_marco_2026_copia.csv', bytes: validCsvBytes },
    ]

    const firstBatch = await parseLocalMigrationBatch(payloads, {
      preparedAt: '2026-12-11T19:00:00.000Z',
    })

    expect(firstBatch.outcomes).toHaveLength(4)
    expect(firstBatch.outcomes[0]?.ok).toBe(true)
    expect(firstBatch.outcomes[1]?.ok).toBe(false)
    if (firstBatch.outcomes[1] && !firstBatch.outcomes[1].ok) {
      expect(firstBatch.outcomes[1].error.code).toBe('active_content_rejected')
    }
    expect(firstBatch.outcomes[2]?.ok).toBe(false)
    if (firstBatch.outcomes[2] && !firstBatch.outcomes[2].ok) {
      expect(firstBatch.outcomes[2].error.code).toBe('unsupported_extension')
    }
    expect(firstBatch.outcomes[3]?.ok).toBe(true)

    // Identidades de sessão distintas mesmo para conteúdo idêntico
    if (firstBatch.outcomes[0]?.ok && firstBatch.outcomes[3]?.ok) {
      expect(firstBatch.outcomes[0].file.contentSha256).toBe(firstBatch.outcomes[3].file.contentSha256)
      expect(firstBatch.outcomes[0].file.fileId).not.toBe(firstBatch.outcomes[3].file.fileId)
      expect(firstBatch.outcomes[0].file.fileId).toMatch(/-occ1$/)
      expect(firstBatch.outcomes[3].file.fileId).toMatch(/-occ2$/)
    }

    expect(firstBatch.duplicateContentGroups).toHaveLength(1)
    expect(firstBatch.duplicateContentGroups[0]?.fileNames).toEqual([
      'vendas_marco_2026.csv',
      'vendas_marco_2026_copia.csv',
    ])
    expect(firstBatch.usage.filesCount).toBe(2)
    expect(firstBatch.usage.totalCells).toBe(16)

    // Segundo lote incremental respeitando limite acumulado da sessão (maxFilesPerSelection = 2)
    const tightLimits: MigrationLimits = {
      ...DEFAULT_MIGRATION_LIMITS,
      maxFilesPerSelection: 2,
    }
    const secondBatch = await parseLocalMigrationBatch(
      [{ fileName: 'extra_abril_2026.csv', bytes: validCsvBytes }],
      {
        limits: tightLimits,
        sessionContext: {
          existingFileCount: firstBatch.usage.filesCount,
          existingTotalBytes: firstBatch.usage.totalBytes,
          existingTotalCells: firstBatch.usage.totalCells,
        },
      },
    )

    expect(secondBatch.outcomes).toHaveLength(0)
    expect(secondBatch.batchErrors.some((notice) => notice.code === 'too_many_files')).toBe(true)
  })

  it('respeita teto acumulado de células na sessão e cancelamento por AbortSignal', async () => {
    const csvBytes = new TextEncoder().encode('Produto;Custo;Qtd;Preco\nItem A;10,00;1;20,00\n')
    const tightCellLimits: MigrationLimits = {
      ...DEFAULT_MIGRATION_LIMITS,
      maxCellsPerBatch: 10,
    }

    const batch = await parseLocalMigrationBatch(
      [
        { fileName: 'lote1.csv', bytes: csvBytes },
        { fileName: 'lote2.csv', bytes: csvBytes },
      ],
      { limits: tightCellLimits },
    )

    expect(batch.outcomes[0]?.ok).toBe(true)
    expect(batch.outcomes[1]?.ok).toBe(false)
    if (batch.outcomes[1] && !batch.outcomes[1].ok) {
      expect(batch.outcomes[1].error.code).toBe('batch_cell_limit_exceeded')
    }

    const controller = new AbortController()
    controller.abort()
    const cancelledBatch = await parseLocalMigrationBatch(
      [{ fileName: 'cancelado.csv', bytes: csvBytes }],
      { signal: controller.signal },
    )
    expect(cancelledBatch.outcomes[0]?.ok).toBe(false)
    if (cancelledBatch.outcomes[0] && !cancelledBatch.outcomes[0].ok) {
      expect(cancelledBatch.outcomes[0].error.code).toBe('cancelled')
    }
    expect(cancelledBatch.batchErrors.some((n) => n.code === 'cancelled')).toBe(true)
  })

  it('permite XLSX com printerSettings inerte, detecta aba oculta e bloqueia partes ativas, travessia e DOCTYPE', async () => {
    const validWithPrinter = createSyntheticXlsxBytes({
      sheets: [
        {
          name: 'Planilha de Lucro por Venda',
          rows: [
            {
              rowNumber: 7,
              cells: [
                { ref: 'B7', value: 'Produto Vendido' },
                { ref: 'C7', value: 'Custo Unitário' },
                { ref: 'D7', value: 'Quantidade' },
                { ref: 'F7', value: 'Preço de Venda Unitário' },
              ],
            },
            {
              rowNumber: 8,
              cells: [
                { ref: 'B8', value: 'Placa Sintética X1' },
                { ref: 'C8', value: 500 },
                { ref: 'D8', value: 1 },
                { ref: 'F8', value: 750 },
              ],
            },
          ],
          trailingEmptyRows: 12,
        },
        {
          name: 'Aba Auxiliar Oculta',
          state: 'hidden',
          rows: [{ rowNumber: 1, cells: [{ ref: 'A1', value: 'Nota interna' }] }],
        },
      ],
      extraZipEntries: {
        'xl/printerSettings/printerSettings1.bin': new Uint8Array([0x01, 0x02, 0x03]),
      },
    })

    // Mesmo com maxRowsPerSheet baixo (5), 12 linhas vazias formatadas não causam falso positivo.
    const parsedValid = await parseLocalMigrationPayload(
      { fileName: 'lucro_maio_2026.xlsx', bytes: validWithPrinter },
      {
        limits: {
          ...DEFAULT_MIGRATION_LIMITS,
          maxRowsPerSheet: 5,
        },
      },
    )
    expect(parsedValid.ok).toBe(true)
    if (parsedValid.ok) {
      expect(parsedValid.file.sheets).toHaveLength(2)
      expect(parsedValid.file.sheets[1]?.isHidden).toBe(true)
      expect(parsedValid.file.fileWarnings.some((w) => w.code === 'hidden_sheet_detected')).toBe(true)
    }

    // Rejeita macro .bin (stub sintético benigno)
    const withVbaStub = createSyntheticXlsxBytes({
      sheets: [{ name: 'Dados', rows: [{ rowNumber: 1, cells: [{ ref: 'A1', value: 'ok' }] }] }],
      extraZipEntries: { 'xl/vbaProject.bin': new Uint8Array([0x41, 0x42]) },
    })
    const vbaOutcome = await parseLocalMigrationPayload({
      fileName: 'com_macro_disfarcada.xlsx',
      bytes: withVbaStub,
    })
    expect(vbaOutcome.ok).toBe(false)
    if (!vbaOutcome.ok) {
      expect(vbaOutcome.error.code).toBe('active_content_rejected')
    }

    // Rejeita travessia de diretório no nome de entrada ZIP
    const withTraversal = createSyntheticXlsxBytes({
      sheets: [{ name: 'Dados', rows: [{ rowNumber: 1, cells: [{ ref: 'A1', value: 'ok' }] }] }],
      extraZipEntries: { '../fora.xml': '<x/>' },
    })
    const traversalOutcome = await parseLocalMigrationPayload({
      fileName: 'travessia.xlsx',
      bytes: withTraversal,
    })
    expect(traversalOutcome.ok).toBe(false)
    if (!traversalOutcome.ok) {
      expect(traversalOutcome.error.code).toBe('unsafe_archive_path')
    }

    // Rejeita DOCTYPE em XML
    const withDoctype = createSyntheticXlsxBytes({
      sheets: [{ name: 'Dados', rows: [{ rowNumber: 1, cells: [{ ref: 'A1', value: 'ok' }] }] }],
      customContentTypesXml: '<?xml version="1.0"?><!DOCTYPE Types><Types/>',
    })
    const doctypeOutcome = await parseLocalMigrationPayload({
      fileName: 'doctype.xlsx',
      bytes: withDoctype,
    })
    expect(doctypeOutcome.ok).toBe(false)
    if (!doctypeOutcome.ok) {
      expect(doctypeOutcome.error.code).toBe('corrupted_file')
    }

    // Rejeita estouro de descompactação via teto reduzido sintético (sem criar zip bomb)
    const expansionOutcome = await parseLocalMigrationPayload(
      { fileName: 'limite_descompactacao.xlsx', bytes: validWithPrinter },
      {
        limits: {
          ...DEFAULT_MIGRATION_LIMITS,
          maxXlsxTotalUncompressedBytes: 256,
        },
      },
    )
    expect(expansionOutcome.ok).toBe(false)
    if (!expansionOutcome.ok) {
      expect(expansionOutcome.error.code).toBe('xlsx_expansion_exceeded')
    }

    // Rejeita estouro de células por pasta de trabalho (maxCellsPerWorkbook)
    const workbookCellLimitOutcome = await parseLocalMigrationPayload(
      { fileName: 'limite_celulas.xlsx', bytes: validWithPrinter },
      {
        limits: {
          ...DEFAULT_MIGRATION_LIMITS,
          maxCellsPerWorkbook: 4,
        },
      },
    )
    expect(workbookCellLimitOutcome.ok).toBe(false)
    if (!workbookCellLimitOutcome.ok) {
      expect(workbookCellLimitOutcome.error.code).toBe('limit_exceeded')
    }
  })

  it('lê CSV com BOM, campos escapados com quebra de linha e fallback Windows-1252 com aviso', async () => {
    // UTF-8 com BOM e campo entre aspas contendo quebra de linha e aspas escapadas
    const utf8BomText =
      '\uFEFFProduto;Custo;Quantidade;Preço de Venda\n"Placa ""Alpha""\nRev 2";120,50;2;200,00\n'
    const bomBytes = new TextEncoder().encode(utf8BomText)
    const bomOutcome = await parseLocalMigrationPayload({
      fileName: 'vendas_abril_2026.csv',
      bytes: bomBytes,
    })
    expect(bomOutcome.ok).toBe(true)
    if (bomOutcome.ok) {
      expect(bomOutcome.file.detectedEncoding).toBe('utf-8-bom')
      expect(bomOutcome.file.detectedDelimiter).toBe(';')
      const cell = bomOutcome.file.sheets[0]?.rows[1]?.cells[0]
      expect(cell?.displayText).toBe('Placa "Alpha"\nRev 2')
    }

    // Bytes Windows-1252 ("Peça;Preço\nMemória;100,00") inválidos em UTF-8 estrito
    const win1252Bytes = new Uint8Array([
      0x50, 0x65, 0xe7, 0x61, 0x3b, 0x50, 0x72, 0x65, 0xe7, 0x6f, 0x0a,
      0x4d, 0x65, 0x6d, 0xf3, 0x72, 0x69, 0x61, 0x3b, 0x31, 0x30, 0x30, 0x2c, 0x30, 0x30,
    ])
    const winOutcome = await parseLocalMigrationPayload({
      fileName: 'excel_ptbr_2026.csv',
      bytes: win1252Bytes,
    })
    expect(winOutcome.ok).toBe(true)
    if (winOutcome.ok) {
      expect(winOutcome.file.detectedEncoding).toBe('windows-1252')
      expect(winOutcome.file.fileWarnings.some((w) => w.code === 'encoding_fallback_used')).toBe(true)
      expect(winOutcome.file.sheets[0]?.rows[0]?.cells[0]?.displayText).toBe('Peça')
      expect(winOutcome.file.sheets[0]?.rows[1]?.cells[0]?.displayText).toBe('Memória')
    }
  })

  it('trata TOTAL nas linhas 18 e 38, produto "Total Armor", SUBTOTAL intermediário, linha após TOTAL e ledger completo', async () => {
    const xlsx18 = createSyntheticXlsxBytes({
      sheets: [
        {
          name: 'Planilha de Lucro por Venda',
          rows: [
            { rowNumber: 2, cells: [{ ref: 'B2', value: 'Vendas Mensais — Março 2026' }] },
            {
              rowNumber: 7,
              cells: [
                { ref: 'B7', value: 'Produto Vendido' },
                { ref: 'C7', value: 'Custo Mercadoria Vendida Unitária' },
                { ref: 'D7', value: 'Quantidade Vendida' },
                { ref: 'E7', value: 'Custos Total por Item' },
                { ref: 'F7', value: 'Preço de Venda Unitário' },
                { ref: 'G7', value: 'Preço de Venda por Item' },
              ],
            },
            {
              rowNumber: 8,
              cells: [
                { ref: 'B8', value: 'Total Armor 650W' },
                { ref: 'C8', value: 250 },
                { ref: 'D8', value: 2 },
                { ref: 'E8', formula: 'C8*D8', cached: 500 },
                { ref: 'F8', value: 400 },
                { ref: 'G8', formula: 'D8*F8', cached: 800 },
              ],
            },
            {
              rowNumber: 9,
              cells: [
                { ref: 'B9', value: 'SUBTOTAL' },
                { ref: 'E9', formula: 'SUM(E8:E8)', cached: 500 },
                { ref: 'G9', formula: 'SUM(G8:G8)', cached: 800 },
              ],
            },
            {
              rowNumber: 10,
              cells: [
                { ref: 'B10', value: 'Cooler Pós-Subtotal' },
                { ref: 'C10', value: 100 },
                { ref: 'D10', value: 1 },
                { ref: 'E10', value: 120 }, // divergência digitada proposital (100 vs 120)
                { ref: 'F10', value: 200 },
                { ref: 'G10', formula: 'D10*F10', cached: 200 },
              ],
            },
            {
              rowNumber: 11,
              cells: [
                { ref: 'B11', value: 'Total Armor 650W' }, // segunda venda legítima com dados idênticos
                { ref: 'C11', value: 250 },
                { ref: 'D11', value: 2 },
                { ref: 'E11', formula: 'C11*D11', cached: 500 },
                { ref: 'F11', value: 400 },
                { ref: 'G11', formula: 'D11*F11', cached: 800 },
              ],
            },
            {
              rowNumber: 18,
              cells: [
                { ref: 'B18', value: 'TOTAL' },
                { ref: 'D18', formula: 'SUM(D8:D17)', cached: 5 },
                { ref: 'E18', formula: 'SUM(E8:E17)', cached: 1120 },
                { ref: 'G18', formula: 'SUM(G8:G17)', cached: 1800 },
              ],
            },
            {
              rowNumber: 19,
              cells: [
                { ref: 'B19', value: 'Item Esquecido Após Total' },
                { ref: 'C19', value: 90 },
                { ref: 'D19', value: 1 },
                { ref: 'F19', value: 150 },
              ],
            },
            { rowNumber: 20, cells: [{ ref: 'B20', value: 'Custos Variáveis' }] },
            {
              rowNumber: 21,
              cells: [
                { ref: 'B21', value: 'Comissão Plataforma' },
                { ref: 'C21', value: 0.1, styleIndex: 1 },
                { ref: 'D21', formula: 'G18*C21', cached: 180 },
              ],
            },
            {
              rowNumber: 22,
              cells: [
                { ref: 'B22', value: 'Taxa Maquininha' },
                { ref: 'C22', value: 0.05 }, // heurística decimal sem formato %
                { ref: 'D22', value: 95 }, // divergência vs 90
              ],
            },
            { rowNumber: 24, cells: [{ ref: 'B24', value: 'RELATÓRIO FINAL' }] },
            { rowNumber: 25, cells: [{ ref: 'B25', value: 'Lucro Líquido' }, { ref: 'C25', value: 405 }] },
          ],
        },
      ],
    })

    const parsed18 = await parseLocalMigrationPayload({
      fileName: 'lucro_marco_2026.xlsx',
      bytes: xlsx18,
    })
    expect(parsed18.ok).toBe(true)
    if (!parsed18.ok) {
      return
    }

    const sheet = parsed18.file.sheets[0]!
    const profile = detectSheetProfile(parsed18.file, sheet)
    expect(profile.layoutKind).toBe('monthly_sales')
    expect(profile.headerRowNumber).toBe(7)
    expect(profile.totalRowNumbers).toEqual([9, 18])
    expect(profile.suggestedCompetence.precision).toBe('month_only')
    if (profile.suggestedCompetence.precision === 'month_only') {
      expect(profile.suggestedCompetence.competenceYear).toBe(2026)
      expect(profile.suggestedCompetence.competenceMonth).toBe(3)
      expect(profile.suggestedCompetence.businessDate).toBeNull()
    }
    expect(formatCompetencePeriod(profile.suggestedCompetence)).toContain('Março/2026')

    const preview = buildSheetPreview(parsed18.file, sheet, profile, {
      targetMode: 'historical_sales',
    })
    assertLedgerInvariant(preview)

    // Produto iniciado por "Total" e produto após SUBTOTAL são mantidos como vendas candidatas
    expect(preview.salesRows).toHaveLength(3)
    expect(preview.salesRows.map((r) => r.rawProductName)).toEqual([
      'Total Armor 650W',
      'Cooler Pós-Subtotal',
      'Total Armor 650W',
    ])
    // Duas vendas legítimas idênticas na mesma aba mantêm chaves distintas por número de linha
    expect(preview.salesRows[0]?.stableOriginKey).not.toBe(preview.salesRows[2]?.stableOriginKey)

    // Linha após TOTAL não some em silêncio
    expect(preview.ledger.substantiveIgnoredAfterTotalCount).toBe(1)
    expect(
      preview.ledger.excludedRows.some(
        (e) => e.rowNumber === 19 && e.kind === 'ignored_after_total' && e.hasSubstantiveData,
      ),
    ).toBe(true)
    expect(preview.sheetIssues.some((i) => i.code === 'rows_ignored_after_total')).toBe(true)

    // Divergência linha a linha e reconciliação de totais
    expect(preview.salesRows[1]?.issues.some((i) => i.code === 'total_cost_divergence')).toBe(true)
    expect(preview.totals.calculatedTotalCostCents).toBe(110_000)
    expect(preview.totals.sheetControlTotalCostCents).toBe(112_000)
    expect(preview.totals.sheetControlTotalCostSource).toBe('formula_cache')
    expect(preview.totals.totalCostReconciliationDiffCents).toBe(2_000)
    expect(preview.totals.calculatedTotalRevenueCents).toBe(180_000)
    expect(preview.totals.totalRevenueReconciliationDiffCents).toBe(0)

    // Despesas (CA-30): 1 linha por despesa, heurística decimal avisada, relatório final nunca vira despesa
    expect(preview.expenseRows).toHaveLength(2)
    expect(preview.expenseRows[0]?.calculatedAmountCents).toBe(18_000)
    expect(preview.expenseRows[0]?.divergenceCents).toBeNull()
    expect(
      preview.expenseRows[1]?.issues.some((i) => i.code === 'percent_heuristic_requires_confirmation'),
    ).toBe(true)
    expect(preview.expenseRows[1]?.issues.some((i) => i.code === 'expense_divergence')).toBe(true)
    expect(preview.ledger.countsByKind.control_final_report).toBe(2)

    // TOTAL na linha 38 também é detectado semanticamente
    const xlsx38 = createSyntheticXlsxBytes({
      sheets: [
        {
          name: 'Planilha de Lucro por Venda',
          rows: [
            {
              rowNumber: 7,
              cells: [
                { ref: 'B7', value: 'Produto Vendido' },
                { ref: 'C7', value: 'Custo Unitário' },
                { ref: 'D7', value: 'Quantidade' },
                { ref: 'E7', value: 'Custo Total por Item' },
                { ref: 'F7', value: 'Preço de Venda Unitário' },
                { ref: 'G7', value: 'Preço de Venda por Item' },
              ],
            },
            {
              rowNumber: 37,
              cells: [
                { ref: 'B37', value: 'Fonte 750W' },
                { ref: 'C37', value: 300 },
                { ref: 'D37', value: 1 },
                { ref: 'E37', formula: 'C37*D37', cached: 300 },
                { ref: 'F37', value: 450 },
                { ref: 'G37', formula: 'D37*F37', cached: 450 },
              ],
            },
            {
              rowNumber: 38,
              cells: [
                { ref: 'B38', value: 'TOTAL' },
                { ref: 'E38', formula: 'SUM(E8:E37)', cached: 300 },
                { ref: 'G38', formula: 'SUM(G8:G37)', cached: 450 },
              ],
            },
          ],
        },
      ],
    })

    const parsed38 = await parseLocalMigrationPayload({
      fileName: 'lucro_dezembro_2026.xlsx',
      bytes: xlsx38,
    })
    expect(parsed38.ok).toBe(true)
    if (parsed38.ok) {
      const s38 = parsed38.file.sheets[0]!
      const p38 = detectSheetProfile(parsed38.file, s38)
      expect(p38.totalRowNumbers).toEqual([38])
      const prev38 = buildSheetPreview(parsed38.file, s38, p38, { targetMode: 'historical_sales' })
      assertLedgerInvariant(prev38)
      expect(prev38.salesRows).toHaveLength(1)
      expect(prev38.totals.sheetControlTotalRevenueCents).toBe(45_000)
    }
  })

  it('isola fórmulas inseguras sem usar cache, distingue ausente de zero, avisa ambiguidade e trata estouro sem exceção', async () => {
    const xlsxEdge = createSyntheticXlsxBytes({
      sheets: [
        {
          name: 'Planilha de Lucro por Venda',
          rows: [
            {
              rowNumber: 7,
              cells: [
                { ref: 'B7', value: 'Produto Vendido' },
                { ref: 'C7', value: 'Custo Unitário' },
                { ref: 'D7', value: 'Quantidade' },
                { ref: 'E7', value: 'Custo Total por Item' },
                { ref: 'F7', value: 'Preço de Venda Unitário' },
                { ref: 'G7', value: 'Preço de Venda por Item' },
              ],
            },
            // Linha 8: nome numérico, custo 0 explícito, quantidade ausente
            {
              rowNumber: 8,
              cells: [
                { ref: 'B8', value: 10400 },
                { ref: 'C8', value: 0 },
                { ref: 'F8', value: '1.500' }, // separador ambíguo
              ],
            },
            // Linha 9: fórmula insegura com cache numérico — cache NUNCA pode ser aproveitado
            {
              rowNumber: 9,
              cells: [
                { ref: 'B9', value: 'Item Fórmula Insegura' },
                { ref: 'C9', formula: 'WEBSERVICE("http://example.invalid")', cached: 999 },
                { ref: 'D9', value: 1 },
                { ref: 'E9', formula: 'HYPERLINK("http://example.invalid")', cached: 999 },
                { ref: 'F9', value: 1200 },
              ],
            },
            // Linha 10: quantidade e valor acima dos tetos defensivos (não pode lançar RangeError)
            {
              rowNumber: 10,
              cells: [
                { ref: 'B10', value: 'Item Fora da Faixa' },
                { ref: 'C10', value: '99999999999999,00' },
                { ref: 'D10', value: 5_000_000 },
                { ref: 'F10', value: '10,555' }, // arredondamento
              ],
            },
          ],
        },
      ],
    })

    const parsed = await parseLocalMigrationPayload({
      fileName: 'lucro_junho_2026.xlsx',
      bytes: xlsxEdge,
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }

    const sheet = parsed.file.sheets[0]!
    const profile = detectSheetProfile(parsed.file, sheet)
    const preview = buildSheetPreview(parsed.file, sheet, profile, {
      targetMode: 'historical_sales',
    })
    assertLedgerInvariant(preview)

    const row8 = preview.salesRows[0]!
    expect(row8.isNumericProductName).toBe(true)
    expect(row8.rawProductName).toBe('10400')
    expect(row8.unitCostCents).toBe(0)
    expect(row8.isExplicitZeroCost).toBe(true)
    expect(row8.quantity).toBeNull()
    expect(row8.issues.some((i) => i.code === 'explicit_zero_cost')).toBe(true)
    expect(row8.issues.some((i) => i.code === 'missing_quantity')).toBe(true)
    expect(row8.issues.some((i) => i.code === 'ambiguous_separator')).toBe(true)
    expect(row8.unitSalePriceCents).toBe(150_000)

    const row9 = preview.salesRows[1]!
    expect(row9.unitCostCents).toBeNull()
    expect(row9.informedTotalCostCents).toBeNull()
    expect(row9.informedTotalCostSource).toBe('invalid')
    expect(row9.issues.filter((i) => i.code === 'untrusted_formula_isolated').length).toBeGreaterThanOrEqual(2)

    const row10 = preview.salesRows[2]!
    expect(row10.unitCostCents).toBeNull()
    expect(row10.quantity).toBeNull()
    expect(row10.issues.some((i) => i.code === 'value_out_of_range')).toBe(true)
    expect(row10.issues.some((i) => i.code === 'quantity_out_of_range')).toBe(true)
    expect(row10.issues.some((i) => i.code === 'sale_price_rounding_applied')).toBe(true)

    expect(preview.totals.excludedFromRecalculationCount).toBe(3)
    expect(preview.totals.reconciliationOverflow).toBe(false)

    // Validação direta dos parsers numéricos auxiliares
    expect(parsePtBrMoneyCell('1.234.567').ambiguousSeparator).toBe(false)
    expect(parsePtBrMoneyCell('1.500').ambiguousSeparator).toBe(true)
    expect(parseQuantityCell(1_000_001).outOfRange).toBe(true)
  })

  it('exporta o subtotal de estoque em centavos acima do limite de segurança de Number', async () => {
    const parsed = await parseLocalMigrationPayload({
      fileName: 'estoque-subtotal-exato.csv',
      bytes: new TextEncoder().encode([
        'Produto;Quantidade;Custo Unitário;Preço Anunciado;Data de Entrada',
        'Lote sintético;1000000;999999999,99;0,00;15/11/2026',
        'Unidade sintética;1;0,01;0,00;15/11/2026',
      ].join('\n')),
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    const { file } = parsed
    const sheet = file.sheets[0]!
    const preview = buildSheetPreview(file, sheet, detectSheetProfile(file, sheet), { targetMode: 'initial_stock' })
    const selection = selectSheetCandidateRows(preview, { includePending: true })
    const report = buildMigrationPreviewReportFile({ sheets: [{ status: 'prepared', preview, selection }], rejectedFiles: [] })
    const [reportSheet] = JSON.parse(report.content).sheets
    const expected = { subtotalCents: '99999999999000001', knownRows: 2, totalRows: 2 }
    expect(reportSheet.totals.cost).toEqual(expected)
    expect(reportSheet.selection.cost).toEqual(expected)
  })

  it('prepara estoque inicial com datas preservadas, detecta patrimônio opcional e mantém pendentes desmarcadas na seleção local', async () => {
    const stockCsv = new TextEncoder().encode(
      [
        'Produto;Quantidade;Custo Unitário;Preço Anunciado;Categoria;Condição;Status;Data de Entrada',
        'RTX 4070 Sintética;1;2800,00;3400,00;GPU;Usado;Disponível;15/11/2026',
        'Memória DDR5 32GB;2;;650,00;RAM;Novo;Disponível;',
      ].join('\n'),
    )

    const parsedStock = await parseLocalMigrationPayload({
      fileName: 'estoque_inicial_sintetico.csv',
      bytes: stockCsv,
    })
    expect(parsedStock.ok).toBe(true)
    if (!parsedStock.ok) {
      return
    }

    const stockSheet = parsedStock.file.sheets[0]!
    const stockProfile = detectSheetProfile(parsedStock.file, stockSheet)
    expect(stockProfile.layoutKind).toBe('initial_stock')

    const stockPreview = buildSheetPreview(parsedStock.file, stockSheet, stockProfile, {
      targetMode: 'initial_stock',
    })
    assertLedgerInvariant(stockPreview)

    expect(stockPreview.stockRows).toHaveLength(2)
    const readyRow = stockPreview.stockRows[0]!
    const pendingRow = stockPreview.stockRows[1]!

    expect(readyRow.entryDate.precision).toBe('exact_date')
    if (readyRow.entryDate.precision === 'exact_date') {
      expect(readyRow.entryDate.businessDate).toBe('2026-11-15')
    }
    expect(readyRow.defaultSelected).toBe(true)
    expect(readyRow.requiresConfirmation).toBe(false)

    expect(pendingRow.unitCostCents).toBeNull()
    expect(pendingRow.entryDate.precision).toBe('unknown')
    expect(pendingRow.defaultSelected).toBe(false)
    expect(pendingRow.requiresConfirmation).toBe(true)

    // Seleção local em memória (CA-25/CA-26): pendentes começam desmarcadas
    const initialSel = createInitialSheetSelection(stockPreview)
    expect(initialSel.selectedRowIds).toEqual([readyRow.id])
    expect(initialSel.confirmedPendingRowIds).toEqual([])

    const initialSummary = summarizeSheetSelection(stockPreview, initialSel)
    expect(initialSummary.selectedReadyRowsCount).toBe(1)
    expect(initialSummary.selectedPendingRowsCount).toBe(0)
    expect(initialSummary.unselectedPendingRowsCount).toBe(1)
    expect(initialSummary.selectedCostCents).toBe(280_000)

    const toggledSel = toggleRowSelection(stockPreview, initialSel, pendingRow.id)
    expect(toggledSel.selectedRowIds).toContain(pendingRow.id)
    expect(toggledSel.confirmedPendingRowIds).toEqual([pendingRow.id])

    const { content } = buildMigrationPreviewReportFile({
      sheets: [{ status: 'prepared', preview: stockPreview, selection: toggledSel }],
      rejectedFiles: [],
    })
    const [reportSheet] = JSON.parse(content).sheets
    expect(reportSheet).toMatchObject({
      importMode: 'initial_stock',
      totals: {
        cost: { subtotalCents: '280000', knownRows: 1, totalRows: 2 },
        listedPrice: { subtotalCents: '470000', knownRows: 2, totalRows: 2 },
      },
      selection: { selectedPendingRowsCount: 1, listedPrice: { subtotalCents: '470000' } },
    })
    expect(reportSheet.totals).not.toHaveProperty('revenue')

    const allSel = selectSheetCandidateRows(stockPreview, { includePending: true })
    expect(allSel.selectedRowIds).toHaveLength(2)

    const cleared = clearSheetSelection(stockPreview)
    expect(cleared.selectedRowIds).toHaveLength(0)

    // Patrimônio opcional fica separado de vendas e estoque (MIG-04)
    const patrimonyXlsx = createSyntheticXlsxBytes({
      sheets: [
        {
          name: 'Histórico Mensal',
          rows: [
            {
              rowNumber: 1,
              cells: [
                { ref: 'A1', value: 'Mês' },
                { ref: 'B1', value: 'Dinheiro + Estoque' },
                { ref: 'C1', value: 'Outros Bens' },
              ],
            },
            {
              rowNumber: 2,
              cells: [
                { ref: 'A2', value: '2026-11' },
                { ref: 'B2', value: 15000 },
                { ref: 'C2', value: 3000 },
              ],
            },
          ],
        },
      ],
    })
    const parsedPat = await parseLocalMigrationPayload({
      fileName: 'patrimonio_evolutivo_sintetico.xlsx',
      bytes: patrimonyXlsx,
    })
    expect(parsedPat.ok).toBe(true)
    if (parsedPat.ok) {
      const patSheet = parsedPat.file.sheets[0]!
      const patProfile = detectSheetProfile(parsedPat.file, patSheet)
      expect(patProfile.layoutKind).toBe('patrimony_optional')
      const patPreview = buildSheetPreview(parsedPat.file, patSheet, patProfile, {
        targetMode: 'historical_sales',
      })
      assertLedgerInvariant(patPreview)
      expect(patPreview.isPatrimonyNotice).toBe(true)
      expect(patPreview.salesRows).toHaveLength(0)
      expect(patPreview.stockRows).toHaveLength(0)
    }
  })

  it('evita colisão de IDs de linhas e despesas entre dois arquivos com o mesmo fileName', async () => {
    const buildCsvWithExpense = (price: string) =>
      new TextEncoder().encode(
        [
          'Produto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário',
          `Item Comum;100,00;1;${price}`,
          'TOTAL;;1;',
          'Custos Variáveis;;;',
          'Comissão;10%;;',
        ].join('\n'),
      )

    const batch = await parseLocalMigrationBatch([
      { fileName: 'vendas_mensais.csv', bytes: buildCsvWithExpense('200,00') },
      { fileName: 'vendas_mensais.csv', bytes: buildCsvWithExpense('300,00') },
    ])

    expect(batch.outcomes[0]?.ok).toBe(true)
    expect(batch.outcomes[1]?.ok).toBe(true)
    if (batch.outcomes[0]?.ok && batch.outcomes[1]?.ok) {
      const f1 = batch.outcomes[0].file
      const f2 = batch.outcomes[1].file
      const p1 = buildSheetPreview(f1, f1.sheets[0]!, detectSheetProfile(f1, f1.sheets[0]!), {
        targetMode: 'historical_sales',
      })
      const p2 = buildSheetPreview(f2, f2.sheets[0]!, detectSheetProfile(f2, f2.sheets[0]!), {
        targetMode: 'historical_sales',
      })

      expect(p1.sheetKey).not.toBe(p2.sheetKey)
      expect(p1.salesRows[0]?.id).not.toBe(p2.salesRows[0]?.id)
      expect(p1.expenseRows[0]?.id).not.toBe(p2.expenseRows[0]?.id)
      expect(p1.expenseRows[0]?.stableOriginKey).not.toBe(p2.expenseRows[0]?.stableOriginKey)
    }
  })

  it('parseBrowserMigrationBatch valida metadados antes de ler buffers, isola falha de leitura e segue para arquivos elegíveis', async () => {
    function makeMockBrowserFile(params: {
      readonly name: string
      readonly declaredSize: number
      readonly content?: Uint8Array
      readonly rejectWith?: Error
    }): { readonly file: File; readonly readSpy: ReturnType<typeof vi.fn> } {
      const readSpy = vi.fn(async () => {
        if (params.rejectWith) {
          throw params.rejectWith
        }
        const bytes = params.content ?? new Uint8Array()
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      })
      const mockFile = {
        name: params.name,
        size: params.declaredSize,
        arrayBuffer: readSpy,
      } as unknown as File
      return { file: mockFile, readSpy }
    }

    const csvA = new TextEncoder().encode('Produto;Custo;Qtd;Preco\nItem A;100,00;1;150,00\n')
    const csvB = new TextEncoder().encode('Produto;Custo;Qtd;Preco\nItem B;200,00;2;300,00\n')

    const validFirst = makeMockBrowserFile({
      name: 'vendas_jan_2026.csv',
      declaredSize: csvA.byteLength,
      content: csvA,
    })
    const macroRejected = makeMockBrowserFile({
      name: 'macro_proibida.xlsm',
      declaredSize: 32,
      content: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    })
    const tooLargeSingle = makeMockBrowserFile({
      name: 'gigante.csv',
      declaredSize: 500,
      content: csvA,
    })
    const exceedsTotalBudget = makeMockBrowserFile({
      name: 'estoura_lote.csv',
      declaredSize: 180,
      content: csvA,
    })
    const unreadableIoFail = makeMockBrowserFile({
      name: 'falha_leitura.csv',
      declaredSize: 60,
      rejectWith: new Error('Permissão de leitura negada'),
    })
    const eligibleAfterFailures = makeMockBrowserFile({
      name: 'vendas_fev_2026.csv',
      declaredSize: csvB.byteLength,
      content: csvB,
    })
    const overMaxFiles = makeMockBrowserFile({
      name: 'excedente_contagem.csv',
      declaredSize: csvA.byteLength,
      content: csvA,
    })

    const tightLimits: MigrationLimits = {
      ...DEFAULT_MIGRATION_LIMITS,
      maxFilesPerSelection: 6,
      maxFileSizeBytes: 250,
      maxTotalSelectionBytes: csvA.byteLength + csvB.byteLength + 20,
    }

    const result = await parseBrowserMigrationBatch(
      [
        validFirst.file,
        macroRejected.file,
        tooLargeSingle.file,
        exceedsTotalBudget.file,
        unreadableIoFail.file,
        eligibleAfterFailures.file,
        overMaxFiles.file,
      ],
      {
        limits: tightLimits,
        preparedAt: '2026-12-11T19:30:00.000Z',
      },
    )

    // Arquivos recusados por metadados/limites NUNCA tiveram arrayBuffer chamado
    expect(validFirst.readSpy).toHaveBeenCalledTimes(1)
    expect(macroRejected.readSpy).toHaveBeenCalledTimes(0)
    expect(tooLargeSingle.readSpy).toHaveBeenCalledTimes(0)
    expect(exceedsTotalBudget.readSpy).toHaveBeenCalledTimes(0)
    expect(unreadableIoFail.readSpy).toHaveBeenCalledTimes(1)
    expect(eligibleAfterFailures.readSpy).toHaveBeenCalledTimes(1)
    expect(overMaxFiles.readSpy).toHaveBeenCalledTimes(0)

    expect(result.outcomes).toHaveLength(6)
    expect(result.outcomes[0]?.ok).toBe(true)

    expect(result.outcomes[1]?.ok).toBe(false)
    if (result.outcomes[1] && !result.outcomes[1].ok) {
      expect(result.outcomes[1].error.code).toBe('active_content_rejected')
    }

    expect(result.outcomes[2]?.ok).toBe(false)
    if (result.outcomes[2] && !result.outcomes[2].ok) {
      expect(result.outcomes[2].error.code).toBe('file_too_large')
    }

    expect(result.outcomes[3]?.ok).toBe(false)
    if (result.outcomes[3] && !result.outcomes[3].ok) {
      expect(result.outcomes[3].error.code).toBe('total_size_exceeded')
    }

    expect(result.outcomes[4]?.ok).toBe(false)
    if (result.outcomes[4] && !result.outcomes[4].ok) {
      expect(result.outcomes[4].error.code).toBe('file_read_failed')
      expect(result.outcomes[4].error.detail).toContain('Permissão de leitura negada')
    }

    // Arquivo elegível seguinte foi processado normalmente mesmo após rejeições e erro de leitura
    expect(result.outcomes[5]?.ok).toBe(true)
    expect(result.batchErrors.some((notice) => notice.code === 'too_many_files')).toBe(true)
    expect(result.usage.filesCount).toBe(2)
    expect(result.usage.totalBytes).toBe(csvA.byteLength + csvB.byteLength)
  })

  it('parseBrowserMigrationBatch respeita cancelamento entre arquivos, revalida tamanho real e preserva identidade em duas seleções', async () => {
    const csvA = new TextEncoder().encode('Produto;Custo;Qtd;Preco\nGPU A;500,00;1;700,00\n')
    const csvB = new TextEncoder().encode('Produto;Custo;Qtd;Preco\nGPU B;600,00;1;850,00\n')

    // 1. Cancelamento entre arquivos (abort acionado após leitura do primeiro arquivo)
    const controller = new AbortController()
    const firstReadSpy = vi.fn(async () => {
      controller.abort()
      return csvA.buffer.slice(csvA.byteOffset, csvA.byteOffset + csvA.byteLength)
    })
    const secondReadSpy = vi.fn(async () =>
      csvB.buffer.slice(csvB.byteOffset, csvB.byteOffset + csvB.byteLength),
    )

    const abortedResult = await parseBrowserMigrationBatch(
      [
        { name: 'primeiro.csv', size: csvA.byteLength, arrayBuffer: firstReadSpy } as unknown as File,
        { name: 'segundo.csv', size: csvB.byteLength, arrayBuffer: secondReadSpy } as unknown as File,
      ],
      { signal: controller.signal },
    )
    expect(firstReadSpy).toHaveBeenCalledTimes(1)
    expect(secondReadSpy).toHaveBeenCalledTimes(0)
    expect(abortedResult.outcomes).toHaveLength(1)
    expect(abortedResult.outcomes[0]?.ok).toBe(false)
    if (abortedResult.outcomes[0] && !abortedResult.outcomes[0].ok) {
      expect(abortedResult.outcomes[0].error.code).toBe('cancelled')
    }
    expect(abortedResult.batchErrors.some((n) => n.code === 'cancelled')).toBe(true)

    // 2. Metadado File.size menor que o buffer real é barrado na revalidação pós-leitura
    const spoofedReadSpy = vi.fn(async () => new Uint8Array(200).buffer)
    const validAfterSpoofSpy = vi.fn(async () =>
      csvA.buffer.slice(csvA.byteOffset, csvA.byteOffset + csvA.byteLength),
    )
    const spoofResult = await parseBrowserMigrationBatch(
      [
        { name: 'metadado_menor.csv', size: 10, arrayBuffer: spoofedReadSpy } as unknown as File,
        { name: 'valido_seguinte.csv', size: csvA.byteLength, arrayBuffer: validAfterSpoofSpy } as unknown as File,
      ],
      {
        limits: {
          ...DEFAULT_MIGRATION_LIMITS,
          maxFileSizeBytes: 120,
        },
      },
    )
    expect(spoofResult.outcomes[0]?.ok).toBe(false)
    if (spoofResult.outcomes[0] && !spoofResult.outcomes[0].ok) {
      expect(spoofResult.outcomes[0].error.code).toBe('file_too_large')
    }
    expect(spoofResult.outcomes[1]?.ok).toBe(true)
    expect(spoofResult.usage.filesCount).toBe(1)

    // 3. Duas rodadas de seleção com detecção de duplicata, fileId distinto e teto acumulado
    const makeSimpleFile = (name: string, bytes: Uint8Array) => {
      const spy = vi.fn(async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      )
      return {
        file: { name, size: bytes.byteLength, arrayBuffer: spy } as unknown as File,
        spy,
      }
    }

    const r1FileA = makeSimpleFile('vendas_mar_2026.csv', csvA)
    const round1 = await parseBrowserMigrationBatch([r1FileA.file], {
      limits: { ...DEFAULT_MIGRATION_LIMITS, maxFilesPerSelection: 3 },
    })
    expect(round1.outcomes[0]?.ok).toBe(true)
    if (!round1.outcomes[0]?.ok) {
      return
    }
    const r1Loaded = round1.outcomes[0].file

    const r2FileADup = makeSimpleFile('vendas_mar_2026_copia.csv', csvA)
    const r2FileB = makeSimpleFile('vendas_abr_2026.csv', csvB)
    const r2FileExcess = makeSimpleFile('excede_limite_rodada2.csv', csvB)

    const round2 = await parseBrowserMigrationBatch(
      [r2FileADup.file, r2FileB.file, r2FileExcess.file],
      {
        limits: { ...DEFAULT_MIGRATION_LIMITS, maxFilesPerSelection: 3 },
        sessionContext: {
          existingFileCount: round1.usage.filesCount,
          existingTotalBytes: round1.usage.totalBytes,
          existingTotalCells: round1.usage.totalCells,
          existingHashesByFileId: { [r1Loaded.fileId]: r1Loaded.contentSha256 },
          existingFileNamesByFileId: { [r1Loaded.fileId]: r1Loaded.fileName },
        },
      },
    )

    expect(r2FileExcess.spy).toHaveBeenCalledTimes(0)
    expect(round2.outcomes).toHaveLength(2)
    expect(round2.outcomes[0]?.ok).toBe(true)
    expect(round2.outcomes[1]?.ok).toBe(true)
    if (round2.outcomes[0]?.ok) {
      expect(round2.outcomes[0].file.contentSha256).toBe(r1Loaded.contentSha256)
      expect(round2.outcomes[0].file.fileId).not.toBe(r1Loaded.fileId)
      expect(round2.outcomes[0].file.fileId).toMatch(/-occ2$/)
    }
    expect(round2.duplicateContentGroups).toHaveLength(1)
    expect(round2.duplicateContentGroups[0]?.fileNames).toEqual([
      'vendas_mar_2026.csv',
      'vendas_mar_2026_copia.csv',
    ])
    expect(round2.batchErrors.some((n) => n.code === 'too_many_files')).toBe(true)
    expect(round2.usage.filesCount).toBe(3)
    expect(round2.usage.totalBytes).toBe(csvA.byteLength * 2 + csvB.byteLength)
  })

  it('trata decimais com zero inicial, parênteses contábeis, percentuais ambíguos/arredondados e datas Excel 1900/1904', async () => {
    // "0.500" e "0.000" são decimais, nunca milhar ambíguo; "R$ 1.500" é milhar ambíguo
    const decHalf = parsePtBrMoneyCell('0.500')
    expect(decHalf.kind).toBe('valid')
    expect(decHalf.cents).toBe(50)
    expect(decHalf.ambiguousSeparator).toBe(false)

    const decZero = parsePtBrMoneyCell('0.000')
    expect(decZero.kind).toBe('valid')
    expect(decZero.cents).toBe(0)
    expect(decZero.isExplicitZero).toBe(true)
    expect(decZero.ambiguousSeparator).toBe(false)

    const ambigWithPrefix = parsePtBrMoneyCell('R$ 1.500')
    expect(ambigWithPrefix.kind).toBe('valid')
    expect(ambigWithPrefix.cents).toBe(150_000)
    expect(ambigWithPrefix.ambiguousSeparator).toBe(true)

    const accountingNeg = parsePtBrMoneyCell('(R$ 50,00)')
    expect(accountingNeg.kind).toBe('valid')
    expect(accountingNeg.cents).toBe(-5_000)

    // Percentuais: pt-BR, arredondamento, Excel decimal e estouro de faixa sem exceção
    expect(parsePtBrPercentCell('12,5%').basisPoints).toBe(1250)
    const roundedPct = parsePtBrPercentCell('10,555%')
    expect(roundedPct.basisPoints).toBe(1056)
    expect(roundedPct.roundingAdjusted).toBe(true)
    expect(parsePtBrPercentCell(0.125, { isExcelPercentFormat: true }).basisPoints).toBe(1250)
    expect(parsePtBrPercentCell('100001%').outOfRange).toBe(true)

    const pctCalc = calculatePercentOfCents(parseMoneyCents(1005), 1000) // 10% de R$ 10,05 = R$ 1,005 -> R$ 1,01
    expect(pctCalc.overflow).toBe(false)
    expect(pctCalc.amountCents).toBe(101)
    expect(pctCalc.roundingAdjusted).toBe(true)

    // Datas seriais Excel nos sistemas 1900 e 1904 para estoque inicial (2026-11-15)
    const buildStockDateXlsx = (serial: number, date1904: boolean) =>
      createSyntheticXlsxBytes({
        date1904,
        sheets: [
          {
            name: 'Estoque Inicial',
            rows: [
              {
                rowNumber: 1,
                cells: [
                  { ref: 'A1', value: 'Produto' },
                  { ref: 'B1', value: 'Quantidade' },
                  { ref: 'C1', value: 'Categoria' },
                  { ref: 'D1', value: 'Data de Entrada' },
                ],
              },
              {
                rowNumber: 2,
                cells: [
                  { ref: 'A2', value: 'SSD NVMe 2TB' },
                  { ref: 'B2', value: 1 },
                  { ref: 'C2', value: 'Armazenamento' },
                  { ref: 'D2', value: serial, styleIndex: 3 },
                ],
              },
            ],
          },
        ],
      })

    const parsed1900 = await parseLocalMigrationPayload({
      fileName: 'estoque_1900.xlsx',
      bytes: buildStockDateXlsx(46341, false),
    })
    const parsed1904 = await parseLocalMigrationPayload({
      fileName: 'estoque_1904.xlsx',
      bytes: buildStockDateXlsx(44879, true),
    })

    expect(parsed1900.ok).toBe(true)
    expect(parsed1904.ok).toBe(true)
    if (parsed1900.ok && parsed1904.ok) {
      const p1900 = buildSheetPreview(
        parsed1900.file,
        parsed1900.file.sheets[0]!,
        detectSheetProfile(parsed1900.file, parsed1900.file.sheets[0]!),
        { targetMode: 'initial_stock' },
      )
      const p1904 = buildSheetPreview(
        parsed1904.file,
        parsed1904.file.sheets[0]!,
        detectSheetProfile(parsed1904.file, parsed1904.file.sheets[0]!),
        { targetMode: 'initial_stock' },
      )
      expect(p1900.stockRows[0]?.entryDate.precision).toBe('exact_date')
      expect(p1904.stockRows[0]?.entryDate.precision).toBe('exact_date')
      if (
        p1900.stockRows[0]?.entryDate.precision === 'exact_date' &&
        p1904.stockRows[0]?.entryDate.precision === 'exact_date'
      ) {
        expect(p1900.stockRows[0].entryDate.businessDate).toBe('2026-11-15')
        expect(p1904.stockRows[0].entryDate.businessDate).toBe('2026-11-15')
      }
    }
  })
})
