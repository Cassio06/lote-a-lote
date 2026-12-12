/**
 * Serviço sintético de leitura da abertura (MIG-03) para testes de interface. Usa o domínio puro
 * real (`buildReviewOpeningResult`) com um contexto de servidor inventado: nenhum dado real, sem
 * rede e sem gravação. Permite segurar respostas, falhar a próxima chamada e conferir o que a
 * interface enviou. Não implementa confirmação: o recorte de leitura não a expõe.
 */
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import {
  OPENING_CONTRACT_VERSION,
  OPENING_NON_EFFECTS,
  buildReviewOpeningResult,
  type ExistingLegacyRecordSummary,
  type ExistingStockUnitSummary,
  type OpeningErrorCode,
  type OpeningHistoryDigest,
  type OpeningServerValidationContext,
  type OpeningServiceResult,
  type OpeningStateSnapshot,
  type OperationalSaleSummary,
  type ReviewOpeningInput,
  type ReviewOpeningResult,
} from '../../migration'
import type { OpeningReadService } from './useOpeningSession'

export const cents = (value: number): MoneyCents => parseMoneyCents(value)

export const OPENING_SERVER_CONTEXT: OpeningServerValidationContext = {
  actorUserId: 'user-1',
  membershipRole: 'owner',
  serverBusinessDate: '2026-12-11',
  serverTimezone: 'America/Sao_Paulo',
  lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
}

export function existingUnit(overrides: Partial<ExistingStockUnitSummary> = {}): ExistingStockUnitSummary {
  return {
    itemId: 'item-0000-aaaa',
    companyId: 'comp-1',
    sku: 'SKU-1',
    title: 'RTX 4070 Sintética',
    condition: 'used',
    operationalStatus: 'available',
    serialNumber: null,
    version: 1,
    allocatedCostCents: null,
    entryDate: null,
    openingUnitOriginKey: null,
    ...overrides,
  }
}

export function operationalSale(overrides: Partial<OperationalSaleSummary> = {}): OperationalSaleSummary {
  return {
    saleId: 'sale-0000-bbbb',
    companyId: 'comp-1',
    businessDate: '2026-11-20',
    itemTitles: ['Placa sintética'],
    totalRevenueCents: cents(180_000),
    totalCostCents: cents(120_000),
    ...overrides,
  }
}

export function legacySale(
  recordId: string,
  year: number,
  month: number,
  revenueCents: number,
  overrides: Partial<ExistingLegacyRecordSummary> = {},
): ExistingLegacyRecordSummary {
  return {
    recordId,
    recordKind: 'legacy_sale',
    companyId: 'comp-1',
    canonicalOriginKey: `comp-1::${'c'.repeat(64)}::s0::r${recordId}`,
    provenance: {
      fileName: 'vendas-sinteticas.csv',
      contentSha256: 'c'.repeat(64),
      sheetName: 'Vendas',
      rowNumber: 3,
      mappingVersion: 'map.v1',
      importedByUserId: null,
      importedAt: '2026-12-01T10:00:00.000Z',
      sheetIndex: 0,
      preparedAt: '2026-12-01T10:00:00.000Z',
    },
    productOrLabel: 'Placa sintética',
    competence: { precision: 'month_only', businessDate: null, competenceYear: year, competenceMonth: month },
    totalRevenueCents: cents(revenueCents),
    totalCostCents: cents(Math.round(revenueCents * 0.7)),
    ...overrides,
  } as ExistingLegacyRecordSummary
}

export interface FakeOpeningServiceOptions {
  readonly context?: OpeningServerValidationContext
  readonly state?: OpeningStateSnapshot
}

export interface FakeOpeningService extends OpeningReadService {
  readonly calls: { readonly review: ReviewOpeningInput[]; readonly state: string[] }
  /** Contexto vigente: pode ser trocado entre conferências (simula mudança no servidor). */
  context: OpeningServerValidationContext
  /** Sobrepõe campos do digest após a conferência (ex.: contagem de ajustes pós-venda informada pela fonte). */
  digestPatch: Partial<OpeningHistoryDigest>
  /** Segura a próxima conferência até `release()`. */
  holdNextReview(): { release: () => void }
  failNextReview(code: OpeningErrorCode, message: string): void
  throwNextReview(): void
  failNextState(code: OpeningErrorCode, message: string): void
  holdNextState(): { release: () => void }
}

export function emptyOpeningState(): OpeningStateSnapshot {
  return { contractVersion: OPENING_CONTRACT_VERSION, opening: null, effectSummary: null, pendingItems: [], consolidated: null, persisted: null }
}

export function createFakeOpeningService(options: FakeOpeningServiceOptions = {}): FakeOpeningService {
  const calls = { review: [] as ReviewOpeningInput[], state: [] as string[] }
  let heldReview: Promise<void> | null = null
  let heldState: Promise<void> | null = null
  let nextReviewError: { code: OpeningErrorCode; message: string } | null = null
  let nextStateError: { code: OpeningErrorCode; message: string } | null = null
  let throwReview = false
  const service: FakeOpeningService = {
    calls,
    context: options.context ?? OPENING_SERVER_CONTEXT,
    digestPatch: {},
    holdNextReview() {
      let release: () => void = () => undefined
      heldReview = new Promise<void>((resolve) => {
        release = () => resolve()
      })
      return { release }
    },
    holdNextState() {
      let release: () => void = () => undefined
      heldState = new Promise<void>((resolve) => {
        release = () => resolve()
      })
      return { release }
    },
    failNextReview(code, message) {
      nextReviewError = { code, message }
    },
    throwNextReview() {
      throwReview = true
    },
    failNextState(code, message) {
      nextStateError = { code, message }
    },
    async reviewOpening(input): Promise<OpeningServiceResult<ReviewOpeningResult>> {
      calls.review.push(input)
      const gate = heldReview
      heldReview = null
      if (gate) {
        await gate
      }
      if (throwReview) {
        throwReview = false
        throw new Error('falha sintética')
      }
      if (nextReviewError) {
        const error = nextReviewError
        nextReviewError = null
        return { ok: false, ...error }
      }
      const built = await buildReviewOpeningResult(input, service.context)
      return { ok: true, data: { ...built, historyDigest: { ...built.historyDigest, ...service.digestPatch } } }
    },
    async getOpeningState(companyId): Promise<OpeningServiceResult<OpeningStateSnapshot>> {
      calls.state.push(companyId)
      const gate = heldState
      heldState = null
      if (gate) {
        await gate
      }
      if (nextStateError) {
        const error = nextStateError
        nextStateError = null
        return { ok: false, ...error }
      }
      return { ok: true, data: options.state ?? emptyOpeningState() }
    },
  }
  return service
}

export { OPENING_NON_EFFECTS }
