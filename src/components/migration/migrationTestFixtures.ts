/**
 * Fixtures sintéticas e pequenas para os testes da interface do importador MIG-01.
 * Nenhum dado real: nomes de produtos, valores e arquivos são inventados. Os arquivos são
 * montados em memória e lidos pelo `parseBrowserMigrationBatch` real do contrato.
 */
import { strToU8, zipSync } from 'fflate'

export const SALES_HEADER =
  'Produto Vendido;Custo Mercadoria Vendida Unitária;Quantidade Vendida;Custos Total por Item;Preço de Venda Unitário;Preço de Venda por Item'

export const STOCK_HEADER =
  'Produto;Quantidade;Custo Unitário;Preço Anunciado;Categoria;Condição;Status;Data de Entrada'

/** Linhas de vendas: duas prontas e três pendentes (ausente, zero explícito, nome numérico). */
export const SALES_ROWS_MARCH: readonly string[] = [
  'Placa de vídeo Alfa;1.200,00;1;1.200,00;1.800,00;1.800,00',
  'Memória Beta 16GB;150,00;2;300,00;220,00;440,00',
  'Fonte Gama;;;;350,00;',
  'Cabo Delta;0;3;0;20,00;60,00',
  '12345;80,00;1;80,00;120,00;120,00',
  'Total;1.680,00;;;;2.360,00',
]

export function csvText(header: string, rows: readonly string[]): string {
  return [header, ...rows].join('\n')
}

export function csvFile(name: string, text: string): File {
  return new File([text], name, { type: 'text/csv' })
}

export function salesCsvFile(name = 'vendas_marco_2026.csv', rows: readonly string[] = SALES_ROWS_MARCH): File {
  return csvFile(name, csvText(SALES_HEADER, rows))
}

export function stockCsvFile(name = 'estoque_inicial.csv'): File {
  return csvFile(
    name,
    csvText(STOCK_HEADER, [
      'RTX 4070 Sintética;1;2.800,00;3.400,00;GPU;Usado;Disponível;15/11/2026',
      'Memória DDR5 32GB;2;;650,00;RAM;Novo;Disponível;',
    ]),
  )
}

/** Muitas linhas prontas para exercitar busca e paginação. */
export function manyRowsCsvFile(count: number, name = 'vendas_junho_2026.csv'): File {
  const rows = Array.from(
    { length: count },
    (_, index) => `Item sintético ${String(index + 1).padStart(3, '0')};10,00;1;10,00;20,00;20,00`,
  )
  return salesCsvFile(name, rows)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

interface XlsxSheet {
  readonly name: string
  readonly hidden?: boolean
  /** Cada célula é texto, ou `{ formula, cached }` para fórmula com valor em cache. */
  readonly rows: readonly (readonly (string | { readonly formula: string; readonly cached: number })[])[]
}

function columnLetter(index: number): string {
  return String.fromCharCode(65 + index)
}

/** .xlsx mínimo e benigno, montado com fflate, apenas com texto em linha e fórmulas com cache. */
export function xlsxFile(name: string, sheets: readonly XlsxSheet[]): File {
  const sheetXml = (sheet: XlsxSheet) => {
    const rows = sheet.rows
      .map((cells, rowIndex) => {
        const rowNumber = rowIndex + 1
        const cellXml = cells
          .map((cell, colIndex) => {
            const ref = `${columnLetter(colIndex)}${rowNumber}`
            if (typeof cell === 'string') {
              return cell === ''
                ? ''
                : `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`
            }
            return `<c r="${ref}"><f>${escapeXml(cell.formula)}</f><v>${cell.cached}</v></c>`
          })
          .join('')
        return `<row r="${rowNumber}">${cellXml}</row>`
      })
      .join('')
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`
  }

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><sheets>${sheets
        .map(
          (sheet, index) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"${sheet.hidden ? ' state="hidden"' : ''}/>`,
        )
        .join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_sheet, index) =>
            `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join('')}</Relationships>`,
    ),
  }
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(sheetXml(sheet))
  })

  const bytes = zipSync(files)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new File([copy], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

/** Planilha mensal sintética no formato descrito no documento mestre (cabeçalho na linha 7, TOTAL no meio). */
export function monthlyWorkbook(name = 'Lucro_Abril_2026.xlsx'): File {
  return xlsxFile(name, [
    {
      name: 'Planilha de Lucro por Venda',
      rows: [
        ['Planilha de Lucro por Venda'],
        [],
        [],
        [],
        [],
        [],
        [
          'Produto Vendido',
          'Custo Mercadoria Vendida Unitária',
          'Quantidade Vendida',
          'Custos Total por Item',
          'Preço de Venda Unitário',
          'Preço de Venda por Item',
        ],
        ['Placa-mãe Épsilon', '500,00', '1', '500,00', '800,00', '800,00'],
        ['SSD Zeta 1TB', '200,00', '2', { formula: 'B9*C9', cached: 400 }, '320,00', '640,00'],
        ['TOTAL', '', '', { formula: 'SUM(D8:D9)', cached: 900 }, '', { formula: 'SUM(F8:F9)', cached: 1440 }],
      ],
    },
    { name: 'Rascunho oculto', hidden: true, rows: [['Produto', 'Qtd'], ['Item oculto', '1']] },
  ])
}

/**
 * Planilha mensal sintética com seção de custos variáveis: duas vendas, TOTAL e duas despesas
 * (uma com percentual e valor coerentes, outra com valor informado diferente do calculado).
 */
export function expenseWorkbook(name = 'Lucro_Maio_2026.xlsx'): File {
  return xlsxFile(name, [
    {
      name: 'Planilha de Lucro por Venda',
      rows: [
        ['Planilha de Lucro por Venda'],
        [],
        [],
        [],
        [],
        [],
        [
          'Produto Vendido',
          'Custo Mercadoria Vendida Unitária',
          'Quantidade Vendida',
          'Custos Total por Item',
          'Preço de Venda Unitário',
          'Preço de Venda por Item',
        ],
        ['Processador Sigma', '900,00', '1', '900,00', '1.500,00', '1.500,00'],
        ['Cooler Tau', '100,00', '2', '200,00', '150,00', '300,00'],
        ['TOTAL', '', '', '1.100,00', '', '1.800,00'],
        ['Custos Variáveis'],
        ['Comissão Plataforma', '10%', '180,00'],
        ['Taxa Maquininha', '5%', '95,00'],
      ],
    },
  ])
}
