/**
 * SIM-01: rascunho editável do simulador (campos em texto), leitura dos campos para o cálculo,
 * valores de exemplo e persistência no `localStorage`. Nada vai ao servidor.
 */
import { parseBrlInputToCents } from '../../../domain/acquisitions'
import type { ScenarioInputs, SimulatorRegime } from './growthSimulator'

export const MAX_SCENARIOS = 3
export const SIMULATOR_STORAGE_KEY = 'lote-a-lote:simulador-crescimento:v1'
const STORAGE_VERSION = 1

export interface ScenarioDraft {
  readonly id: string
  readonly name: string
  readonly regime: SimulatorRegime
  readonly revenue: string
  readonly growth: string
  readonly margin: string
  readonly fixedExpenses: string
  readonly das: string
  readonly simplesRate: string
  readonly accountantFee: string
  readonly taxReserve: string
  readonly withdrawal: string
}

export interface SimulatorState {
  readonly limit: string
  readonly scenarios: readonly ScenarioDraft[]
}

export type DraftField = Exclude<keyof ScenarioDraft, 'id' | 'name' | 'regime'>
export type DraftErrors = Partial<Record<DraftField | 'limit', string>>

export function createExampleState(): SimulatorState {
  const today: ScenarioDraft = {
    id: 's1',
    name: 'Hoje (MEI)',
    regime: 'mei',
    revenue: '10.000,00',
    growth: '0',
    margin: '20',
    fixedExpenses: '0,00',
    das: '90,00',
    simplesRate: '4',
    accountantFee: '300,00',
    taxReserve: '4',
    withdrawal: '800,00',
  }
  return {
    limit: '110.000,00',
    scenarios: [today, { ...today, id: 's2', name: 'Microempresa', regime: 'simples' }],
  }
}

export function nextScenarioId(scenarios: readonly ScenarioDraft[]): string {
  const used = new Set(scenarios.map((scenario) => scenario.id))
  let index = 1
  while (used.has(`s${index}`)) index += 1
  return `s${index}`
}

/** Cenário novo, a partir do primeiro cenário (ou do exemplo), com um nome próprio. */
export function createBlankScenario(scenarios: readonly ScenarioDraft[]): ScenarioDraft {
  const base = scenarios[0] ?? createExampleState().scenarios[0]!
  return { ...base, id: nextScenarioId(scenarios), name: `Cenário ${scenarios.length + 1}` }
}

const PERCENT_PATTERN = /^(-)?(\d{1,3})(?:[.,](\d{1,2}))?$/

/** "4", "4,5" ou "4.25" viram pontos-base (400, 450, 425). Branco vale zero. */
export function parsePercentBp(
  text: string,
  range: { readonly min: number; readonly max: number },
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  const trimmed = text.trim().replace(/%$/, '').trim()
  if (trimmed === '') return { ok: true, value: 0 }
  const match = PERCENT_PATTERN.exec(trimmed)
  if (!match) return { ok: false, error: 'Use um percentual como 4 ou 4,5.' }
  const sign = match[1] ? -1 : 1
  const value = sign * (Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0')))
  if (value < range.min || value > range.max) {
    const show = (bp: number) => String(bp / 100).replace('.', ',')
    return { ok: false, error: `Use um valor entre ${show(range.min)}% e ${show(range.max)}%.` }
  }
  return { ok: true, value: value === 0 ? 0 : value }
}

export function parseMoneyField(text: string): { readonly ok: true; readonly value: bigint } | { readonly ok: false; readonly error: string } {
  const parsed = parseBrlInputToCents(text)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  return { ok: true, value: BigInt(parsed.value ?? 0) }
}

export type ParsedScenario =
  | { readonly ok: true; readonly inputs: ScenarioInputs }
  | { readonly ok: false; readonly errors: DraftErrors }

/** Lê os campos do cenário. Só os campos do regime escolhido são exigidos. */
export function parseScenarioDraft(draft: ScenarioDraft): ParsedScenario {
  const errors: DraftErrors = {}
  const money = (field: DraftField): bigint => {
    const result = parseMoneyField(draft[field])
    if (result.ok) return result.value
    errors[field] = result.error
    return 0n
  }
  const percent = (field: DraftField, min: number, max: number): number => {
    const result = parsePercentBp(draft[field], { min, max })
    if (result.ok) return result.value
    errors[field] = result.error
    return 0
  }
  const meiRegime = draft.regime === 'mei'
  const inputs: ScenarioInputs = {
    monthlyRevenueCents: money('revenue'),
    monthlyGrowthBp: percent('growth', -10_000, 10_000),
    grossMarginBp: percent('margin', -10_000, 10_000),
    fixedExpensesCents: money('fixedExpenses'),
    regime: draft.regime,
    dasMonthlyCents: meiRegime ? money('das') : 0n,
    simplesRateBp: meiRegime ? 0 : percent('simplesRate', 0, 10_000),
    accountantFeeCents: meiRegime ? 0n : money('accountantFee'),
    taxReserveBp: percent('taxReserve', 0, 10_000),
    withdrawalCents: money('withdrawal'),
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, inputs }
}

/** Limite anual do MEI da simulação. Branco significa "sem limite informado". */
export function parseLimitField(text: string): { readonly ok: true; readonly value: bigint | null } | { readonly ok: false; readonly error: string } {
  if (text.trim() === '') return { ok: true, value: null }
  const result = parseMoneyField(text)
  return result.ok ? { ok: true, value: result.value } : result
}

const TEXT_FIELDS: readonly DraftField[] = [
  'revenue',
  'growth',
  'margin',
  'fixedExpenses',
  'das',
  'simplesRate',
  'accountantFee',
  'taxReserve',
  'withdrawal',
]

function readDraft(value: unknown): ScenarioDraft | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.name !== 'string') return null
  if (record.regime !== 'mei' && record.regime !== 'simples') return null
  for (const field of TEXT_FIELDS) if (typeof record[field] !== 'string') return null
  return record as unknown as ScenarioDraft
}

export function readStoredState(raw: string | null): SimulatorState | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || parsed.version !== STORAGE_VERSION || typeof parsed.limit !== 'string') return null
    if (!Array.isArray(parsed.scenarios) || parsed.scenarios.length === 0) return null
    const scenarios = parsed.scenarios.slice(0, MAX_SCENARIOS).map(readDraft)
    if (scenarios.some((scenario) => scenario === null)) return null
    const ids = new Set(scenarios.map((scenario) => scenario!.id))
    if (ids.size !== scenarios.length) return null
    return { limit: parsed.limit, scenarios: scenarios as ScenarioDraft[] }
  } catch {
    return null
  }
}

export function loadSimulatorState(storage: Pick<Storage, 'getItem'> | null): SimulatorState {
  try {
    return readStoredState(storage?.getItem(SIMULATOR_STORAGE_KEY) ?? null) ?? createExampleState()
  } catch {
    return createExampleState()
  }
}

export function saveSimulatorState(storage: Pick<Storage, 'setItem'> | null, state: SimulatorState): void {
  try {
    storage?.setItem(SIMULATOR_STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, ...state }))
  } catch {
    // Armazenamento cheio ou bloqueado: o simulador continua funcionando sem salvar.
  }
}

export function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}
