import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OPENING_CONTRACT_VERSION,
  clearAllPendingOpeningCommandMarkers,
  loadPendingOpeningCommandMarker,
  parseBrowserMigrationBatch,
  savePendingOpeningCommandMarker,
  type ConfirmOpeningInput,
  type ConfirmOpeningResult,
  type MigrationOpeningService,
  type OpeningCommandAbandonResult,
  type OpeningCommandCheckResult,
  type OpeningErrorCode,
  type OpeningServiceResult,
  type OpeningStateSnapshot,
  type PersistedOpeningState,
} from '../../migration'
import { MigrationSection } from './MigrationSection'
import { stockCsvFile } from './migrationTestFixtures'
import * as openingModel from './openingModel'
import { createFakeOpeningService, emptyOpeningState } from './openingTestService'
import { resetAllPendingMigrationControllers } from './pendingMigrationController'
import { resetAllPendingOpeningControllers } from './pendingOpeningController'

type User = ReturnType<typeof userEvent.setup>
const setup = () => userEvent.setup({ applyAccept: false })

function buildReceipt(input: ConfirmOpeningInput, overrides: Partial<ConfirmOpeningResult> = {}): ConfirmOpeningResult {
  const selectedUnits = input.stockUnits.filter((unit) => unit.selected)
  const createdUnits = selectedUnits.filter((unit) => unit.disposition === 'create_physical_unit')
  const linkedUnits = selectedUnits.filter((unit) => unit.disposition === 'link_existing_unit')
  const keptUnits = selectedUnits.filter((unit) => unit.disposition === 'keep_in_review')
  const ignoredUnits = selectedUnits.filter((unit) => unit.disposition === 'ignore')
  const reservedKeptOrIgnored = selectedUnits.filter(
    (unit) => (unit.disposition === 'keep_in_review' || unit.disposition === 'ignore') && unit.status === 'reserved',
  )

  return {
    contractVersion: OPENING_CONTRACT_VERSION,
    defaultsVersion: 'mig-03-initial-defaults.v1',
    openingId: 'open-0001-aaaa',
    executionId: 'exec-0001-bbbb',
    companyId: input.companyId,
    replayed: false,
    reviewVersion: input.expectedReviewVersion,
    referenceDate: input.cutoff.referenceDate,
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone: 'America/Sao_Paulo',
    serverBusinessDate: '2026-12-11',
    confirmedAt: '2026-12-11T14:30:00.000Z',
    counters: {
      selectedUnits: selectedUnits.length,
      createdUnits: createdUnits.length,
      linkedUnits: linkedUnits.length,
      keptInReviewUnits: keptUnits.length,
      ignoredUnits: ignoredUnits.length,
      reservedKeptOrIgnoredUnits: reservedKeptOrIgnored.length,
      balances: input.balances.length,
      balanceItems: input.balances.reduce((acc, b) => acc + (b.breakdown?.length ?? 0), 0),
      overlapDecisions: input.overlapDecisions.length,
      overlapLinked: 0,
      overlapPendingValue: 0,
      overlapDistinct: 0,
      overlapUnreconciled: 0,
      straddlingMonths: input.straddlingMonthDecisions.length,
      unselectedCandidateUnits: input.unselectedCandidateUnitsCount,
    },
    nonEffects: {
      cashEntries: 0,
      financialObligations: 0,
      financialSettlements: 0,
      sales: 0,
      legacyRecords: 0,
      reservations: 0,
      deposits: 0,
      acquisitions: 0,
      existingItemsChanged: 0,
    },
    units: selectedUnits.map((unit, index) => ({
      unitKey: unit.unitKey,
      canonicalUnitOriginKey: `${input.companyId}::origin-${index}`,
      outcome:
        unit.disposition === 'create_physical_unit'
          ? 'created'
          : unit.disposition === 'link_existing_unit'
            ? 'linked'
            : unit.disposition === 'keep_in_review'
              ? 'kept_in_review'
              : 'ignored',
      itemId: unit.disposition === 'create_physical_unit' ? `item-new-${index + 1}` : unit.linkTargetItemId,
      sku: unit.disposition === 'create_physical_unit' ? `SKU-AB-${index + 1}` : null,
    })),
    balances: input.balances.map((balance, index) => ({
      balanceId: `bal-${index + 1}`,
      nature: balance.nature,
      amountState: balance.amount.kind === 'confirmed_zero' ? 'confirmed_zero' : 'declared',
      amountCents: balance.amount.kind === 'declared' ? balance.amount.cents : (0 as ConfirmOpeningResult['balances'][number]['amountCents']),
      breakdownItemCount: balance.breakdown?.length ?? 0,
    })),
    overlapDecisions: [],
    straddlingMonths: [],
    ...overrides,
  }
}

function buildPersistedState(receipt: ConfirmOpeningResult): PersistedOpeningState {
  return {
    openingId: receipt.openingId,
    executionId: receipt.executionId,
    defaultsVersion: receipt.defaultsVersion,
    referenceDate: receipt.referenceDate,
    cutoffSemantics: receipt.cutoffSemantics,
    serverTimezone: receipt.serverTimezone,
    serverBusinessDate: receipt.serverBusinessDate,
    sourceKind: 'spreadsheet_conference',
    sourceDescription: 'Conferência sintética',
    confirmedBy: 'user-1',
    confirmedAt: receipt.confirmedAt,
    reviewVersion: receipt.reviewVersion,
    unselectedCandidateUnitsCount: receipt.counters.unselectedCandidateUnits,
    counters: receipt.counters,
    nonEffects: receipt.nonEffects,
    historyDigest: {
      operational: { count: 0, revenueAggregateCents: 0 as never, costAggregateCents: 0 as never, costKnownCount: 0, revenueKnownCount: 0 },
      operationalSalesWithAdjustmentsCount: 0,
      legacyVerifiedNoCandidate: { count: 0, revenueAggregateCents: 0 as never, costAggregateCents: 0 as never, costKnownCount: 0, revenueKnownCount: 0 },
      legacyNotReviewedCount: 0,
      straddling: { competenceYear: null, competenceMonth: null, recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
      afterCutoff: { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
    },
    lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
    balances: receipt.balances.map((b) => ({
      ...b,
      conferenceNote: null,
      breakdown: [],
    })),
    overlapDecisions: [],
    straddlingMonths: [],
    receipt: { ...receipt, replayed: false },
  }
}

interface FakeWriteOpeningService extends MigrationOpeningService {
  readonly calls: {
    readonly confirm: ConfirmOpeningInput[]
    readonly check: { companyId: string; key: string }[]
    readonly abandon: { companyId: string; key: string }[]
    readonly state: string[]
  }
  stateSnapshot: OpeningStateSnapshot
  nextConfirmError: { code: OpeningErrorCode; message: string } | null
  nextCheckResult: OpeningServiceResult<OpeningCommandCheckResult> | null
  nextAbandonResult: OpeningServiceResult<OpeningCommandAbandonResult> | null
  holdNextConfirm(): { release: () => void }
  storedReceipts: Map<string, ConfirmOpeningResult>
}

function createFakeOpeningWriteService(): FakeWriteOpeningService {
  const base = createFakeOpeningService()
  const calls = {
    confirm: [] as ConfirmOpeningInput[],
    check: [] as { companyId: string; key: string }[],
    abandon: [] as { companyId: string; key: string }[],
    state: [] as string[],
  }
  const storedReceipts = new Map<string, ConfirmOpeningResult>()
  let heldConfirm: Promise<void> | null = null

  const service: FakeWriteOpeningService = {
    calls,
    storedReceipts,
    stateSnapshot: emptyOpeningState(),
    nextConfirmError: null,
    nextCheckResult: null,
    nextAbandonResult: null,
    holdNextConfirm() {
      let release: () => void = () => undefined
      heldConfirm = new Promise<void>((resolve) => {
        release = () => resolve()
      })
      return { release }
    },
    reviewOpening: (input) => base.reviewOpening(input),
    async getOpeningState(companyId) {
      calls.state.push(companyId)
      return { ok: true, data: service.stateSnapshot }
    },
    async confirmOpening(input) {
      calls.confirm.push(input)
      const gate = heldConfirm
      heldConfirm = null
      if (gate) {
        await gate
      }
      if (service.nextConfirmError) {
        const err = service.nextConfirmError
        service.nextConfirmError = null
        return { ok: false, ...err }
      }
      const existing = storedReceipts.get(input.idempotencyKey)
      if (existing) {
        return { ok: true, data: { ...existing, replayed: true } }
      }
      const receipt = buildReceipt(input)
      storedReceipts.set(input.idempotencyKey, receipt)
      const persisted = buildPersistedState(receipt)
      service.stateSnapshot = {
        contractVersion: OPENING_CONTRACT_VERSION,
        opening: {
          openingId: receipt.openingId,
          cutoff: {
            companyId: input.companyId,
            referenceDate: receipt.referenceDate,
            sourceKind: input.cutoff.sourceKind,
            sourceDescription: input.cutoff.sourceDescription,
            confirmedAt: receipt.confirmedAt,
            confirmedByUserId: 'user-1',
            serverTimezone: receipt.serverTimezone,
          },
        },
        effectSummary: null,
        pendingItems: [],
        consolidated: null,
        persisted,
      }
      return { ok: true, data: receipt }
    },
    async checkOpeningCommandResult(companyId, _commandType, idempotencyKey) {
      calls.check.push({ companyId, key: idempotencyKey })
      if (service.nextCheckResult) {
        const res = service.nextCheckResult
        service.nextCheckResult = null
        return res
      }
      const receipt = storedReceipts.get(idempotencyKey)
      if (receipt) {
        return { ok: true, data: { status: 'completed', executionId: receipt.executionId, receipt: { ...receipt, replayed: true } } }
      }
      return { ok: true, data: { status: 'not_found', executionId: null, receipt: null } }
    },
    async abandonOpeningCommand(companyId, _commandType, idempotencyKey) {
      calls.abandon.push({ companyId, key: idempotencyKey })
      if (service.nextAbandonResult) {
        const res = service.nextAbandonResult
        service.nextAbandonResult = null
        return res
      }
      const receipt = storedReceipts.get(idempotencyKey)
      if (receipt) {
        return { ok: true, data: { status: 'completed', executionId: receipt.executionId, receipt: { ...receipt, replayed: true } } }
      }
      return { ok: true, data: { status: 'abandoned', executionId: 'exec-abandoned', receipt: null } }
    },
  }
  return service
}

async function fillAndReviewOpeningInCurrentSection(user: User, description = 'Conferência sintética') {
  await user.upload(screen.getByLabelText('Selecionar arquivos XLSX ou CSV'), [stockCsvFile()])
  await user.click(await screen.findByRole('button', { name: /Avançar para o mapeamento/ }))
  await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
  await screen.findByRole('region', { name: /Prévia da aba/ })
  await user.click(screen.getByRole('button', { name: '5. Abertura' }))
  await screen.findByRole('heading', { name: 'Data de referência e fonte' })

  fireEvent.change(screen.getByLabelText('Data de referência'), { target: { value: '2026-12-10' } })
  await user.type(screen.getByLabelText('Descrição da fonte conferida'), description)
  for (const select of screen.getAllByLabelText('Situação')) {
    if ((select as HTMLSelectElement).value === '') {
      await user.selectOptions(select, 'Disponível')
    }
  }
  for (const nature of ['Caixa', 'A receber', 'A pagar'] as const) {
    const group = within(screen.getByRole('group', { name: nature }))
    if (nature === 'A pagar') {
      await user.click(group.getByRole('radio', { name: 'Zero confirmado' }))
    } else {
      await user.click(group.getByRole('radio', { name: 'Informar valor' }))
      await user.type(group.getByLabelText(/^Valor de /), nature === 'Caixa' ? '2.500,00' : '800,00')
    }
    await user.click(group.getByRole('checkbox', { name: 'Conferi este saldo' }))
  }

  await user.click(screen.getByRole('button', { name: 'Conferir a abertura' }))
  await waitFor(() => expect(screen.queryByText(/Conferindo a abertura/)).toBeNull())
}

async function prepareAndReviewValidOpening(user: User, service: MigrationOpeningService, companyId = 'comp-1') {
  const rendered = render(
    <MigrationSection
      userId="user-1"
      companyId={companyId}
      parseBrowserMigrationBatch={parseBrowserMigrationBatch}
      openingService={service}
    />,
  )
  await fillAndReviewOpeningInCurrentSection(user)
  return rendered
}

beforeEach(() => {
  sessionStorage.clear()
  clearAllPendingOpeningCommandMarkers()
  resetAllPendingOpeningControllers()
  resetAllPendingMigrationControllers()
})

afterEach(() => {
  resetAllPendingOpeningControllers()
  resetAllPendingMigrationControllers()
  clearAllPendingOpeningCommandMarkers()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('MIG-03 · confirmação da abertura no App', () => {
  it('exige conferência vigente, ciência explícita, persiste marcador opaco, exibe recibo e relê o estado confirmado', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    await prepareAndReviewValidOpening(user, service)

    // Botão só habilita com ciência explícita.
    const confirmBtn = screen.getByRole('button', { name: 'Confirmar abertura' })
    expect(confirmBtn).toBeDisabled()

    const ack = screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ })
    await user.click(ack)
    expect(confirmBtn).toBeEnabled()

    // Editar qualquer campo invalida a conferência e desfaz a ciência.
    await user.type(screen.getByLabelText('Descrição da fonte conferida'), ' alterada')
    await waitFor(() => expect(screen.getByText(/A conferência não vale mais/)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Confirmar abertura' })).toBeNull()

    // Nova conferência volta a liberar confirmação.
    await user.click(screen.getByRole('button', { name: 'Conferir de novo' }))
    await waitFor(() => expect(screen.queryByText(/Conferindo a abertura/)).toBeNull())
    const ack2 = screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ })
    expect(ack2).not.toBeChecked()
    await user.click(ack2)

    // Segura o envio para comprovar marcador opaco em sessionStorage e bloqueio de concorrência.
    const hold = service.holdNextConfirm()
    const stateCallsBefore = service.calls.state.length
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))

    await screen.findByRole('heading', { name: 'Confirmando a abertura da empresa' })
    const rawStorage = sessionStorage.getItem('hm.mig03.pending-opening.v1:user-1:comp-1')
    expect(rawStorage).not.toBeNull()
    expect(rawStorage).not.toContain('RTX 4070')
    expect(rawStorage).not.toContain('250000')
    expect(rawStorage).not.toContain('Conferência sintética')
    const marker = loadPendingOpeningCommandMarker('user-1', 'comp-1')
    expect(marker).toMatchObject({ commandType: 'confirm_opening' })
    expect(service.calls.confirm).toHaveLength(1)
    expect(service.calls.confirm[0]!.userConfirmedEffect).toBe(true)

    hold.release()

    // Exibe recibo persistido com saldos independentes e zero efeitos colaterais, e relê estado confirmado.
    const reportHeading = await screen.findByRole('heading', { name: 'Recibo da abertura confirmada' })
    const report = within(reportHeading.closest('section')!)
    expect(report.getByText(/Abertura confirmada:/)).toBeInTheDocument()
    expect(report.getByText(/Zero confirmado/)).toBeInTheDocument()
    expect(report.getAllByText(/Valor informado/).length).toBeGreaterThanOrEqual(2)
    expect(report.getByText(/Lançamentos de caixa criados:/)).toBeInTheDocument()
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
    await waitFor(() => expect(service.calls.state.length).toBeGreaterThan(stateCallsBefore))
    expect(screen.getByRole('region', { name: 'Abertura vigente' })).toBeInTheDocument()
  })

  it('bloqueia o envio antes de chamar o servidor quando sessionStorage falha', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    await prepareAndReviewValidOpening(user, service)

    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })

    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))
    expect(await screen.findByText(/Não foi possível salvar o marcador de segurança/)).toBeInTheDocument()
    expect(service.calls.confirm).toHaveLength(0)
  })

  it('trata resposta perdida com reenvio manual na mesma chave e recuperação pós-F5 sem duplicação', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    const { unmount } = await prepareAndReviewValidOpening(user, service)

    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))
    service.nextConfirmError = { code: 'network', message: 'Sem rede' }
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))

    await screen.findByRole('heading', { name: 'Confirmação da abertura pendente' })
    const firstKey = service.calls.confirm[0]!.idempotencyKey
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe(firstKey)

    // Reenvio manual usa exatamente a mesma chave.
    service.nextConfirmError = { code: 'opening_busy', message: 'Empresa ocupada' }
    await user.click(screen.getByRole('button', { name: 'Reenviar a mesma abertura' }))
    await waitFor(() => expect(service.calls.confirm).toHaveLength(2))
    expect(service.calls.confirm[1]!.idempotencyKey).toBe(firstKey)
    expect(screen.getByText(/Empresa ocupada/)).toBeInTheDocument()

    // Simula F5: desmonta, zera memória do controlador, mas mantém o marcador opaco em sessionStorage.
    // Também registra o recibo no servidor (como se a 1ª chamada tivesse sido gravada antes da queda de rede).
    const persistedReceipt = buildReceipt(service.calls.confirm[0]!)
    service.storedReceipts.set(firstKey, persistedReceipt)
    unmount()
    resetAllPendingOpeningControllers()

    render(
      <MigrationSection
        userId="user-1"
        companyId="comp-1"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        openingService={service}
      />,
    )

    // Após F5, o painel pendente aparece de imediato, sem reenvio (conteúdo indisponível).
    await screen.findByRole('heading', { name: 'Confirmação da abertura pendente' })
    expect(screen.getByText(/Conteúdo indisponível/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reenviar a mesma abertura' })).toBeNull()

    // Verificar no servidor recupera o recibo usando a mesma chave e limpa o marcador.
    await user.click(screen.getByRole('button', { name: 'Verificar abertura no servidor' }))
    await screen.findByRole('heading', { name: 'Recibo da abertura confirmada' })
    expect(service.calls.check).toEqual([{ companyId: 'comp-1', key: firstKey }])
    expect(screen.getByText(/recibo foi recuperado sem duplicação/i)).toBeInTheDocument()
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
  })

  it('permite encerrar tentativa pendente com tombstone e isola marcador na troca de empresa', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()

    savePendingOpeningCommandMarker('user-1', 'comp-1', {
      commandType: 'confirm_opening',
      idempotencyKey: 'key-to-abandon-1',
      reviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
      startedAt: '2026-12-11T15:00:00.000Z',
    })

    const { rerender } = render(
      <MigrationSection
        userId="user-1"
        companyId="comp-1"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        openingService={service}
      />,
    )

    await screen.findByRole('heading', { name: 'Confirmação da abertura pendente' })

    // Trocar de empresa limpa o estado visível e não vaza marcador da comp-1 para comp-2.
    rerender(
      <MigrationSection
        userId="user-1"
        companyId="comp-2"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        openingService={service}
      />,
    )
    expect(screen.queryByRole('heading', { name: 'Confirmação da abertura pendente' })).toBeNull()

    // Voltando para comp-1, o marcador continua acessível e pode ser encerrado com tombstone.
    rerender(
      <MigrationSection
        userId="user-1"
        companyId="comp-1"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        openingService={service}
      />,
    )
    await screen.findByRole('heading', { name: 'Confirmação da abertura pendente' })
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa da abertura' }))

    await screen.findByText(/cancelada no servidor: ela não gravou/i)
    expect(service.calls.abandon).toEqual([{ companyId: 'comp-1', key: 'key-to-abandon-1' }])
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
  })

  it('aborta envio com zero marcador e zero RPC se Limpar preparação ocorre durante hash adiado e permite nova confirmação vigente', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    await prepareAndReviewValidOpening(user, service)

    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))

    const realValidate = openingModel.isOpeningReviewValidForContent
    let releaseDeferredHash: (ok: boolean) => void = () => undefined
    let deferNext = true
    vi.spyOn(openingModel, 'isOpeningReviewValidForContent').mockImplementation((version, input) => {
      if (deferNext) {
        deferNext = false
        return new Promise<boolean>((resolve) => {
          releaseDeferredHash = resolve
        })
      }
      return realValidate(version, input)
    })

    // Inicia confirmação; o hash assíncrono fica pendente antes de gravar marcador ou chamar RPC.
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmando a abertura...' })).toBeDisabled())
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(service.calls.confirm).toHaveLength(0)

    // Aciona Limpar preparação global sem desmontar o hook e depois libera o hash antigo.
    await user.click(screen.getByRole('button', { name: 'Limpar preparação' }))
    await screen.findByRole('heading', { name: 'Selecionar arquivos e abas' })
    expect(screen.getByText('Preparação limpa. Nenhum arquivo ou dado foi alterado.')).toBeInTheDocument()

    releaseDeferredHash(true)
    await Promise.resolve()
    await Promise.resolve()

    // Nenhum marcador foi persistido e nenhuma RPC foi disparada pelo snapshot descartado.
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(service.calls.confirm).toHaveLength(0)

    // Uma nova preparação com revisão vigente segue funcionando normalmente.
    await fillAndReviewOpeningInCurrentSection(user, 'Nova conferência vigente')
    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))

    await screen.findByRole('heading', { name: 'Recibo da abertura confirmada' })
    expect(service.calls.confirm).toHaveLength(1)
    expect(service.calls.confirm[0]!.cutoff.sourceDescription).toBe('Nova conferência vigente')
  })

  it('aborta envio durante hash adiado se a ciência for desmarcada ou o conteúdo for editado, sem marcador nem RPC', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    await prepareAndReviewValidOpening(user, service)

    const realValidate = openingModel.isOpeningReviewValidForContent
    let releaseFirstHash: (ok: boolean) => void = () => undefined
    let releaseSecondHash: (ok: boolean) => void = () => undefined
    let deferredIndex = 0
    vi.spyOn(openingModel, 'isOpeningReviewValidForContent').mockImplementation((version, input) => {
      if (deferredIndex === 0) {
        deferredIndex = 1
        return new Promise<boolean>((resolve) => {
          releaseFirstHash = resolve
        })
      }
      if (deferredIndex === 2) {
        deferredIndex = 3
        return new Promise<boolean>((resolve) => {
          releaseSecondHash = resolve
        })
      }
      return realValidate(version, input)
    })

    // 1. Retirada da ciência durante o hash adiado aborta o envio.
    const ackBox = screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ })
    await user.click(ackBox)
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmando a abertura...' })).toBeDisabled())

    await user.click(ackBox)
    releaseFirstHash(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(service.calls.confirm).toHaveLength(0)

    // 2. Edição de dado durante o hash adiado também aborta o envio e invalida a conferência.
    deferredIndex = 2
    await user.click(ackBox)
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmando a abertura...' })).toBeDisabled())

    await user.type(screen.getByLabelText('Descrição da fonte conferida'), ' editada')
    releaseSecondHash(true)
    await waitFor(() => expect(screen.getByText(/A conferência não vale mais/)).toBeInTheDocument())
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(service.calls.confirm).toHaveLength(0)

    // Nova conferência vigente confirma normalmente.
    await user.click(screen.getByRole('button', { name: 'Conferir de novo' }))
    await waitFor(() => expect(screen.queryByText(/Conferindo a abertura/)).toBeNull())
    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))
    await screen.findByRole('heading', { name: 'Recibo da abertura confirmada' })
    expect(service.calls.confirm).toHaveLength(1)
  })

  it('mantém confirmação já enviada reconciliável pela mesma chave após Limpar preparação e distingue o texto de limpeza', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    await prepareAndReviewValidOpening(user, service)

    await user.click(screen.getByRole('checkbox', { name: /Entendo o efeito e quero confirmar esta abertura/ }))
    service.nextConfirmError = { code: 'network', message: 'Sem rede' }
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura' }))

    await screen.findByRole('heading', { name: 'Confirmação da abertura pendente' })
    const sentKey = service.calls.confirm[0]!.idempotencyKey
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe(sentKey)

    // Limpar preparação com confirmação já enviada distingue o aviso e preserva a reconciliação pela mesma chave.
    await user.click(screen.getByRole('button', { name: 'Limpar preparação' }))
    await screen.findByRole('heading', { name: 'Selecionar arquivos e abas' })
    expect(
      screen.getByText(/Preparação local limpa\. A confirmação já enviada ao servidor continua pendente de reconciliação pela mesma chave\./),
    ).toBeInTheDocument()
    expect(screen.queryByText('Preparação limpa. Nenhum arquivo ou dado foi alterado.')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Confirmação da abertura pendente' })).toBeInTheDocument()
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe(sentKey)

    // A reconciliação pela mesma chave segue funcionando.
    const persistedReceipt = buildReceipt(service.calls.confirm[0]!)
    service.storedReceipts.set(sentKey, persistedReceipt)
    await user.click(screen.getByRole('button', { name: 'Verificar abertura no servidor' }))
    await screen.findByRole('heading', { name: 'Recibo da abertura confirmada' })
    expect(service.calls.check).toEqual([{ companyId: 'comp-1', key: sentKey }])
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')).toBeNull()
  })

  it('com initialStep="opening" preserva o reconciliador pendente sem reenviar automaticamente', async () => {
    const user = setup()
    const service = createFakeOpeningWriteService()
    const key = 'mig03-open-bi04-pending'
    savePendingOpeningCommandMarker('user-1', 'comp-1', {
      commandType: 'confirm_opening',
      idempotencyKey: key,
      reviewVersion: 'rev-pending-bi04',
      startedAt: '2026-12-11T14:00:00.000Z',
    })

    render(
      <MigrationSection
        userId="user-1"
        companyId="comp-1"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        openingService={service}
        initialStep="opening"
      />,
    )

    expect(
      screen.getByRole('heading', { level: 2, name: 'Preparar a abertura (estoque e saldos)' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Confirmação da abertura pendente' })).toBeInTheDocument()
    expect(service.calls.confirm).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Verificar abertura no servidor' }))
    await waitFor(() => expect(service.calls.check).toEqual([{ companyId: 'comp-1', key }]))
    expect(service.calls.confirm).toHaveLength(0)
    expect(loadPendingOpeningCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe(key)
  })
})
