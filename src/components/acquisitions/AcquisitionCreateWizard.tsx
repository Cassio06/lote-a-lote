import { ConfirmDialog } from '../ui/ConfirmDialog'
import { DataTable } from '../ui/DataTable'
import { PageHeader } from '../layout/PageHeader'
import { AcquisitionProvenanceFields, type SupplierChoice } from './AcquisitionProvenance'
import type { SupplierUI } from './useSupplierOperations'
import { QuickAcquisitionForm } from './QuickAcquisitionForm'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import './acquisitionTables.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  clearAllPendingCommandMarkers,
  clearPendingCommandMarker,
  savePendingCommandMarker,
} from '../../acquisitions/pendingCommandStorage'
import {
  isUncertainOutcomeCode,
  type AcquisitionPaymentSetup,
  type AcquisitionsService,
  type CreateAcquisitionInput,
  type CreateAcquisitionItemInput,
  type CreateAcquisitionResult,
  type InitialObligationSetupMode,
} from '../../acquisitions/types'
import {
  ACQUISITION_TYPE_LABELS,
  ACQUISITION_TYPE_OPTIONS,
  ITEM_CATEGORY_SUGGESTIONS,
  ITEM_CONDITION_LABELS,
  ITEM_CONDITION_OPTIONS,
  allocateCostProportional,
  formatBrlCents,
  formatIsoDatePtBr,
  generateIdempotencyKey,
  getTodayIsoDate,
  parseBrlInputToCents,
  parsePositiveWeightInput,
  summarizeManualAllocation,
  type AcquisitionAllocationMode,
} from '../../domain/acquisitions'
import {
  FREIGHT_MODE_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  computeDistributableBaseCents,
  type FreightMode,
  type PaymentMethod,
} from '../../domain/finance'
import {
  parseMoneyCents,
  type AcquisitionType,
  type ItemCondition,
  type MoneyCents,
} from '../../domain/contracts'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  CopyIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from '../Icons'

interface DraftUnit {
  readonly localId: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly sku: string
  readonly brand: string
  readonly model: string
  readonly serialNumber: string
  readonly notes: string
  readonly manualCostInput: string
  readonly weightInput: string
}

interface LockedUncertainSubmission {
  readonly payload: CreateAcquisitionInput
  readonly errorMessage: string
}

interface AcquisitionCreateWizardProps {
  readonly quick?: boolean
  readonly supplierUI?: SupplierUI
  readonly userId: string
  readonly companyId: string
  readonly service: AcquisitionsService
  readonly onCancel: () => void
  readonly onCreated: (result: CreateAcquisitionResult, customBanner?: string) => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

type WizardStep = 1 | 2 | 3

interface StepError {
  readonly message: string
  readonly field?: string
}

let draftUnitCounter = 1
function createEmptyUnit(overrides: Partial<Omit<DraftUnit, 'localId'>> = {}): DraftUnit {
  const localId = `unit-${draftUnitCounter}`
  draftUnitCounter += 1
  return {
    localId,
    title: '',
    category: '',
    condition: 'used',
    sku: '',
    brand: '',
    model: '',
    serialNumber: '',
    notes: '',
    manualCostInput: '',
    weightInput: '1',
    ...overrides,
  }
}

export function AcquisitionCreateWizard({
  quick = false,
  userId,
  companyId,
  service,
  supplierUI,
  onCancel,
  onCreated,
  onSessionExpired,
  onPendingMarkerChanged,
}: AcquisitionCreateWizardProps) {
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const [step, setStep] = useState<WizardStep>(1)
  const [acquisitionType, setAcquisitionType] = useState<AcquisitionType>('lot')
  const [title, setTitle] = useState('')
  const [competenceDate, setCompetenceDate] = useState(() => getTodayIsoDate())
  const [isUnknownCost, setIsUnknownCost] = useState(false)
  const [contractedAmountInput, setContractedAmountInput] = useState('')
  const [directFreightInput, setDirectFreightInput] = useState('')
  const [freightModeChoice, setFreightModeChoice] = useState<'additional' | 'included'>('additional')
  const [supplierPaymentMode, setSupplierPaymentMode] = useState<InitialObligationSetupMode>('none')
  const [supplierDueDate, setSupplierDueDate] = useState('')
  const [supplierPaymentDate, setSupplierPaymentDate] = useState(() => getTodayIsoDate())
  const [supplierPaidInput, setSupplierPaidInput] = useState('')
  const [supplierPaymentMethod, setSupplierPaymentMethod] = useState<PaymentMethod | ''>('pix')
  const [supplierCounterparty, setSupplierCounterparty] = useState('')
  const [supplier, setSupplier] = useState<SupplierChoice | null>(null)
  const [provenance, setProvenance] = useState('')
  const [separateFreightObligation, setSeparateFreightObligation] = useState(false)
  const [freightPaymentMode, setFreightPaymentMode] = useState<'open' | 'paid_now'>('open')
  const [freightDueDate, setFreightDueDate] = useState('')
  const [freightPaymentDate, setFreightPaymentDate] = useState(() => getTodayIsoDate())
  const [freightPaymentMethod, setFreightPaymentMethod] = useState<PaymentMethod | ''>('pix')
  const [freightCounterparty, setFreightCounterparty] = useState('')
  const [notes, setNotes] = useState('')
  const [allocationMode, setAllocationMode] = useState<'manual' | 'proportional' | 'pending'>(
    'proportional',
  )
  const [units, setUnits] = useState<readonly DraftUnit[]>(() => [createEmptyUnit()])
  const [stepError, setStepError] = useState<StepError | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [reconciliationNotice, setReconciliationNotice] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submitInFlight = useRef(false)
  const [checkingServer, setCheckingServer] = useState(false)
  const [abandoningServer, setAbandoningServer] = useState(false)
  const [lockedSubmission, setLockedSubmission] = useState<LockedUncertainSubmission | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey('est01-acq'),
  )

  useEffect(() => {
    document.getElementById(`titulo-passo-${step}`)?.focus()
  }, [step])

  // A compra rápida substitui a lista: o foco vem para o título dela.
  const quickHeadingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (quick) quickHeadingRef.current?.focus() }, [quick])

  useEffect(() => {
    if (stepError?.field) document.getElementById(stepError.field)?.focus()
  }, [stepError])

  // Compra de 1 peça: ela recebe o custo todo, então não há modo de divisão nem peso a escolher.
  // O modo e o peso digitados continuam guardados e voltam se a compra passar para 2 ou mais peças.
  const isSingleUnit = units.length === 1
  const effectiveAllocationMode: AcquisitionAllocationMode = isUnknownCost
    ? 'unknown_cost'
    : isSingleUnit
      ? 'proportional'
      : allocationMode

  const isEditingLocked =
    lockedSubmission !== null || submitting || checkingServer || abandoningServer

  function rotateIdempotencyKey() {
    if (lockedSubmission !== null) {
      return
    }
    setIdempotencyKey(generateIdempotencyKey('est01-acq'))
    setSubmitError(null)
    setReconciliationNotice(null)
  }

  const parsedContractedAmount = useMemo(() => {
    if (isUnknownCost) {
      return { ok: true as const, value: null as MoneyCents | null }
    }
    return parseBrlInputToCents(contractedAmountInput)
  }, [contractedAmountInput, isUnknownCost])

  const parsedDirectFreight = useMemo(
    () => parseBrlInputToCents(directFreightInput),
    [directFreightInput],
  )

  const effectiveFreightMode: FreightMode = useMemo(() => {
    if (!parsedDirectFreight.ok || parsedDirectFreight.value === null) {
      return 'not_declared'
    }
    return freightModeChoice
  }, [freightModeChoice, parsedDirectFreight])

  const distributableBaseEval = useMemo(() => {
    if (isUnknownCost) {
      return { ok: true as const, value: null as MoneyCents | null }
    }
    if (!parsedContractedAmount.ok || parsedContractedAmount.value === null) {
      return { ok: true as const, value: null as MoneyCents | null }
    }
    if (!parsedDirectFreight.ok) {
      return { ok: false as const, error: parsedDirectFreight.error }
    }
    if (
      effectiveFreightMode === 'included' &&
      parsedDirectFreight.value !== null &&
      parsedDirectFreight.value > parsedContractedAmount.value
    ) {
      return {
        ok: false as const,
        error: 'O frete incluído não pode ser maior que o valor contratado dos produtos.',
      }
    }
    try {
      const value = computeDistributableBaseCents(
        parsedContractedAmount.value,
        parsedDirectFreight.value,
        effectiveFreightMode,
      )
      return { ok: true as const, value }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'O valor a dividir está fora da faixa segura.',
      }
    }
  }, [effectiveFreightMode, isUnknownCost, parsedContractedAmount, parsedDirectFreight])

  const distributableBaseCents = distributableBaseEval.ok ? distributableBaseEval.value : null

  const canSeparateFreightObligation =
    !isUnknownCost &&
    effectiveFreightMode === 'additional' &&
    parsedDirectFreight.ok &&
    parsedDirectFreight.value !== null &&
    parsedDirectFreight.value > 0

  const proportionalEvaluation = useMemo(() => {
    if (effectiveAllocationMode !== 'proportional' || distributableBaseCents === null) {
      return {
        valid: false as const,
        costs: [] as readonly (MoneyCents | null)[],
        errors: [] as (string | null)[],
      }
    }

    const weights: number[] = []
    const errors: (string | null)[] = []
    let allValid = true

    for (const unit of units) {
      const parsedWeight = isSingleUnit
        ? ({ ok: true, value: 1 } as const)
        : parsePositiveWeightInput(unit.weightInput)
      if (!parsedWeight.ok) {
        allValid = false
        errors.push(parsedWeight.error)
      } else {
        weights.push(parsedWeight.value)
        errors.push(null)
      }
    }

    if (!allValid || weights.length !== units.length) {
      return {
        valid: false as const,
        costs: units.map(() => null),
        errors,
      }
    }

    const allocated = allocateCostProportional(distributableBaseCents, weights)
    return {
      valid: true as const,
      costs: allocated,
      weights,
      errors,
    }
  }, [distributableBaseCents, effectiveAllocationMode, isSingleUnit, units])

  const manualEvaluation = useMemo(() => {
    if (effectiveAllocationMode !== 'manual' || distributableBaseCents === null) {
      return null
    }

    const costs: (MoneyCents | null)[] = []
    const errors: (string | null)[] = []
    let hasParseError = false

    for (const unit of units) {
      const parsed = parseBrlInputToCents(unit.manualCostInput)
      if (!parsed.ok) {
        hasParseError = true
        errors.push(parsed.error)
        costs.push(null)
      } else if (parsed.value === null) {
        errors.push('Informe o custo desta unidade (use 0,00 se for zero).')
        costs.push(null)
      } else {
        errors.push(null)
        costs.push(parsed.value)
      }
    }

    const summary = summarizeManualAllocation(distributableBaseCents, costs)
    return {
      costs,
      errors,
      hasParseError,
      summary,
    }
  }, [distributableBaseCents, effectiveAllocationMode, units])

  function handleTypeChange(nextType: AcquisitionType) {
    if (isEditingLocked) return
    rotateIdempotencyKey()
    setAcquisitionType(nextType)
    setStepError(null)
    if (nextType === 'single_item' && units.length > 1) {
      setUnits((prev) => [prev[0]!])
    }
  }

  function handleUpdateUnit(localId: string, patch: Partial<Omit<DraftUnit, 'localId'>>) {
    if (isEditingLocked) return
    rotateIdempotencyKey()
    setStepError(null)
    setUnits((prev) =>
      prev.map((unit) => (unit.localId === localId ? { ...unit, ...patch } : unit)),
    )
  }

  function handleAddUnit() {
    if (isEditingLocked || acquisitionType === 'single_item') {
      return
    }
    rotateIdempotencyKey()
    setStepError(null)
    setUnits((prev) => [...prev, createEmptyUnit()])
  }

  function handleDuplicateUnit(source: DraftUnit) {
    if (isEditingLocked || acquisitionType === 'single_item') {
      return
    }
    rotateIdempotencyKey()
    setStepError(null)
    setUnits((prev) => [
      ...prev,
      createEmptyUnit({
        title: source.title,
        category: source.category,
        condition: source.condition,
        // Limpa SKU customizado ao duplicar para evitar colisão em componentes idênticos.
        sku: '',
        brand: source.brand,
        model: source.model,
        serialNumber: '',
        notes: source.notes,
        manualCostInput: source.manualCostInput,
        weightInput: source.weightInput,
      }),
    ])
  }

  function handleRemoveUnit(localId: string) {
    if (isEditingLocked || units.length <= 1) {
      return
    }
    rotateIdempotencyKey()
    setStepError(null)
    setUnits((prev) => prev.filter((unit) => unit.localId !== localId))
  }

  function errorProps(field: string, hint?: string) {
    const invalid = stepError?.field === field
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? [hint, 'acq-field-error'].filter(Boolean).join(' ') : hint,
    }
  }

  function fieldError(field: string) {
    return stepError?.field === field ? (
      <p id="acq-field-error" role="alert" className="text-sm text-[var(--hm-attention)]">
        {stepError.message}
      </p>
    ) : null
  }

  function validateStep1(): StepError | null {
    if (title.trim().length === 0) {
      return { message: 'Informe o nome da compra, por exemplo "Lote de 4 pentes de memória".', field: 'acq-title' }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(competenceDate)) {
      return { message: 'Informe a data de referência da compra.', field: 'acq-date' }
    }
    if (!isUnknownCost) {
      if (!parsedContractedAmount.ok) {
        return { message: parsedContractedAmount.error, field: 'acq-amount' }
      }
      if (parsedContractedAmount.value === null) {
        return { message: 'Informe o valor contratado (use 0,00 se a compra foi de graça) ou marque "Custo de aquisição desconhecido".', field: 'acq-amount' }
      }
    }
    if (!parsedDirectFreight.ok) {
      return { message: parsedDirectFreight.error, field: 'acq-freight' }
    }
    if (!distributableBaseEval.ok) {
      return { message: distributableBaseEval.error, field: 'acq-freight' }
    }

    if (!isUnknownCost && supplierPaymentMode !== 'none') {
      const supplierTargetCents =
        canSeparateFreightObligation && separateFreightObligation
          ? parsedContractedAmount.ok
            ? parsedContractedAmount.value
            : null
          : distributableBaseCents
      if (!supplierTargetCents || supplierTargetCents <= 0) {
        return {
          message: 'Só é possível abrir obrigação financeira ao fornecedor quando o valor devido for maior que zero.',
          field: distributableBaseCents === 0 ? 'acq-amount' : 'acq-supplier-pay-mode',
        }
      }
      if (supplierPaymentMode === 'paid_now' || supplierPaymentMode === 'partial_now') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(supplierPaymentDate)) {
          return { message: 'Informe a data efetiva do pagamento ao fornecedor.', field: 'acq-supplier-pay-date' }
        }
      }
      if (supplierPaymentMode === 'partial_now') {
        const parsedPaid = parseBrlInputToCents(supplierPaidInput)
        if (!parsedPaid.ok || parsedPaid.value === null || parsedPaid.value <= 0) {
          return { message: 'Informe um valor positivo para o pagamento parcial inicial ao fornecedor.', field: 'acq-supplier-paid' }
        }
        if (parsedPaid.value >= supplierTargetCents) {
          return { message: 'Para quitar integralmente agora, selecione "Pago à vista (confirmado)".', field: 'acq-supplier-paid' }
        }
      }
    }

    if (canSeparateFreightObligation && separateFreightObligation && freightPaymentMode === 'paid_now') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(freightPaymentDate)) {
        return { message: 'Informe a data efetiva do pagamento do frete a terceiro.', field: 'acq-freight-pay-date' }
      }
    }

    return null
  }

  function validateStep2(): StepError | null {
    if (units.length < 1) {
      return { message: 'Adicione ao menos uma unidade física.' }
    }
    if (acquisitionType === 'single_item' && units.length !== 1) {
      return { message: 'Peça avulsa deve registrar exatamente 1 unidade física.' }
    }

    const seenSkus = new Set<string>()
    for (let index = 0; index < units.length; index += 1) {
      const unit = units[index]!
      const position = index + 1
      if (unit.title.trim().length === 0) {
        return { message: `Informe o nome ou identificação da unidade #${position}.`, field: `unit-title-${unit.localId}` }
      }
      if (unit.category.trim().length === 0) {
        return { message: `Informe a categoria da unidade #${position}. Escolha uma da lista ou escreva a sua (por exemplo, GPU ou Memória RAM).`, field: `unit-category-${unit.localId}` }
      }
      const trimmedSku = unit.sku.trim()
      if (trimmedSku.length > 64) {
        return { message: `O SKU da unidade #${position} não pode ultrapassar 64 caracteres.`, field: `unit-sku-${unit.localId}` }
      }
      if (trimmedSku.length > 0) {
        const lowerSku = trimmedSku.toLowerCase()
        if (seenSkus.has(lowerSku)) {
          return { message: `O SKU "${trimmedSku}" está repetido na unidade #${position}. Use SKUs distintos ou deixe em branco para geração automática.`, field: `unit-sku-${unit.localId}` }
        }
        seenSkus.add(lowerSku)
      }
    }

    if (effectiveAllocationMode === 'manual') {
      if (!manualEvaluation) {
        return { message: 'Volte ao passo 1 e confira o valor contratado.' }
      }
      if (manualEvaluation.hasParseError || manualEvaluation.summary.hasMissingItems) {
        return { message: 'Preencha o custo em reais (0,00 ou maior) de cada unidade.' }
      }
      if (!manualEvaluation.summary.matchesContracted) {
        const diff = manualEvaluation.summary.differenceCents
        return {
          message: diff > 0
            ? `A soma da alocação manual ainda está ${formatBrlCents(parseMoneyCents(diff))} abaixo do valor a dividir.`
            : `A soma da alocação manual passou do valor a dividir em ${formatBrlCents(parseMoneyCents(Math.abs(diff)))}.`,
        }
      }
    }

    if (effectiveAllocationMode === 'proportional') {
      if (!proportionalEvaluation.valid) {
        return { message: 'Informe um peso maior que zero para todas as unidades.' }
      }
    }

    return null
  }

  function handleNextFromStep1() {
    const error = validateStep1()
    if (error) {
      setStepError(error)
      return
    }
    setStepError(null)
    setStep(2)
  }

  function handleNextFromStep2() {
    const error = validateStep2()
    if (error) {
      setStepError(error)
      return
    }
    setStepError(null)
    setSubmitError(null)
    setStep(3)
  }

  function buildPayload(): CreateAcquisitionInput | null {
    const error1 = validateStep1()
    const error2 = validateStep2()
    if (error1 || error2) {
      setSubmitError(error1?.message ?? error2?.message ?? null)
      return null
    }

    const contractedAmountCents = isUnknownCost
      ? null
      : parsedContractedAmount.ok
        ? parsedContractedAmount.value
        : null

    const items: CreateAcquisitionItemInput[] = units.map((unit, index) => {
      let allocatedCost: MoneyCents | null = null
      let weight: number | null = null

      if (effectiveAllocationMode === 'manual' && manualEvaluation) {
        allocatedCost = manualEvaluation.costs[index] ?? null
      } else if (effectiveAllocationMode === 'proportional' && proportionalEvaluation.valid) {
        weight = proportionalEvaluation.weights[index] ?? null
      }

      return {
        title: unit.title.trim(),
        category: unit.category.trim(),
        sku: unit.sku.trim() || null,
        brand: unit.brand.trim() || null,
        model: unit.model.trim() || null,
        serial_number: unit.serialNumber.trim() || null,
        condition: unit.condition,
        notes: unit.notes.trim() || null,
        allocated_cost_cents: allocatedCost,
        allocation_weight: weight,
      }
    })

    const directFreightCents = parsedDirectFreight.ok ? parsedDirectFreight.value : null
    let paymentSetup: AcquisitionPaymentSetup | undefined

    if (!isUnknownCost && (supplierPaymentMode !== 'none' || (canSeparateFreightObligation && separateFreightObligation))) {
      const separateFreight = canSeparateFreightObligation && separateFreightObligation
      const supplierParsedPaid =
        supplierPaymentMode === 'partial_now' ? parseBrlInputToCents(supplierPaidInput) : null
      paymentSetup = {
        supplier:
          supplierPaymentMode !== 'none'
            ? {
                mode: supplierPaymentMode,
                amount_cents: separateFreight ? contractedAmountCents : distributableBaseCents,
                due_date: supplierDueDate.trim() || null,
                payment_date:
                  supplierPaymentMode === 'paid_now' || supplierPaymentMode === 'partial_now'
                    ? supplierPaymentDate
                    : null,
                paid_amount_cents:
                  supplierPaymentMode === 'partial_now' && supplierParsedPaid?.ok
                    ? supplierParsedPaid.value
                    : null,
                payment_method: supplierPaymentMethod || null,
                counterparty_name: supplierCounterparty.trim() || null,
              }
            : null,
        freight: separateFreight
          ? {
              mode: freightPaymentMode,
              due_date: freightDueDate.trim() || null,
              payment_date: freightPaymentMode === 'paid_now' ? freightPaymentDate : null,
              payment_method: freightPaymentMethod || null,
              counterparty_name: freightCounterparty.trim() || null,
            }
          : null,
      }
    }

    return {
      companyId,
      idempotencyKey,
      acquisitionType,
      title: title.trim(),
      competenceDate,
      contractedAmountCents,
      ...(directFreightCents !== null
        ? { directFreightCents, freightMode: effectiveFreightMode }
        : {}),
      ...(paymentSetup ? { paymentSetup } : {}),
      allocationMode: effectiveAllocationMode,
      ...(supplier ? { supplierId: supplier.id } : {}),
      ...(provenance.trim() ? { provenanceNote: provenance.trim() } : {}),
      notes: notes.trim() || null,
      items,
    }
  }

  function hasFinancialPaymentSetup(setup: AcquisitionPaymentSetup | null | undefined): boolean {
    if (!setup) {
      return false
    }
    const supplierActive = setup.supplier !== null && setup.supplier !== undefined && setup.supplier.mode !== 'none'
    const freightActive = setup.freight !== null && setup.freight !== undefined && setup.freight.mode !== 'none'
    return supplierActive || freightActive
  }

  async function submitPayload(payload: CreateAcquisitionInput) {
    if (submitInFlight.current) return
    setSubmitError(null)
    setReconciliationNotice(null)

    const saved = savePendingCommandMarker(userId, companyId, {
      commandType: 'create_acquisition_with_items',
      idempotencyKey: payload.idempotencyKey,
      startedAt: new Date().toISOString(),
    })

    if (!saved && hasFinancialPaymentSetup(payload.paymentSetup)) {
      setSubmitError(
        'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. A compra com obrigação ou pagamento inicial não foi enviada ao servidor. Libere o armazenamento de sessão e tente confirmar novamente.',
      )
      return
    }

    onPendingMarkerChanged?.()
    submitInFlight.current = true
    setSubmitting(true)

    const result = await service.createAcquisition(payload).finally(() => {
      submitInFlight.current = false
      setSubmitting(false)
    })

    if (!result.ok) {
      if (result.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }

      if (isUncertainOutcomeCode(result.code)) {
        // Resultado incerto: trava edição até reconciliar ou reenviar o mesmo conteúdo com a mesma chave.
        setLockedSubmission({
          payload,
          errorMessage: result.message,
        })
        setSubmitError(result.message)
        return
      }

      // Rejeição definitiva confirmada pelo servidor: libera marcador e mantém edição disponível.
      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setSubmitError(result.message)
      return
    }

    clearPendingCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)
    onCreated(result.data)
  }

  async function handleConfirmSubmit() {
    if (lockedSubmission) {
      await submitPayload(lockedSubmission.payload)
      return
    }
    const payload = buildPayload()
    if (!payload) {
      return
    }
    await submitPayload(payload)
  }

  async function handleVerifyOnServer() {
    if (!lockedSubmission || !service.checkIdempotentCommandResult) {
      return
    }

    setCheckingServer(true)
    setSubmitError(null)
    setReconciliationNotice(null)

    const checkRes = await service.checkIdempotentCommandResult(
      companyId,
      'create_acquisition_with_items',
      lockedSubmission.payload.idempotencyKey,
    )

    setCheckingServer(false)

    if (!checkRes.ok) {
      if (checkRes.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setSubmitError(checkRes.message)
      return
    }

    if (
      checkRes.data.status === 'completed' &&
      checkRes.data.commandType === 'create_acquisition_with_items'
    ) {
      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      onCreated(
        checkRes.data.result,
        'A confirmação anterior já havia sido gravada no banco (resposta recuperada com segurança, sem duplicação).',
      )
      return
    }

    if (checkRes.data.status === 'abandoned') {
      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedSubmission(null)
      setIdempotencyKey(generateIdempotencyKey('est01-acq'))
      setSubmitError(null)
      setReconciliationNotice(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode editar os dados e confirmar com uma nova chave.',
      )
      return
    }

    if (checkRes.data.status === 'in_progress') {
      // Transação original ainda em andamento no banco: mantém trava e marcador intactos.
      setSubmitError(
        'A confirmação original ainda está em processamento no servidor. Aguarde instantes e clique novamente em "Verificar se já foi gravada".',
      )
      return
    }

    // Recibo ausente ('not_found') NÃO é rejeição definitiva (tentativa pode estar atrasada).
    // Mantém trava e marcador intactos até recuperar, reenviar a mesma chave ou cancelar no servidor.
    setSubmitError(
      'Nenhum recibo confirmado até o momento — a tentativa original pode ainda estar em trânsito. Verifique novamente, reenvie exatamente a mesma confirmação ou cancele definitivamente a tentativa anterior no servidor para liberar edição.',
    )
  }

  async function handleAbandonOnServer() {
    if (!lockedSubmission || !service.abandonIdempotentCommand) {
      return
    }

    setAbandoningServer(true)
    setSubmitError(null)
    setReconciliationNotice(null)

    const abandonRes = await service.abandonIdempotentCommand(
      companyId,
      'create_acquisition_with_items',
      lockedSubmission.payload.idempotencyKey,
    )

    setAbandoningServer(false)

    if (!abandonRes.ok) {
      if (abandonRes.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setSubmitError(abandonRes.message)
      return
    }

    clearPendingCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedSubmission(null)

    if (
      abandonRes.data.outcome === 'completed' &&
      abandonRes.data.commandType === 'create_acquisition_with_items'
    ) {
      onCreated(
        abandonRes.data.result,
        'A confirmação original concluiu no servidor antes do cancelamento — compra recuperada com segurança, sem duplicação.',
      )
      return
    }

    // Tombstone registrado no servidor: gera nova chave limpa e desbloqueia edição com garantia contra chegada atrasada.
    setIdempotencyKey(generateIdempotencyKey('est01-acq'))
    setSubmitError(null)
    setReconciliationNotice(
      'Tentativa anterior cancelada definitivamente no servidor (qualquer chegada atrasada será bloqueada). Você já pode editar os dados ou confirmar novamente.',
    )
  }

  const reviewCosts: readonly (MoneyCents | null)[] = useMemo(() => {
    if (effectiveAllocationMode === 'manual' && manualEvaluation) {
      return manualEvaluation.costs
    }
    if (effectiveAllocationMode === 'proportional' && proportionalEvaluation.valid) {
      return proportionalEvaluation.costs
    }
    return units.map(() => null)
  }, [effectiveAllocationMode, manualEvaluation, proportionalEvaluation, units])

  const reviewAllocatedTotalCents: MoneyCents | null = useMemo(() => {
    if (effectiveAllocationMode === 'manual' && manualEvaluation?.summary.matchesContracted) {
      return manualEvaluation.summary.allocatedSumCents
    }
    if (
      effectiveAllocationMode === 'proportional' &&
      proportionalEvaluation.valid &&
      distributableBaseCents !== null
    ) {
      return distributableBaseCents
    }
    return null
  }, [distributableBaseCents, effectiveAllocationMode, manualEvaluation, proportionalEvaluation])

  const stepLabels: readonly { readonly id: WizardStep; readonly title: string }[] = [
    { id: 1, title: 'Dados da compra' },
    { id: 2, title: 'Unidades e alocação' },
    { id: 3, title: 'Revisão e confirmação' },
  ]

  if (quick) return (
    <div className="grid min-w-0 gap-4">
      <PageHeader title="Compra rápida" headingRef={quickHeadingRef} actions={
        <button type="button" className={SECONDARY_BUTTON} onClick={onCancel}
          disabled={submitting || checkingServer || abandoningServer}>Voltar às compras</button>
      } />
      <QuickAcquisitionForm companyId={companyId} supplierUI={supplierUI} locked={isEditingLocked}
        saving={submitting} serverError={submitError} onSave={payload => void submitPayload(payload)}
        recovery={lockedSubmission ? <div className="flex flex-wrap gap-2">
          {service.checkIdempotentCommandResult && <button type="button" className={SECONDARY_BUTTON}
            disabled={submitting || checkingServer || abandoningServer} onClick={() => void handleVerifyOnServer()}>
            {checkingServer ? 'Verificando…' : 'Verificar se já foi gravada'}
          </button>}
          <button type="button" className={SECONDARY_BUTTON}
            disabled={submitting || checkingServer || abandoningServer} onClick={() => void handleConfirmSubmit()}>
            Reenviar mesma confirmação
          </button>
          {service.abandonIdempotentCommand && <button type="button" className={SECONDARY_BUTTON}
            disabled={submitting || checkingServer || abandoningServer} onClick={() => setConfirmation(true)}>
            Cancelar tentativa anterior
          </button>}
        </div> : reconciliationNotice && <p role="status">{reconciliationNotice}</p>} />
      <ConfirmDialog open={confirmation} title="Cancelar esta tentativa?"
        description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
        confirmLabel="Confirmar cancelamento" cancelLabel="Voltar" tone="danger"
        onConfirm={() => { setConfirmation(false); void handleAbandonOnServer() }}
        onCancel={() => setConfirmation(false)} />
    </div>
  )

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title="Nova aquisição"
        context="Cadastro de compra e unidades físicas."
        actions={
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hm-control-border)] px-4 py-2 text-sm font-semibold hover:bg-[var(--hm-surface-elevated)]"
          >
            <ArrowLeftIcon className="h-4 w-4 shrink-0" />
            <span>Voltar às aquisições</span>
          </button>
        }
      />

      {/* Indicador de passos */}
      <nav aria-label="Etapas do cadastro de aquisição" className="hm-surface rounded-2xl p-3 sm:p-4">
        <ol className="grid grid-cols-3 gap-2">
          {stepLabels.map((item) => {
            const isActive = step === item.id
            const isCompleted = step > item.id
            return (
              <li
                key={item.id}
                aria-current={isActive ? 'step' : undefined}
                className={[
                  'flex min-w-0 flex-col items-start gap-2 rounded-xl p-2 text-xs font-semibold sm:flex-row sm:items-center sm:px-4 sm:py-3 sm:text-sm',
                  isActive
                    ? 'bg-[var(--hm-action)] text-[var(--hm-action-text)]'
                    : isCompleted
                      ? 'hm-badge-gain'
                      : 'hm-surface-subtle text-[var(--hm-text-secondary)]',
                ].join(' ')}
              >
                {isCompleted ? (
                  <>
                    <CheckCircleIcon className="size-5 shrink-0" />
                    <span className="sr-only">Concluída</span>
                  </>
                ) : (
                  <span
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px] font-bold"
                    aria-hidden="true"
                  >
                    {item.id}
                  </span>
                )}
                <span>{item.title}</span>
              </li>
            )
          })}
        </ol>
      </nav>

      {stepError && !stepError.field ? (
        <div
          role="alert"
          className="hm-badge-attention flex items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed"
        >
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{stepError.message}</span>
        </div>
      ) : null}

      {/* PASSO 1 */}
      {step === 1 ? (
        <section
          aria-labelledby="titulo-passo-1"
          className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6"
        >
          <div>
            <h2 id="titulo-passo-1" tabIndex={-1} className="text-xl leading-tight font-semibold">
              Nova aquisição — Dados da compra
            </h2>
            <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
              Informe o tipo, o nome da compra, a data, o valor contratado dos produtos, o frete
              (quando houver) e, se quiser, como foi o pagamento.
            </p>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-semibold text-[var(--hm-text)]">Tipo de aquisição</legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {ACQUISITION_TYPE_OPTIONS.map((option) => {
                const selected = acquisitionType === option.value
                return (
                  <label
                    key={option.value}
                    className={[
                      'flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors',
                      selected
                        ? 'border-[var(--hm-action)] bg-[var(--hm-action-soft)]'
                        : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] hover:border-[var(--hm-border-strong)]',
                    ].join(' ')}
                  >
                    <input
                      type="radio"
                      name="acquisition-type"
                      value={option.value}
                      checked={selected}
                      onChange={() => handleTypeChange(option.value)}
                      className="mt-1 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[var(--hm-text)]">
                        {option.label}
                      </span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                        {option.description}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="acq-title" className="text-sm font-semibold text-[var(--hm-text)]">
                Nome da compra
              </label>
              <input
                id="acq-title"
                {...errorProps('acq-title')}
                type="text"
                required
                maxLength={160}
                value={title}
                onChange={(event) => {
                  rotateIdempotencyKey()
                  setTitle(event.target.value)
                }}
                placeholder="Ex.: PC Gamer Ryzen 5 + RTX 3060 (Lote #12)"
                className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2.5 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
              />
              {fieldError('acq-title')}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="acq-date" className="text-sm font-semibold text-[var(--hm-text)]">
                Data de referência da compra
              </label>
              <input
                id="acq-date"
                {...errorProps('acq-date')}
                type="date"
                required
                value={competenceDate}
                onChange={(event) => {
                  rotateIdempotencyKey()
                  setCompetenceDate(event.target.value)
                }}
                className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2.5 text-sm text-[var(--hm-text)]"
              />
              {fieldError('acq-date')}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="acq-amount" className="text-sm font-semibold text-[var(--hm-text)]">
                Valor contratado (R$)
              </label>
              <input
                id="acq-amount"
                {...errorProps('acq-amount', 'acq-amount-hint')}
                type="text"
                inputMode="decimal"
                disabled={isUnknownCost}
                value={isUnknownCost ? '' : contractedAmountInput}
                onChange={(event) => {
                  rotateIdempotencyKey()
                  setContractedAmountInput(event.target.value)
                }}
                placeholder={isUnknownCost ? 'Sem dado' : 'Ex.: 3.500,00 ou 0,00'}
                className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2.5 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)] disabled:cursor-not-allowed disabled:opacity-60"
              />
              {fieldError('acq-amount')}
              <p id="acq-amount-hint" className="text-xs text-[var(--hm-text-secondary)]">
                {isUnknownCost
                  ? 'O custo fica como "ainda não informado" e nunca vira R$ 0,00.'
                  : 'Use 0,00 apenas quando a compra realmente não custou nada.'}
              </p>
            </div>
          </div>

          <label className="hm-surface-subtle flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-3.5">
            <input
              type="checkbox"
              checked={isUnknownCost}
              onChange={(event) => {
                rotateIdempotencyKey()
                setIsUnknownCost(event.target.checked)
                if (event.target.checked) {
                  setSupplierPaymentMode('none')
                  setSeparateFreightObligation(false)
                }
                setStepError(null)
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
            />
            <span className="text-sm text-[var(--hm-text)]">
              <strong className="font-semibold">Custo de aquisição desconhecido</strong>
              <span className="mt-0.5 block text-xs text-[var(--hm-text-secondary)]">
                O valor da compra e o custo de cada peça ficam como "custo ainda não informado".
              </span>
            </span>
          </label>

          {/* Frete direto da compra (FIN-01) */}
          <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-4">
            <div>
              <h2 className="text-sm font-semibold text-[var(--hm-text)]">
                Frete direto da compra (opcional)
              </h2>
              <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                Deixe em branco se não houver frete. Frete adicional é somado ao valor a dividir entre
                as peças; frete já incluído fica registrado sem somar de novo.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="acq-freight" className="text-xs font-semibold text-[var(--hm-text)]">
                  Frete direto (R$)
                </label>
                <input
                  id="acq-freight"
                  {...errorProps('acq-freight')}
                  type="text"
                  inputMode="decimal"
                  value={directFreightInput}
                  onChange={(event) => {
                    rotateIdempotencyKey()
                    setDirectFreightInput(event.target.value)
                    setStepError(null)
                  }}
                  placeholder="Vazio = não informado (ou 0,00 / 50,00)"
                  className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2.5 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                />
                {fieldError('acq-freight')}
              </div>

              {parsedDirectFreight.ok && parsedDirectFreight.value !== null ? (
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="text-xs font-semibold text-[var(--hm-text)]">
                    Como o frete compõe a base
                  </legend>
                  <div className="flex flex-col gap-1.5">
                    {(
                      [
                        {
                          value: 'additional',
                          label: 'Adicional ao valor contratado (soma no total)',
                        },
                        {
                          value: 'included',
                          label: 'Já incluído no valor contratado (não soma de novo)',
                        },
                      ] as const
                    ).map((opt) => (
                      <label
                        key={opt.value}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-xs font-medium text-[var(--hm-text)]"
                      >
                        <input
                          type="radio"
                          name="acq-freight-mode"
                          value={opt.value}
                          checked={freightModeChoice === opt.value}
                          onChange={() => {
                            rotateIdempotencyKey()
                            setFreightModeChoice(opt.value)
                            if (opt.value !== 'additional') {
                              setSeparateFreightObligation(false)
                            }
                            setStepError(null)
                          }}
                          className="h-4 w-4 shrink-0 accent-[var(--hm-action)]"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
            </div>

            {!isUnknownCost && distributableBaseCents !== null ? (
              <p className="text-xs font-medium text-[var(--hm-text-secondary)]">
                Valor a dividir entre as peças:{' '}
                <strong className="text-[var(--hm-text)]">
                  {formatBrlCents(distributableBaseCents)}
                </strong>
                {effectiveFreightMode === 'additional' &&
                parsedDirectFreight.ok &&
                parsedDirectFreight.value !== null
                  ? ` (produtos ${formatBrlCents(parsedContractedAmount.ok ? parsedContractedAmount.value : null)} + frete adicional ${formatBrlCents(parsedDirectFreight.value)})`
                  : effectiveFreightMode === 'included' &&
                      parsedDirectFreight.ok &&
                      parsedDirectFreight.value !== null
                    ? ` (frete de ${formatBrlCents(parsedDirectFreight.value)} já incluído no valor contratado)`
                    : ''}
              </p>
            ) : null}
          </div>

          {/* Condição financeira inicial opcional (FIN-01) */}
          {!isUnknownCost && distributableBaseCents !== null && distributableBaseCents > 0 ? (
            <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-4">
              <div>
                <h2 className="text-sm font-semibold text-[var(--hm-text)]">
                  Obrigação financeira e pagamento inicial (opcional)
                </h2>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  O app não presume que a compra foi paga nem inventa vencimento. Escolha se quer deixar
                  a pagar, confirmar o pagamento agora ou decidir depois.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="acq-supplier-pay-mode"
                    className="text-xs font-semibold text-[var(--hm-text)]"
                  >
                    Situação com o fornecedor
                  </label>
                  <select
                    id="acq-supplier-pay-mode"
                    {...errorProps('acq-supplier-pay-mode')}
                    value={supplierPaymentMode}
                    onChange={(event) => {
                      rotateIdempotencyKey()
                      setSupplierPaymentMode(event.target.value as InitialObligationSetupMode)
                      setStepError(null)
                    }}
                    className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                  >
                    <option value="none">Não abrir obrigação agora</option>
                    <option value="open">Abrir em aberto (a pagar)</option>
                    <option value="paid_now">Pago à vista (confirmado no caixa)</option>
                    <option value="partial_now">Pagamento parcial confirmado agora</option>
                  </select>
                  {fieldError('acq-supplier-pay-mode')}
                </div>

                {supplierPaymentMode !== 'none' ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="acq-supplier-counterparty"
                      className="text-xs font-semibold text-[var(--hm-text)]"
                    >
                      Fornecedor / vendedor (opcional)
                    </label>
                    <input
                      id="acq-supplier-counterparty"
                      type="text"
                      maxLength={160}
                      value={supplierCounterparty}
                      onChange={(event) => {
                        rotateIdempotencyKey()
                        setSupplierCounterparty(event.target.value)
                      }}
                      placeholder="Ex.: Fornecedor / loja"
                      className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    />
                  </div>
                ) : null}

                {supplierPaymentMode === 'open' || supplierPaymentMode === 'partial_now' ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="acq-supplier-due"
                      className="text-xs font-semibold text-[var(--hm-text)]"
                    >
                      Vencimento (opcional — vazio se não informado)
                    </label>
                    <input
                      id="acq-supplier-due"
                      type="date"
                      value={supplierDueDate}
                      onChange={(event) => {
                        rotateIdempotencyKey()
                        setSupplierDueDate(event.target.value)
                      }}
                      className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    />
                  </div>
                ) : null}

                {supplierPaymentMode === 'partial_now' ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="acq-supplier-paid"
                      className="text-xs font-semibold text-[var(--hm-text)]"
                    >
                      Valor pago agora (R$)
                    </label>
                    <input
                      id="acq-supplier-paid"
                      {...errorProps('acq-supplier-paid')}
                      type="text"
                      inputMode="decimal"
                      value={supplierPaidInput}
                      onChange={(event) => {
                        rotateIdempotencyKey()
                        setSupplierPaidInput(event.target.value)
                      }}
                      placeholder="Ex.: 400,00"
                      className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                    />
                    {fieldError('acq-supplier-paid')}
                  </div>
                ) : null}

                {supplierPaymentMode === 'paid_now' || supplierPaymentMode === 'partial_now' ? (
                  <>
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="acq-supplier-pay-date"
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Data efetiva do pagamento
                      </label>
                      <input
                        id="acq-supplier-pay-date"
                        {...errorProps('acq-supplier-pay-date')}
                        type="date"
                        value={supplierPaymentDate}
                        onChange={(event) => {
                          rotateIdempotencyKey()
                          setSupplierPaymentDate(event.target.value)
                        }}
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      />
                      {fieldError('acq-supplier-pay-date')}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="acq-supplier-pay-method"
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Meio de pagamento (opcional)
                      </label>
                      <select
                        id="acq-supplier-pay-method"
                        value={supplierPaymentMethod}
                        onChange={(event) => {
                          rotateIdempotencyKey()
                          setSupplierPaymentMethod(event.target.value as PaymentMethod | '')
                        }}
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      >
                        <option value="">Não informado</option>
                        {PAYMENT_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : null}
              </div>

              {canSeparateFreightObligation ? (
                <div className="flex flex-col gap-2.5 border-t border-[var(--hm-border)] pt-3">
                  <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-xs text-[var(--hm-text)] sm:text-sm">
                    <input
                      type="checkbox"
                      checked={separateFreightObligation}
                      onChange={(event) => {
                        rotateIdempotencyKey()
                        setSeparateFreightObligation(event.target.checked)
                        setStepError(null)
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
                    />
                    <span>
                      <strong>Separar obrigação do frete para terceiro</strong> (transportadora /
                      freteiro de {formatBrlCents(parsedDirectFreight.ok ? parsedDirectFreight.value : null)} em obrigação distinta do saldo ao fornecedor)
                    </span>
                  </label>

                  {separateFreightObligation ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="acq-freight-pay-mode"
                          className="text-xs font-semibold text-[var(--hm-text)]"
                        >
                          Situação do frete a terceiro
                        </label>
                        <select
                          id="acq-freight-pay-mode"
                          value={freightPaymentMode}
                          onChange={(event) => {
                            rotateIdempotencyKey()
                            setFreightPaymentMode(event.target.value as 'open' | 'paid_now')
                          }}
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                        >
                          <option value="open">Em aberto (a pagar)</option>
                          <option value="paid_now">Pago à vista (confirmado no caixa)</option>
                        </select>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="acq-freight-counterparty"
                          className="text-xs font-semibold text-[var(--hm-text)]"
                        >
                          Transportadora / freteiro (opcional)
                        </label>
                        <input
                          id="acq-freight-counterparty"
                          type="text"
                          maxLength={160}
                          value={freightCounterparty}
                          onChange={(event) => {
                            rotateIdempotencyKey()
                            setFreightCounterparty(event.target.value)
                          }}
                          placeholder="Ex.: Correios / Jadlog"
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                        />
                      </div>
                      {freightPaymentMode === 'open' ? (
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="acq-freight-due"
                            className="text-xs font-semibold text-[var(--hm-text)]"
                          >
                            Vencimento do frete (opcional)
                          </label>
                          <input
                            id="acq-freight-due"
                            type="date"
                            value={freightDueDate}
                            onChange={(event) => {
                              rotateIdempotencyKey()
                              setFreightDueDate(event.target.value)
                            }}
                            className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                          />
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="acq-freight-pay-date"
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Data efetiva do pagamento do frete
                            </label>
                            <input
                              id="acq-freight-pay-date"
                              {...errorProps('acq-freight-pay-date')}
                              type="date"
                              value={freightPaymentDate}
                              onChange={(event) => {
                                rotateIdempotencyKey()
                                setFreightPaymentDate(event.target.value)
                              }}
                              className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                            />
                            {fieldError('acq-freight-pay-date')}
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="acq-freight-pay-method"
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Meio de pagamento do frete
                            </label>
                            <select
                              id="acq-freight-pay-method"
                              value={freightPaymentMethod}
                              onChange={(event) => {
                                rotateIdempotencyKey()
                                setFreightPaymentMethod(event.target.value as PaymentMethod | '')
                              }}
                              className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                            >
                              <option value="">Não informado</option>
                              {PAYMENT_METHOD_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {supplierUI && <AcquisitionProvenanceFields key={supplierUI.operations.recovered} ui={supplierUI}
            supplierId={supplier?.id ?? null} note={provenance}
            onSupplier={choice => { rotateIdempotencyKey(); setSupplier(choice) }}
            onNote={note => { rotateIdempotencyKey(); setProvenance(note) }} />}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="acq-notes" className="text-sm font-semibold text-[var(--hm-text)]">
              Observações da compra (opcional)
            </label>
            <textarea
              id="acq-notes"
              rows={2}
              maxLength={2000}
              value={notes}
              onChange={(event) => {
                rotateIdempotencyKey()
                setNotes(event.target.value)
              }}
              placeholder="Detalhes relevantes sobre procedência, condições ou composição do lote."
              className="w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3.5 py-2.5 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
            />
          </div>

          <div className="acquisition-wizard-footer justify-between">
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleNextFromStep1}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Continuar para unidades
            </button>
          </div>
        </section>
      ) : null}

      {/* PASSO 2 */}
      {step === 2 ? (
        <section
          aria-labelledby="titulo-passo-2"
          className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="titulo-passo-2" tabIndex={-1} className="text-xl leading-tight font-semibold">
                Unidades físicas e alocação do custo
              </h2>
              <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
                Cada unidade recebe um código e um SKU próprios, mesmo quando as peças são idênticas.
                Valor a dividir:{' '}
                <strong className="text-[var(--hm-text)]">
                  {isUnknownCost
                    ? 'custo ainda não informado'
                    : formatBrlCents(distributableBaseCents)}
                </strong>
                {!isUnknownCost &&
                effectiveFreightMode === 'additional' &&
                parsedDirectFreight.ok &&
                parsedDirectFreight.value !== null
                  ? ` (produtos ${formatBrlCents(parsedContractedAmount.ok ? parsedContractedAmount.value : null)} + frete adicional ${formatBrlCents(parsedDirectFreight.value)})`
                  : ''}
                .
              </p>
            </div>
            {acquisitionType !== 'single_item' ? (
              <button
                type="button"
                onClick={handleAddUnit}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--hm-control-border)] px-4 py-2.5 text-sm font-semibold hover:bg-[var(--hm-surface-elevated)]"
              >
                <PlusIcon className="h-4 w-4 shrink-0" />
                <span>Adicionar unidade</span>
              </button>
            ) : null}
          </div>

          {!isUnknownCost && isSingleUnit ? (
            <div
              data-testid="single-unit-cost"
              className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]"
            >
              <strong className="font-semibold text-[var(--hm-text)]">Esta peça fica com o custo todo:</strong>{' '}
              {distributableBaseCents !== null
                ? formatBrlCents(distributableBaseCents)
                : 'o valor ainda não foi informado'}
              . Se adicionar mais peças, você escolhe como dividir o custo entre elas.
            </div>
          ) : null}

          {!isUnknownCost && !isSingleUnit ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-semibold text-[var(--hm-text)]">
                Como dividir o custo entre as unidades
              </legend>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {(
                  [
                    {
                      value: 'proportional',
                      title: 'Proporcional por pesos',
                      desc: 'Cada peça recebe uma parte conforme o peso que você der a ela. Os centavos que sobrarem vão, um a um, para as peças com maior sobra, e a soma fecha no centavo.',
                    },
                    {
                      value: 'manual',
                      title: 'Manual em reais',
                      desc: 'Você informa o custo de cada peça; a soma tem que fechar com o valor a dividir.',
                    },
                    {
                      value: 'pending',
                      title: 'Deixar pendente',
                      desc: 'As peças ficam com o custo ainda não informado até você dividir o custo na tela da compra.',
                    },
                  ] as const
                ).map((modeOption) => {
                  const selected = allocationMode === modeOption.value
                  return (
                    <label
                      key={modeOption.value}
                      className={[
                        'flex min-h-14 cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors',
                        selected
                          ? 'border-[var(--hm-action)] bg-[var(--hm-action-soft)]'
                          : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] hover:border-[var(--hm-border-strong)]',
                      ].join(' ')}
                    >
                      <input
                        type="radio"
                        name="allocation-mode"
                        value={modeOption.value}
                        checked={selected}
                        onChange={() => {
                          rotateIdempotencyKey()
                          setAllocationMode(modeOption.value)
                          setStepError(null)
                        }}
                        className="mt-1 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-[var(--hm-text)]">
                          {modeOption.title}
                        </span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                          {modeOption.desc}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            </fieldset>
          ) : isUnknownCost ? (
            <div className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
              <strong className="font-semibold text-[var(--hm-text)]">Custo desconhecido selecionado:</strong>{' '}
              as peças serão registradas com o custo ainda não informado (e isso é diferente de R$ 0,00).
            </div>
          ) : null}

          {effectiveAllocationMode === 'pending' ? (
            <div className="hm-badge-attention flex items-start gap-2.5 rounded-xl p-3.5 text-xs leading-relaxed sm:text-sm">
              <ClockIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Divisão pendente:</strong> o valor contratado será gravado na compra e as
                peças entrarão com o custo ainda não informado. O lucro de cada peça fica
                indisponível até você dividir o custo na tela desta compra.
              </span>
            </div>
          ) : null}

          {effectiveAllocationMode === 'manual' && manualEvaluation && distributableBaseCents !== null ? (
            <div
              className={[
                'flex flex-wrap items-center justify-between gap-2 rounded-xl p-3.5 text-xs sm:text-sm',
                manualEvaluation.summary.matchesContracted
                  ? 'hm-badge-gain'
                  : 'hm-badge-attention',
              ].join(' ')}
            >
              <span>
                Soma manual:{' '}
                <strong>{formatBrlCents(manualEvaluation.summary.allocatedSumCents)}</strong> de{' '}
                <strong>{formatBrlCents(distributableBaseCents)}</strong>
              </span>
              <span className="font-semibold">
                {manualEvaluation.summary.hasMissingItems
                  ? 'Preencha todas as unidades'
                  : manualEvaluation.summary.matchesContracted
                    ? 'Fechamento exato em centavos'
                    : manualEvaluation.summary.differenceCents > 0
                      ? `Faltam ${formatBrlCents(parseMoneyCents(manualEvaluation.summary.differenceCents))}`
                      : `Excedeu ${formatBrlCents(parseMoneyCents(Math.abs(manualEvaluation.summary.differenceCents)))}`}
              </span>
            </div>
          ) : null}

          {effectiveAllocationMode === 'proportional' && !isSingleUnit && distributableBaseCents !== null ? (
            <div className="hm-badge-action flex flex-wrap items-center justify-between gap-2 rounded-xl p-3.5 text-xs sm:text-sm">
              <span>
                Divisão de <strong>{formatBrlCents(distributableBaseCents)}</strong> entre{' '}
                {units.length} unidades
              </span>
              <span className="font-semibold">
                {proportionalEvaluation.valid
                  ? 'Os centavos que sobram vão para as peças com maior sobra; a soma fecha no centavo'
                  : 'Informe um peso maior que zero em todas as unidades'}
              </span>
            </div>
          ) : null}

          <datalist id="hm-category-suggestions">
            {ITEM_CATEGORY_SUGGESTIONS.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>

          <div className="flex flex-col gap-4">
            {units.map((unit, index) => {
              const unitNumber = index + 1
              const projectedCost =
                effectiveAllocationMode === 'proportional'
                  ? proportionalEvaluation.costs[index] ?? null
                  : effectiveAllocationMode === 'manual'
                    ? manualEvaluation?.costs[index] ?? null
                    : null
              const unitFieldError =
                effectiveAllocationMode === 'proportional'
                  ? proportionalEvaluation.errors[index]
                  : effectiveAllocationMode === 'manual'
                    ? manualEvaluation?.errors[index]
                    : null

              return (
                <article
                  key={unit.localId}
                  aria-label={`Unidade ${unitNumber}`}
                  className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5 sm:p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="hm-badge-action inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold">
                        Unidade #{unitNumber}
                      </span>
                      {effectiveAllocationMode === 'proportional' && !isSingleUnit && projectedCost !== null ? (
                        <span className="hm-badge-gain inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold">
                          Previsto: {formatBrlCents(projectedCost)}
                        </span>
                      ) : null}
                      {effectiveAllocationMode === 'pending' ? (
                        <span className="text-xs font-medium text-[var(--hm-text-secondary)]">
                          Custo da peça: ainda não informado
                        </span>
                      ) : null}
                      {effectiveAllocationMode === 'unknown_cost' ? (
                        <span className="text-xs font-medium text-[var(--hm-text-secondary)]">
                          Custo da peça: ainda não informado
                        </span>
                      ) : null}
                    </div>

                    {acquisitionType !== 'single_item' ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDuplicateUnit(unit)}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <CopyIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>Duplicar</span>
                        </button>
                        {units.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => handleRemoveUnit(unit.localId)}
                            aria-label={`Remover unidade ${unitNumber}`}
                            className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                          >
                            <TrashIcon className="h-3.5 w-3.5 shrink-0" />
                            <span>Remover</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex flex-col gap-1 sm:col-span-2 lg:col-span-2">
                      <label
                        htmlFor={`unit-title-${unit.localId}`}
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Identificação da unidade #{unitNumber}
                      </label>
                      <input
                        id={`unit-title-${unit.localId}`}
                        {...errorProps(`unit-title-${unit.localId}`)}
                        type="text"
                        required
                        maxLength={160}
                        value={unit.title}
                        onChange={(event) =>
                          handleUpdateUnit(unit.localId, { title: event.target.value })
                        }
                        placeholder="Ex.: Memória DDR4 8GB 3200MHz"
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                      />
                      {fieldError(`unit-title-${unit.localId}`)}
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={`unit-category-${unit.localId}`}
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Categoria (obrigatória)
                      </label>
                      <input
                        id={`unit-category-${unit.localId}`}
                        {...errorProps(`unit-category-${unit.localId}`)}
                        type="text"
                        list="hm-category-suggestions"
                        required
                        maxLength={80}
                        value={unit.category}
                        onChange={(event) =>
                          handleUpdateUnit(unit.localId, { category: event.target.value })
                        }
                        placeholder="Escolha da lista ou escreva (ex.: GPU)"
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                      />
                      {fieldError(`unit-category-${unit.localId}`)}
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={`unit-condition-${unit.localId}`}
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        Condição
                      </label>
                      <select
                        id={`unit-condition-${unit.localId}`}
                        value={unit.condition}
                        onChange={(event) =>
                          handleUpdateUnit(unit.localId, {
                            condition: event.target.value as ItemCondition,
                          })
                        }
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                      >
                        {ITEM_CONDITION_OPTIONS.map((cond) => (
                          <option key={cond.value} value={cond.value}>
                            {cond.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={`unit-sku-${unit.localId}`}
                        className="text-xs font-semibold text-[var(--hm-text)]"
                      >
                        SKU (opcional)
                      </label>
                      <input
                        id={`unit-sku-${unit.localId}`}
                        {...errorProps(`unit-sku-${unit.localId}`)}
                        type="text"
                        maxLength={64}
                        value={unit.sku}
                        onChange={(event) =>
                          handleUpdateUnit(unit.localId, { sku: event.target.value })
                        }
                        placeholder="Automático se em branco"
                        className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                      />
                      {fieldError(`unit-sku-${unit.localId}`)}
                    </div>

                    {effectiveAllocationMode === 'manual' ? (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`unit-cost-${unit.localId}`}
                          className="text-xs font-semibold text-[var(--hm-text)]"
                        >
                          Custo alocado (R$) — unidade #{unitNumber}
                        </label>
                        <input
                          id={`unit-cost-${unit.localId}`}
                          type="text"
                          inputMode="decimal"
                          value={unit.manualCostInput}
                          onChange={(event) =>
                            handleUpdateUnit(unit.localId, { manualCostInput: event.target.value })
                          }
                          placeholder="Ex.: 500,00 ou 0,00"
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                        />
                        {unitFieldError ? (
                          <p className="text-xs font-medium text-[var(--hm-attention)]">
                            {unitFieldError}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {effectiveAllocationMode === 'proportional' && !isSingleUnit ? (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`unit-weight-${unit.localId}`}
                          className="text-xs font-semibold text-[var(--hm-text)]"
                        >
                          Peso ou estimativa — unidade #{unitNumber}
                        </label>
                        <input
                          id={`unit-weight-${unit.localId}`}
                          type="text"
                          inputMode="decimal"
                          value={unit.weightInput}
                          onChange={(event) =>
                            handleUpdateUnit(unit.localId, { weightInput: event.target.value })
                          }
                          placeholder="Ex.: 1 ou 1.200,00"
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)]"
                        />
                        {unitFieldError ? (
                          <p className="text-xs font-medium text-[var(--hm-attention)]">
                            {unitFieldError}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <details className="rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2">
                    <summary className="flex min-h-11 cursor-pointer items-center text-xs font-semibold text-[var(--hm-text-secondary)]">
                      Detalhes opcionais (marca, modelo, série e notas)
                    </summary>
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`unit-brand-${unit.localId}`}
                          className="text-xs font-medium text-[var(--hm-text-secondary)]"
                        >
                          Marca
                        </label>
                        <input
                          id={`unit-brand-${unit.localId}`}
                          type="text"
                          maxLength={80}
                          value={unit.brand}
                          onChange={(event) =>
                            handleUpdateUnit(unit.localId, { brand: event.target.value })
                          }
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-sm text-[var(--hm-text)]"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`unit-model-${unit.localId}`}
                          className="text-xs font-medium text-[var(--hm-text-secondary)]"
                        >
                          Modelo
                        </label>
                        <input
                          id={`unit-model-${unit.localId}`}
                          type="text"
                          maxLength={120}
                          value={unit.model}
                          onChange={(event) =>
                            handleUpdateUnit(unit.localId, { model: event.target.value })
                          }
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-sm text-[var(--hm-text)]"
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`unit-serial-${unit.localId}`}
                          className="text-xs font-medium text-[var(--hm-text-secondary)]"
                        >
                          Número de série
                        </label>
                        <input
                          id={`unit-serial-${unit.localId}`}
                          type="text"
                          maxLength={120}
                          value={unit.serialNumber}
                          onChange={(event) =>
                            handleUpdateUnit(unit.localId, { serialNumber: event.target.value })
                          }
                          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-sm text-[var(--hm-text)]"
                        />
                      </div>
                    </div>
                  </details>
                </article>
              )
            })}
          </div>

          <div className="acquisition-wizard-footer justify-between">
            <button
              type="button"
              onClick={() => {
                setStepError(null)
                setStep(1)
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              Voltar aos dados da compra
            </button>
            <button
              type="button"
              onClick={handleNextFromStep2}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Revisar antes de confirmar
            </button>
          </div>
        </section>
      ) : null}

      {/* PASSO 3 */}
      {step === 3 ? (
        <section
          aria-labelledby="titulo-passo-3"
          className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6"
        >
          <div>
            <h2 id="titulo-passo-3" tabIndex={-1} className="text-xl leading-tight font-semibold">
              Revisão e confirmação da compra
            </h2>
            <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
              Confira os totais e cada unidade antes de gravar. Se a conexão cair no meio, a compra
              pode ser retomada sem ficar duplicada.
            </p>
          </div>

          {reconciliationNotice ? (
            <div
              role="status"
              className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed"
            >
              <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{reconciliationNotice}</span>
            </div>
          ) : null}

          {(supplier || provenance.trim()) && <dl className="grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">
            {supplier && <div><dt className="font-semibold">Fornecedor</dt><dd>{supplier.name}</dd></div>}
            {provenance.trim() && <div><dt className="font-semibold">Procedência</dt><dd className="whitespace-pre-wrap">{provenance.trim()}</dd></div>}
          </dl>}

          {submitError ? (
            <div
              role="alert"
              className="hm-badge-attention flex flex-col gap-2 rounded-xl p-3.5 text-sm leading-relaxed"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold">
                    {lockedSubmission
                      ? 'Resultado incerto após perda da resposta'
                      : 'Não foi possível concluir a confirmação'}
                  </p>
                  <p className="mt-0.5">{submitError}</p>
                  {lockedSubmission ? (
                    <p className="mt-1 text-xs">
                      A edição permanece bloqueada para impedir duplicação enquanto o resultado da
                      confirmação original não for verificado no servidor.
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:gap-6">
            <div className="hm-surface rounded-2xl p-4 sm:p-6">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">Aquisição</dt>
              <dd className="mt-1 text-sm font-bold text-[var(--hm-text)]">{title.trim()}</dd>
              <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                {ACQUISITION_TYPE_LABELS[acquisitionType]} · {formatIsoDatePtBr(competenceDate)}
              </dd>
            </div>

            <div className="hm-surface rounded-2xl p-4 sm:p-6">
              <dt className="text-sm text-[var(--hm-text-secondary)]">
                Valor contratado (produtos)
              </dt>
              <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                {isUnknownCost
                  ? 'Sem dado'
                  : formatBrlCents(parsedContractedAmount.ok ? parsedContractedAmount.value : null)}
              </dd>
              <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                Frete direto:{' '}
                {parsedDirectFreight.ok && parsedDirectFreight.value !== null
                  ? `${formatBrlCents(parsedDirectFreight.value)} (${FREIGHT_MODE_LABELS[effectiveFreightMode]})`
                  : 'Não informado'}
              </dd>
            </div>

            <div className="hm-surface rounded-2xl p-4 sm:p-6">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                Valor a dividir e unidades
              </dt>
              <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                {isUnknownCost ? 'Sem dado' : formatBrlCents(distributableBaseCents)}
              </dd>
              <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                {units.length} {units.length === 1 ? 'unidade física' : 'unidades físicas'} ·{' '}
                {supplierPaymentMode === 'none' && !(canSeparateFreightObligation && separateFreightObligation)
                  ? 'Sem obrigação financeira inicial'
                  : [
                      supplierPaymentMode !== 'none'
                        ? `Fornecedor: ${
                            supplierPaymentMode === 'open'
                              ? 'em aberto'
                              : supplierPaymentMode === 'paid_now'
                                ? `pago em ${formatIsoDatePtBr(supplierPaymentDate)}${supplierPaymentMethod ? ` (${PAYMENT_METHOD_LABELS[supplierPaymentMethod]})` : ''}`
                                : `parcial em ${formatIsoDatePtBr(supplierPaymentDate)}`
                          }`
                        : null,
                      canSeparateFreightObligation && separateFreightObligation
                        ? `Frete 3º: ${freightPaymentMode === 'open' ? 'em aberto' : `pago em ${formatIsoDatePtBr(freightPaymentDate)}`}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
              </dd>
            </div>

            <div className="hm-surface rounded-2xl p-4 sm:p-6">
              <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                Total alocado nas unidades
              </dt>
              <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                {formatBrlCents(reviewAllocatedTotalCents, 'Sem dado')}
              </dd>
            </div>
          </dl>

          {!isUnknownCost &&
          (supplierPaymentMode !== 'none' ||
            (canSeparateFreightObligation && separateFreightObligation)) ? (
            <section
              aria-labelledby="titulo-revisao-financeira-aquisicao"
              className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-4"
            >
              <div>
                <h2
                  id="titulo-revisao-financeira-aquisicao"
                  className="text-sm font-bold text-[var(--hm-text)]"
                >
                  Revisão financeira e saídas efetivas no caixa
                </h2>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  Confira exatamente o valor, a data efetiva e o saldo previsto de cada obrigação
                  antes de gravar. Pagamentos afetam o caixa na data efetiva e preservam os custos
                  das peças.
                </p>
              </div>

              {(() => {
                const supplierTotalCents =
                  canSeparateFreightObligation && separateFreightObligation
                    ? parsedContractedAmount.ok
                      ? parsedContractedAmount.value
                      : null
                    : distributableBaseCents
                const supplierParsedPartial =
                  supplierPaymentMode === 'partial_now'
                    ? parseBrlInputToCents(supplierPaidInput)
                    : null
                const supplierOutflowCents =
                  supplierPaymentMode === 'paid_now'
                    ? supplierTotalCents
                    : supplierPaymentMode === 'partial_now' &&
                        supplierParsedPartial?.ok &&
                        supplierParsedPartial.value !== null
                      ? supplierParsedPartial.value
                      : null
                const supplierRemainingCents =
                  supplierTotalCents !== null
                    ? BigInt(supplierTotalCents) - BigInt(supplierOutflowCents ?? 0)
                    : null

                const freightTotalCents =
                  canSeparateFreightObligation &&
                  separateFreightObligation &&
                  parsedDirectFreight.ok
                    ? parsedDirectFreight.value
                    : null
                const freightOutflowCents =
                  freightTotalCents !== null && freightPaymentMode === 'paid_now'
                    ? freightTotalCents
                    : null
                const freightRemainingCents =
                  freightTotalCents !== null
                    ? BigInt(freightTotalCents) - BigInt(freightOutflowCents ?? 0)
                    : null

                const totalImmediateOutflowCents =
                  BigInt(supplierOutflowCents ?? 0) + BigInt(freightOutflowCents ?? 0)

                return (
                  <div className="flex flex-col gap-2.5">
                    <ul className="flex flex-col gap-2">
                      {supplierPaymentMode !== 'none' && supplierTotalCents !== null ? (
                        <li className="rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] p-3 text-xs sm:text-sm">
                          <p className="font-semibold text-[var(--hm-text)]">
                            Fornecedor de compra
                            {supplierCounterparty.trim() ? ` · ${supplierCounterparty.trim()}` : ''}
                          </p>
                          <p className="mt-1 text-[var(--hm-text-secondary)]">
                            Obrigação: <strong className="text-[var(--hm-text)]">{formatBrlCents(supplierTotalCents)}</strong>
                            {' · '}
                            Saída no caixa:{' '}
                            <strong className="text-[var(--hm-text)]">
                              {supplierOutflowCents !== null
                                ? `${formatBrlCents(supplierOutflowCents)} em ${formatIsoDatePtBr(supplierPaymentDate)}${supplierPaymentMethod ? ` (${PAYMENT_METHOD_LABELS[supplierPaymentMethod]})` : ''}`
                                : 'Nenhuma saída imediata (R$ 0,00)'}
                            </strong>
                            {' · '}
                            Saldo previsto em aberto:{' '}
                            <strong className="text-[var(--hm-text)]">
                              {formatBrlCents(supplierRemainingCents)}
                            </strong>
                            {supplierPaymentMode !== 'paid_now'
                              ? ` · Venc.: ${supplierDueDate ? formatIsoDatePtBr(supplierDueDate) : 'Não informado'}`
                              : ''}
                          </p>
                        </li>
                      ) : null}

                      {freightTotalCents !== null ? (
                        <li className="rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] p-3 text-xs sm:text-sm">
                          <p className="font-semibold text-[var(--hm-text)]">
                            Frete de compra (terceiro)
                            {freightCounterparty.trim() ? ` · ${freightCounterparty.trim()}` : ''}
                          </p>
                          <p className="mt-1 text-[var(--hm-text-secondary)]">
                            Obrigação: <strong className="text-[var(--hm-text)]">{formatBrlCents(freightTotalCents)}</strong>
                            {' · '}
                            Saída no caixa:{' '}
                            <strong className="text-[var(--hm-text)]">
                              {freightOutflowCents !== null
                                ? `${formatBrlCents(freightOutflowCents)} em ${formatIsoDatePtBr(freightPaymentDate)}${freightPaymentMethod ? ` (${PAYMENT_METHOD_LABELS[freightPaymentMethod]})` : ''}`
                                : 'Nenhuma saída imediata (R$ 0,00)'}
                            </strong>
                            {' · '}
                            Saldo previsto em aberto:{' '}
                            <strong className="text-[var(--hm-text)]">
                              {formatBrlCents(freightRemainingCents)}
                            </strong>
                            {freightPaymentMode === 'open'
                              ? ` · Venc.: ${freightDueDate ? formatIsoDatePtBr(freightDueDate) : 'Não informado'}`
                              : ''}
                          </p>
                        </li>
                      ) : null}
                    </ul>

                    <p className="text-xs font-semibold text-[var(--hm-text)]">
                      Total de saídas efetivas imediatas no caixa:{' '}
                      <span>{formatBrlCents(totalImmediateOutflowCents)}</span>
                    </p>
                  </div>
                )
              })()}
            </section>
          ) : null}

          {effectiveAllocationMode === 'pending' ? (
            <div className="hm-badge-attention flex items-start gap-2.5 rounded-xl p-3.5 text-xs leading-relaxed sm:text-sm">
              <ClockIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Esta compra será salva com <strong>divisão de custo pendente</strong>. O lucro de cada
                peça ficará indisponível até você dividir o custo na tela da compra.
              </span>
            </div>
          ) : null}

          <div className="flex flex-col gap-2.5">
            <h2 id="revisao-unidades" className="text-sm font-semibold text-[var(--hm-text)]">
              Unidades a registrar ({units.length})
            </h2>
            <DataTable
              label="Unidades a registrar"
              rows={units.map((unit, index) => ({ unit, index }))}
              rowKey={({ unit }) => unit.localId}
              columns={[
                { label: 'Unidade', cell: ({ unit, index }) => (
                  <>
                    <p className="font-semibold">#{index + 1} · {unit.title.trim()}</p>
                    <p className="mt-1 text-xs text-[var(--hm-text-secondary)]">
                      {unit.category.trim()} · {ITEM_CONDITION_LABELS[unit.condition]} · SKU:{' '}
                      <span className="font-mono">{unit.sku.trim() || 'Automático'}</span>
                    </p>
                  </>
                ) },
                { label: 'Custo alocado', numeric: true, cell: ({ index }) => formatBrlCents(reviewCosts[index] ?? null, 'Sem dado') },
              ]}
            />
          </div>

          <div className="acquisition-wizard-footer justify-between">
            <button
              type="button"
              disabled={isEditingLocked}
              onClick={() => {
                if (isEditingLocked) return
                setStepError(null)
                setStep(2)
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              Editar unidades
            </button>

            <div className="flex flex-wrap items-center gap-2.5">
              {lockedSubmission && service.checkIdempotentCommandResult ? (
                <button
                  type="button"
                  disabled={submitting || checkingServer || abandoningServer}
                  onClick={() => void handleVerifyOnServer()}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshIcon className="h-4 w-4 shrink-0" />
                  <span>
                    {checkingServer ? 'Verificando no servidor...' : 'Verificar se já foi gravada'}
                  </span>
                </button>
              ) : null}

              {lockedSubmission && service.abandonIdempotentCommand ? (
                <>
                  <button
                    type="button"
                    disabled={submitting || checkingServer || abandoningServer}
                    onClick={() => setConfirmation(true)}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:bg-[var(--hm-surface-elevated)] disabled:opacity-60 cursor-pointer"
                  >
                    <span>
                      {abandoningServer
                        ? 'Cancelando no servidor...'
                        : 'Cancelar tentativa anterior e liberar edição'}
                    </span>
                  </button>
                  <ConfirmDialog
                    open={confirmation}
                    title="Cancelar esta tentativa?"
                    description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
                    confirmLabel="Confirmar cancelamento"
                    cancelLabel="Voltar"
                    tone="danger"
                    onConfirm={() => {
                      setConfirmation(false)
                      void handleAbandonOnServer()
                    }}
                    onCancel={() => setConfirmation(false)}
                  />
                </>
              ) : null}

              <button
                type="button"
                disabled={submitting || checkingServer || abandoningServer}
                onClick={() => void handleConfirmSubmit()}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
              >
                <CheckCircleIcon className="h-4 w-4 shrink-0" />
                <span>
                  {submitting
                    ? 'Confirmando aquisição...'
                    : lockedSubmission
                      ? 'Reenviar mesma confirmação'
                      : submitError
                        ? 'Tentar confirmar novamente'
                        : 'Confirmar aquisição'}
                </span>
              </button>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}
