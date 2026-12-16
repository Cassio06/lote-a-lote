import { useToast } from '../ui/Toast'
import { CancelAttemptButton } from '../ui/ConfirmDialog'
import { InfoHint } from '../ui/InfoHint'
import { useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  ITEM_CONDITION_OPTIONS,
  OPERATIONAL_STATUS_LABELS,
  formatBrlCents,
  formatIsoDatePtBr,
  generateIdempotencyKey,
} from '../../domain/acquisitions'
import { parseMoneyCents, type ItemCondition, type ItemOperationalStatus, type MoneyCents } from '../../domain/contracts'
import {
  DEFECT_CATEGORY_LABELS,
  DEFECT_RESOLUTION_LABELS,
  DEFECT_SEVERITY_LABELS,
  INSPECTION_RESULT_LABELS,
  PHYSICAL_OPENING_LABELS,
  TECHNICAL_RECORD_KIND_LABELS,
  TESTED_STATUS_LABELS,
  parseOptionalDirectCostInput,
  parseOptionalDurationMinutes,
  parseOptionalTemperatureCelsius,
  type DefectCategory,
  type DefectResolutionAction,
  type DefectSeverity,
  type InspectionResult,
  type PhysicalOpeningState,
  type TechnicalRecordKind,
  type TechnicalTargetStatus,
  type TestedStatus,
  type TrackedDefect,
} from '../../domain/technicalEvents'
import {
  clearAllPendingTechnicalEventMarkers,
  clearPendingTechnicalEventMarker,
  savePendingTechnicalEventMarker,
} from '../../inventory/pendingTechnicalEventStorage'
import {
  isUncertainInventoryOutcome,
  type InventoryItemDetail,
  type InventoryService,
  type RecordTechnicalEventInput,
} from '../../inventory/types'
import { AlertTriangleIcon, CheckCircleIcon, RefreshIcon } from '../Icons'

interface TechnicalRecordPanelProps {
  readonly userId: string
  readonly companyId: string
  readonly detail: InventoryItemDetail
  readonly service: InventoryService
  readonly defects: readonly TrackedDefect[]
  readonly initialKind: TechnicalRecordKind
  readonly initialRelatedDefectId?: string | null
  readonly externalLocked: boolean
  readonly onClose: () => void
  readonly onRecorded: (banner: string) => void
  readonly onRequestReload: () => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

interface TechnicalReviewSnapshot {
  readonly payload: RecordTechnicalEventInput
  readonly expectedVersion: number
  readonly previousStatus: ItemOperationalStatus
  readonly previousCondition: ItemCondition
  readonly allocatedCostCents: MoneyCents | null
  readonly existingDirectCostCents: MoneyCents | null
}

interface LockedTechnicalSubmission {
  readonly payload: RecordTechnicalEventInput
  readonly errorMessage: string
}

export function TechnicalRecordPanel({
  userId,
  companyId,
  detail,
  service,
  defects,
  initialKind,
  initialRelatedDefectId = null,
  externalLocked,
  onClose,
  onRecorded,
  onRequestReload,
  onSessionExpired,
  onPendingMarkerChanged,
}: TechnicalRecordPanelProps) {
  const { row, businessDate } = detail
  const { item } = row
  const alreadyInMaintenance = item.operational_status === 'in_maintenance'

  const [recordKind, setRecordKind] = useState<TechnicalRecordKind>(initialKind)
  const [eventDate, setEventDate] = useState<string>(businessDate)
  const [summary, setSummary] = useState('')
  const [targetStatus, setTargetStatus] = useState<'' | TechnicalTargetStatus>(
    initialKind === 'maintenance_complete'
      ? 'available'
      : initialKind === 'maintenance_start'
        ? 'in_maintenance'
        : '',
  )
  const [newCondition, setNewCondition] = useState<'' | ItemCondition>('')

  // Inspeção, abertura física e teste
  const [testedStatus, setTestedStatus] = useState<TestedStatus>('not_evaluated')
  const [inspectionResult, setInspectionResult] = useState<'' | InspectionResult>('')
  const [physicalOpening, setPhysicalOpening] = useState<PhysicalOpeningState>('not_evaluated')
  const [openingReason, setOpeningReason] = useState('')
  const [openingExecutor, setOpeningExecutor] = useState('')
  const [testName, setTestName] = useState('')
  const [testResult, setTestResult] = useState<'' | InspectionResult>('')
  const [testDurationInput, setTestDurationInput] = useState('')
  const [testTempInput, setTestTempInput] = useState('')
  const [warrantyLimitations, setWarrantyLimitations] = useState('')

  // Avaria e atualização de avaria
  const [defectCategory, setDefectCategory] = useState<DefectCategory>('aesthetic')
  const [defectSeverity, setDefectSeverity] = useState<DefectSeverity>('medium')
  const [defectDescription, setDefectDescription] = useState('')
  const [pricingImpact, setPricingImpact] = useState('')
  const [relatedDefectId, setRelatedDefectId] = useState<string>(
    initialRelatedDefectId ?? defects[0]?.eventId ?? '',
  )
  const [resolutionAction, setResolutionAction] = useState<DefectResolutionAction>('resolved')
  const [resolutionNote, setResolutionNote] = useState('')

  // Custo direto pré-venda (D-05)
  const [directCostInput, setDirectCostInput] = useState('')
  const [costDescription, setCostDescription] = useState('')

  const [reviewSnapshot, setReviewSnapshot] = useState<TechnicalReviewSnapshot | null>(null)
  const [lockedSubmission, setLockedSubmission] = useState<LockedTechnicalSubmission | null>(null)
  const [versionConflict, setVersionConflict] = useState<{
    readonly expectedVersion: number
    readonly currentVersion?: number
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { show } = useToast()
  const [notice, setNotice] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [abandoning, setAbandoning] = useState(false)

  const isLocked =
    lockedSubmission !== null || externalLocked || submitting || checking || abandoning

  const isReviewOutdated =
    lockedSubmission === null &&
    reviewSnapshot !== null &&
    (item.version !== reviewSnapshot.expectedVersion ||
      item.operational_status !== reviewSnapshot.previousStatus ||
      item.condition !== reviewSnapshot.previousCondition)

  const supportsCost =
    recordKind === 'inspection' ||
    recordKind === 'maintenance_start' ||
    recordKind === 'maintenance_complete'

  const supportsOpening =
    recordKind === 'inspection' ||
    recordKind === 'maintenance_start' ||
    recordKind === 'maintenance_complete'

  const supportsTest = recordKind === 'inspection' || recordKind === 'maintenance_complete'

  function handleSelectKind(nextKind: TechnicalRecordKind) {
    if (isLocked) return
    setRecordKind(nextKind)
    setError(null)
    setNotice(null)
    setVersionConflict(null)
    setReviewSnapshot(null)
    if (nextKind === 'maintenance_start') {
      setTargetStatus('in_maintenance')
    } else if (nextKind === 'maintenance_complete') {
      setTargetStatus('available')
    } else {
      setTargetStatus('')
    }
    if (nextKind === 'defect_update' && !relatedDefectId && defects[0]) {
      setRelatedDefectId(defects[0].eventId)
    }
  }

  function handleReviewSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isLocked) return

    setError(null)
    setNotice(null)
    setVersionConflict(null)

    const trimmedSummary = summary.trim()
    if (trimmedSummary.length === 0 || trimmedSummary.length > 240) {
      setError('Informe um resumo objetivo da ocorrência ou serviço (1 a 240 caracteres).')
      return
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      setError('Informe uma data de negócio válida.')
      return
    }
    if (eventDate > businessDate) {
      setError(
        `A data de negócio não pode ser futura (data atual da empresa: ${formatIsoDatePtBr(businessDate)}).`,
      )
      return
    }

    if (recordKind === 'maintenance_start' && alreadyInMaintenance) {
      setError('A unidade já está em manutenção. Conclua a manutenção ou registre outra ocorrência.')
      return
    }

    if (
      recordKind === 'maintenance_complete' &&
      targetStatus !== 'available' &&
      targetStatus !== 'pending_inspection'
    ) {
      setError(
        'Escolha explicitamente a situação após a manutenção (Disponível ou Aguardando triagem).',
      )
      return
    }

    let directCostCents: MoneyCents | null = null
    if (supportsCost) {
      const parsedCost = parseOptionalDirectCostInput(directCostInput)
      if (!parsedCost.ok) {
        setError(`Custo direto pré-venda: ${parsedCost.error}`)
        return
      }
      directCostCents = parsedCost.value
    }

    const details: Record<string, unknown> = {}

    if (recordKind === 'inspection') {
      details.tested_status = testedStatus
      if (inspectionResult) {
        details.inspection_result = inspectionResult
      }
    }

    if (supportsOpening) {
      details.physical_opening = physicalOpening
      if (physicalOpening === 'yes') {
        if (openingReason.trim()) details.opening_reason = openingReason.trim()
        if (openingExecutor.trim()) details.opening_executor = openingExecutor.trim()
      }
    }

    if (supportsTest) {
      const durParsed = parseOptionalDurationMinutes(testDurationInput)
      if (!durParsed.ok) {
        setError(durParsed.error)
        return
      }
      const tempParsed = parseOptionalTemperatureCelsius(testTempInput)
      if (!tempParsed.ok) {
        setError(tempParsed.error)
        return
      }
      if (
        testName.trim() ||
        testResult ||
        durParsed.value !== null ||
        tempParsed.value !== null
      ) {
        details.test = {
          name: testName.trim() || null,
          result: testResult || null,
          duration_minutes: durParsed.value,
          temperature_celsius: tempParsed.value,
        }
      }
      if (warrantyLimitations.trim()) {
        details.warranty_limitations = warrantyLimitations.trim()
      }
    }

    let finalRelatedEventId: string | null = null
    if (recordKind === 'defect_reported') {
      if (!defectDescription.trim()) {
        setError('Informe a descrição detalhada da avaria estética ou funcional.')
        return
      }
      details.defect_category = defectCategory
      details.defect_severity = defectSeverity
      details.defect_description = defectDescription.trim()
      if (pricingImpact.trim()) {
        details.pricing_impact = pricingImpact.trim()
      }
    } else if (recordKind === 'defect_update') {
      if (!relatedDefectId) {
        setError('Selecione a avaria registrada que será resolvida ou reclassificada.')
        return
      }
      finalRelatedEventId = relatedDefectId
      details.resolution_action = resolutionAction
      if (resolutionAction === 'reclassified') {
        details.defect_category = defectCategory
        details.defect_severity = defectSeverity
      }
      if (resolutionNote.trim()) {
        details.resolution_note = resolutionNote.trim()
      }
    }

    const resolvedTargetStatus: TechnicalTargetStatus | null =
      recordKind === 'maintenance_start'
        ? 'in_maintenance'
        : targetStatus !== ''
          ? targetStatus
          : null

    const payload: RecordTechnicalEventInput = {
      companyId,
      idempotencyKey: generateIdempotencyKey('est03-tech'),
      itemId: item.id,
      expectedVersion: item.version,
      recordKind,
      businessDate: eventDate,
      summary: trimmedSummary,
      targetStatus: resolvedTargetStatus,
      newCondition: newCondition !== '' ? newCondition : null,
      relatedEventId: finalRelatedEventId,
      directCostCents,
      costDescription:
        directCostCents !== null && costDescription.trim() ? costDescription.trim() : null,
      details,
    }

    setReviewSnapshot({
      payload,
      expectedVersion: item.version,
      previousStatus: item.operational_status,
      previousCondition: item.condition,
      allocatedCostCents: item.allocated_cost_cents,
      existingDirectCostCents: row.directCostCents ?? null,
    })
  }

  async function submitPayload(payload: RecordTechnicalEventInput) {
    if (!service.recordTechnicalEvent) {
      setError('Serviço de registro técnico não está disponível neste ambiente.')
      return
    }

    setSubmitting(true)
    setError(null)
    setNotice(null)
    setVersionConflict(null)

    savePendingTechnicalEventMarker(userId, companyId, {
      commandType: 'record_inventory_item_technical_event',
      idempotencyKey: payload.idempotencyKey,
      itemId: payload.itemId,
      startedAt: new Date().toISOString(),
    })
    onPendingMarkerChanged?.()

    const result = await service.recordTechnicalEvent(payload)
    setSubmitting(false)

    if (!result.ok) {
      if (result.code === 'session_expired') {
        clearAllPendingTechnicalEventMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }

      if (isUncertainInventoryOutcome(result.code)) {
        setLockedSubmission({ payload, errorMessage: result.message })
        setError(result.message)
        return
      }

      clearPendingTechnicalEventMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)

      if (result.code === 'version_conflict') {
        setVersionConflict({
          expectedVersion: payload.expectedVersion,
          currentVersion: result.currentVersion,
        })
      }
      setError(result.message)
      return
    }

    clearPendingTechnicalEventMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)
    setReviewSnapshot(null)

    const costSuffix =
      result.data.directCostCents !== null
        ? ` com custo direto pré-venda de ${formatBrlCents(result.data.directCostCents)}`
        : ''
    const banner = result.data.replayed
      ? `${TECHNICAL_RECORD_KIND_LABELS[result.data.recordKind]} reaproveitado sem duplicar eventos ou custos.`
      : `${TECHNICAL_RECORD_KIND_LABELS[result.data.recordKind]} registrado${costSuffix}.`
    show('Registro técnico salvo.', 'success')
    onRecorded(banner)
  }

  async function handleConfirm() {
    if (lockedSubmission) {
      await submitPayload(lockedSubmission.payload)
      return
    }
    if (!reviewSnapshot) {
      return
    }
    if (isReviewOutdated) {
      setError(
        `A unidade mudou após a revisão (versão revisada v${reviewSnapshot.expectedVersion}, atual v${item.version}). Revise novamente com os dados atuais antes de confirmar.`,
      )
      return
    }
    await submitPayload(reviewSnapshot.payload)
  }

  async function handleVerifyPending() {
    if (!lockedSubmission || !service.checkTechnicalEvent) return
    setChecking(true)
    setError(null)
    setNotice(null)

    const res = await service.checkTechnicalEvent(
      companyId,
      lockedSubmission.payload.idempotencyKey,
    )
    setChecking(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingTechnicalEventMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setError(res.message)
      return
    }

    if (res.data.status === 'completed') {
      clearPendingTechnicalEventMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setReviewSnapshot(null)
      show('Registro técnico salvo.', 'success')
      onRecorded(
        `${TECHNICAL_RECORD_KIND_LABELS[res.data.result.recordKind]} recuperado com segurança: já havia sido gravado no banco sem duplicação.`,
      )
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingTechnicalEventMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setReviewSnapshot(null)
      setNotice(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode revisar novamente com uma nova chave.',
      )
      return
    }

    if (res.data.status === 'in_progress') {
      setError(
        'O registro técnico anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.',
      )
      return
    }

    setError(
      'Nenhum recibo confirmado até o momento — a tentativa original pode estar atrasada. Verifique novamente, reenvie a mesma confirmação ou cancele definitivamente no servidor.',
    )
  }

  async function handleAbandonPending() {
    if (!lockedSubmission || !service.abandonTechnicalEvent) return
    setAbandoning(true)
    setError(null)
    setNotice(null)

    const res = await service.abandonTechnicalEvent(
      companyId,
      lockedSubmission.payload.idempotencyKey,
    )
    setAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingTechnicalEventMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setError(res.message)
      return
    }

    clearPendingTechnicalEventMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)

    if (res.data.outcome === 'completed') {
      show('Registro técnico salvo.', 'success')
      setReviewSnapshot(null)
      onRecorded(
        'O registro técnico anterior concluiu no servidor antes do cancelamento — recuperado sem duplicação.',
      )
      return
    }

    setReviewSnapshot(null)
    setNotice(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Você já pode editar e revisar novamente.',
    )
  }

  const projectedTotalCostCents = (() => {
    if (!reviewSnapshot || reviewSnapshot.allocatedCostCents === null) {
      return null
    }
    const existingDirect = BigInt(reviewSnapshot.existingDirectCostCents ?? 0)
    const addedDirect = BigInt(reviewSnapshot.payload.directCostCents ?? 0)
    const total = BigInt(reviewSnapshot.allocatedCostCents) + existingDirect + addedDirect
    return parseMoneyCents(Number(total))
  })()

  return (
    <section
      aria-labelledby="titulo-registro-tecnico"
      className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
    >
      <div>
        <div className="flex min-w-0 items-center justify-between gap-2 [&_.hm-info_[role=tooltip]]:left-auto! [&_.hm-info_[role=tooltip]]:right-0!">
          <h2
            id="titulo-registro-tecnico"
            className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
          >
            {reviewSnapshot
              ? 'Revisar registro de inspeção, avaria ou manutenção'
              : 'Registrar inspeção, avaria ou manutenção'}
          </h2>
          <InfoHint label="Sobre o registro técnico">
            Grava evento imutável e eventual custo direto antes da venda de uma só vez. Preserva
            o custo atribuído da compra e não cria lançamentos de caixa. Exemplos de registro: abertura física,
            limpeza interna e troca de pasta térmica.
          </InfoHint>
        </div>
        {item.operational_status === 'pending_inspection' && !reviewSnapshot && (
          <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
            Para tirar a unidade de Aguardando triagem, registre uma inspeção e selecione Disponível em Situação operacional.
          </p>
        )}
      </div>

      {notice ? (
        <div
          role="status"
          className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="hm-badge-attention flex flex-col gap-2.5 rounded-xl p-3.5 text-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">
                {lockedSubmission
                  ? 'Resultado incerto após perda da resposta'
                  : versionConflict
                    ? 'Conflito de concorrência detectado'
                    : 'Não foi possível concluir o registro'}
              </p>
              <p className="mt-0.5">{error}</p>
              {versionConflict ? (
                <p className="mt-1 text-xs">
                  Versão esperada: v{versionConflict.expectedVersion}
                  {versionConflict.currentVersion !== undefined
                    ? ` · Versão atual no banco: v${versionConflict.currentVersion}`
                    : ''}
                  . Nenhuma sobrescrita foi aplicada.
                </p>
              ) : null}
            </div>
          </div>

          {versionConflict ? (
            <div>
              <button
                type="button"
                onClick={() => {
                  setReviewSnapshot(null)
                  setError(null)
                  setVersionConflict(null)
                  onRequestReload()
                }}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
              >
                <RefreshIcon className="h-4 w-4 shrink-0" />
                <span>Recarregar unidade</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!reviewSnapshot ? (
        <form onSubmit={handleReviewSubmit} className="flex flex-col gap-4" noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="est03-tipo-registro"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Tipo de registro
              </label>
              <select
                id="est03-tipo-registro"
                value={recordKind}
                disabled={isLocked}
                onChange={(e) => handleSelectKind(e.target.value as TechnicalRecordKind)}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
              >
                <option value="inspection">Inspeção / teste / abertura física</option>
                <option value="defect_reported">Registrar avaria (estética ou funcional)</option>
                {defects.length > 0 ? (
                  <option value="defect_update">Resolver ou reclassificar avaria</option>
                ) : null}
                {!alreadyInMaintenance ? (
                  <option value="maintenance_start">Iniciar manutenção</option>
                ) : null}
                <option value="maintenance_complete">Concluir manutenção / reparo</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="est03-data-negocio"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Data de negócio
              </label>
              <input
                id="est03-data-negocio"
                type="date"
                value={eventDate}
                max={businessDate}
                disabled={isLocked}
                onChange={(e) => setEventDate(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="est03-resumo"
              className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
            >
              Resumo da ocorrência ou serviço
            </label>
            <input
              id="est03-resumo"
              type="text"
              value={summary}
              disabled={isLocked}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Ex.: Limpeza e teste"
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
            />
          </div>

          {recordKind === 'inspection' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="est03-estado-teste"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Situação do teste (opcional)
                </label>
                <select
                  id="est03-estado-teste"
                  value={testedStatus}
                  disabled={isLocked}
                  onChange={(e) => setTestedStatus(e.target.value as TestedStatus)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
                >
                  {(Object.keys(TESTED_STATUS_LABELS) as TestedStatus[]).map((key) => (
                    <option key={key} value={key}>
                      {TESTED_STATUS_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="est03-resultado-inspecao"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Resultado da inspeção (opcional)
                </label>
                <select
                  id="est03-resultado-inspecao"
                  value={inspectionResult}
                  disabled={isLocked}
                  onChange={(e) => setInspectionResult(e.target.value as '' | InspectionResult)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
                >
                  <option value="">Sem resultado informado</option>
                  {(Object.keys(INSPECTION_RESULT_LABELS) as InspectionResult[]).map((key) => (
                    <option key={key} value={key}>
                      {INSPECTION_RESULT_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : null}

          {recordKind === 'defect_reported' ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="est03-avaria-tipo"
                    className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                  >
                    Tipo de avaria
                  </label>
                  <select
                    id="est03-avaria-tipo"
                    value={defectCategory}
                    disabled={isLocked}
                    onChange={(e) => setDefectCategory(e.target.value as DefectCategory)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    {(Object.keys(DEFECT_CATEGORY_LABELS) as DefectCategory[]).map((key) => (
                      <option key={key} value={key}>
                        {DEFECT_CATEGORY_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="est03-avaria-gravidade"
                    className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                  >
                    Gravidade
                  </label>
                  <select
                    id="est03-avaria-gravidade"
                    value={defectSeverity}
                    disabled={isLocked}
                    onChange={(e) => setDefectSeverity(e.target.value as DefectSeverity)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    {(Object.keys(DEFECT_SEVERITY_LABELS) as DefectSeverity[]).map((key) => (
                      <option key={key} value={key}>
                        {DEFECT_SEVERITY_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="est03-avaria-descricao"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Descrição da avaria
                </label>
                <textarea
                  id="est03-avaria-descricao"
                  rows={2}
                  value={defectDescription}
                  disabled={isLocked}
                  onChange={(e) => setDefectDescription(e.target.value)}
                  placeholder="Descreva o defeito estético ou funcional observado"
                  className="mt-1 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                />
              </div>

              <div>
                <label
                  htmlFor="est03-avaria-precificacao"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Efeito na precificação (opcional)
                </label>
                <input
                  id="est03-avaria-precificacao"
                  type="text"
                  value={pricingImpact}
                  disabled={isLocked}
                  onChange={(e) => setPricingImpact(e.target.value)}
                  placeholder="Ex.: Desconto estimado de R$ 100 se não reparada"
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                />
              </div>
            </div>
          ) : null}

          {recordKind === 'defect_update' ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="est03-avaria-vinculada"
                    className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                  >
                    Avaria original vinculada
                  </label>
                  <select
                    id="est03-avaria-vinculada"
                    value={relatedDefectId}
                    disabled={isLocked}
                    onChange={(e) => setRelatedDefectId(e.target.value)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    {defects.map((def) => (
                      <option key={def.eventId} value={def.eventId}>
                        [{DEFECT_CATEGORY_LABELS[def.currentCategory]} ·{' '}
                        {DEFECT_SEVERITY_LABELS[def.currentSeverity]}] {def.description.slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="est03-avaria-acao"
                    className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                  >
                    Ação sobre a avaria
                  </label>
                  <select
                    id="est03-avaria-acao"
                    value={resolutionAction}
                    disabled={isLocked}
                    onChange={(e) => setResolutionAction(e.target.value as DefectResolutionAction)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    <option value="resolved">Resolver avaria</option>
                    <option value="reclassified">Reclassificar avaria</option>
                  </select>
                </div>
              </div>

              {resolutionAction === 'reclassified' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="est03-reclass-tipo"
                      className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                    >
                      Novo tipo de avaria
                    </label>
                    <select
                      id="est03-reclass-tipo"
                      value={defectCategory}
                      disabled={isLocked}
                      onChange={(e) => setDefectCategory(e.target.value as DefectCategory)}
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    >
                      {(Object.keys(DEFECT_CATEGORY_LABELS) as DefectCategory[]).map((key) => (
                        <option key={key} value={key}>
                          {DEFECT_CATEGORY_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="est03-reclass-gravidade"
                      className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                    >
                      Nova gravidade
                    </label>
                    <select
                      id="est03-reclass-gravidade"
                      value={defectSeverity}
                      disabled={isLocked}
                      onChange={(e) => setDefectSeverity(e.target.value as DefectSeverity)}
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    >
                      {(Object.keys(DEFECT_SEVERITY_LABELS) as DefectSeverity[]).map((key) => (
                        <option key={key} value={key}>
                          {DEFECT_SEVERITY_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="est03-avaria-nota"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Observação / justificativa (opcional)
                </label>
                <input
                  id="est03-avaria-nota"
                  type="text"
                  value={resolutionNote}
                  disabled={isLocked}
                  onChange={(e) => setResolutionNote(e.target.value)}
                  placeholder="Ex.: Ventoinha substituída e ruído eliminado em bancada"
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                />
              </div>
            </div>
          ) : null}

          {supportsOpening ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="est03-abertura-fisica"
                    className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                  >
                    Abertura física
                  </label>
                  <select
                    id="est03-abertura-fisica"
                    value={physicalOpening}
                    disabled={isLocked}
                    onChange={(e) => setPhysicalOpening(e.target.value as PhysicalOpeningState)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    {(Object.keys(PHYSICAL_OPENING_LABELS) as PhysicalOpeningState[]).map((key) => (
                      <option key={key} value={key}>
                        {PHYSICAL_OPENING_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                {physicalOpening === 'yes' ? (
                  <>
                    <div>
                      <label
                        htmlFor="est03-abertura-motivo"
                        className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                      >
                        Motivo da abertura
                      </label>
                      <input
                        id="est03-abertura-motivo"
                        type="text"
                        value={openingReason}
                        disabled={isLocked}
                        onChange={(e) => setOpeningReason(e.target.value)}
                        placeholder="Ex.: Troca de pasta térmica"
                        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="est03-abertura-executor"
                        className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                      >
                        Executor
                      </label>
                      <input
                        id="est03-abertura-executor"
                        type="text"
                        value={openingExecutor}
                        disabled={isLocked}
                        onChange={(e) => setOpeningExecutor(e.target.value)}
                        placeholder="Ex.: Proprietário / técnico"
                        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      />
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {supportsTest ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5">
              <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Teste realizado (opcional)
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label
                    htmlFor="est03-teste-nome"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Nome do teste
                  </label>
                  <input
                    id="est03-teste-nome"
                    type="text"
                    value={testName}
                    disabled={isLocked}
                    onChange={(e) => setTestName(e.target.value)}
                    placeholder="Ex.: FurMark / 3DMark"
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="est03-teste-resultado"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Resultado do teste
                  </label>
                  <select
                    id="est03-teste-resultado"
                    value={testResult}
                    disabled={isLocked}
                    onChange={(e) => setTestResult(e.target.value as '' | InspectionResult)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    <option value="">Não informado</option>
                    {(Object.keys(INSPECTION_RESULT_LABELS) as InspectionResult[]).map((key) => (
                      <option key={key} value={key}>
                        {INSPECTION_RESULT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="est03-teste-duracao"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Duração (min)
                  </label>
                  <input
                    id="est03-teste-duracao"
                    type="text"
                    inputMode="numeric"
                    value={testDurationInput}
                    disabled={isLocked}
                    onChange={(e) => setTestDurationInput(e.target.value)}
                    placeholder="Ex.: 30"
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="est03-teste-temp"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Temperatura (°C)
                  </label>
                  <input
                    id="est03-teste-temp"
                    type="text"
                    inputMode="decimal"
                    value={testTempInput}
                    disabled={isLocked}
                    onChange={(e) => setTestTempInput(e.target.value)}
                    placeholder="Ex.: 68,5"
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="est03-garantia-limites"
                  className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                >
                  Limitações de garantia observadas (opcional)
                </label>
                <input
                  id="est03-garantia-limites"
                  type="text"
                  value={warrantyLimitations}
                  disabled={isLocked}
                  onChange={(e) => setWarrantyLimitations(e.target.value)}
                  placeholder="Ex.: Lacre do parafuso rompido para troca de pasta térmica"
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                />
              </div>
            </div>
          ) : null}

          {/* Condição física e situação operacional explícitas */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="est03-nova-condicao"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Condição física após o registro (atual: {ITEM_CONDITION_LABELS[item.condition]})
              </label>
              <select
                id="est03-nova-condicao"
                value={newCondition}
                disabled={isLocked}
                onChange={(e) => setNewCondition(e.target.value as '' | ItemCondition)}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
              >
                <option value="">Manter condição atual ({ITEM_CONDITION_LABELS[item.condition]})</option>
                {ITEM_CONDITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="est03-situacao-alvo"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Situação operacional (atual: {OPERATIONAL_STATUS_LABELS[item.operational_status]})
              </label>
              {recordKind === 'maintenance_start' ? (
                <p
                  id="est03-situacao-alvo"
                  className="mt-1 flex min-h-11 items-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm font-semibold text-[var(--hm-text)]"
                >
                  Em manutenção (permanece no estoque físico, fora do disponível)
                </p>
              ) : (
                <select
                  id="est03-situacao-alvo"
                  value={targetStatus}
                  disabled={isLocked}
                  onChange={(e) => setTargetStatus(e.target.value as '' | TechnicalTargetStatus)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)]"
                >
                  {recordKind !== 'maintenance_complete' ? (
                    <option value="">
                      Manter situação atual ({OPERATIONAL_STATUS_LABELS[item.operational_status]})
                    </option>
                  ) : null}
                  <option value="available">Disponível (estoque físico e disponível)</option>
                  <option value="pending_inspection">
                    Aguardando triagem (estoque físico, fora do disponível)
                  </option>
                  {recordKind !== 'maintenance_complete' ? (
                    <option value="in_maintenance">
                      Em manutenção (estoque físico, fora do disponível)
                    </option>
                  ) : null}
                </select>
              )}
            </div>
          </div>

          {supportsCost ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5">
              <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                Custo direto antes da venda na unidade (opcional, sem caixa, frete ou rateio)
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="est03-custo-direto"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Valor do teste ou reparo pré-venda (R$)
                  </label>
                  <input
                    id="est03-custo-direto"
                    type="text"
                    inputMode="decimal"
                    value={directCostInput}
                    disabled={isLocked}
                    onChange={(e) => setDirectCostInput(e.target.value)}
                    placeholder="Deixe vazio para sem custo ou informe 0,00 / 50,00"
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm font-semibold text-[var(--hm-text)] tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="est03-custo-descricao"
                    className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                  >
                    Descrição do gasto direto (opcional)
                  </label>
                  <input
                    id="est03-custo-descricao"
                    type="text"
                    value={costDescription}
                    disabled={isLocked}
                    onChange={(e) => setCostDescription(e.target.value)}
                    placeholder="Ex.: Pasta térmica e limpeza técnica"
                    className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  />
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2.5">
            <button
              type="submit"
              disabled={isLocked}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
            >
              Revisar registro
            </button>
            <button
              type="button"
              disabled={isLocked}
              onClick={onClose}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          {isReviewOutdated ? (
            <div
              role="alert"
              className="hm-badge-attention flex flex-col gap-2.5 rounded-xl p-3.5 text-sm"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">
                    Revisão desatualizada — nova conferência obrigatória
                  </p>
                  <p className="mt-0.5">
                    Esta unidade mudou após você abrir a revisão (versão revisada v
                    {reviewSnapshot.expectedVersion}, versão atual v{item.version}). Nenhuma
                    sobrescrita foi aplicada.
                  </p>
                </div>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setReviewSnapshot(null)
                    setError(null)
                    setNotice(null)
                  }}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                >
                  <RefreshIcon className="h-4 w-4 shrink-0" />
                  <span>Revisar novamente com os dados atuais</span>
                </button>
              </div>
            </div>
          ) : null}

          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="hm-surface-subtle rounded-xl p-3.5">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Tipo e data</dt>
              <dd className="mt-1 text-sm font-bold text-[var(--hm-text)]">
                {TECHNICAL_RECORD_KIND_LABELS[reviewSnapshot.payload.recordKind]}
              </dd>
              <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                {formatIsoDatePtBr(reviewSnapshot.payload.businessDate)}
              </p>
            </div>

            <div className="hm-surface-subtle rounded-xl p-3.5">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                Situação operacional
              </dt>
              <dd className="mt-1 text-sm font-bold text-[var(--hm-text)]">
                {reviewSnapshot.payload.targetStatus &&
                reviewSnapshot.payload.targetStatus !== reviewSnapshot.previousStatus
                  ? `${OPERATIONAL_STATUS_LABELS[reviewSnapshot.previousStatus]} → ${OPERATIONAL_STATUS_LABELS[reviewSnapshot.payload.targetStatus]}`
                  : `${OPERATIONAL_STATUS_LABELS[reviewSnapshot.previousStatus]} (mantida)`}
              </dd>
            </div>

            <div className="hm-surface-subtle rounded-xl p-3.5">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Condição física</dt>
              <dd className="mt-1 text-sm font-bold text-[var(--hm-text)]">
                {reviewSnapshot.payload.newCondition &&
                reviewSnapshot.payload.newCondition !== reviewSnapshot.previousCondition
                  ? `${ITEM_CONDITION_LABELS[reviewSnapshot.previousCondition]} → ${ITEM_CONDITION_LABELS[reviewSnapshot.payload.newCondition]}`
                  : `${ITEM_CONDITION_LABELS[reviewSnapshot.previousCondition]} (mantida)`}
              </dd>
            </div>

            <div className="hm-surface-subtle rounded-xl p-3.5">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                Custo direto pré-venda
              </dt>
              <dd className="mt-1 text-sm font-bold text-[var(--hm-text)] tabular-nums">
                {reviewSnapshot.payload.directCostCents === null ||
                reviewSnapshot.payload.directCostCents === undefined
                  ? 'Sem custo'
                  : formatBrlCents(reviewSnapshot.payload.directCostCents)}
              </dd>
              <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                {reviewSnapshot.payload.directCostCents === 0
                  ? 'Zero declarado'
                  : projectedTotalCostCents !== null
                    ? `Total após confirmar: ${formatBrlCents(projectedTotalCostCents)}`
                    : 'Total da unidade permanece indisponível (base de compra ausente)'}
              </p>
            </div>
          </dl>

          <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
            Conferência: unidade <span className="font-mono">{item.sku}</span> (versão revisada v
            {reviewSnapshot.expectedVersion}) · Resumo:{' '}
            <strong className="text-[var(--hm-text)]">{reviewSnapshot.payload.summary}</strong>.
            {reviewSnapshot.payload.recordKind === 'defect_update'
              ? ` Ação: ${DEFECT_RESOLUTION_LABELS[reviewSnapshot.payload.details?.resolution_action as DefectResolutionAction]}.`
              : ''}{' '}
            O custo atribuído da compra (
            <strong>
              {formatBrlCents(reviewSnapshot.allocatedCostCents, 'Pendente / desconhecido')}
            </strong>
            ) permanece intacto e nenhum lançamento de caixa será criado.
          </p>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={submitting || checking || abandoning || isReviewOutdated}
              onClick={() => void handleConfirm()}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              {submitting
                ? 'Confirmando no servidor...'
                : lockedSubmission
                  ? 'Reenviar mesma confirmação'
                  : 'Confirmar registro'}
            </button>

            {lockedSubmission ? (
              <>
                <button
                  type="button"
                  disabled={submitting || checking || abandoning}
                  onClick={() => void handleVerifyPending()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshIcon className="h-4 w-4 shrink-0" />
                  <span>
                    {checking ? 'Verificando no servidor...' : 'Verificar se já foi confirmada'}
                  </span>
                </button>
                <CancelAttemptButton
                  disabled={submitting || checking || abandoning}
                  onConfirm={() => void handleAbandonPending()}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  {abandoning
                    ? 'Cancelando no servidor...'
                    : 'Cancelar tentativa anterior no servidor'}
                </CancelAttemptButton>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setReviewSnapshot(null)
                    setError(null)
                  }}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                >
                  Voltar e editar
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text-secondary)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                >
                  Cancelar
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
