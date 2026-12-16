import { WizardEditor, WizardSteps } from './WizardLayout'
import { PageHeader } from '../layout/PageHeader'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBrlCents, formatCentsForInput, formatIsoDatePtBr, generateIdempotencyKey } from '../../domain/acquisitions'
import { computeReservationBalanceCents } from '../../domain/reservations'
import type { InventoryListItem } from '../../inventory/types'
import type { EligibleReservationItemsPage, ReservationsService } from '../../reservations/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ArrowLeftIcon, PlusIcon, TrashIcon } from '../Icons'
import { EligibleItemsPicker } from './EligibleItemsPicker'
import { lookupEligibleItems } from './eligibleItems'
import type {
  PendingReservationController,
  PendingReservationSnapshot,
  ReservationAttempt,
} from './pendingReservationController'
import {
  EMPTY_TERMS,
  positiveCents,
  validateTerms,
  type InstallmentDraft,
  type TermsDraft,
} from './reservationDraft'
import { describeMethod, plural } from './reservationFormat'
import {
  FACTS_GRID,
  Fact,
  Notice,
  Panel,
  PaymentMethodField,
  TextField,
} from './reservationUi'

type CreateAttempt = Extract<ReservationAttempt, { commandType: 'create_reservation' }>

interface ReservationCreateViewProps {
  readonly companyId: string
  readonly service: ReservationsService
  readonly controller: PendingReservationController
  readonly snapshot: PendingReservationSnapshot
  readonly initialItemIds: readonly string[]
  readonly onBack: () => void
}

/** Consulta pontual a fazer: o atalho do Estoque ou a releitura após um resultado definitivo. */
interface LookupRequest {
  readonly ids: readonly string[]
  /** SKU conhecido no momento do pedido, para nomear o que ficou indisponível. */
  readonly labels: ReadonlyMap<string, string>
  /** `add` acrescenta à seleção; `refresh` só atualiza o que continua selecionado. */
  readonly mode: 'add' | 'refresh'
  readonly token: number
}

interface LookupOutcome {
  readonly token: number
  readonly error: string | null
  readonly unavailable: readonly string[]
}

interface CompanyDay {
  readonly businessDate: string
  readonly timezone: string
}

export function ReservationCreateView({
  companyId,
  service,
  controller,
  snapshot,
  initialItemIds,
  onBack,
}: ReservationCreateViewProps) {
  const [selected, setSelected] = useState<ReadonlyMap<string, InventoryListItem>>(new Map())
  const [companyDay, setCompanyDay] = useState<CompanyDay | null>(null)
  const [draft, setDraft] = useState<TermsDraft>(EMPTY_TERMS)
  const [formError, setFormError] = useState<{ fieldId: string; message: string } | null>(null)
  const [review, setReview] = useState<CreateAttempt | null>(null)
  const [seenRevision, setSeenRevision] = useState(snapshot.revision)
  const [lookup, setLookup] = useState<LookupRequest | null>(() =>
    initialItemIds.length > 0
      ? { ids: initialItemIds, labels: new Map(), mode: 'add', token: 0 }
      : null,
  )
  const [outcome, setOutcome] = useState<LookupOutcome | null>(null)
  const installmentKey = useRef(0)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const restoreFormFocus = useRef(false)
  // Depois que a pessoa mexe no valor combinado, o preço anunciado nunca mais o sobrescreve.
  const priceTouched = useRef(false)

  // Um resultado definitivo encerra a revisão e relê as versões das unidades selecionadas.
  if (seenRevision !== snapshot.revision) {
    setSeenRevision(snapshot.revision)
    setReview(null)
    if (selected.size > 0) {
      setLookup({
        ids: [...selected.keys()],
        labels: new Map([...selected].map(([id, row]) => [id, row.item.sku])),
        mode: 'refresh',
        token: (lookup?.token ?? 0) + 1,
      })
    }
  }

  const locked = snapshot.marker !== null
  const businessDate = companyDay?.businessDate ?? null
  const lookingUp = lookup !== null && outcome?.token !== lookup.token
  const lookupError = lookingUp ? null : (outcome?.error ?? null)
  const unavailable = lookingUp ? [] : (outcome?.unavailable ?? [])

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  useEffect(() => {
    if (review) {
      reviewHeadingRef.current?.focus()
    } else if (restoreFormFocus.current) {
      restoreFormFocus.current = false
      document.getElementById('reservation-price')?.focus()
    }
  }, [review])

  useEffect(() => {
    if (!lookup) return
    let active = true
    async function run({ ids, labels, mode, token }: LookupRequest) {
      const res = await lookupEligibleItems(service, companyId, ids)
      if (!active) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          controller.expireSession()
          return
        }
        // Falha de consulta não diz nada sobre disponibilidade: a seleção fica como está.
        setOutcome({ token, error: res.message, unavailable: [] })
        return
      }
      const { businessDate: day, timezone, items, unavailableItemIds } = res.data
      setCompanyDay({ businessDate: day, timezone })
      // Atalho do Estoque com uma só unidade: sugere o preço anunciado como valor combinado, que continua editável.
      const suggested = mode === 'add' && ids.length === 1 ? items[0]?.item.listed_price_cents : null
      if (suggested && suggested > 0n && !priceTouched.current) {
        setDraft((previous) =>
          previous.price === '' ? { ...previous, price: formatCentsForInput(suggested) } : previous,
        )
      }
      setSelected((previous) => {
        // Preserva a ordem pedida; o que a pessoa marcou nesse meio tempo vem depois.
        const next = new Map(mode === 'refresh' ? previous : [])
        for (const row of items) {
          if (mode === 'add' || next.has(row.item.id)) {
            next.set(row.item.id, row)
          }
        }
        if (mode === 'add') {
          for (const [id, row] of previous) {
            if (!next.has(id)) next.set(id, row)
          }
        }
        for (const id of unavailableItemIds) {
          next.delete(id)
        }
        return next
      })
      setOutcome({
        token,
        error: null,
        unavailable: unavailableItemIds.map((id) => labels.get(id) ?? id),
      })
    }
    void run(lookup)
    return () => {
      active = false
    }
  }, [companyId, controller, lookup, service])

  const handlePageLoaded = useCallback((page: EligibleReservationItemsPage) => {
    setCompanyDay({ businessDate: page.businessDate, timezone: page.timezone })
    setSelected((previous) => {
      const next = new Map(previous)
      for (const row of page.items) {
        if (next.has(row.item.id)) {
          next.set(row.item.id, row)
        }
      }
      return next
    })
  }, [])

  function updateDraft(patch: Partial<TermsDraft>) {
    if (patch.price !== undefined) priceTouched.current = true
    setDraft((previous) => ({ ...previous, ...patch }))
    setFormError(null)
  }

  function updateInstallment(key: number, patch: Partial<InstallmentDraft>) {
    updateDraft({
      installments: draft.installments.map((item) =>
        item.key === key ? { ...item, ...patch } : item,
      ),
    })
  }

  function toggleItem(row: InventoryListItem) {
    setFormError(null)
    setSelected((previous) => {
      const next = new Map(previous)
      if (!next.delete(row.item.id)) {
        next.set(row.item.id, row)
      }
      return next
    })
  }

  function removeItem(itemId: string) {
    setSelected((previous) => {
      const next = new Map(previous)
      next.delete(itemId)
      return next
    })
  }

  function handlePrepareReview(event: FormEvent) {
    event.preventDefault()
    if (locked || lookingUp || !businessDate) return
    controller.dismissResolution()
    if (selected.size === 0) {
      setFormError({ fieldId: 'eligible-search', message: 'Selecione ao menos uma unidade.' })
      document.getElementById('eligible-search')?.focus()
      return
    }
    const validation = validateTerms(draft, businessDate)
    if (!validation.ok) {
      setFormError(validation)
      document.getElementById(validation.fieldId)?.focus()
      return
    }
    setFormError(null)
    const rows = [...selected.values()]
    setReview({
      commandType: 'create_reservation',
      unitLabels: rows.map((row) => row.item.sku),
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg01-create'),
        items: rows.map((row) => ({ itemId: row.item.id, expectedVersion: row.item.version })),
        ...validation.terms,
      },
    })
  }

  function handleEdit() {
    restoreFormFocus.current = true
    setReview(null)
  }

  function handleConfirm() {
    if (!review || locked) return
    // A revisão permanece: se o armazenamento recusar, confirmar de novo usa a mesma chave.
    controller.submit(review)
  }

  const invalid = (fieldId: string) => formError?.fieldId === fieldId
  const signal = review?.payload.initialPayment ?? null
  const previewBalance = review
    ? computeReservationBalanceCents(
        review.payload.agreedAmountCents,
        BigInt(signal?.amountCents ?? 0),
        0n,
      ).remainingAgreedCents
    : null

  const draftPrice = positiveCents(draft.price)
  const draftSignal = draft.hasSignal ? positiveCents(draft.signalAmount) : 0n
  const draftBalance = draftPrice !== null && draftSignal !== null && draftSignal <= draftPrice
    ? computeReservationBalanceCents(draftPrice, BigInt(draftSignal), 0n).remainingAgreedCents
    : null

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Nova reserva"
        headingRef={headingRef}
        context={companyDay ? (
          <>
            Data da empresa: {formatIsoDatePtBr(companyDay.businessDate)} ({companyDay.timezone})
          </>
        ) : null}
        actions={(
        <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>Voltar às reservas</span>
        </button>
        )}
      />

      {!locked ? <WizardSteps review={review !== null} /> : null}

      {locked ? (
        <Notice>
          Há uma confirmação pendente nesta empresa. Resolva-a no painel acima para criar outra reserva.
        </Notice>
      ) : review ? (
        <section
          aria-labelledby="titulo-revisao-reserva"
          className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
        >
          <h2
            id="titulo-revisao-reserva"
            ref={reviewHeadingRef}
            tabIndex={-1}
            className="text-lg font-bold text-[var(--hm-text)]"
          >
            Revise a reserva antes de confirmar
          </h2>

          <div>
            <h3 className="text-sm font-bold text-[var(--hm-text)]">
              {plural(review.payload.items.length, 'unidade passa', 'unidades passam')} a Reservada
            </h3>
            <p className="text-xs text-[var(--hm-text-secondary)]">
              Continuam no estoque físico, com custo e origem preservados, e saem do total disponível.
            </p>
            <ul aria-label="Unidades da revisão" className="mt-2 flex flex-col gap-1.5">
              {[...selected.values()].map((row) => (
                <li key={row.item.id} className="text-sm break-words text-[var(--hm-text)]">
                  <strong>{row.item.sku}</strong> · {row.item.title}
                </li>
              ))}
            </ul>
          </div>

          <dl className={FACTS_GRID}>
            <Fact label="Valor combinado" value={formatBrlCents(review.payload.agreedAmountCents)} />
            <Fact
              label="Entra no caixa agora"
              value={signal ? formatBrlCents(signal.amountCents) : 'Nada'}
              note={
                signal
                  ? `${formatIsoDatePtBr(signal.effectiveDate)} · ${describeMethod(signal.paymentMethod)}${signal.installmentSequence ? ` · previsão ${signal.installmentSequence}` : ''}`
                  : 'Nenhum recebimento informado'
              }
            />
            <Fact label="Saldo da reserva (prévia)" value={formatBrlCents(previewBalance)} />
            <Fact
              label="Válida até (inclusive)"
              value={formatIsoDatePtBr(review.payload.expiresOn)}
            />
            <Fact
              label="Cliente"
              value={review.payload.customerName ?? 'Não informado'}
              note={review.payload.customerContact ?? undefined}
            />
            <Fact label="Observações" value={review.payload.notes ?? 'Nenhuma'} />
          </dl>

          <div>
            <h3 className="text-sm font-bold text-[var(--hm-text)]">Previsões</h3>
            {review.payload.installments?.length ? (
              <>
                <p className="text-xs text-[var(--hm-text-secondary)]">
                  São planejamento: não movimentam o caixa.
                </p>
                <ol className="mt-1.5 flex flex-col gap-1 text-sm tabular-nums text-[var(--hm-text)]">
                  {review.payload.installments.map((installment, index) => (
                    <li key={index} className="break-words">
                      {index + 1}. {formatBrlCents(installment.expectedAmountCents)} em{' '}
                      {formatIsoDatePtBr(installment.dueDate)}
                      {installment.label ? ` · ${installment.label}` : ''}
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p className="text-sm text-[var(--hm-text-secondary)]">Nenhuma previsão informada.</p>
            )}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-[var(--hm-border)] pt-3 sm:flex-row sm:justify-end">
            <button type="button" onClick={handleEdit} className={SECONDARY_BUTTON}>
              Editar dados
            </button>
            <button type="button" onClick={handleConfirm} className={PRIMARY_BUTTON}>
              Confirmar reserva
            </button>
          </div>
        </section>
      ) : (
        <>
          {lookingUp ? (
            <p role="status" className="text-sm text-[var(--hm-text-secondary)]">
              Conferindo as unidades escolhidas...
            </p>
          ) : null}

          {lookupError ? (
            <div
              role="alert"
              className="hm-surface flex flex-col items-start gap-2 rounded-xl p-3.5 text-sm"
            >
              <p className="font-semibold text-[var(--hm-text)]">
                Não foi possível conferir as unidades escolhidas.
              </p>
              <p className="text-[var(--hm-text-secondary)]">
                {lookupError} A consulta falhou; isso não indica que elas estejam indisponíveis.
              </p>
              <button
                type="button"
                onClick={() => setLookup(lookup && { ...lookup, token: lookup.token + 1 })}
                className={PRIMARY_BUTTON}
              >
                Conferir novamente
              </button>
            </div>
          ) : null}

          {unavailable.length > 0 ? (
            <div role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              <p>
                {plural(
                  unavailable.length,
                  'unidade não está mais disponível e ficou',
                  'unidades não estão mais disponíveis e ficaram',
                )}{' '}
                fora da seleção:
              </p>
              <ul aria-label="Unidades indisponíveis" className="mt-1 list-disc pl-5">
                {unavailable.map((label) => (
                  <li key={label} className="break-all">
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <WizardEditor
            issue={formError}
            summary={<>
              <Fact label="Valor combinado" value={formatBrlCents(draftPrice, 'Sem dado')} />
              <Fact label="Sinal recebido" value={formatBrlCents(draftSignal, 'Sem dado')} />
              <Fact label="Saldo da reserva (prévia)" value={formatBrlCents(draftBalance, 'Sem dado')} />
            </>}
            actions={<button
              type="submit"
              form="reservation-create-form"
              disabled={!businessDate || lookingUp}
              className={PRIMARY_BUTTON}
            >
              Revisar reserva
            </button>}
          >
            <EligibleItemsPicker
              companyId={companyId}
              service={service}
              controller={controller}
              revision={snapshot.revision}
              selected={selected}
              onToggle={toggleItem}
              onRemove={removeItem}
              onPageLoaded={handlePageLoaded}
            />

            <Panel compact embedded
              id="titulo-condicoes-reserva"
              title="Condições"
              note="Valor, validade e recebimentos. Previsões não movimentam o caixa."
            >
              <form id="reservation-create-form" noValidate onSubmit={handlePrepareReview} className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField
                    id="reservation-price"
                    label="Valor combinado (R$)"
                    inputMode="decimal"
                    value={draft.price}
                    onChange={(price) => updateDraft({ price })}
                    invalid={invalid('reservation-price')}
                  />
                  <TextField
                    id="reservation-expires"
                    label="Válida até (inclusive)"
                    type="date"
                    min={businessDate ?? undefined}
                    value={draft.expiresOn}
                    onChange={(expiresOn) => updateDraft({ expiresOn })}
                    invalid={invalid('reservation-expires')}
                  />
                  <TextField
                    id="reservation-customer"
                    label="Cliente (opcional)"
                    maxLength={120}
                    value={draft.customerName}
                    onChange={(customerName) => updateDraft({ customerName })}
                  />
                  {/* Telefone ou e-mail: o teclado de e-mail tem os dois (números e @). Campo próprio porque o TextField compartilhado só aceita "decimal". */}
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor="reservation-contact" className={FIELD_LABEL}>
                      Contato (opcional)
                    </label>
                    <input
                      id="reservation-contact"
                      type="text"
                      inputMode="email"
                      autoComplete="off"
                      maxLength={120}
                      value={draft.customerContact}
                      onChange={(event) => updateDraft({ customerContact: event.target.value })}
                      className={FIELD}
                    />
                  </div>
                </div>
                <TextField
                  id="reservation-notes"
                  label="Observações (opcional)"
                  maxLength={240}
                  value={draft.notes}
                  onChange={(notes) => updateDraft({ notes })}
                />

                <fieldset className="flex min-w-0 flex-col gap-3">
                  <legend className="text-sm font-bold text-[var(--hm-text)]">
                    Previsões de recebimento (opcional)
                  </legend>
                  {draft.installments.map((installment, index) => (
                    <div
                      key={installment.key}
                      role="group"
                      aria-label={`Previsão ${index + 1}`}
                      className="hm-surface-subtle grid grid-cols-1 items-end gap-3 rounded-xl p-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
                    >
                      <TextField
                        id={`installment-amount-${installment.key}`}
                        label="Valor previsto (R$)"
                        inputMode="decimal"
                        value={installment.amount}
                        onChange={(amount) => updateInstallment(installment.key, { amount })}
                        invalid={invalid(`installment-amount-${installment.key}`)}
                      />
                      <TextField
                        id={`installment-date-${installment.key}`}
                        label="Vencimento"
                        type="date"
                        value={installment.dueDate}
                        onChange={(dueDate) => updateInstallment(installment.key, { dueDate })}
                        invalid={invalid(`installment-date-${installment.key}`)}
                      />
                      <TextField
                        id={`installment-label-${installment.key}`}
                        label="Descrição (opcional)"
                        maxLength={80}
                        value={installment.label}
                        onChange={(label) => updateInstallment(installment.key, { label })}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft({
                            installments: draft.installments.filter(
                              (item) => item.key !== installment.key,
                            ),
                            signalInstallment:
                              draft.signalInstallment === String(installment.key)
                                ? ''
                                : draft.signalInstallment,
                          })
                        }
                        aria-label={`Remover previsão ${index + 1}`}
                        className={SECONDARY_BUTTON}
                      >
                        <TrashIcon className="h-4 w-4 shrink-0" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      installmentKey.current += 1
                      updateDraft({
                        installments: [
                          ...draft.installments,
                          { key: installmentKey.current, amount: '', dueDate: '', label: '' },
                        ],
                      })
                    }}
                    className={`${SECONDARY_BUTTON} self-start`}
                  >
                    <PlusIcon className="h-4 w-4 shrink-0" />
                    <span>Adicionar previsão</span>
                  </button>
                </fieldset>

                <fieldset className="flex min-w-0 flex-col gap-3">
                  <legend className="text-sm font-bold text-[var(--hm-text)]">Sinal</legend>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-[var(--hm-text)]">
                    <input
                      type="checkbox"
                      checked={draft.hasSignal}
                      onChange={(event) => updateDraft({ hasSignal: event.target.checked })}
                      className="h-5 w-5 shrink-0 accent-[var(--hm-action)]"
                    />
                    Já recebi um sinal (entra no caixa ao confirmar)
                  </label>
                  {draft.hasSignal ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <TextField
                        id="signal-amount"
                        label="Valor do sinal (R$)"
                        inputMode="decimal"
                        value={draft.signalAmount}
                        onChange={(signalAmount) => updateDraft({ signalAmount })}
                        invalid={invalid('signal-amount')}
                      />
                      <TextField
                        id="signal-date"
                        label="Data em que o sinal entrou"
                        type="date"
                        max={businessDate ?? undefined}
                        value={draft.signalDate ?? businessDate ?? ''}
                        onChange={(signalDate) => updateDraft({ signalDate })}
                        invalid={invalid('signal-date')}
                      />
                      <PaymentMethodField
                        id="signal-method"
                        value={draft.signalMethod}
                        onChange={(signalMethod) => updateDraft({ signalMethod })}
                      />
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor="signal-installment" className={FIELD_LABEL}>
                          Vincular o sinal a uma previsão
                        </label>
                        <select
                          id="signal-installment"
                          value={draft.signalInstallment}
                          onChange={(event) =>
                            updateDraft({ signalInstallment: event.target.value })
                          }
                          className={FIELD}
                        >
                          <option value="">Não vincular</option>
                          {draft.installments.map((installment, index) => (
                            <option key={installment.key} value={String(installment.key)}>
                              Previsão {index + 1}
                              {installment.amount ? ` · R$ ${installment.amount}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : null}
                </fieldset>

              </form>
            </Panel>
          </WizardEditor>
        </>
      )}
    </div>
  )
}
