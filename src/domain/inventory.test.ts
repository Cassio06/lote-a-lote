import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type InventoryItemEventRecord } from './contracts'
import {
  DEFAULT_INVENTORY_QUERY,
  MAX_AGE_DAYS,
  areInventoryQueriesEqual,
  countActiveInventoryFilters,
  describeActor,
  describeAge,
  describeCost,
  describeCycleLabel,
  describeDisposalLoss,
  describeListedPrice,
  extractPriceHistory,
  formatPriceDelta,
  isAvailableStatus,
  isDisposableStatus,
  isExitedStatus,
  isPhysicalStatus,
  parseAgeBoundInput,
  splitEventsIntoCycles,
  validateDisposalInput,
  validateListedPriceInput,
} from './inventory'

function makeEvent(overrides: Partial<InventoryItemEventRecord>): InventoryItemEventRecord {
  return {
    id: 'evt-1',
    company_id: 'comp-1',
    item_id: 'item-1',
    acquisition_id: 'acq-1',
    event_type: 'acquired',
    previous_status: null,
    new_status: 'pending_inspection',
    business_date: '2026-12-01',
    recorded_at: '2026-12-01T10:00:00Z',
    actor_user_id: 'user-1',
    actor_source: 'user',
    command_execution_id: 'cmd-1',
    summary: 'Entrada registrada',
    details: {},
    ...overrides,
  }
}

describe('domain/inventory — regras puras da EST-02', () => {
  it('classifica corretamente estoque físico, disponível e saídas definitivas', () => {
    expect(isPhysicalStatus('available')).toBe(true)
    expect(isPhysicalStatus('reserved')).toBe(true)
    expect(isPhysicalStatus('in_maintenance')).toBe(true)
    expect(isPhysicalStatus('pending_inspection')).toBe(true)
    expect(isPhysicalStatus('returned_for_inspection')).toBe(true)
    expect(isPhysicalStatus('sold')).toBe(false)
    expect(isPhysicalStatus('traded')).toBe(false)
    expect(isPhysicalStatus('discarded')).toBe(false)

    expect(isAvailableStatus('available')).toBe(true)
    expect(isAvailableStatus('reserved')).toBe(false)
    expect(isAvailableStatus('in_maintenance')).toBe(false)
    expect(isAvailableStatus('pending_inspection')).toBe(false)

    expect(isExitedStatus('sold')).toBe(true)
    expect(isExitedStatus('traded')).toBe(true)
    expect(isExitedStatus('discarded')).toBe(true)
    expect(isExitedStatus('reserved')).toBe(false)
  })

  it('conta filtros ativos sem incluir ordenação nem paginação', () => {
    expect(countActiveInventoryFilters(DEFAULT_INVENTORY_QUERY)).toBe(0)
    expect(
      countActiveInventoryFilters({
        ...DEFAULT_INVENTORY_QUERY,
        sort: 'price_desc',
        page: 3,
      }),
    ).toBe(0)
    expect(
      countActiveInventoryFilters({
        ...DEFAULT_INVENTORY_QUERY,
        search: 'RTX',
        origin: 'acq-1',
        condition: 'used',
        status: 'physical',
        ageMode: 'range',
        ageMinDays: 5,
        priceMode: 'missing',
      }),
    ).toBe(6)
  })

  it('mantém identificáveis custo atribuído, zero declarado, pendente e desconhecido', () => {
    expect(describeCost('declared', parseMoneyCents(125000))).toEqual({
      value: 'R$\u00A01.250,00',
      note: 'Custo atribuído',
      tone: 'normal',
    })
    expect(describeCost('declared', parseMoneyCents(0))).toEqual({
      value: 'R$\u00A00,00',
      note: 'Zero declarado',
      tone: 'normal',
    })
    expect(describeCost('pending', null)).toEqual({
      value: 'Pendente',
      note: 'Custo pendente de alocação',
      tone: 'attention',
    })
    expect(describeCost('unknown', null)).toEqual({
      value: 'Desconhecido',
      note: 'Custo desconhecido',
      tone: 'attention',
    })
  })

  it('diferencia preço anunciado ausente de zero declarado', () => {
    expect(describeListedPrice(null)).toEqual({
      value: 'Sem preço',
      note: 'Preço anunciado ausente',
      tone: 'attention',
    })
    expect(describeListedPrice(parseMoneyCents(0))).toEqual({
      value: 'R$\u00A00,00',
      note: 'Zero declarado',
      tone: 'normal',
    })
    expect(describeListedPrice(parseMoneyCents(189990))).toEqual({
      value: 'R$\u00A01.899,90',
      note: 'Preço anunciado',
      tone: 'normal',
    })
  })

  it('descreve idade conhecida e todos os motivos de idade indisponível sem inventar data', () => {
    expect(describeAge(1, 'known')).toMatchObject({ available: true, value: '1 dia' })
    expect(describeAge(14, 'known')).toMatchObject({ available: true, value: '14 dias' })
    expect(describeAge(null, 'no_entry_date')).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'sem data de entrada',
    })
    expect(describeAge(null, 'future_entry_date')).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'data de entrada no futuro',
    })
    expect(describeAge(null, 'exit_not_recorded')).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'saída sem data registrada',
    })
    expect(describeAge(null, 'invalid_exit_date')).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'saída anterior à entrada',
    })
    expect(describeAge(null, 'future_exit_date')).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'data de saída no futuro',
    })
  })

  it('compara consultas de estoque por valor para evitar recargas órfãs', () => {
    expect(areInventoryQueriesEqual(DEFAULT_INVENTORY_QUERY, { ...DEFAULT_INVENTORY_QUERY })).toBe(
      true,
    )
    expect(
      areInventoryQueriesEqual(DEFAULT_INVENTORY_QUERY, {
        ...DEFAULT_INVENTORY_QUERY,
        search: 'RTX',
      }),
    ).toBe(false)
    expect(
      areInventoryQueriesEqual(DEFAULT_INVENTORY_QUERY, {
        ...DEFAULT_INVENTORY_QUERY,
        page: 1,
      }),
    ).toBe(false)
  })

  it('valida limites de idade inteiros em dias', () => {
    expect(parseAgeBoundInput('')).toEqual({ ok: true, value: null })
    expect(parseAgeBoundInput('0')).toEqual({ ok: true, value: 0 })
    expect(parseAgeBoundInput('45')).toEqual({ ok: true, value: 45 })
    expect(parseAgeBoundInput('-1').ok).toBe(false)
    expect(parseAgeBoundInput('10.5').ok).toBe(false)
    expect(parseAgeBoundInput(String(MAX_AGE_DAYS + 1)).ok).toBe(false)
  })

  it('valida novo preço anunciado em centavos e rejeita vazio, inválido, negativo ou igual', () => {
    expect(validateListedPriceInput('', null).ok).toBe(false)
    expect(validateListedPriceInput('-10,00', null).ok).toBe(false)
    expect(validateListedPriceInput('abc', null).ok).toBe(false)
    expect(validateListedPriceInput('1.500,00', parseMoneyCents(150000)).ok).toBe(false)

    const fromNullToZero = validateListedPriceInput('0,00', null)
    expect(fromNullToZero).toEqual({
      ok: true,
      newCents: parseMoneyCents(0),
      previousCents: null,
      deltaCents: null,
    })

    const reduced = validateListedPriceInput('1.350,50', parseMoneyCents(150000))
    expect(reduced).toEqual({
      ok: true,
      newCents: parseMoneyCents(135050),
      previousCents: parseMoneyCents(150000),
      deltaCents: -14950,
    })
    expect(formatPriceDelta(-14950)).toBe('-R$\u00A0149,50')
    expect(formatPriceDelta(25000)).toBe('+R$\u00A0250,00')
    expect(formatPriceDelta(null)).toBe('Sem preço anterior para comparar')
  })

  it('extrai histórico de preço anunciado na ordem mais recente primeiro e ignora outros ajustes', () => {
    const events: InventoryItemEventRecord[] = [
      makeEvent({
        id: 'evt-acq',
        event_type: 'acquired',
        recorded_at: '2026-12-01T10:00:00Z',
      }),
      makeEvent({
        id: 'evt-alloc',
        event_type: 'adjustment_note',
        recorded_at: '2026-12-01T11:00:00Z',
        details: { action: 'initial_cost_allocation' },
      }),
      makeEvent({
        id: 'evt-p1',
        event_type: 'adjustment_note',
        recorded_at: '2026-12-02T09:00:00Z',
        business_date: '2026-12-02',
        details: {
          action: 'listed_price_change',
          previous_listed_price_cents: null,
          new_listed_price_cents: 180000,
        },
      }),
      makeEvent({
        id: 'evt-p2',
        event_type: 'adjustment_note',
        recorded_at: '2026-12-05T14:30:00Z',
        business_date: '2026-12-05',
        details: {
          action: 'listed_price_change',
          previous_listed_price_cents: 180000,
          new_listed_price_cents: 0,
        },
      }),
    ]

    const history = extractPriceHistory(events)
    expect(history).toHaveLength(2)
    expect(history[0]).toMatchObject({
      eventId: 'evt-p2',
      previousCents: parseMoneyCents(180000),
      newCents: parseMoneyCents(0),
      businessDate: '2026-12-05',
    })
    expect(history[1]).toMatchObject({
      eventId: 'evt-p1',
      previousCents: null,
      newCents: parseMoneyCents(180000),
      businessDate: '2026-12-02',
    })
  })

  it('separa eventos em ciclos quando há devolução preservando o ciclo anterior', () => {
    const events: InventoryItemEventRecord[] = [
      makeEvent({ id: 'e1', event_type: 'acquired', recorded_at: '2026-12-01T10:00:00Z' }),
      makeEvent({ id: 'e2', event_type: 'sold', recorded_at: '2026-12-03T10:00:00Z' }),
      makeEvent({ id: 'e3', event_type: 'returned', recorded_at: '2026-12-06T10:00:00Z' }),
      makeEvent({ id: 'e4', event_type: 'adjustment_note', recorded_at: '2026-12-07T10:00:00Z' }),
    ]

    const cycles = splitEventsIntoCycles(events)
    expect(cycles).toHaveLength(2)
    expect(cycles[0]).toMatchObject({ number: 1, isCurrent: false })
    expect(cycles[0]?.events.map((e) => e.id)).toEqual(['e2', 'e1'])
    expect(cycles[1]).toMatchObject({ number: 2, isCurrent: true })
    expect(cycles[1]?.events.map((e) => e.id)).toEqual(['e4', 'e3'])
  })

  it('descreve corretamente ator próprio, outro usuário, sistema e migração', () => {
    expect(describeActor('user-1', 'user', 'user-1')).toBe('Você')
    expect(describeActor('11111111-aaaa-bbbb-cccc-123456abcdef', 'user', 'user-1')).toBe(
      'Usuário …abcdef',
    )
    expect(describeActor(null, 'system', 'user-1')).toBe('Sistema')
    expect(describeActor(null, 'migration', 'user-1')).toBe('Migração')
  })
})

describe('domain/inventory — ciclos e descarte (NEG-04)', () => {
  it('agrupa eventos pelo ciclo do servidor sem misturar saídas anteriores ao ciclo vigente', () => {
    const events = [
      makeEvent({ id: 'e1', event_type: 'acquired', recorded_at: '2026-12-01T10:00:00Z' }),
      makeEvent({ id: 'e2', event_type: 'sold', recorded_at: '2026-12-02T10:00:00Z' }),
      makeEvent({ id: 'e3', event_type: 'returned', recorded_at: '2026-12-05T10:00:00Z' }),
      makeEvent({ id: 'e4', event_type: 'sold', recorded_at: '2026-12-07T10:00:00Z' }),
      makeEvent({ id: 'e5', event_type: 'returned', recorded_at: '2026-12-09T10:00:00Z' }),
    ].map((event, index) => ({ ...event, cycle_number: [1, 1, 2, 2, 3][index] }))

    const cycles = splitEventsIntoCycles(events)
    expect(cycles.map((cycle) => cycle.number)).toEqual([1, 2, 3])
    expect(cycles.map((cycle) => cycle.isCurrent)).toEqual([false, false, true])
    expect(cycles[0]!.events.map((event) => event.id)).toEqual(['e2', 'e1'])
    expect(cycles[1]!.events.map((event) => event.id)).toEqual(['e4', 'e3'])
    expect(cycles[2]!.events.map((event) => event.id)).toEqual(['e5'])
  })

  it('usa o evento returned como fallback quando algum evento não traz o ciclo', () => {
    const events = [
      { ...makeEvent({ id: 'e1', recorded_at: '2026-12-01T10:00:00Z' }), cycle_number: 1 },
      makeEvent({ id: 'e2', event_type: 'returned', recorded_at: '2026-12-05T10:00:00Z' }),
    ]
    const cycles = splitEventsIntoCycles(events)
    expect(cycles.map((cycle) => cycle.number)).toEqual([1, 2])
  })

  it('rotula ciclos e permite descartar somente unidades em posse e sem reserva', () => {
    expect(describeCycleLabel(1)).toBe('Ciclo 1 · compra original')
    expect(describeCycleLabel(3)).toBe('Ciclo 3 · devolução e revenda')
    for (const status of [
      'pending_inspection',
      'available',
      'in_maintenance',
      'returned_for_inspection',
    ] as const) {
      expect(isDisposableStatus(status)).toBe(true)
    }
    for (const status of ['reserved', 'sold', 'traded', 'discarded'] as const) {
      expect(isDisposableStatus(status)).toBe(false)
    }
  })

  it('valida motivo, observação e data do descarte como o servidor', () => {
    const base = {
      reasonCode: 'physical_damage',
      reasonNote: '  Queda no transporte ',
      disposalDate: '2026-12-10',
      today: '2026-12-11',
      cycleEntryDate: '2026-12-05',
    }
    expect(validateDisposalInput(base)).toEqual({
      ok: true,
      reasonCode: 'physical_damage',
      reasonNote: 'Queda no transporte',
    })
    expect(validateDisposalInput({ ...base, reasonNote: '   ' })).toMatchObject({
      ok: true,
      reasonNote: null,
    })
    expect(validateDisposalInput({ ...base, reasonCode: 'x' })).toMatchObject({ ok: false })
    expect(validateDisposalInput({ ...base, reasonCode: 'other', reasonNote: ' ' })).toMatchObject({
      ok: false,
    })
    expect(validateDisposalInput({ ...base, reasonNote: 'a'.repeat(241) })).toMatchObject({
      ok: false,
    })
    expect(validateDisposalInput({ ...base, disposalDate: '' })).toMatchObject({ ok: false })
    expect(validateDisposalInput({ ...base, disposalDate: '1969-12-31' })).toMatchObject({
      ok: false,
    })
    expect(validateDisposalInput({ ...base, disposalDate: '2026-12-12' })).toMatchObject({
      ok: false,
    })
    expect(validateDisposalInput({ ...base, disposalDate: '2026-12-04' })).toMatchObject({
      ok: false,
    })
    expect(validateDisposalInput({ ...base, cycleEntryDate: null, disposalDate: '2026-12-04' })).toMatchObject({
      ok: true,
    })
  })

  it('descreve a perda gerencial: valor, zero apurado e indisponível para custo desconhecido', () => {
    const known = describeDisposalLoss('recognized', parseMoneyCents(69000), 'known')
    expect(known).toMatchObject({ available: true, tone: 'normal' })
    expect(known.value).toContain('690,00')
    expect(known.note).toContain('sem lançamento de caixa')

    const zero = describeDisposalLoss('recognized', parseMoneyCents(0), 'known')
    expect(zero.available).toBe(true)
    expect(zero.note).toContain('Zero apurado')

    const unknown = describeDisposalLoss('unavailable', null, 'unknown')
    expect(unknown).toMatchObject({ available: false, value: 'Indisponível', tone: 'attention' })
    expect(unknown.note).toContain('sem lançamento de caixa')
  })
})
