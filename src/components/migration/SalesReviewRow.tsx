import { memo, useId } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  formatCompetencePeriod,
  type MigrationRowConflictResolution,
  type ReviewedSalesRowResult,
} from '../../migration'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { ConflictPanel } from './ConflictPanel'
import { shortHash } from './migrationLabels'
import { RECORD_CELL, RECORD_ROW, IssueList } from './migrationUi'
import { REVIEW_STATE_LABELS, SALES_DISPOSITION_LABELS } from './reviewLabels'
import {
  computeLocalSalesTotals,
  errorsForField,
  informedTotalCostToIgnore,
  isSalesRowRevised,
  restoreSalesOriginal,
  setSalesConflictResolution,
  setSalesCostAbsent,
  setSalesDisposition,
  setSalesFlag,
  setSalesProductName,
  setSalesSelected,
  setSalesText,
  setSalesZeroConfirmation,
  type SalesDraftRow,
  type SalesTextField,
} from './reviewModel'
import { Badge, CheckField, FieldMessages, SelectField, TextField } from './reviewUi'

export type SalesRowUpdater = (rowId: string, update: (row: SalesDraftRow) => SalesDraftRow) => void

interface SalesReviewRowProps {
  readonly row: SalesDraftRow
  readonly result: ReviewedSalesRowResult | null
  /** O pré-voo é de antes da última edição: os erros dele são só referência. */
  readonly stale: boolean
  readonly highlighted: boolean
  readonly onUpdate: SalesRowUpdater
}

function originalText(raw: string | null, parsed?: string): string {
  if (raw === null || raw.trim() === '') {
    return 'vazio'
  }
  return parsed ? `“${raw}” (${parsed})` : `“${raw}”`
}

const DISPOSITION_OPTIONS = (
  Object.entries(SALES_DISPOSITION_LABELS) as [keyof typeof SALES_DISPOSITION_LABELS, string][]
).map(([value, label]) => ({ value, label }))

function SalesReviewRowView({ row, result, stale, highlighted, onUpdate }: SalesReviewRowProps) {
  const uid = useId()
  const { submission } = row
  const { original, revised, provenance } = submission
  const rowId = submission.rowId
  const serverErrors = result?.fieldErrors ?? []
  const totals = computeLocalSalesTotals(submission)
  const hasSubtotalDivergence = totals.costDivergent || totals.revenueDivergent
  const ignoredInformedTotal = informedTotalCostToIgnore(row)
  const ignoresInformedTotal =
    ignoredInformedTotal !== null &&
    revised.unitCostCents === null &&
    revised.zeroConfirmations.unitCostAbsentConfirmed === true
  const productText = (revised.productName ?? '').trim()
  const showNumericConfirm = original.isNumericProductName || /^\d+$/.test(productText)
  const state = result ? REVIEW_STATE_LABELS[result.reviewState] : null
  const revisedByUser = isSalesRowRevised(row)
  const selected = submission.selected
  const confirming = submission.disposition === 'confirm_legacy_sale'

  const edit = (update: (current: SalesDraftRow) => SalesDraftRow) => onUpdate(rowId, update)
  const setText = (field: SalesTextField) => (text: string) => edit((current) => setSalesText(current, field, text))
  const resolve = (resolution: MigrationRowConflictResolution | null) =>
    edit((current) => setSalesConflictResolution(current, resolution))

  const dispositionValue = submission.disposition === 'ongoing_operation_link_pending_decision'
    ? 'keep_in_review'
    : submission.disposition

  return (
    <tr role="row"
      id={`review-row-${rowId}`}
      tabIndex={-1}
      className={`${RECORD_ROW} outline-offset-2 ${
        highlighted ? 'ring-2 ring-[var(--hm-attention)]' : ''
      }`}
    >
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 items-start gap-3">
          <input
            id={`${uid}-selected`}
            type="checkbox"
            checked={selected}
            onChange={(event) => edit((current) => setSalesSelected(current, event.target.checked))}
            aria-label={`Incluir no lote: linha ${provenance.rowNumber} · ${row.label}`}
            className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
          />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold text-[var(--hm-text)]">{row.label}</p>
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Linha {provenance.rowNumber} · aba {provenance.sheetName}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {!selected ? <Badge tone="neutral">Fora do lote</Badge> : null}
              {revisedByUser ? <Badge tone="action">Valores revisados</Badge> : null}
              {state && !stale ? <Badge tone={state.tone}>{state.label}</Badge> : null}
              {state && stale ? <Badge tone="neutral">Conferência desatualizada</Badge> : null}
            </div>
          </div>
        </div>
      </td>
      <td role="cell" className={RECORD_CELL}>
        <div className="flex min-w-0 flex-col gap-3">
          {selected ? (
            <>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                  <TextField
                    id={`${uid}-product`}
                    label="Produto"
                    value={revised.productName ?? ''}
                    onChange={(value) => edit((current) => setSalesProductName(current, value))}
                    original={originalText(original.rawProductName)}
                    serverErrors={errorsForField(serverErrors, 'productName')}
                    stale={stale}
                  />
                  {showNumericConfirm ? (
                    <CheckField
                      id={`${uid}-numeric`}
                      checked={revised.numericProductNameConfirmed}
                      onChange={(value) => edit((current) => setSalesFlag(current, 'numericProductNameConfirmed', value))}
                      hint="O nome só tem dígitos. Edite a descrição acima ou confirme que ele está correto."
                    >
                      Confirmo que o nome numérico “{productText || original.rawProductName}” está correto
                    </CheckField>
                  ) : null}
                </div>

                <TextField
                  id={`${uid}-quantity`}
                  label="Quantidade"
                  value={row.texts.quantity}
                  onChange={setText('quantity')}
                  inputMode="numeric"
                  original={originalText(original.rawQuantity)}
                  localMessage={row.textErrors.quantity}
                  serverErrors={errorsForField(serverErrors, 'quantity')}
                  stale={stale}
                  placeholder="Vazio = ausente"
                />

                <TextField
                  id={`${uid}-competence`}
                  label="Competência (mês e ano)"
                  type="month"
                  value={row.texts.competence}
                  onChange={setText('competence')}
                  original={`${formatCompetencePeriod(original.suggestedCompetence)}`}
                  localMessage={row.textErrors.competence}
                  serverErrors={errorsForField(serverErrors, 'competence')}
                  stale={stale}
                >
                  <p className="text-[11px] text-[var(--hm-text-muted)]">
                    Mês conhecido não registra dia, data de pagamento nem giro. Vazio = sem competência.
                  </p>
                </TextField>

                <TextField
                  id={`${uid}-cost`}
                  label="Custo unitário"
                  value={row.texts.unitCost}
                  onChange={setText('unitCost')}
                  inputMode="decimal"
                  original={originalText(
                    original.rawUnitCost,
                    original.unitCostCents === null ? undefined : formatBrlCents(original.unitCostCents),
                  )}
                  localMessage={row.textErrors.unitCost}
                  serverErrors={errorsForField(serverErrors, 'unitCostCents')}
                  stale={stale}
                  placeholder="Vazio = ausente"
                >
                  {revised.unitCostCents === 0 ? (
                    <CheckField
                      id={`${uid}-cost-zero`}
                      checked={revised.zeroConfirmations.unitCostZeroConfirmed}
                      onChange={(value) => edit((current) => setSalesZeroConfirmation(current, 'unitCostZeroConfirmed', value))}
                      hint="Vale só para este valor, nesta linha. Mudar o custo desfaz a confirmação."
                    >
                      Confirmo que o custo unitário é R$ 0,00 nesta linha
                    </CheckField>
                  ) : null}
                  {revised.unitCostCents === null ? (
                    <CheckField
                      id={`${uid}-cost-absent`}
                      checked={revised.zeroConfirmations.unitCostAbsentConfirmed === true}
                      onChange={(value) => edit((current) => setSalesCostAbsent(current, value))}
                      hint={
                        ignoredInformedTotal === null
                          ? 'O custo fica sem informação, nunca R$ 0,00. A receita entra no histórico; lucro e margem desta venda ficam indisponíveis. Digitar um custo desfaz a escolha.'
                          : `A planilha informa custo total de ${formatBrlCents(ignoredInformedTotal)} para esta venda. Ao escolher esta opção esse total é ignorado e o custo fica sem informação, nunca R$ 0,00. Você precisa confirmar que está ciente logo abaixo.`
                      }
                    >
                      Não sei quanto custou
                    </CheckField>
                  ) : null}
                </TextField>

                <TextField
                  id={`${uid}-price`}
                  label="Preço de venda unitário"
                  value={row.texts.unitSalePrice}
                  onChange={setText('unitSalePrice')}
                  inputMode="decimal"
                  original={originalText(
                    original.rawUnitSalePrice,
                    original.unitSalePriceCents === null ? undefined : formatBrlCents(original.unitSalePriceCents),
                  )}
                  localMessage={row.textErrors.unitSalePrice}
                  serverErrors={errorsForField(serverErrors, 'unitSalePriceCents')}
                  stale={stale}
                  placeholder="Vazio = ausente"
                >
                  {revised.unitSalePriceCents === 0 ? (
                    <CheckField
                      id={`${uid}-price-zero`}
                      checked={revised.zeroConfirmations.unitSalePriceZeroConfirmed}
                      onChange={(value) =>
                        edit((current) => setSalesZeroConfirmation(current, 'unitSalePriceZeroConfirmed', value))
                      }
                      hint="Vale só para este valor, nesta linha. Mudar o preço desfaz a confirmação."
                    >
                      Confirmo que o preço de venda unitário é R$ 0,00 nesta linha
                    </CheckField>
                  ) : null}
                </TextField>
              </div>

              <dl
                aria-label={`Subtotais recalculados da linha ${provenance.rowNumber}`}
                className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
              >
                <div className="min-w-0">
                  <dt className="text-[11px] text-[var(--hm-text-muted)]">Custo total recalculado</dt>
                  <dd className="text-sm font-semibold tabular-nums text-[var(--hm-text)]">
                    {totals.costCents === null ? 'Indisponível' : formatBrlCents(totals.costCents)}
                  </dd>
                  <dd className="text-[11px] text-[var(--hm-text-muted)]">
                    informado na planilha:{' '}
                    {original.informedTotalCostCents === null ? 'ausente' : formatBrlCents(original.informedTotalCostCents)}
                    {totals.costDivergent ? ' · diverge' : ''}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] text-[var(--hm-text-muted)]">Receita total recalculada</dt>
                  <dd className="text-sm font-semibold tabular-nums text-[var(--hm-text)]">
                    {totals.revenueCents === null ? 'Indisponível' : formatBrlCents(totals.revenueCents)}
                  </dd>
                  <dd className="text-[11px] text-[var(--hm-text-muted)]">
                    informada na planilha:{' '}
                    {original.informedTotalRevenueCents === null
                      ? 'ausente'
                      : formatBrlCents(original.informedTotalRevenueCents)}
                    {totals.revenueDivergent ? ' · diverge' : ''}
                  </dd>
                </div>
              </dl>
              {hasSubtotalDivergence || ignoresInformedTotal ? (
                <div className="flex flex-col gap-1">
                  <CheckField
                    id={`${uid}-subtotal`}
                    checked={revised.subtotalDivergenceConfirmed}
                    onChange={(value) => edit((current) => setSalesFlag(current, 'subtotalDivergenceConfirmed', value))}
                    hint={
                      ignoresInformedTotal
                        ? `A planilha informa custo total de ${formatBrlCents(ignoredInformedTotal)}, mas a venda será confirmada sem custo e esse total será ignorado.${hasSubtotalDivergence ? ' Vale também para a diferença de subtotal desta linha.' : ''}`
                        : 'O subtotal recalculado difere do valor informado ou em cache. Conferi e aceito a diferença.'
                    }
                  >
                    {ignoresInformedTotal
                      ? hasSubtotalDivergence
                        ? 'Estou ciente de que o custo total da planilha será ignorado e confirmo a divergência de subtotal desta linha'
                        : 'Estou ciente de que o custo total informado na planilha será ignorado'
                      : 'Confirmo a divergência de subtotal desta linha'}
                  </CheckField>
                  <FieldMessages
                    id={`${uid}-subtotal-errors`}
                    serverErrors={errorsForField(serverErrors, 'subtotals')}
                    stale={stale}
                  />
                </div>
              ) : null}

              <SelectField
                id={`${uid}-disposition`}
                label="O que fazer com esta linha"
                value={dispositionValue}
                onChange={(value) =>
                  edit((current) => setSalesDisposition(current, value as keyof typeof SALES_DISPOSITION_LABELS))
                }
                options={DISPOSITION_OPTIONS}
                serverErrors={errorsForField(serverErrors, 'disposition')}
                stale={stale}
                hint="Vincular a uma operação em andamento não está disponível."
              />

              {result?.conflict ? (
                <ConflictPanel
                  idBase={`${uid}-sales`}
                  conflict={result.conflict}
                  rowKind="sales"
                  resolution={submission.conflictResolution}
                  requiresDecision={confirming}
                  serverErrors={errorsForField(serverErrors, 'conflictResolution')}
                  stale={stale}
                  onResolve={resolve}
                />
              ) : null}

              {serverErrors.filter((error) => error.field === 'row').length > 0 ? (
                <FieldMessages
                  id={`${uid}-row-errors`}
                  serverErrors={errorsForField(serverErrors, 'row')}
                  stale={stale}
                />
              ) : null}

              <IssueList issues={original.originalIssues} label={`Pendências originais da linha ${provenance.rowNumber}`} />
            </>
          ) : null}

          <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
            Fonte: {provenance.fileName} · aba “{provenance.sheetName}” · linha {provenance.rowNumber} · SHA-256{' '}
            <span className="font-mono">{shortHash(provenance.contentSha256)}</span> · mapeamento {provenance.mappingVersion}
          </p>

          {revisedByUser || Object.keys(row.textErrors).length > 0 ? (
            <div>
              <button type="button" onClick={() => edit(restoreSalesOriginal)} className={SECONDARY_BUTTON}>
                Restaurar valores originais da linha {provenance.rowNumber}
              </button>
            </div>
          ) : null}
        </div>
      </td>
    </tr>
  )
}

export const SalesReviewRow = memo(SalesReviewRowView)
