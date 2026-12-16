import { shortHash } from './migrationLabels'
import { InfoHint } from '../ui/InfoHint'
import { describeImportNote } from './migrationModel'
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { RowIssue } from '../../migration'
import { AlertTriangleIcon, CheckCircleIcon } from '../Icons'
import { SEVERITY_LABELS } from './migrationLabels'

export function Notice({
  severity,
  children,
}: {
  readonly severity: RowIssue['severity']
  readonly children: ReactNode
}) {
  const tone = severity === 'info' ? 'hm-surface-subtle text-[var(--hm-text-secondary)]' : 'hm-badge-attention'
  return (
    <div className={`flex items-start gap-2 rounded-xl p-3 text-xs leading-relaxed ${tone}`}>
      {severity === 'info' ? null : <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
      <p className="min-w-0 break-words">
        <strong>{SEVERITY_LABELS[severity]}: </strong>
        {children}
      </p>
    </div>
  )
}

export function IssueList({ issues, label }: { readonly issues: readonly RowIssue[]; readonly label: string }) {
  if (issues.length === 0) {
    return (
      <p className="hm-badge-gain inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold">
        <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Sem pendências
      </p>
    )
  }
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {issues.map((issue, index) => (
        <li
          key={`${issue.code}-${index}`}
          className={[
            'flex items-start gap-1.5 rounded-lg px-2 py-1 text-[11px] leading-snug',
            issue.severity === 'info' ? 'hm-surface-subtle text-[var(--hm-text-secondary)]' : 'hm-badge-attention',
          ].join(' ')}
        >
          {issue.severity === 'info' ? null : (
            <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 break-words">
            <strong>{SEVERITY_LABELS[issue.severity]}: </strong>
            {describeImportNote(issue.message)}
          </span>
        </li>
      ))}
    </ul>
  )
}

export interface SheetTabItem {
  readonly key: string
  readonly label: string
  readonly detail?: string
}

/**
 * Abas com o padrão WAI-ARIA: setas, Home e End movem o foco e a seleção; somente a aba
 * ativa entra na ordem de Tab, e o painel correspondente recebe o foco por Tab.
 */
export function SheetTabs({
  idPrefix,
  ariaLabel,
  tabs,
  selectedKey,
  onSelect,
  children,
}: {
  readonly idPrefix: string
  readonly ariaLabel: string
  readonly tabs: readonly SheetTabItem[]
  readonly selectedKey: string
  readonly onSelect: (key: string) => void
  readonly children: ReactNode
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>())
  const tabId = (key: string) => `${idPrefix}-tab-${tabs.findIndex((tab) => tab.key === key)}`
  const panelId = `${idPrefix}-panel`

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1
    const targets: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }
    const target = targets[event.key]
    if (target === undefined) {
      return
    }
    event.preventDefault()
    const next = tabs[target]
    if (next) {
      onSelect(next.key)
      refs.current.get(next.key)?.focus()
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        role="tablist"
        aria-label={ariaLabel}
        className="flex min-w-0 gap-1.5 overflow-x-auto pb-1"
      >
        {tabs.map((tab, index) => {
          const selected = tab.key === selectedKey
          return (
            <button
              key={tab.key}
              ref={(node) => {
                if (node) {
                  refs.current.set(tab.key, node)
                } else {
                  refs.current.delete(tab.key)
                }
              }}
              id={tabId(tab.key)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(tab.key)}
              onKeyDown={(event) => move(event, index)}
              className={[
                'flex min-h-11 max-w-[16rem] shrink-0 cursor-pointer flex-col items-start justify-center rounded-lg px-3 py-1.5 text-left text-xs font-semibold',
                selected
                  ? 'bg-[var(--hm-action)] text-[var(--hm-action-text)]'
                  : 'border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]',
              ].join(' ')}
            >
              <span className="max-w-full truncate">{tab.label}</span>
              {tab.detail ? (
                <span className="max-w-full truncate text-[11px] font-normal opacity-90">{tab.detail}</span>
              ) : null}
            </button>
          )
        })}
      </div>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(selectedKey)}
        tabIndex={0}
        className="min-w-0 rounded-xl"
      >
        {children}
      </div>
    </div>
  )
}

export function MigrationTable({ label, detail, children }: {
  readonly label: string
  readonly detail: string
  readonly children: ReactNode
}) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl" tabIndex={0} role="region" aria-label={label}>
      <table
        role="table"
        aria-label={label}
        className="w-full table-fixed border-collapse text-left text-sm tabular-nums max-sm:block"
      >
        <thead className="max-sm:sr-only">
          <tr className="text-xs text-[var(--hm-text-muted)] [&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
            <th scope="col" className="w-[30%]">Registro</th>
            <th scope="col">{detail}</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-sm:flex max-sm:flex-col max-sm:gap-2">
          {children}
        </tbody>
      </table>
    </div>
  )
}

export const RECORD_ROW = 'min-w-0 border-b border-[var(--hm-border-strong)] text-xs max-sm:flex max-sm:flex-col max-sm:rounded-xl max-sm:border max-sm:bg-[var(--hm-surface-subtle)]'
export const RECORD_CELL = 'min-w-0 break-words px-3 py-4 align-top max-sm:block'

interface RowProvenanceProps {
  readonly provenance: {
    readonly fileName: string
    readonly sheetName: string
    readonly rowNumber: number
    readonly contentSha256: string
    readonly mappingVersion: string
  }
}

export function RowProvenance({ provenance }: RowProvenanceProps) {
  return (
    <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
      Fonte: {provenance.fileName} · aba “{provenance.sheetName}” · linha {provenance.rowNumber}
      <span className="block [&_.hm-info]:flex! [&_.hm-info]:flex-col [&_[role=tooltip]]:static! [&_[role=tooltip]]:w-auto!">
        <InfoHint label="Detalhes da origem da linha">
          SHA-256 {shortHash(provenance.contentSha256)} · mapeamento {provenance.mappingVersion}
        </InfoHint>
      </span>
    </p>
  )
}
