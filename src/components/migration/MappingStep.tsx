import { useState } from 'react'
import {
  extractHeaderLabelsForRow,
  formatCompetencePeriod,
  type ImportTargetMode,
  type SalesColumnMapping,
  type StockColumnMapping,
} from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON, FIELD, FIELD_LABEL } from '../finance/financeStyles'
import { LAYOUT_KIND_LABELS } from './migrationLabels'
import {
  competenceToMonthValue,
  listBlockingProblems,
  monthValueToChoice,
  type CompetenceChoice,
  type SheetConfig,
  type SheetRef,
} from './migrationModel'
import { Notice, SheetTabs } from './migrationUi'

export type ConfigPatch = (
  sheetKey: string,
  next: SheetConfig,
  options: { readonly resetSelection: boolean },
) => void

const SALES_FIELDS = [
  ['productCol', 'Produto vendido (obrigatório)'],
  ['quantityCol', 'Quantidade'],
  ['unitCostCol', 'Custo unitário'],
  ['totalCostCol', 'Custo total (conferência)'],
  ['unitSalePriceCol', 'Preço de venda unitário'],
  ['totalSalePriceCol', 'Preço de venda total (conferência)'],
] as const

const STOCK_FIELDS = [
  ['productCol', 'Produto ou título (obrigatório)'],
  ['quantityCol', 'Quantidade'],
  ['unitCostCol', 'Custo unitário'],
  ['listedPriceCol', 'Preço anunciado'],
  ['categoryCol', 'Categoria'],
  ['conditionCol', 'Condição física'],
  ['statusCol', 'Situação operacional'],
  ['entryDateCol', 'Data de entrada'],
  ['notesCol', 'Observações'],
] as const

function parseColumn(value: string): number | null {
  if (value === '') {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

interface MappingStepProps {
  readonly refs: readonly SheetRef[]
  readonly onChange: ConfigPatch
  readonly onBack: () => void
  readonly onNext: () => void
}

export function MappingStep({ refs, onChange, onBack, onNext }: MappingStepProps) {
  const [requestedKey, setRequestedKey] = useState<string | null>(null)
  const selectedKey = refs.some((ref) => ref.sheetKey === requestedKey) ? requestedKey! : (refs[0]?.sheetKey ?? '')
  const selected = refs.find((ref) => ref.sheetKey === selectedKey)
  const blockedKeys = refs.filter((ref) => listBlockingProblems(ref.profile, ref.config).length > 0)

  if (!selected) {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="hm-surface-subtle rounded-2xl p-5 text-center text-sm text-[var(--hm-text-secondary)]">
          Nenhuma aba escolhida. Volte aos arquivos e marque ao menos uma aba.
        </p>
        <div>
          <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
            Voltar aos arquivos
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
        Confira o que foi detectado e ajuste o destino, a linha de cabeçalho, as colunas e o mês de
        competência de cada aba. Nada é presumido: coluna sem mapeamento fica como ausente.
      </p>

      <SheetTabs
        idPrefix="migration-mapping"
        ariaLabel="Abas para mapeamento"
        tabs={refs.map((ref) => ({
          key: ref.sheetKey,
          label: `${ref.file.fileName} · ${ref.sheet.name}`,
          detail: listBlockingProblems(ref.profile, ref.config).length > 0 ? 'Requer ação' : LAYOUT_KIND_LABELS[ref.profile.layoutKind],
        }))}
        selectedKey={selectedKey}
        onSelect={setRequestedKey}
      >
        <SheetMappingPanel key={selected.sheetKey} sheetRef={selected} onChange={onChange} />
      </SheetTabs>

      {blockedKeys.length > 0 ? (
        <div role="alert" className="flex flex-col gap-2">
          {blockedKeys.map((ref) => (
            <Notice key={ref.sheetKey} severity="warning">
              {ref.file.fileName} · {ref.sheet.name}: {listBlockingProblems(ref.profile, ref.config).join(' ')}
            </Notice>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
          Voltar aos arquivos
        </button>
        <button type="button" disabled={blockedKeys.length > 0} onClick={onNext} className={PRIMARY_BUTTON}>
          Gerar prévia em memória
        </button>
      </div>
    </div>
  )
}

function SheetMappingPanel({
  sheetRef,
  onChange,
}: {
  readonly sheetRef: SheetRef
  readonly onChange: ConfigPatch
}) {
  const { sheetKey, file, sheet, profile, config } = sheetRef
  const idBase = `map-${file.fileId}-${sheet.sheetIndex}`
  const [monthError, setMonthError] = useState<string | null>(null)

  if (profile.layoutKind === 'patrimony_optional') {
    return (
      <article className="hm-surface flex flex-col gap-2 rounded-2xl p-4 sm:p-5">
        <h3 className="break-words text-base font-semibold text-[var(--hm-text)]">
          {file.fileName} · {sheet.name}
        </h3>
        <Notice severity="info">
          Aba patrimonial: a importação patrimonial é uma opção futura (MIG-04) e esta aba não vira venda nem
          estoque. Ela aparece na prévia somente como aviso.
        </Notice>
      </article>
    )
  }

  const activeMapping = config.targetMode === 'initial_stock' ? config.stockMapping : config.salesMapping
  const headerRow = activeMapping.headerRowNumber
  const columns = extractHeaderLabelsForRow(sheet, headerRow)
  const mappedValues =
    config.targetMode === 'initial_stock'
      ? Object.entries(config.stockMapping).filter(([key]) => key !== 'headerRowNumber')
      : Object.entries(config.salesMapping).filter(([key]) => key !== 'headerRowNumber')
  const usedColumns = mappedValues.map(([, value]) => value).filter((value): value is number => typeof value === 'number')
  const repeated = Array.from(new Set(usedColumns.filter((value, index) => usedColumns.indexOf(value) !== index)))
  const monthValue = competenceToMonthValue(config.competence, profile.suggestedCompetence)

  function update(next: Partial<SheetConfig>, resetSelection: boolean) {
    onChange(sheetKey, { ...config, ...next }, { resetSelection })
  }

  function changeTarget(value: string) {
    const targetMode: ImportTargetMode | null =
      value === 'historical_sales' || value === 'initial_stock' ? value : null
    update({ targetMode }, true)
  }

  function changeHeaderRow(value: string) {
    const headerRowNumber = value === '' ? null : Number.parseInt(value, 10)
    if (config.targetMode === 'initial_stock') {
      update({ stockMapping: { ...config.stockMapping, headerRowNumber } }, true)
    } else {
      update({ salesMapping: { ...config.salesMapping, headerRowNumber } }, true)
    }
  }

  function changeSales(field: keyof SalesColumnMapping, value: string) {
    update({ salesMapping: { ...config.salesMapping, [field]: parseColumn(value) } }, true)
  }

  function changeStock(field: keyof StockColumnMapping, value: string) {
    update({ stockMapping: { ...config.stockMapping, [field]: parseColumn(value) } }, true)
  }

  function changeCompetence(choice: CompetenceChoice) {
    update({ competence: choice }, false)
  }

  function onMonthInput(value: string) {
    const choice = monthValueToChoice(value)
    if (choice === null) {
      setMonthError('Informe um mês válido entre 1970 e 2100.')
      return
    }
    setMonthError(null)
    changeCompetence(choice)
  }

  const fields = config.targetMode === 'initial_stock' ? STOCK_FIELDS : SALES_FIELDS
  const sample = sheet.rows.slice(0, 40)

  return (
    <article className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-[var(--hm-border)] pb-3">
        <div className="min-w-0">
          <h3 className="break-words text-base font-semibold text-[var(--hm-text)]">
            {file.fileName} · aba “{sheet.name}”
          </h3>
          <p className="mt-1 break-words text-xs text-[var(--hm-text-secondary)]">{profile.layoutReason}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className="hm-badge-action rounded-full px-2.5 py-1 text-xs font-semibold">
            {LAYOUT_KIND_LABELS[profile.layoutKind]}
          </span>
          {profile.requiresExplicitMapping ? (
            <span className="hm-badge-attention rounded-full px-2.5 py-1 text-xs font-semibold">
              Mapeamento explícito
            </span>
          ) : null}
        </div>
      </div>

      <dl className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3">
          <dt className="text-[11px] font-semibold text-[var(--hm-text-muted)]">Competência sugerida</dt>
          <dd className="mt-0.5 break-words text-sm font-semibold text-[var(--hm-text)]">
            {formatCompetencePeriod(profile.suggestedCompetence)}
            <span className="block text-[11px] font-normal text-[var(--hm-text-muted)]">
              {profile.suggestedCompetenceSource === 'file_name'
                ? 'vinda do nome do arquivo'
                : profile.suggestedCompetenceSource === 'sheet_content'
                  ? 'vinda do conteúdo da aba'
                  : 'nenhuma pista encontrada'}
            </span>
          </dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3">
          <dt className="text-[11px] font-semibold text-[var(--hm-text-muted)]">Linhas de controle</dt>
          <dd className="mt-0.5 break-words text-sm font-semibold text-[var(--hm-text)]">
            {profile.totalRowNumbers.length > 0 || profile.finalReportRowNumbers.length > 0
              ? [
                  profile.totalRowNumbers.length > 0 ? `TOTAL: linha(s) ${profile.totalRowNumbers.join(', ')}` : null,
                  profile.finalReportRowNumbers.length > 0
                    ? `Relatório final: linha(s) ${profile.finalReportRowNumbers.join(', ')}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : 'Nenhuma detectada'}
          </dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3">
          <dt className="text-[11px] font-semibold text-[var(--hm-text-muted)]">Estrutura lida</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--hm-text)]">
            {sheet.rowCount} linha(s) · {sheet.maxColumnCount} coluna(s)
          </dd>
        </div>
      </dl>

      {file.extension === '.csv' ? (
        <Notice severity="info">
          Separador detectado: {file.detectedDelimiter === '\t' ? 'tabulação' : (file.detectedDelimiter ?? 'não detectado')} ·
          codificação: {file.detectedEncoding ?? 'não detectada'}. Trocar o separador ou a codificação exige reler o
          arquivo e fica como pendência para MIG-02.
        </Notice>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${idBase}-mode`} className={FIELD_LABEL}>
            Destino da preparação
          </label>
          <select
            id={`${idBase}-mode`}
            value={config.targetMode ?? ''}
            onChange={(event) => changeTarget(event.target.value)}
            aria-invalid={config.targetMode === null}
            className={FIELD}
          >
            {config.targetMode === null ? <option value="">Escolha o destino</option> : null}
            <option value="historical_sales">Vendas históricas (competência mensal)</option>
            <option value="initial_stock">Estoque inicial (sem criar unidades)</option>
          </select>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${idBase}-header`} className={FIELD_LABEL}>
            Linha do cabeçalho
          </label>
          <select
            id={`${idBase}-header`}
            value={headerRow === null ? '' : String(headerRow)}
            onChange={(event) => changeHeaderRow(event.target.value)}
            className={FIELD}
          >
            <option value="">Sem cabeçalho (ler desde a primeira linha)</option>
            {sample.map((row) => {
              const preview = Object.values(row.cells)
                .map((cell) => cell.displayText.trim())
                .filter(Boolean)
                .slice(0, 3)
                .join(' | ')
              return (
                <option key={row.rowNumber} value={row.rowNumber}>
                  Linha {row.rowNumber}
                  {preview ? ` — ${preview.slice(0, 48)}` : ''}
                </option>
              )
            })}
          </select>
        </div>

        {config.targetMode !== 'initial_stock' ? (
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${idBase}-month`} className={FIELD_LABEL}>
              Mês de competência
            </label>
            <input
              id={`${idBase}-month`}
              type="month"
              value={monthValue}
              onChange={(event) => onMonthInput(event.target.value)}
              aria-invalid={monthError !== null}
              aria-describedby={`${idBase}-month-help`}
              className={FIELD}
            />
            <p id={`${idBase}-month-help`} className="text-[11px] text-[var(--hm-text-muted)]">
              {monthError ??
                (config.competence.kind === 'absent'
                  ? 'Competência ausente por escolha sua. Nenhuma data é presumida.'
                  : config.competence.kind === 'month'
                    ? 'Mês informado por você. Somente o mês; nenhuma data de venda ou recebimento é inferida.'
                    : 'Mês sugerido pela detecção. Somente o mês; nenhuma data de venda ou recebimento é inferida.')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={config.competence.kind === 'suggested'}
                onClick={() => {
                  setMonthError(null)
                  changeCompetence({ kind: 'suggested' })
                }}
                className={`${SECONDARY_BUTTON} !min-h-9 !px-2.5 !py-1 !text-xs`}
              >
                Usar a sugerida
              </button>
              <button
                type="button"
                disabled={config.competence.kind === 'absent'}
                onClick={() => {
                  setMonthError(null)
                  changeCompetence({ kind: 'absent' })
                }}
                className={`${SECONDARY_BUTTON} !min-h-9 !px-2.5 !py-1 !text-xs`}
              >
                Sem competência
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {config.targetMode === null ? (
        <Notice severity="warning">
          O layout não permite inferir o destino. Escolha entre vendas históricas e estoque inicial para ver as
          colunas.
        </Notice>
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            Colunas ({config.targetMode === 'initial_stock' ? 'estoque inicial' : 'vendas históricas'})
          </p>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {fields.map(([field, label]) => {
              const current =
                config.targetMode === 'initial_stock'
                  ? config.stockMapping[field as keyof StockColumnMapping]
                  : config.salesMapping[field as keyof SalesColumnMapping]
              return (
                <div key={field} className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={`${idBase}-${field}`} className={FIELD_LABEL}>
                    {label}
                  </label>
                  <select
                    id={`${idBase}-${field}`}
                    value={current === null || current === undefined ? '' : String(current)}
                    onChange={(event) =>
                      config.targetMode === 'initial_stock'
                        ? changeStock(field as keyof StockColumnMapping, event.target.value)
                        : changeSales(field as keyof SalesColumnMapping, event.target.value)
                    }
                    aria-invalid={field === 'productCol' && current === null}
                    className={FIELD}
                  >
                    <option value="">Não mapeada (ausente)</option>
                    {columns.map((column) => (
                      <option key={column.colIndex} value={column.colIndex}>
                        {column.label}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>
          {repeated.length > 0 ? (
            <Notice severity="warning">
              Uma mesma coluna está mapeada para mais de um campo. Confira se é isso mesmo antes de gerar a prévia.
            </Notice>
          ) : null}
          <div>
            <button
              type="button"
              onClick={() =>
                update(
                  { salesMapping: profile.salesMapping, stockMapping: profile.stockMapping },
                  true,
                )
              }
              className={SECONDARY_BUTTON}
            >
              Restaurar a detecção automática
            </button>
          </div>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-[var(--hm-text-muted)]">
        Alterar valores célula a célula não faz parte desta etapa e fica como pendência para MIG-02: aqui você
        escolhe o que ler e o que revisar, sem editar o conteúdo da planilha.
      </p>
    </article>
  )
}
