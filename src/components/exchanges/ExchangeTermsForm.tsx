import { FieldIssueMessage } from '../reservations/reservationUi'
import type { FormEvent } from 'react'
import { ITEM_CONDITION_OPTIONS, formatBrlCents } from '../../domain/acquisitions'
import {
  EXCHANGE_BOOT_KIND_LABELS,
  EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS,
  type ExchangeReceivedInitialStatus,
} from '../../domain/exchanges'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { PlusIcon, TrashIcon } from '../Icons'
import { Notice, Panel, PaymentMethodField, TextField } from '../reservations/reservationUi'
import {
  agreedOutFieldId,
  maxReceivedUnits,
  receivedFieldId,
  type BootChoice,
  type ExchangeDraft,
  type ExchangeUnit,
  type ReceivedDraft,
} from './exchangeDraft'
import { PendingDecisionBadge } from './exchangeUi'

export const EXCHANGE_FORM_ID = 'exchange-terms-form'
export const EXCHANGE_ERROR_ID = 'exchange-form-error'

interface ExchangeTermsFormProps {
  readonly draft: ExchangeDraft
  readonly onChange: (patch: Partial<ExchangeDraft>) => void
  readonly units: readonly ExchangeUnit[]
  readonly businessDate: string | null
  readonly errorFieldId: string | null
  readonly onSubmit: (event: FormEvent) => void
  readonly onAddReceived: () => void
  readonly onRemoveUnit?: (itemId: string) => void
}

const STATUS_OPTIONS = Object.keys(
  EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS,
) as ExchangeReceivedInitialStatus[]

function MoneyField({
  id,
  label,
  value,
  onChange,
  invalid,
  placeholder = '0,00',
}: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly invalid: boolean
  readonly placeholder?: string
}) {
  return (
    <TextField
      id={id}
      label={label}
      value={value}
      onChange={onChange}
      inputMode="decimal"
      placeholder={placeholder}
      invalid={invalid}
      describedBy={EXCHANGE_ERROR_ID}
    />
  )
}

function UnitOutCard({
  unit,
  value,
  invalid,
  onChange,
  onRemove,
}: {
  readonly unit: ExchangeUnit
  readonly value: string
  readonly invalid: boolean
  readonly onChange: (value: string) => void
  readonly onRemove?: () => void
}) {
  const knownOrigin = unit.originAcquisitionId !== null
  return (
    <li className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold break-words text-[var(--hm-text)]">
            {unit.sku} · {unit.title}
          </p>
          <p className="text-xs break-words text-[var(--hm-text-secondary)]">
            {unit.category} · Origem: {unit.originTitle ?? 'sem aquisição vinculada'}
          </p>
          <p className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
            Custo-base {formatBrlCents(unit.allocatedCostCents)}
            {unit.directCostCents != null && unit.directCostCents > 0
              ? ` + custos diretos ${formatBrlCents(unit.directCostCents)}`
              : ''}
            . O servidor confere o custo na revisão.
          </p>
          {!knownOrigin ? (
            <p className="mt-1 text-xs font-semibold text-[var(--hm-attention)]">
              Sem aquisição vinculada: a origem fica rastreada por esta unidade e a troca só vale
              1:1. Nenhuma compra é criada.
            </p>
          ) : null}
        </div>
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remover ${unit.sku} da troca`}
            className={`${SECONDARY_BUTTON} shrink-0 px-3`}
          >
            <TrashIcon className="h-4 w-4 shrink-0" />
          </button>
        ) : null}
      </div>
      <MoneyField
        id={agreedOutFieldId(unit.itemId)}
        label={`Valor atribuído a ${unit.sku} (R$)`}
        value={value}
        onChange={onChange}
        invalid={invalid}
      />
    </li>
  )
}

function ReceivedCard({
  line,
  index,
  total,
  errorFieldId,
  onChange,
  onRemove,
}: {
  readonly line: ReceivedDraft
  readonly index: number
  readonly total: number
  readonly errorFieldId: string | null
  readonly onChange: (patch: Partial<ReceivedDraft>) => void
  readonly onRemove: () => void
}) {
  const id = (field: string) => receivedFieldId(line.key, field)
  const invalid = (field: string) => errorFieldId === id(field)
  const label = `Unidade recebida ${index + 1}`
  return (
    <li>
      <fieldset className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
        <legend className="px-1 text-sm font-bold text-[var(--hm-text)]">{label}</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            id={id('sku')}
            label={`SKU da ${label.toLowerCase()}`}
            value={line.sku}
            onChange={(sku) => onChange({ sku })}
            invalid={invalid('sku')}
            describedBy={EXCHANGE_ERROR_ID}
            maxLength={64}
          />
          <TextField
            id={id('title')}
            label={`Nome da ${label.toLowerCase()}`}
            value={line.title}
            onChange={(title) => onChange({ title })}
            invalid={invalid('title')}
            describedBy={EXCHANGE_ERROR_ID}
            maxLength={160}
          />
          <TextField
            id={id('category')}
            label={`Categoria da ${label.toLowerCase()}`}
            value={line.category}
            onChange={(category) => onChange({ category })}
            invalid={invalid('category')}
            describedBy={EXCHANGE_ERROR_ID}
            placeholder="Ex.: GPU"
            maxLength={80}
          />
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={id('condition')} className={FIELD_LABEL}>
              Condição da {label.toLowerCase()}
            </label>
            <select
              id={id('condition')}
              value={line.condition}
              onChange={(event) =>
                onChange({ condition: event.target.value as ReceivedDraft['condition'] })
              }
              aria-invalid={invalid('condition')}
              aria-describedby={invalid('condition') ? `${id('condition')}-error` : undefined}
              className={FIELD}
            >
              <option value="">Selecione</option>
              {ITEM_CONDITION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          <FieldIssueMessage fieldId={id('condition')} />
          </div>
          <MoneyField
            id={id('agreed')}
            label={`Valor atribuído da ${label.toLowerCase()} (R$)`}
            value={line.agreed}
            onChange={(agreed) => onChange({ agreed })}
            invalid={invalid('agreed')}
          />
          <MoneyField
            id={id('listed')}
            label="Preço anunciado (opcional, R$)"
            value={line.listed}
            onChange={(listed) => onChange({ listed })}
            invalid={invalid('listed')}
            placeholder="Em branco = não informado"
          />
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={FIELD_LABEL}>Estado ao entrar no estoque</legend>
          <div className="flex flex-col gap-2 sm:flex-row">
            {STATUS_OPTIONS.map((status) => (
              <label
                key={status}
                className="flex min-h-11 flex-1 cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 text-sm text-[var(--hm-text)]"
              >
                <input
                  type="radio"
                  name={`exchange-status-${line.key}`}
                  checked={line.status === status}
                  onChange={() => onChange({ status })}
                  className="h-4 w-4 accent-[var(--hm-action)]"
                />
                <span>
                  {EXCHANGE_RECEIVED_INITIAL_STATUS_LABELS[status]}
                  <span className="sr-only"> ({label})</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <details>
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-[var(--hm-text)]">
            Marca, modelo e número de série (opcional)
          </summary>
          <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <TextField
              id={id('brand')}
              label="Marca"
              value={line.brand}
              onChange={(brand) => onChange({ brand })}
              maxLength={80}
            />
            <TextField
              id={id('model')}
              label="Modelo"
              value={line.model}
              onChange={(model) => onChange({ model })}
              maxLength={80}
            />
            <TextField
              id={id('serial')}
              label="Número de série"
              value={line.serial}
              onChange={(serial) => onChange({ serial })}
              maxLength={80}
            />
          </div>
        </details>

        {total > 1 ? (
          <div>
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remover ${label.toLowerCase()}`}
              className={SECONDARY_BUTTON}
            >
              <TrashIcon className="h-4 w-4 shrink-0" />
              <span>Remover</span>
            </button>
          </div>
        ) : null}
      </fieldset>
    </li>
  )
}

export function ExchangeTermsForm({
  draft,
  onChange,
  units,
  businessDate,
  errorFieldId,
  onSubmit,
  onAddReceived,
  onRemoveUnit,
}: ExchangeTermsFormProps) {
  const field = (id: string) => ({
    id,
    invalid: errorFieldId === id,
    describedBy: EXCHANGE_ERROR_ID,
  })
  const limit = maxReceivedUnits(units)
  const atLimit = limit !== null && draft.received.length >= limit

  function setReceived(key: number, patch: Partial<ReceivedDraft>) {
    onChange({
      received: draft.received.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    })
  }

  return (
    <form
      id={EXCHANGE_FORM_ID}
      onSubmit={onSubmit}
      noValidate
      aria-label="Dados da troca"
      className="flex flex-col gap-6"
    >
      <Panel compact embedded
        id="titulo-entregues"
        title="Valores das unidades entregues"
        note="O valor atribuído é uma conferência comercial da troca. Não é receita, não entra no caixa e não substitui o custo."
      >
        {units.length === 0 ? (
          <Notice>Escolha acima as unidades que saem em troca.</Notice>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {units.map((unit) => (
              <UnitOutCard
                key={unit.itemId}
                unit={unit}
                value={draft.agreedOut[unit.itemId] ?? ''}
                invalid={errorFieldId === agreedOutFieldId(unit.itemId)}
                onChange={(value) =>
                  onChange({ agreedOut: { ...draft.agreedOut, [unit.itemId]: value } })
                }
                onRemove={onRemoveUnit ? () => onRemoveUnit(unit.itemId) : undefined}
              />
            ))}
          </ul>
        )}
      </Panel>

      <Panel compact embedded
        id="titulo-recebidas"
        title="Unidades recebidas"
        note="Cada unidade recebida vira uma peça nova no estoque, sem criar compra. Ela herda a origem e o custo carregado da troca."
      >
        <ul className="flex flex-col gap-3">
          {draft.received.map((line, index) => (
            <ReceivedCard
              key={line.key}
              line={line}
              index={index}
              total={draft.received.length}
              errorFieldId={errorFieldId}
              onChange={(patch) => setReceived(line.key, patch)}
              onRemove={() =>
                onChange({ received: draft.received.filter((other) => other.key !== line.key) })
              }
            />
          ))}
        </ul>
        <div className="flex flex-col items-start gap-1.5">
          <button
            type="button"
            id="exchange-add-received"
            onClick={onAddReceived}
            disabled={atLimit}
            aria-describedby={errorFieldId === 'exchange-add-received' ? 'exchange-add-received-error' : atLimit ? 'exchange-add-received-note' : undefined}
            className={SECONDARY_BUTTON}
          >
            <PlusIcon className="h-4 w-4 shrink-0" />
            <span>Adicionar unidade recebida</span>
          </button>
          <FieldIssueMessage fieldId="exchange-add-received" />
          {atLimit ? (
            <p id="exchange-add-received-note" className="text-xs text-[var(--hm-text-secondary)]">
              Unidade entregue sem aquisição vinculada só troca 1:1: uma única unidade recebida.
            </p>
          ) : null}
        </div>
      </Panel>

      <Panel compact embedded
        id="titulo-data-volta"
        title="Data e volta em dinheiro"
        note="A data efetiva da volta é a do caixa e não é copiada da data da troca."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            {...field('exchange-date')}
            label="Data da troca"
            type="date"
            value={draft.exchangeDate}
            onChange={(exchangeDate) => onChange({ exchangeDate })}
            max={businessDate ?? undefined}
          />
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className={FIELD_LABEL}>Volta em dinheiro</legend>
          {(['none', 'received_now'] as const satisfies readonly BootChoice[]).map((choice) => (
            <label
              key={choice}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 text-sm text-[var(--hm-text)]"
            >
              <input
                type="radio"
                name="exchange-boot"
                checked={draft.bootChoice === choice}
                onChange={() => onChange({ bootChoice: choice })}
                className="h-4 w-4 accent-[var(--hm-action)]"
              />
              <span>{EXCHANGE_BOOT_KIND_LABELS[choice]}</span>
            </label>
          ))}
          <div
            aria-disabled="true"
            className="hm-surface-subtle flex min-h-11 flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm text-[var(--hm-text-muted)]"
          >
            <span>Volta paga pelo negócio</span>
            <PendingDecisionBadge decision="D-22" />
          </div>
          <div
            aria-disabled="true"
            className="hm-surface-subtle flex min-h-11 flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm text-[var(--hm-text-muted)]"
          >
            <span>Volta a receber depois</span>
            <PendingDecisionBadge decision="D-07" />
          </div>
          <p className="text-xs text-[var(--hm-text-secondary)]">
            Volta paga pelo negócio e volta a receber depois aguardam decisão e não podem ser
            registradas.
          </p>
        </fieldset>

        {draft.bootChoice === 'received_now' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MoneyField
              {...field('exchange-boot-amount')}
              label="Valor da volta recebida (R$)"
              value={draft.bootAmount}
              onChange={(bootAmount) => onChange({ bootAmount })}
            />
            <TextField
              {...field('exchange-boot-date')}
              label="Data efetiva da volta no caixa"
              type="date"
              value={draft.bootDate}
              onChange={(bootDate) => onChange({ bootDate })}
              max={businessDate ?? undefined}
            />
            <PaymentMethodField
              id="exchange-boot-method"
              value={draft.bootMethod}
              onChange={(bootMethod) => onChange({ bootMethod })}
            />
            <TextField
              id="exchange-boot-notes"
              label="Observação da volta (opcional)"
              value={draft.bootNotes}
              onChange={(bootNotes) => onChange({ bootNotes })}
              maxLength={300}
            />
          </div>
        ) : null}
      </Panel>

      <Panel compact embedded id="titulo-contraparte" title="Contraparte e observações">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            id="exchange-counterparty"
            label="Contraparte (opcional)"
            value={draft.counterpartyName}
            onChange={(counterpartyName) => onChange({ counterpartyName })}
            maxLength={120}
          />
          <TextField
            id="exchange-counterparty-contact"
            label="Contato (opcional)"
            value={draft.counterpartyContact}
            onChange={(counterpartyContact) => onChange({ counterpartyContact })}
            maxLength={120}
          />
          <TextField
            id="exchange-evidence"
            label="Evidência ou comprovante (opcional)"
            value={draft.evidence}
            onChange={(evidence) => onChange({ evidence })}
            maxLength={300}
          />
          <TextField
            id="exchange-notes"
            label="Observações (opcional)"
            value={draft.notes}
            onChange={(notes) => onChange({ notes })}
            maxLength={500}
          />
        </div>
      </Panel>
    </form>
  )
}
