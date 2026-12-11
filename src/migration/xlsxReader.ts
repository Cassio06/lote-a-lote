import { strFromU8, unzipSync } from 'fflate'
import {
  DEFAULT_MIGRATION_LIMITS,
  formatBytesHuman,
  type MigrationLimits,
} from './limits'
import {
  hasForbiddenContentTypes,
  hasZipSignature,
  isForbiddenActiveZipEntry,
  isForbiddenRelationship,
  isUntrustedFormulaPattern,
  validateZipEntryPath,
} from './security'
import type {
  MigrationIssueError,
  RawCellValueType,
  RawParsedSheet,
  RawSheetCell,
  RawSheetRow,
  RowIssue,
} from './types'
import {
  collectDescendantText,
  findChildren,
  findFirstChild,
  parseSafeXml,
  type XmlNode,
} from './xmlParser'

class XlsxGuardError extends Error {
  readonly issue: MigrationIssueError

  constructor(issue: MigrationIssueError) {
    super(issue.message)
    this.issue = issue
  }
}

export function indexToColLetter(colIndex: number): string {
  let index = colIndex
  let result = ''
  while (index >= 0) {
    result = String.fromCharCode((index % 26) + 65) + result
    index = Math.floor(index / 26) - 1
  }
  return result
}

export function colLetterToIndex(colLetters: string): number {
  let result = 0
  const upper = colLetters.toUpperCase()
  for (let i = 0; i < upper.length; i += 1) {
    const code = upper.charCodeAt(i) - 64
    if (code < 1 || code > 26) {
      return -1
    }
    result = result * 26 + code
  }
  return result - 1
}

function parseCellReference(ref: string): { readonly colIndex: number; readonly rowNumber: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim())
  if (!match) {
    return null
  }
  const colIndex = colLetterToIndex(match[1]!)
  const rowNumber = Number.parseInt(match[2]!, 10)
  if (colIndex < 0 || !Number.isInteger(rowNumber) || rowNumber < 1) {
    return null
  }
  return { colIndex, rowNumber }
}

function resolveRelativeOoxmlPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) {
    return target.replace(/^\/+/, '')
  }
  const baseParts = baseDir.length > 0 ? baseDir.split('/').filter(Boolean) : []
  const targetParts = target.split('/')
  const merged = [...baseParts]
  for (const part of targetParts) {
    if (part === '' || part === '.') {
      continue
    }
    if (part === '..') {
      merged.pop()
    } else {
      merged.push(part)
    }
  }
  return merged.join('/')
}

interface ParsedStyleInfo {
  readonly isPercent: boolean
  readonly isCurrency: boolean
  readonly isDate: boolean
}

function classifyFormatCode(numFmtId: number, customCode: string | undefined): ParsedStyleInfo {
  if (numFmtId === 9 || numFmtId === 10) {
    return { isPercent: true, isCurrency: false, isDate: false }
  }
  if ((numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47)) {
    return { isPercent: false, isCurrency: false, isDate: true }
  }
  if ((numFmtId >= 5 && numFmtId <= 8) || (numFmtId >= 41 && numFmtId <= 44)) {
    return { isPercent: false, isCurrency: true, isDate: false }
  }
  if (!customCode) {
    return { isPercent: false, isCurrency: false, isDate: false }
  }

  // Remove trechos literais entre aspas e modificadores entre colchetes para inspecionar tokens
  const stripped = customCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')

  const isPercent = stripped.includes('%')
  const isCurrency = /R\$|\$|€|£/.test(customCode)
  const isDate = !isPercent && !isCurrency && /(?:yy|dd|mm\/|\/mm|-mm|mm-)/i.test(stripped)

  return { isPercent, isCurrency, isDate }
}

function parseStylesXml(xmlText: string | undefined): readonly ParsedStyleInfo[] {
  if (!xmlText) {
    return []
  }
  const root = parseSafeXml(xmlText)
  const customFormats = new Map<number, string>()

  const numFmtsNode = findFirstChild(root, 'numFmts')
  if (numFmtsNode) {
    for (const fmt of findChildren(numFmtsNode, 'numFmt')) {
      const id = Number.parseInt(fmt.attrs.numFmtId ?? '', 10)
      const code = fmt.attrs.formatCode
      if (Number.isInteger(id) && code !== undefined) {
        customFormats.set(id, code)
      }
    }
  }

  const cellXfsNode = findFirstChild(root, 'cellXfs')
  if (!cellXfsNode) {
    return []
  }

  const styles: ParsedStyleInfo[] = []
  for (const xf of findChildren(cellXfsNode, 'xf')) {
    const id = Number.parseInt(xf.attrs.numFmtId ?? '0', 10)
    styles.push(classifyFormatCode(Number.isInteger(id) ? id : 0, customFormats.get(id)))
  }
  return styles
}

function parseSharedStringsXml(xmlText: string | undefined, maxStringLength: number): readonly string[] {
  if (!xmlText) {
    return []
  }
  const root = parseSafeXml(xmlText)
  const strings: string[] = []
  for (const si of findChildren(root, 'si')) {
    const text = collectDescendantText(si, 't')
    if (text.length > maxStringLength) {
      throw new XlsxGuardError({
        code: 'limit_exceeded',
        message: `Célula de texto excede o limite de ${maxStringLength} caracteres.`,
      })
    }
    strings.push(text)
  }
  return strings
}

function validateRelationshipsXml(xmlText: string): ReadonlyMap<string, { readonly target: string; readonly type: string }> {
  const root = parseSafeXml(xmlText)
  const map = new Map<string, { readonly target: string; readonly type: string }>()
  for (const rel of findChildren(root, 'Relationship')) {
    const id = rel.attrs.Id ?? ''
    const type = rel.attrs.Type ?? ''
    const target = rel.attrs.Target ?? ''
    const targetMode = rel.attrs.TargetMode

    if (isForbiddenRelationship(type, targetMode)) {
      throw new XlsxGuardError({
        code: 'active_content_rejected',
        message: 'Planilha recusada por conter referência externa, macro ou objeto ativo não permitido.',
      })
    }

    if (id) {
      map.set(id, { target, type })
    }
  }
  return map
}

function parseWorksheetXml(
  xmlText: string,
  sheetName: string,
  sheetIndex: number,
  isHidden: boolean,
  sharedStrings: readonly string[],
  styles: readonly ParsedStyleInfo[],
  limits: MigrationLimits,
  workbookCellsBudget: { total: number },
): RawParsedSheet {
  const root = parseSafeXml(xmlText)

  if (findFirstChild(root, 'oleObjects') || findFirstChild(root, 'controls')) {
    throw new XlsxGuardError({
      code: 'active_content_rejected',
      message: `A aba "${sheetName}" contém controles ActiveX ou objetos incorporados e foi recusada.`,
    })
  }

  const sheetData = findFirstChild(root, 'sheetData')
  if (!sheetData) {
    return {
      name: sheetName,
      sheetIndex,
      isHidden,
      rows: [],
      rowCount: 0,
      maxColumnCount: 0,
      cellCount: 0,
      hasAnyContent: false,
    }
  }

  const parsedRows: RawSheetRow[] = []
  let totalFilledCells = 0
  let visitedCellNodes = 0
  let maxColumnIndex = -1
  let lastRowNumber = 0
  let hasAnyContent = false

  const rowNodes = findChildren(sheetData, 'row')
  const maxRawRowNodes = Math.max(limits.maxRowsPerSheet * 4, 20_000)
  const maxRawCellNodes = Math.max(limits.maxCellsPerSheet * 4, 200_000)
  if (rowNodes.length > maxRawRowNodes) {
    throw new XlsxGuardError({
      code: 'limit_exceeded',
      message: `A aba "${sheetName}" excede o limite estrutural de ${maxRawRowNodes} nós de linha (${rowNodes.length}).`,
    })
  }

  for (const rowNode of rowNodes) {
    const parsedRowAttr = Number.parseInt(rowNode.attrs.r ?? '', 10)
    const rowNumber = Number.isInteger(parsedRowAttr) && parsedRowAttr >= 1 ? parsedRowAttr : lastRowNumber + 1
    lastRowNumber = rowNumber

    if (rowNumber > 1_048_576) {
      throw new XlsxGuardError({
        code: 'limit_exceeded',
        message: `A aba "${sheetName}" referencia linha fora da faixa suportada (linha ${rowNumber}).`,
      })
    }

    const cells: Record<number, RawSheetCell> = {}
    let lastColIndex = -1
    let rowMaxCol = -1
    let rowHasMeaningfulContent = false

    for (const cNode of findChildren(rowNode, 'c')) {
      visitedCellNodes += 1
      if (visitedCellNodes > maxRawCellNodes) {
        throw new XlsxGuardError({
          code: 'limit_exceeded',
          message: `A aba "${sheetName}" excede o limite estrutural de ${maxRawCellNodes} nós de célula.`,
        })
      }

      const refAttr = cNode.attrs.r
      let colIndex = lastColIndex + 1
      let cellRowNumber = rowNumber

      if (refAttr) {
        const parsedRef = parseCellReference(refAttr)
        if (!parsedRef) {
          throw new XlsxGuardError({
            code: 'corrupted_file',
            message: `Referência de célula inválida "${refAttr}" na aba "${sheetName}".`,
          })
        }
        colIndex = parsedRef.colIndex
        cellRowNumber = parsedRef.rowNumber
      }

      if (colIndex >= limits.maxColumnsPerSheet) {
        throw new XlsxGuardError({
          code: 'limit_exceeded',
          message: `A aba "${sheetName}" excede o limite de ${limits.maxColumnsPerSheet} colunas.`,
        })
      }

      lastColIndex = colIndex

      const cellTypeAttr = cNode.attrs.t ?? ''
      const styleIdx = Number.parseInt(cNode.attrs.s ?? '', 10)
      const styleInfo = Number.isInteger(styleIdx) && styleIdx >= 0 ? styles[styleIdx] : undefined

      const formulaNode = findFirstChild(cNode, 'f')
      const valueNode = findFirstChild(cNode, 'v')
      const inlineStrNode = findFirstChild(cNode, 'is')

      const hasFormula = formulaNode !== null
      const formulaText = formulaNode ? formulaNode.text.trim() || '(fórmula compartilhada)' : null
      const hasUntrustedFormulaPattern =
        formulaNode !== null && isUntrustedFormulaPattern(formulaNode.text)

      let rawValue: string | number | boolean | null = null
      let valueType: RawCellValueType = 'empty'
      let displayText = ''
      let isNumericStored = false

      if (cellTypeAttr === 's') {
        const idx = Number.parseInt(valueNode?.text.trim() ?? '', 10)
        const text = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : ''
        rawValue = text
        valueType = text.length > 0 ? 'string' : 'empty'
        displayText = text
      } else if (cellTypeAttr === 'inlineStr') {
        const text = inlineStrNode ? collectDescendantText(inlineStrNode, 't') : ''
        if (text.length > limits.maxCellStringLength) {
          throw new XlsxGuardError({
            code: 'limit_exceeded',
            message: `Célula de texto excede o limite de ${limits.maxCellStringLength} caracteres na aba "${sheetName}".`,
          })
        }
        rawValue = text
        valueType = text.length > 0 ? 'string' : 'empty'
        displayText = text
      } else if (cellTypeAttr === 'str') {
        const text = valueNode?.text ?? ''
        if (text.length > limits.maxCellStringLength) {
          throw new XlsxGuardError({
            code: 'limit_exceeded',
            message: `Célula de texto excede o limite de ${limits.maxCellStringLength} caracteres na aba "${sheetName}".`,
          })
        }
        rawValue = text
        valueType = text.length > 0 ? 'string' : 'empty'
        displayText = text
      } else if (cellTypeAttr === 'b') {
        const boolVal = valueNode?.text.trim() === '1'
        rawValue = boolVal
        valueType = 'boolean'
        displayText = boolVal ? 'TRUE' : 'FALSE'
      } else if (cellTypeAttr === 'e') {
        const errText = valueNode?.text.trim() ?? '#ERROR!'
        rawValue = errText
        valueType = 'error'
        displayText = errText
      } else if (valueNode && valueNode.text.trim().length > 0) {
        const trimmed = valueNode.text.trim()
        const numeric = Number(trimmed)
        if (Number.isFinite(numeric)) {
          rawValue = numeric
          valueType = 'number'
          displayText = trimmed
          isNumericStored = !hasFormula
        } else {
          rawValue = trimmed
          valueType = 'string'
          displayText = trimmed
        }
      }

      // Ignora células estilizadas completamente vazias (sem valor nem fórmula) para evitar falso positivo em modelos Excel.
      if (valueType === 'empty' && !hasFormula) {
        continue
      }

      totalFilledCells += 1
      if (totalFilledCells > limits.maxCellsPerSheet) {
        throw new XlsxGuardError({
          code: 'limit_exceeded',
          message: `A aba "${sheetName}" excede o limite de ${limits.maxCellsPerSheet} células preenchidas.`,
        })
      }

      workbookCellsBudget.total += 1
      if (workbookCellsBudget.total > limits.maxCellsPerWorkbook) {
        throw new XlsxGuardError({
          code: 'limit_exceeded',
          message: `Arquivo XLSX excede o limite de ${limits.maxCellsPerWorkbook} células por pasta de trabalho.`,
        })
      }

      hasAnyContent = true
      rowHasMeaningfulContent = true
      if (colIndex > rowMaxCol) {
        rowMaxCol = colIndex
      }
      if (colIndex > maxColumnIndex) {
        maxColumnIndex = colIndex
      }

      cells[colIndex] = {
        colIndex,
        colLetter: indexToColLetter(colIndex),
        rowNumber: cellRowNumber,
        rawValue,
        displayText,
        valueType,
        hasFormula,
        formulaText,
        hasUntrustedFormulaPattern,
        cachedValue: hasFormula ? rawValue : null,
        isNumericStored,
        isPercentFormat: styleInfo?.isPercent ?? false,
        isCurrencyFormat: styleInfo?.isCurrency ?? false,
        isDateFormat: styleInfo?.isDate ?? false,
      }
    }

    if (rowHasMeaningfulContent && rowMaxCol >= 0) {
      parsedRows.push({
        rowNumber,
        cells,
        maxColIndex: rowMaxCol,
      })
      if (parsedRows.length > limits.maxRowsPerSheet) {
        throw new XlsxGuardError({
          code: 'limit_exceeded',
          message: `A aba "${sheetName}" excede o limite de ${limits.maxRowsPerSheet} linhas preenchidas.`,
        })
      }
    }
  }

  return {
    name: sheetName,
    sheetIndex,
    isHidden,
    rows: parsedRows,
    rowCount: parsedRows.length,
    maxColumnCount: maxColumnIndex + 1,
    cellCount: totalFilledCells,
    hasAnyContent,
  }
}

export interface ParsedXlsxWorkbook {
  readonly date1904: boolean
  readonly totalCells: number
  readonly warnings: readonly RowIssue[]
  readonly sheets: readonly RawParsedSheet[]
}

export type XlsxParseResult =
  | { readonly ok: true; readonly workbook: ParsedXlsxWorkbook }
  | { readonly ok: false; readonly error: MigrationIssueError }

/**
 * Lê um arquivo .xlsx localmente a partir de Uint8Array sem executar macros,
 * fórmulas ou referências externas, impondo limites estritos de expansão ZIP e XML.
 */
export function parseXlsxBytes(
  bytes: Uint8Array,
  limits: MigrationLimits = DEFAULT_MIGRATION_LIMITS,
): XlsxParseResult {
  if (!hasZipSignature(bytes)) {
    return {
      ok: false,
      error: {
        code: 'corrupted_file',
        message: 'Arquivo XLSX inválido ou corrompido (assinatura ZIP ausente).',
      },
    }
  }

  let entryCount = 0
  let declaredTotalUncompressed = 0
  const normalizedNameMap = new Map<string, string>()

  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(bytes, {
      filter(file) {
        entryCount += 1
        if (entryCount > limits.maxXlsxZipEntries) {
          throw new XlsxGuardError({
            code: 'limit_exceeded',
            message: `Arquivo XLSX excede o limite de ${limits.maxXlsxZipEntries} entradas internas.`,
          })
        }

        const pathCheck = validateZipEntryPath(file.name)
        if (!pathCheck.ok) {
          throw new XlsxGuardError(pathCheck.error)
        }

        const normalized = pathCheck.normalized
        if (isForbiddenActiveZipEntry(normalized)) {
          throw new XlsxGuardError({
            code: 'active_content_rejected',
            message: 'Arquivo XLSX recusado por conter macros, ActiveX, conexões ou objetos incorporados.',
          })
        }

        const origSize = file.originalSize
        if (origSize > limits.maxXlsxSingleEntryUncompressedBytes) {
          throw new XlsxGuardError({
            code: 'xlsx_expansion_exceeded',
            message: `Entrada interna do XLSX excede o limite descompactado de ${formatBytesHuman(limits.maxXlsxSingleEntryUncompressedBytes)}.`,
          })
        }

        declaredTotalUncompressed += origSize
        if (declaredTotalUncompressed > limits.maxXlsxTotalUncompressedBytes) {
          throw new XlsxGuardError({
            code: 'xlsx_expansion_exceeded',
            message: `Expansão total do XLSX excede o limite de ${formatBytesHuman(limits.maxXlsxTotalUncompressedBytes)}.`,
          })
        }

        if (
          origSize >= limits.expansionRatioMinUncompressedBytes &&
          file.size > 0 &&
          origSize / file.size > limits.maxXlsxExpansionRatio
        ) {
          throw new XlsxGuardError({
            code: 'xlsx_expansion_exceeded',
            message: `Razão de expansão suspeita no XLSX (acima de ${limits.maxXlsxExpansionRatio}x).`,
          })
        }

        normalizedNameMap.set(file.name, normalized)
        // Descompacta apenas arquivos XML e .rels necessários para leitura e inspeção de segurança
        return normalized.endsWith('.xml') || normalized.endsWith('.rels')
      },
    })
  } catch (err) {
    if (err instanceof XlsxGuardError) {
      return { ok: false, error: err.issue }
    }
    return {
      ok: false,
      error: {
        code: 'corrupted_file',
        message: 'Não foi possível descompactar o arquivo XLSX (arquivo corrompido ou truncado).',
      },
    }
  }

  // Confirma tamanho real descompactado após extração (protege contra cabeçalhos ZIP adulterados)
  const filesByPath = new Map<string, Uint8Array>()
  let actualTotalUncompressed = 0
  for (const [rawName, content] of Object.entries(unzipped)) {
    const normalized = normalizedNameMap.get(rawName) ?? rawName
    if (content.byteLength > limits.maxXlsxSingleEntryUncompressedBytes) {
      return {
        ok: false,
        error: {
          code: 'xlsx_expansion_exceeded',
          message: `Conteúdo interno descompactado do XLSX excede ${formatBytesHuman(limits.maxXlsxSingleEntryUncompressedBytes)}.`,
        },
      }
    }
    actualTotalUncompressed += content.byteLength
    if (actualTotalUncompressed > limits.maxXlsxTotalUncompressedBytes) {
      return {
        ok: false,
        error: {
          code: 'xlsx_expansion_exceeded',
          message: `Conteúdo total descompactado do XLSX excede ${formatBytesHuman(limits.maxXlsxTotalUncompressedBytes)}.`,
        },
      }
    }
    filesByPath.set(normalized, content)
  }

  if (
    actualTotalUncompressed >= limits.expansionRatioMinUncompressedBytes &&
    actualTotalUncompressed / Math.max(bytes.byteLength, 1) > limits.maxXlsxExpansionRatio
  ) {
    return {
      ok: false,
      error: {
        code: 'xlsx_expansion_exceeded',
        message: `Expansão total do XLSX excede a razão máxima segura de ${limits.maxXlsxExpansionRatio}x.`,
      },
    }
  }

  const readXmlText = (path: string): string | undefined => {
    const entry = filesByPath.get(path)
    if (!entry) {
      return undefined
    }
    return strFromU8(entry)
  }

  try {
    // 1. Verifica [Content_Types].xml
    const contentTypesXml = readXmlText('[Content_Types].xml')
    if (contentTypesXml) {
      if (hasForbiddenContentTypes(contentTypesXml)) {
        return {
          ok: false,
          error: {
            code: 'active_content_rejected',
            message: 'Arquivo XLSX recusado por declarar conteúdo ativo ou macros em [Content_Types].xml.',
          },
        }
      }
      // Garante XML válido e livre de DOCTYPE/ENTITY
      parseSafeXml(contentTypesXml)
    }

    // 2. Valida TODOS os arquivos .rels presentes no pacote contra links externos/macros/objetos ativos
    let workbookPath = 'xl/workbook.xml'
    const rootRelsXml = readXmlText('_rels/.rels')
    if (rootRelsXml) {
      const rootRels = validateRelationshipsXml(rootRelsXml)
      for (const rel of rootRels.values()) {
        if (/\/officeDocument$/i.test(rel.type)) {
          workbookPath = resolveRelativeOoxmlPath('', rel.target)
        }
      }
    }

    for (const [path] of filesByPath.entries()) {
      if (path.endsWith('.rels') && path !== '_rels/.rels') {
        const relXml = readXmlText(path)
        if (relXml) {
          validateRelationshipsXml(relXml)
        }
      }
    }

    // 3. Lê workbook.xml e workbook.xml.rels
    const workbookXml = readXmlText(workbookPath)
    if (!workbookXml) {
      return {
        ok: false,
        error: {
          code: 'corrupted_file',
          message: 'Estrutura de pasta de trabalho XLSX ausente (xl/workbook.xml não encontrado).',
        },
      }
    }

    const workbookDir = workbookPath.includes('/')
      ? workbookPath.slice(0, workbookPath.lastIndexOf('/'))
      : ''
    const workbookFileName = workbookPath.includes('/')
      ? workbookPath.slice(workbookPath.lastIndexOf('/') + 1)
      : workbookPath
    const workbookRelsPath = workbookDir
      ? `${workbookDir}/_rels/${workbookFileName}.rels`
      : `_rels/${workbookFileName}.rels`

    const workbookRelsXml = readXmlText(workbookRelsPath)
    const workbookRels = workbookRelsXml
      ? validateRelationshipsXml(workbookRelsXml)
      : new Map<string, { readonly target: string; readonly type: string }>()

    const workbookRoot: XmlNode = parseSafeXml(workbookXml)
    const workbookPr = findFirstChild(workbookRoot, 'workbookPr')
    const date1904 = workbookPr?.attrs.date1904 === '1' || workbookPr?.attrs.date1904 === 'true'

    const sheetsNode = findFirstChild(workbookRoot, 'sheets')
    const sheetDefs = sheetsNode ? findChildren(sheetsNode, 'sheet') : []
    if (sheetDefs.length === 0) {
      return {
        ok: false,
        error: {
          code: 'corrupted_file',
          message: 'Arquivo XLSX não possui abas válidas declaradas.',
        },
      }
    }
    if (sheetDefs.length > limits.maxSheetsPerWorkbook) {
      return {
        ok: false,
        error: {
          code: 'limit_exceeded',
          message: `Arquivo XLSX excede o limite de ${limits.maxSheetsPerWorkbook} abas (${sheetDefs.length}).`,
        },
      }
    }

    const sharedStringsPath = workbookDir ? `${workbookDir}/sharedStrings.xml` : 'sharedStrings.xml'
    const stylesPath = workbookDir ? `${workbookDir}/styles.xml` : 'styles.xml'
    const sharedStrings = parseSharedStringsXml(readXmlText(sharedStringsPath), limits.maxCellStringLength)
    const styles = parseStylesXml(readXmlText(stylesPath))

    const sheets: RawParsedSheet[] = []
    const warnings: RowIssue[] = []
    const workbookCellsBudget = { total: 0 }

    for (let i = 0; i < sheetDefs.length; i += 1) {
      const sheetDef = sheetDefs[i]!
      const name = sheetDef.attrs.name?.trim() || `Aba ${i + 1}`
      const stateAttr = (sheetDef.attrs.state ?? '').trim().toLowerCase()
      const isHidden = stateAttr === 'hidden' || stateAttr === 'veryhidden'
      if (isHidden) {
        warnings.push({
          code: 'hidden_sheet_detected',
          severity: 'info',
          message: `Aba oculta detectada no arquivo XLSX: "${name}".`,
        })
      }

      const relId = sheetDef.attrs['r:id'] ?? sheetDef.attrs.id ?? ''
      const relEntry = relId ? workbookRels.get(relId) : undefined

      if (relEntry && /\/macrosheet|\/dialogsheet|\/chartsheet/i.test(relEntry.type)) {
        if (/\/macrosheet|\/dialogsheet/i.test(relEntry.type)) {
          return {
            ok: false,
            error: {
              code: 'active_content_rejected',
              message: `A aba "${name}" é uma planilha de macro/diálogo e foi recusada por segurança.`,
            },
          }
        }
        // Chartsheet não possui tabela de células — representa como aba vazia informativa
        sheets.push({
          name,
          sheetIndex: i,
          isHidden,
          rows: [],
          rowCount: 0,
          maxColumnCount: 0,
          cellCount: 0,
          hasAnyContent: false,
        })
        continue
      }

      const targetPath = relEntry
        ? resolveRelativeOoxmlPath(workbookDir, relEntry.target)
        : workbookDir
          ? `${workbookDir}/worksheets/sheet${i + 1}.xml`
          : `worksheets/sheet${i + 1}.xml`

      const sheetXml = readXmlText(targetPath)
      if (!sheetXml) {
        return {
          ok: false,
          error: {
            code: 'corrupted_file',
            message: `Conteúdo XML da aba "${name}" não encontrado no arquivo XLSX.`,
          },
        }
      }

      sheets.push(
        parseWorksheetXml(
          sheetXml,
          name,
          i,
          isHidden,
          sharedStrings,
          styles,
          limits,
          workbookCellsBudget,
        ),
      )
    }

    return {
      ok: true,
      workbook: {
        date1904,
        totalCells: workbookCellsBudget.total,
        warnings,
        sheets,
      },
    }
  } catch (err) {
    if (err instanceof XlsxGuardError) {
      return { ok: false, error: err.issue }
    }
    return {
      ok: false,
      error: {
        code: 'corrupted_file',
        message:
          err instanceof Error
            ? `Arquivo XLSX inválido ou XML malformado: ${err.message}`
            : 'Arquivo XLSX inválido ou XML malformado.',
      },
    }
  }
}
