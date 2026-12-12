import { useId } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { LockIcon } from '../Icons'
import { FACTS_GRID, Fact, Notice, Panel } from '../reservations/reservationUi'
import { SALE_LINE_STATE_LABELS, describeUnit, formatMoneyOrUnavailable } from './adjustmentFormat'
import type { LoadView, OriginalSaleView, SaleLineView } from './adjustmentTypes'
import { Badge, CostValue, LoadGate } from './adjustmentUi'

export interface OriginalSaleHistoryPanelProps {
  readonly sale: LoadView<OriginalSaleView>
  readonly selectedLineIds: readonly string[]
  readonly onSelectionChange: (lineIds: readonly string[]) => void
  readonly onRetry: () => void
  readonly onContinue: (lineIds: readonly string[]) => void
  /** Texto do botão principal; o padrão serve ao estorno de devolução. */
  readonly continueLabel?: string
  /** Bloqueia a seleção, por exemplo enquanto há uma confirmação pendente. */
  readonly lockedReason?: string
}

function LineChoice({
  line,
  checked,
  locked,
  onToggle,
}: {
  readonly line: SaleLineView
  readonly checked: boolean
  readonly locked: boolean
  readonly onToggle: () => void
}) {
  const baseId = useId()
  const noteId = `${baseId}-note`
  const disabled = locked || !line.selectable
  const reason = !line.selectable ? (line.unavailableReason ?? 'Esta linha não pode ser devolvida agora.') : null
  return (
    <li>
      <label
        htmlFor={baseId}
        className={`hm-surface-subtle flex min-h-11 min-w-0 items-start gap-3 rounded-xl border p-3 ${
          checked ? 'border-[var(--hm-action)]' : 'border-transparent'
        } ${disabled ? '' : 'cursor-pointer'}`}
      >
        <input
          id={baseId}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={onToggle}
          aria-describedby={reason ? noteId : undefined}
          className="mt-0.5 h-5 w-5 shrink-0"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold break-words text-[var(--hm-text)]">{line.unitLabel}</span>
            <Badge tone={line.state === 'sold' ? 'action' : 'neutral'}>{SALE_LINE_STATE_LABELS[line.state]}</Badge>
            <Badge>Ciclo {line.cycleNumber}</Badge>
          </span>
          <span className="text-xs break-words text-[var(--hm-text-secondary)]">{describeUnit(line.sku, line.serial)}</span>
          <span className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs min-[380px]:grid-cols-2">
            <span className="text-[var(--hm-text-secondary)]">
              Valor rateado na venda:{' '}
              <strong className="tabular-nums text-[var(--hm-text)]">{formatMoneyOrUnavailable(line.allocatedPriceCents)}</strong>
            </span>
            <span className="text-[var(--hm-text-secondary)]">
              Custo da unidade:{' '}
              <strong className="tabular-nums text-[var(--hm-text)]">
                <CostValue cents={line.unitCostCents} label="Não apurado" />
              </strong>
            </span>
          </span>
          {reason ? (
            <span id={noteId} className="flex items-start gap-1.5 text-xs break-words text-[var(--hm-attention)]">
              <LockIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {reason}
            </span>
          ) : null}
        </span>
      </label>
    </li>
  )
}

export function OriginalSaleHistoryPanel({
  sale,
  selectedLineIds,
  onSelectionChange,
  onRetry,
  onContinue,
  continueLabel = 'Revisar devolução',
  lockedReason,
}: OriginalSaleHistoryPanelProps) {
  return (
    <LoadGate
      state={sale}
      title="Não foi possível carregar a venda original"
      loadingLabel="Carregando a venda original…"
      emptyMessage="Nenhuma venda original encontrada para este registro."
      onRetry={onRetry}
    >
      {(data) => {
        const locked = Boolean(lockedReason)
        const selectable = data.lines.filter((line) => line.selectable).map((line) => line.lineId)
        const selected = new Set(selectedLineIds.filter((id) => selectable.includes(id)))
        const allSelected = selectable.length > 0 && selected.size === selectable.length
        const toggle = (lineId: string) => {
          const next = new Set(selected)
          if (next.has(lineId)) next.delete(lineId)
          else next.add(lineId)
          onSelectionChange(data.lines.filter((line) => next.has(line.lineId)).map((line) => line.lineId))
        }
        const orderedSelection = data.lines.filter((line) => selected.has(line.lineId)).map((line) => line.lineId)

        return (
          <Panel
            id={`venda-original-${data.saleId}`}
            title={`Venda original ${data.saleCode}`}
            note="A venda original fica como está. Devolução, estorno e reembolso entram como ajustes ligados a ela."
          >
            <dl className={FACTS_GRID}>
              <Fact label="Data da venda" value={formatIsoDatePtBr(data.saleDate)} />
              <Fact label="Cliente" value={data.customerLabel ?? 'Não informado'} />
              <Fact label="Valor cobrado" value={formatBrlCents(data.chargedAmountCents)} />
              <Fact label="Versão da venda" value={String(data.version)} />
            </dl>

            <section aria-labelledby={`historico-${data.saleId}`} className="flex flex-col gap-2">
              <h3 id={`historico-${data.saleId}`} className="text-sm font-bold text-[var(--hm-text)]">
                Histórico da venda
              </h3>
              {data.history.length === 0 ? (
                <Notice>Ainda não há outros fatos registrados além da venda.</Notice>
              ) : (
                <ol aria-label="Histórico da venda original" className="flex flex-col gap-1.5">
                  {data.history.map((entry) => (
                    <li
                      key={entry.key}
                      className="hm-surface-subtle flex min-w-0 flex-col gap-0.5 rounded-lg p-2.5 text-xs min-[380px]:flex-row min-[380px]:items-baseline min-[380px]:justify-between min-[380px]:gap-3"
                    >
                      <span className="min-w-0">
                        <span className="font-semibold break-words text-[var(--hm-text)]">{entry.label}</span>
                        <span className="text-[var(--hm-text-secondary)]"> · {formatIsoDatePtBr(entry.date)}</span>
                        {entry.note ? <span className="block break-words text-[var(--hm-text-secondary)]">{entry.note}</span> : null}
                      </span>
                      <span className="font-bold tabular-nums text-[var(--hm-text)]">{formatMoneyOrUnavailable(entry.amountCents)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0" disabled={locked}>
              <legend className="mb-1 text-sm font-bold text-[var(--hm-text)]">
                {data.isKit ? 'Escolha as unidades do kit que voltam' : 'Unidade da venda'}
              </legend>
              {data.lines.length === 0 ? (
                <Notice>Esta venda não tem linhas para devolver.</Notice>
              ) : (
                <ul className="flex flex-col gap-2">
                  {data.lines.map((line) => (
                    <LineChoice
                      key={line.lineId}
                      line={line}
                      checked={selected.has(line.lineId)}
                      locked={locked}
                      onToggle={() => toggle(line.lineId)}
                    />
                  ))}
                </ul>
              )}
            </fieldset>

            {lockedReason ? (
              <p role="status" className="hm-badge-attention rounded-xl p-3 text-sm">
                {lockedReason}
              </p>
            ) : null}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p role="status" className="text-sm font-semibold text-[var(--hm-text)]">
                {selected.size === 0
                  ? 'Nenhuma unidade selecionada.'
                  : `${selected.size} de ${data.lines.length} ${data.lines.length === 1 ? 'unidade selecionada' : 'unidades selecionadas'}.`}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row [&>button]:w-full sm:[&>button]:w-auto">
                {data.isKit && selectable.length > 1 ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onSelectionChange(allSelected ? [] : data.lines.filter((line) => line.selectable).map((line) => line.lineId))}
                    className={SECONDARY_BUTTON}
                  >
                    {allSelected ? 'Limpar seleção' : 'Selecionar todas as disponíveis'}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={locked || selected.size === 0}
                  onClick={() => onContinue(orderedSelection)}
                  className={PRIMARY_BUTTON}
                >
                  {continueLabel}
                </button>
              </div>
            </div>
          </Panel>
        )
      }}
    </LoadGate>
  )
}
