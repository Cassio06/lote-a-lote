import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate } from '../../src/domain/contracts'
import type { OpeningStockUnitInput, ReviewOpeningInput } from '../../src/migration/openingTypes'
import {
  cents,
  confirmFor,
  createBatch,
  createOwner,
  review,
  rowOf,
  seedItems,
  seedLegacySales,
  seedSales,
  serviceAs,
  unit,
  type Harness,
} from './mig03-opening-fixtures'

/**
 * Paridade TS/SQL das recusas da efetivação. O domínio TS (`evaluateOpeningReview`, usado na prévia)
 * e a validação em servidor (`internal.evaluate_opening_confirmation`, usada no comando) precisam
 * recusar exatamente os mesmos itens com os mesmos códigos. Cada cenário é avaliado nos dois lados
 * sobre o MESMO contexto lido do servidor e os conjuntos `(tipo, assunto, código)` são comparados.
 * Também prova que o servidor recusa, sem gravar, tudo o que a prévia marca como bloqueante.
 */

let client: Client
let owner = ''
let company = ''
let otherCompany = ''
let batch = ''
const harness: Harness = { client: undefined as never, owner: () => owner, company: () => company }

interface Fixtures {
  readonly available: string
  readonly sold: string
  readonly foreign: string
  readonly twinA: string
  readonly twinB: string
  readonly pair: { key: string; legacy: string; sale: string }
  readonly twins: { legacyA: string; legacyB: string; saleA: string; saleB: string }
}

let fixtures: Fixtures

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a paridade da efetivação da MIG-03.')
  }
  client = new Client({ connectionString })
  await client.connect()
  ;(harness as { client: Client }).client = client
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  ;({ user: owner, company } = await createOwner(client, 'Paridade A'))
  const other = await createOwner(client, 'Paridade B')
  otherCompany = other.company
  batch = await createBatch(client, company, owner)
  const [available, sold, twinA, twinB] = await seedItems(client, company, [
    { title: 'Peça disponível', status: 'available' },
    { title: 'Peça vendida', status: 'sold' },
    { title: 'Peça gêmea', status: 'available' },
    { title: 'Peça gêmea', status: 'available' },
  ])
  const [foreign] = await seedItems(client, otherCompany, [{ title: 'Peça de outra empresa' }])
  const [legacy] = await seedLegacySales(client, { company, owner, batch }, [{ label: 'Placa par', date: '2026-10-10' }])
  const [sale] = await seedSales(client, company, [{ titles: ['Placa par'], date: '2026-10-10' }])
  const [legacyA, legacyB] = await seedLegacySales(client, { company, owner, batch }, [
    { label: 'Placa gêmea', date: '2026-10-12' },
    { label: 'Placa gêmea', date: '2026-10-12' },
  ])
  const [saleA, saleB] = await seedSales(client, company, [
    { titles: ['Placa gêmea'], date: '2026-10-12' },
    { titles: ['Placa gêmea'], date: '2026-10-12' },
  ])
  await seedLegacySales(client, { company, owner, batch }, [{ label: 'Mês do corte', year: 2026, month: 11 }])
  fixtures = {
    available: available!, sold: sold!, foreign: foreign!, twinA: twinA!, twinB: twinB!,
    pair: { key: `overlap:${legacy}::${sale}`, legacy: legacy!, sale: sale! },
    twins: { legacyA: legacyA!, legacyB: legacyB!, saleA: saleA!, saleB: saleB! },
  }
})

afterEach(() => client.query('rollback'))

type Tuple = string

/** Todas as vendas do mês com a mesma receita são candidatas de cada registro legado. */
function keysFor(legacy: string): string[] {
  const { pair, twins } = fixtures
  return [pair.sale, twins.saleA, twins.saleB].map((sale) => `overlap:${legacy}::${sale}`).sort()
}

function tuples(errors: readonly { subjectKind: string; subjectId: string | null; code: string }[]): Tuple[] {
  return [...new Set(errors.map((error) => `${error.subjectKind}|${error.subjectId ?? ''}|${error.code}`))].sort()
}

/**
 * O servidor avalia o conteúdo canônico (ordenado por chave, em ordem de bytes). Quando há conflito entre
 * duas entradas (chave repetida, venda ligada duas vezes), o item nomeado é o que vem depois nessa ordem.
 * Os mesmos códigos e a mesma recusa valem em qualquer ordem. Para comparar também o assunto, os dois
 * lados recebem a lista já em ordem canônica.
 */
function canonicalOrder(input: ReviewOpeningInput): ReviewOpeningInput {
  const byte = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  return {
    ...input,
    stockUnits: [...input.stockUnits].sort((a, b) => byte(a.unitKey, b.unitKey)),
    balances: [...input.balances].sort((a, b) => byte(a.nature, b.nature)),
    overlapDecisions: [...input.overlapDecisions].sort((a, b) => byte(a.pairKey, b.pairKey)),
  }
}

/** Avaliação do domínio TS sobre o contexto servido pelo servidor (somente severidade `error`). */
async function typescriptSide(input: ReviewOpeningInput) {
  const result = await serviceAs(client, owner).reviewOpening(input)
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  const blocking = [...result.data.fieldErrors, ...result.data.batchErrors].filter((error) => error.severity === 'error')
  return { canConfirm: result.data.canConfirm, tuples: tuples(blocking), version: result.data.reviewVersion }
}

/** Avaliação do servidor sobre o mesmo pedido, como o comando a executa. */
async function sqlSide(input: ReviewOpeningInput) {
  const result = await client.query<{ e: { canConfirm: boolean; errors: { subjectKind: string; subjectId: string | null; code: string }[] } }>(
    `select internal.evaluate_opening_confirmation(
       $1::uuid,
       internal.canonicalize_opening_content($2::jsonb),
       internal.build_opening_server_context($1::uuid, $2::jsonb)) as e`,
    [company, JSON.stringify(input)],
  )
  const evaluated = result.rows[0]!.e
  return { canConfirm: evaluated.canConfirm, tuples: tuples(evaluated.errors) }
}

interface Scenario {
  readonly name: string
  readonly code: string
  readonly input: () => ReviewOpeningInput | Promise<ReviewOpeningInput>
}

function withUnits(units: OpeningStockUnitInput[], overrides: Partial<ReviewOpeningInput> = {}): ReviewOpeningInput {
  return review(company, { stockUnits: units, ...overrides })
}

const balance = { conferredByUser: true, conferenceNote: null }
const dueMonth = parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 12 })
const detail = (itemKey: string, amount: number, label = `Título ${itemKey}`) => ({
  itemKey, label, counterpartyLabel: null, amountCents: cents(amount), dueDate: dueMonth,
})
const balancesWith = (cash: object, receivable: object = { kind: 'declared', cents: cents(100) }, extra: object = {}) => [
  { nature: 'cash' as const, amount: cash as never, breakdown: null, ...balance, ...extra },
  { nature: 'receivable' as const, amount: receivable as never, breakdown: null, ...balance },
  { nature: 'payable' as const, amount: { kind: 'confirmed_zero' as const, confirmedByUser: true as const }, breakdown: null, ...balance },
]

const scenarios: Scenario[] = [
  // Lote e corte
  { name: 'data inválida', code: 'invalid_reference_date', input: () => review(company, { cutoff: { referenceDate: '2026-13-45', sourceKind: 'spreadsheet_conference', sourceDescription: 'x' } }) },
  { name: 'data futura', code: 'reference_date_in_future', input: () => review(company, { cutoff: { referenceDate: '2099-01-01', sourceKind: 'spreadsheet_conference', sourceDescription: 'x' } }) },
  { name: 'fonte sem descrição', code: 'invalid_source', input: () => review(company, { cutoff: { referenceDate: '2026-11-18', sourceKind: 'spreadsheet_conference', sourceDescription: '   ' } }) },
  { name: 'planilha sem arquivo de auditoria', code: 'invalid_audit_files', input: () => review(company, { auditFiles: [] }) },
  { name: 'conferência manual com arquivo', code: 'invalid_audit_files', input: () => withUnits([], { cutoff: { referenceDate: '2026-11-18', sourceKind: 'manual_conference', sourceDescription: 'x' } }) },
  // Estrutura e identidade
  { name: 'chave da unidade em branco', code: 'invalid_unit_key', input: () => withUnits([unit(company, 1, { unitKey: '   ' })]) },
  { name: 'chave diferente de linha#ordinal', code: 'invalid_unit_key', input: () => withUnits([unit(company, 1, { unitKey: 'linha-1#9' })]) },
  { name: 'origem de outra empresa', code: 'company_scope_mismatch', input: () => withUnits([unit(company, 1, { origin: { kind: 'spreadsheet_row', companyId: otherCompany, contentSha256: 'a'.repeat(64), sheetIndex: 0, rowNumber: 1, unitOrdinal: 1 } })]) },
  { name: 'origem manual com fonte de planilha', code: 'unit_source_mismatch', input: () => withUnits([unit(company, 1, { rowId: 'm1', unitKey: 'm1#1', provenance: null, origin: { kind: 'manual_entry', companyId: company, entryId: 'm1', unitOrdinal: 1 } })]) },
  { name: 'proveniência diferente da origem', code: 'invalid_unit_origin', input: () => withUnits([unit(company, 1, { provenance: { ...unit(company, 1).provenance!, rowNumber: 99 } })]) },
  { name: 'proveniência fora dos arquivos', code: 'unit_provenance_not_in_audit_files', input: () => withUnits([unit(company, 1, { provenance: { ...unit(company, 1).provenance!, sheetName: 'Outra aba' } })]) },
  { name: 'chave duplicada', code: 'duplicate_unit_key', input: () => withUnits([unit(company, 1), unit(company, 1)]) },
  { name: 'mesma origem duas vezes', code: 'duplicate_unit_origin_in_batch', input: () => withUnits([unit(company, 1), unit(company, 1, { rowId: 'linha-1', unitKey: 'linha-1#1' })]) },
  // Quantidade
  { name: 'quantidade desconhecida', code: 'quantity_unknown', input: () => withUnits([unit(company, 1, { declaredRowQuantity: null })]) },
  { name: 'quantidade inválida', code: 'quantity_invalid', input: () => withUnits([unit(company, 1, { declaredRowQuantity: 0 })]) },
  { name: 'ordinal acima da quantidade', code: 'unit_ordinal_out_of_range', input: () => { const base = unit(company, 1, { declaredRowQuantity: 1 }); return withUnits([{ ...base, unitKey: 'linha-1#2', origin: { ...base.origin, unitOrdinal: 2 } } as OpeningStockUnitInput]) } },
  // Valores da unidade a criar
  { name: 'título vazio', code: 'title_missing', input: () => withUnits([unit(company, 1, { title: '  ' })]) },
  { name: 'título acima do limite do estoque', code: 'title_missing', input: () => withUnits([unit(company, 1, { title: 'T'.repeat(161) })]) },
  { name: 'categoria acima do limite do estoque', code: 'category_missing', input: () => withUnits([unit(company, 1, { category: 'C'.repeat(81) })]) },
  { name: 'condição desconhecida', code: 'condition_invalid', input: () => withUnits([unit(company, 1, { condition: 'quebrada' as never })]) },
  { name: 'situação fora da abertura', code: 'status_not_allowed', input: () => withUnits([unit(company, 1, { status: 'sold' as never })]) },
  { name: 'reservada criada', code: 'reserved_unit_pending_decision', input: () => withUnits([unit(company, 1, { status: 'reserved' })]) },
  { name: 'reservada vinculada', code: 'reserved_unit_pending_decision', input: () => withUnits([unit(company, 1, { status: 'reserved', disposition: 'link_existing_unit', linkTargetItemId: fixtures.available })]) },
  { name: 'custo zero sem confirmação', code: 'cost_zero_requires_confirmation', input: () => withUnits([unit(company, 1, { unitCost: { kind: 'declared', cents: cents(0) } })]) },
  { name: 'zero confirmado sem atestação', code: 'cost_zero_requires_confirmation', input: () => withUnits([unit(company, 1, { unitCost: { kind: 'confirmed_zero', confirmedByUser: false } as never })]) },
  { name: 'custo negativo', code: 'cost_invalid', input: () => withUnits([unit(company, 1, { unitCost: { kind: 'declared', cents: -5 } as never })]) },
  { name: 'custo acima do limite', code: 'cost_invalid', input: () => withUnits([unit(company, 1, { unitCost: { kind: 'declared', cents: 100_000_000_001 } as never })]) },
  { name: 'data de entrada inválida', code: 'entry_date_invalid', input: () => withUnits([unit(company, 1, { entryDate: { precision: 'exact_date', businessDate: '2026-02-31', competenceYear: null, competenceMonth: null } as never })]) },
  { name: 'entrada depois da referência', code: 'entry_date_after_reference_date', input: () => withUnits([unit(company, 1, { entryDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: '2026-11-19' }) })]) },
  { name: 'mês de entrada depois da referência', code: 'entry_date_after_reference_date', input: () => withUnits([unit(company, 1, { entryDate: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 12 }) })]) },
  { name: 'preço anunciado inválido', code: 'listed_price_invalid', input: () => withUnits([unit(company, 1, { listedPriceCents: -1 as never })]) },
  { name: 'série repetida no lote', code: 'serial_duplicate_in_batch', input: () => withUnits([unit(company, 1, { serialNumber: 'SN-1' }), unit(company, 2, { serialNumber: ' sn-1 ' })]) },
  { name: 'vínculo informado ao criar', code: 'link_target_not_allowed', input: () => withUnits([unit(company, 1, { linkTargetItemId: fixtures.available })]) },
  { name: 'série já cadastrada', code: 'serial_already_registered', input: async () => { await client.query("update public.inventory_items set serial_number = 'SN-EXISTE' where id = $1", [fixtures.available]); return withUnits([unit(company, 1, { serialNumber: 'sn-existe' })]) } },
  { name: 'sugestão não reconhecida', code: 'suggestion_not_acknowledged', input: () => withUnits([unit(company, 1, { title: 'Peça disponível', condition: 'used' })]) },
  {
    name: 'cobertura parcial de sugestões impede criar',
    code: 'suggestion_coverage_incomplete',
    input: async () => {
      await seedItems(client, company, Array.from({ length: 21 }, () => ({ title: 'Peça saturada', status: 'available' })))
      return withUnits([unit(company, 1, { title: 'Peça saturada', condition: 'used' })])
    },
  },
  // Vínculo
  { name: 'vínculo sem alvo', code: 'link_target_missing', input: () => withUnits([unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: null })]) },
  { name: 'alvo de outra empresa', code: 'link_target_not_in_company', input: () => withUnits([unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: fixtures.foreign })]) },
  { name: 'alvo inexistente', code: 'link_target_not_in_company', input: () => withUnits([unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: randomUUID() })]) },
  { name: 'alvo já vendido', code: 'link_target_not_physical', input: () => withUnits([unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: fixtures.sold })]) },
  { name: 'alvo repetido no lote', code: 'link_target_duplicated_in_batch', input: () => withUnits([unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: fixtures.available }), unit(company, 2, { disposition: 'link_existing_unit', linkTargetItemId: fixtures.available })]) },
  // Saldos
  { name: 'natureza ausente', code: 'balance_nature_missing', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: cents(1) }).slice(0, 2) }) },
  { name: 'natureza repetida', code: 'balance_nature_duplicated', input: () => review(company, { balances: [...balancesWith({ kind: 'declared', cents: cents(1) }), balancesWith({ kind: 'declared', cents: cents(1) })[0]!] }) },
  { name: 'caixa negativo', code: 'balance_amount_invalid', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: -5 }) }) },
  { name: 'saldo acima do teto', code: 'balance_amount_invalid', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: Number.MAX_SAFE_INTEGER }) }) },
  { name: 'zero sem atestação', code: 'balance_zero_requires_confirmation', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: cents(0) }) }) },
  { name: 'saldo desconhecido', code: 'balance_amount_unknown', input: () => review(company, { balances: balancesWith({ kind: 'unknown' }) }) },
  { name: 'saldo não conferido', code: 'balance_not_conferred', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: cents(1) }, undefined, { conferredByUser: false }) }) },
  { name: 'detalhe no caixa', code: 'breakdown_not_allowed', input: () => review(company, { balances: balancesWith({ kind: 'declared', cents: cents(100) }, undefined, { breakdown: [detail('a', 100)] }) }) },
  { name: 'detalhe com chave repetida', code: 'breakdown_item_invalid', input: () => { const b = balancesWith({ kind: 'declared', cents: cents(1) }); return review(company, { balances: [b[0]!, { ...b[1]!, amount: { kind: 'declared', cents: cents(200) }, breakdown: [detail('a', 100), detail('a', 100)] } as never, b[2]!] }) } },
  { name: 'detalhe com rótulo vazio', code: 'breakdown_item_invalid', input: () => { const b = balancesWith({ kind: 'declared', cents: cents(1) }); return review(company, { balances: [b[0]!, { ...b[1]!, breakdown: [detail('a', 100, '  ')] } as never, b[2]!] }) } },
  { name: 'detalhe que não soma o total', code: 'breakdown_total_mismatch', input: () => { const b = balancesWith({ kind: 'declared', cents: cents(1) }); return review(company, { balances: [b[0]!, { ...b[1]!, breakdown: [detail('a', 40)] } as never, b[2]!] }) } },
  // Sobreposição
  { name: 'par desconhecido', code: 'overlap_decision_unknown_pair', input: () => review(company, { overlapDecisions: [{ pairKey: 'overlap:x::y', decision: 'keep_unreconciled', acknowledgedPairKeys: [], note: null }] }) },
  { name: 'decisão repetida', code: 'overlap_decision_duplicated', input: () => { const d = { pairKey: fixtures.pair.key, decision: 'keep_unreconciled' as const, acknowledgedPairKeys: [], note: null }; return review(company, { overlapDecisions: [d, d] }) } },
  { name: 'pares exibidos não reconhecidos', code: 'overlap_not_acknowledged', input: () => review(company, { overlapDecisions: [{ pairKey: fixtures.pair.key, decision: 'link_same_fact', acknowledgedPairKeys: [], note: null }] }) },
  { name: 'dois vínculos do mesmo legado', code: 'overlap_link_not_one_to_one', input: () => { const { legacyA, saleA, saleB } = fixtures.twins; const ack = keysFor(legacyA); const pairs = [`overlap:${legacyA}::${saleA}`, `overlap:${legacyA}::${saleB}`]; return review(company, { overlapDecisions: pairs.map((pairKey) => ({ pairKey, decision: 'link_same_fact' as const, acknowledgedPairKeys: ack, note: null })) }) } },
  { name: 'dois vínculos da mesma venda', code: 'overlap_link_not_one_to_one', input: () => { const { legacyA, legacyB, saleA } = fixtures.twins; const ackA = keysFor(legacyA); const ackB = keysFor(legacyB); return review(company, { overlapDecisions: [{ pairKey: `overlap:${legacyA}::${saleA}`, decision: 'link_same_fact', acknowledgedPairKeys: ackA, note: null }, { pairKey: `overlap:${legacyB}::${saleA}`, decision: 'link_same_fact', acknowledgedPairKeys: ackB, note: null }] }) } },
  {
    name: 'cobertura parcial de sobreposição impede marcar distinta',
    code: 'overlap_coverage_incomplete',
    input: async () => {
      const [legacyMany] = await seedLegacySales(client, { company, owner, batch }, [{ label: 'Placa lotada', date: '2026-09-10', revenue: 99_900 }])
      const salesMany = await seedSales(client, company, Array.from({ length: 21 }, () => ({ titles: ['Placa lotada'], date: '2026-09-10', revenue: 99_900 })))
      const shown = [...salesMany].sort().slice(0, 20).map((sale) => `overlap:${legacyMany}::${sale}`)
      return review(company, { overlapDecisions: [{ pairKey: shown[0]!, decision: 'distinct_occurrences', acknowledgedPairKeys: shown, note: null }] })
    },
  },
  // Mês atravessado
  { name: 'mês sem registros no corte', code: 'straddling_decision_unknown_month', input: () => review(company, { straddlingMonthDecisions: [{ competenceYear: 2026, competenceMonth: 3, decision: { kind: 'keep_pending' } }] }) },
  { name: 'mês decidido duas vezes', code: 'straddling_decision_duplicated', input: () => { const d = { competenceYear: 2026, competenceMonth: 11, decision: { kind: 'keep_pending' as const } }; return review(company, { straddlingMonthDecisions: [d, d] }) } },
  { name: 'reconciliação sem nota', code: 'straddling_reconciliation_not_confirmed', input: () => review(company, { straddlingMonthDecisions: [{ competenceYear: 2026, competenceMonth: 11, decision: { kind: 'explicit_reconciliation', userConfirmed: true, reconciliationNote: '  ' } as never }] }) },
]

const ACCEPTED: Scenario[] = [
  { name: 'abertura válida completa', code: '', input: () => withUnits([
    unit(company, 1, { serialNumber: 'SN-A' }),
    unit(company, 2, { disposition: 'link_existing_unit', linkTargetItemId: fixtures.available }),
    unit(company, 3, { disposition: 'keep_in_review', status: 'reserved' }),
    unit(company, 4, { disposition: 'ignore', title: '' }),
    unit(company, 5, { selected: false, title: '' }),
  ]) },
  { name: 'vínculo 1:1 válido', code: '', input: () => review(company, { overlapDecisions: [{ pairKey: fixtures.pair.key, decision: 'link_same_fact', acknowledgedPairKeys: keysFor(fixtures.pair.legacy), note: null }], straddlingMonthDecisions: [{ competenceYear: 2026, competenceMonth: 11, decision: { kind: 'keep_pending' } }] }) },
  { name: 'sugestões reconhecidas', code: '', input: () => withUnits([unit(company, 1, { title: 'Peça gêmea', condition: 'used', acknowledgedSuggestionItemIds: [fixtures.twinA, fixtures.twinB] })]) },
]

describe('MIG-03 · efetivação · paridade TS/SQL das recusas', () => {
  it('cobre cada código bloqueante da validação em servidor com ao menos um cenário', () => {
    const codes = new Set(scenarios.map((scenario) => scenario.code))
    for (const code of [
      'invalid_reference_date', 'reference_date_in_future', 'invalid_source', 'invalid_audit_files', 'invalid_unit_key',
      'invalid_unit_origin', 'company_scope_mismatch', 'unit_source_mismatch', 'unit_provenance_not_in_audit_files',
      'duplicate_unit_key', 'duplicate_unit_origin_in_batch', 'quantity_unknown', 'quantity_invalid',
      'unit_ordinal_out_of_range', 'title_missing', 'category_missing', 'condition_invalid', 'status_not_allowed',
      'reserved_unit_pending_decision', 'cost_zero_requires_confirmation', 'cost_invalid', 'entry_date_invalid',
      'entry_date_after_reference_date', 'listed_price_invalid', 'serial_duplicate_in_batch', 'link_target_not_allowed',
      'serial_already_registered', 'suggestion_coverage_incomplete', 'suggestion_not_acknowledged', 'link_target_missing', 'link_target_not_in_company',
      'link_target_not_physical', 'link_target_duplicated_in_batch', 'balance_nature_missing', 'balance_nature_duplicated',
      'balance_amount_invalid', 'balance_zero_requires_confirmation', 'balance_amount_unknown', 'balance_not_conferred',
      'breakdown_not_allowed', 'breakdown_item_invalid', 'breakdown_total_mismatch', 'overlap_decision_unknown_pair',
      'overlap_decision_duplicated', 'overlap_coverage_incomplete', 'overlap_not_acknowledged', 'overlap_link_not_one_to_one',
      'straddling_decision_unknown_month', 'straddling_decision_duplicated', 'straddling_reconciliation_not_confirmed',
    ]) {
      expect(codes.has(code), code).toBe(true)
    }
  })

  for (const scenario of scenarios) {
    it(`recusa igual nos dois lados: ${scenario.name} (${scenario.code})`, async () => {
      const input = canonicalOrder(await scenario.input())
      const [ts, sql] = await Promise.all([typescriptSide(input), sqlSide(input)])
      expect(sql.tuples.some((tuple) => tuple.endsWith(`|${scenario.code}`))).toBe(true)
      expect(sql.tuples).toEqual(ts.tuples)
      expect(sql.canConfirm).toBe(false)
      expect(ts.canConfirm).toBe(false)
      // O comando recusa pela mesma razão e nada é gravado.
      const refused = await confirmFor(harness, input, { version: ts.version })
      expect(refused.error?.code, scenario.name).toMatch(/^(P0422|P0428)$/)
      expect(refused.error?.hint).toContain(scenario.code)
      expect(await client.query('select 1 from public.company_openings where company_id = $1', [company])).toMatchObject({ rowCount: 0 })
    })
  }

  for (const scenario of ACCEPTED) {
    it(`aceita igual nos dois lados: ${scenario.name}`, async () => {
      const input = await scenario.input()
      const [ts, sql] = await Promise.all([typescriptSide(input), sqlSide(input)])
      expect(ts.tuples).toEqual([])
      expect(sql.tuples).toEqual([])
      expect(sql.canConfirm).toBe(true)
      expect(ts.canConfirm).toBe(true)
      expect(rowOf(await confirmFor(harness, input, { version: ts.version })).replayed).toBe(false)
    })
  }

  it('abertura já confirmada é recusada nos dois lados (MIG03-REOPENING)', async () => {
    const first = review(company)
    rowOf(await confirmFor(harness, first))
    const second = review(company, { cutoff: { referenceDate: '2026-11-19', sourceKind: 'spreadsheet_conference', sourceDescription: 'outra' } })
    const [ts, sql] = await Promise.all([typescriptSide(second), sqlSide(second)])
    expect(ts.tuples).toContain('batch||opening_already_confirmed')
    expect(sql.tuples).toEqual(ts.tuples)
  })
})
