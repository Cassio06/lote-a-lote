import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import { createSupabaseInventoryService } from './supabaseInventoryService'
import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import { buildInventoryCsv, formatCentsAsCsvReais, INVENTORY_CSV_HEADERS } from './inventoryCsv'
import type { InventoryExport, InventoryExportItem } from './types'

function item(overrides: Partial<InventoryExportItem> = {}): InventoryExportItem {
  return {
    id: 'id-1',
    sku: 'SKU-1',
    category: 'GPU',
    title: 'RTX 4070',
    brand: 'ASUS',
    model: '4070',
    serialNumber: null,
    condition: 'like_new',
    operationalStatus: 'in_maintenance',
    cycleEntryDate: '2026-12-01',
    cycleNumber: 1,
    originTitle: 'Lote A',
    originType: 'lot',
    cycleBaseCostCents: parseMoneyCents(123456),
    costState: 'declared',
    directCostCents: null,
    totalCostCents: parseMoneyCents(123456),
    listedPriceCents: parseMoneyCents(0),
    ageDays: 10,
    ageState: 'known',
    ...overrides,
  }
}

function exp(items: readonly InventoryExportItem[], overrides: Partial<InventoryExport> = {}): InventoryExport {
  return {
    status: 'ok',
    companyId: 'c1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    sort: 'entry_desc',
    total: items.length,
    maxRows: 5000,
    items,
    ...overrides,
  }
}

function build(items: readonly InventoryExportItem[], overrides: Partial<InventoryExport> = {}) {
  const r = buildInventoryCsv(exp(items, overrides))
  if (!r.ok) throw new Error('esperava sucesso')
  const lines = r.file.content.slice(1).split('\r\n')
  return { file: r.file, lines }
}

describe('formatCentsAsCsvReais', () => {
  it.each([
    [0, '0,00'],
    [1, '0,01'],
    [99, '0,99'],
    [100, '1,00'],
    [123456, '1234,56'],
    [9007199254740991, '90071992547409,91'],
  ])('%s centavos viram %s', (cents, expected) => {
    expect(formatCentsAsCsvReais(cents)).toBe(expected)
  })

  it('aceita bigint dentro de 64 bits sem perda e recusa número inseguro', () => {
    expect(formatCentsAsCsvReais(9223372036854775807n)).toBe('92233720368547758,07')
    expect(() => formatCentsAsCsvReais(Number.MAX_SAFE_INTEGER + 2)).toThrow(RangeError)
    expect(() => formatCentsAsCsvReais(1.5)).toThrow(RangeError)
  })
})

describe('buildInventoryCsv', () => {
  it.each([
    { items: [] },
    { schema_version: 2, items: [{ allocated_cost_cents: 60000 }] },
  ])('recusa envelope antigo ou sem base do ciclo: %o', async (payload) => {
    const service = createSupabaseInventoryService({
      rpc: async () => ({ data: { status: 'ok', company_id: 'a', ...payload }, error: null }),
    } as unknown as SupabaseClient)
    expect((await service.exportInventory!('a', DEFAULT_INVENTORY_QUERY)).ok).toBe(false)
  })

  it('gera BOM, CRLF, cabeçalhos pt-BR na ordem do contrato, ; e nome com a business_date', () => {
    const { file, lines } = build([item()])
    expect(file.content.charCodeAt(0)).toBe(0xfeff)
    expect(file.filename).toBe('estoque-2026-12-12.csv')
    expect(file.mimeType).toBe('text/csv;charset=utf-8')
    expect(lines[0]).toBe(INVENTORY_CSV_HEADERS.join(';'))
    expect(INVENTORY_CSV_HEADERS).toHaveLength(19)
    expect(lines[0]!.startsWith('SKU;Categoria;Título;Marca;Modelo;Número de série;Condição;Situação;')).toBe(true)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toBe(
      'SKU-1;GPU;RTX 4070;ASUS;4070;;Seminovo;Em manutenção;2026-12-01;1;Lote A;Lote;1234,56;conhecido;;1234,56;0,00;10;conhecida',
    )
    expect(file.content).not.toContain('id-1')
  })

  it('zero declarado vira 0,00 e ausente vira célula vazia com estado ausente', () => {
    const { lines } = build([
      item({ cycleBaseCostCents: parseMoneyCents(0), totalCostCents: parseMoneyCents(0), listedPriceCents: parseMoneyCents(0) }),
      item({ sku: 'S2', cycleBaseCostCents: null, costState: 'unknown', totalCostCents: null, listedPriceCents: null, ageDays: null, ageState: 'no_entry_date', cycleEntryDate: null, originTitle: null, originType: null }),
      item({ sku: 'S3', cycleBaseCostCents: null, costState: 'pending', totalCostCents: null, directCostCents: parseMoneyCents(5000) }),
    ])
    const z = lines[1]!.split(';')
    expect(z[12]).toBe('0,00')
    expect(z[13]).toBe('conhecido')
    expect(z[14]).toBe('')
    expect(z[15]).toBe('0,00')
    expect(z[16]).toBe('0,00')
    const a = lines[2]!.split(';')
    expect(a[8]).toBe('')
    expect(a[10]).toBe('')
    expect(a[11]).toBe('')
    expect(a[12]).toBe('')
    expect(a[13]).toBe('ausente')
    expect(a[14]).toBe('')
    expect(a[15]).toBe('')
    expect(a[16]).toBe('')
    expect(a[17]).toBe('')
    expect(a[18]).toBe('ausente (sem data de entrada)')
    expect(lines[3]!.split(';')[13]).toBe('pendente')
  })

  it('custo total: 600 + 50 = 650, direto zero declarado contra ausente e total indisponível sem base', () => {
    const { lines } = build([
      item({ cycleBaseCostCents: parseMoneyCents(60000), directCostCents: parseMoneyCents(5000), totalCostCents: parseMoneyCents(65000) }),
      item({ sku: 'D0', cycleBaseCostCents: parseMoneyCents(60000), directCostCents: parseMoneyCents(0), totalCostCents: parseMoneyCents(60000) }),
      item({ sku: 'DN', cycleBaseCostCents: parseMoneyCents(60000), directCostCents: null, totalCostCents: parseMoneyCents(60000) }),
      item({ sku: 'PEN', cycleBaseCostCents: null, costState: 'pending', directCostCents: parseMoneyCents(5000), totalCostCents: null }),
      item({ sku: 'UNK', cycleBaseCostCents: null, costState: 'unknown', directCostCents: null, totalCostCents: null }),
      item({ sku: 'BIG', cycleBaseCostCents: parseMoneyCents(9007199254740000), directCostCents: parseMoneyCents(991), totalCostCents: parseMoneyCents(9007199254740991) }),
    ])
    const cells = lines.slice(1).map((l) => l.split(';'))
    expect(cells[0]!.slice(12, 16)).toEqual(['600,00', 'conhecido', '50,00', '650,00'])
    expect(cells[1]!.slice(12, 16)).toEqual(['600,00', 'conhecido', '0,00', '600,00'])
    expect(cells[2]!.slice(12, 16)).toEqual(['600,00', 'conhecido', '', '600,00'])
    expect(cells[3]!.slice(12, 16)).toEqual(['', 'pendente', '50,00', ''])
    expect(cells[4]!.slice(12, 16)).toEqual(['', 'ausente', '', ''])
    expect(cells[5]!.slice(12, 16)).toEqual(['90071992547400,00', 'conhecido', '9,91', '90071992547409,91'])
  })

  it('usa os rótulos pt-BR de condição e situação da tela', () => {
    const { lines } = build([
      item({ condition: 'new_sealed', operationalStatus: 'pending_inspection' }),
      item({ condition: 'new_open_box', operationalStatus: 'returned_for_inspection' }),
      item({ condition: 'defective', operationalStatus: 'discarded' }),
    ])
    expect(lines[1]).toContain(';Novo lacrado;Aguardando triagem;')
    expect(lines[2]).toContain(';Novo caixa aberta;Devolvido p/ inspeção;')
    expect(lines[3]).toContain(';Com defeito;Descartado;')
  })

  it('escapa ;, aspas, quebras de linha e espaços nas bordas', () => {
    const { lines, file } = build([
      item({ title: 'A;B', brand: 'Diz "oi"', model: ' borda ', serialNumber: 'l1\nl2' }),
    ])
    expect(file.content).toContain('"A;B"')
    expect(file.content).toContain('"Diz ""oi"""')
    expect(file.content).toContain('" borda "')
    expect(file.content).toContain('"l1\nl2"')
    expect(lines.length).toBeGreaterThan(1)
  })

  it.each(['=1+1', '+SUM(A1)', '-2+3', '@SUM(1)', '\t=1', '\r=1', '  =1+1', ' @x'])(
    'neutraliza fórmula em texto livre: %j',
    (text) => {
      const { file } = build([item({ title: text })])
      expect(file.content).toMatch(/'[=+\-@\t\r\s]/)
      expect(file.content.split('\r\n')[1]).not.toMatch(/^SKU-1;GPU;[=+\-@]/)
    },
  )

  it('prefixa apóstrofo no título que começa por fórmula', () => {
    const { lines } = build([item({ title: '=HYPERLINK("x")' })])
    expect(lines[1]!.split(';')[2]).toBe(`"'=HYPERLINK(""x"")"`)
  })

  it('recusa quando status não é ok, quando é too_large ou quando a contagem diverge', () => {
    expect(buildInventoryCsv(exp([], { status: 'too_large', total: 5001 }))).toMatchObject({
      ok: false,
      reason: 'too_large',
      total: 5001,
      maxRows: 5000,
    })
    expect(buildInventoryCsv(exp([item()], { total: 2 }))).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildInventoryCsv(exp([item()], { status: 'bogus' as never }))).toMatchObject({ ok: false, reason: 'incomplete' })
    expect(buildInventoryCsv(exp([item()], { businessDate: '12/12/2026' }))).toMatchObject({ ok: false, reason: 'incomplete' })
  })

  it('exporta recorte vazio com só o cabeçalho', () => {
    const { lines } = build([])
    expect(lines).toEqual([INVENTORY_CSV_HEADERS.join(';')])
  })
})
