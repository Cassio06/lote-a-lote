import type { ReactNode } from 'react'
import './recordsTable.css'

export interface RecordColumn {
  readonly label: string
  readonly numeric?: boolean
}

export function RecordsTable({ label, columns, children }: {
  readonly label: string
  readonly columns: readonly RecordColumn[]
  readonly children: ReactNode
}) {
  return (
    <div className="vis-records-scroll" role="region" aria-label={`Lista de ${label.toLowerCase()}`} tabIndex={0}>
      <table role="table" aria-label={label} className="vis-records">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map(({ label, numeric }) => (
              <th key={label} role="columnheader" scope="col" className={numeric ? 'vis-number' : undefined}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">{children}</tbody>
      </table>
    </div>
  )
}

export function RecordRow({ columns, values }: {
  readonly columns: readonly RecordColumn[]
  readonly values: readonly ReactNode[]
}) {
  return (
    <tr role="row">
      {columns.map(({ label, numeric }, index) => {
        const classes = numeric ? 'vis-number' : undefined
        return index === 0 ? (
          <th key={label} role="rowheader" scope="row">{values[index]}</th>
        ) : (
          <td key={label} role="cell" className={classes} data-label={label === 'Ações' ? undefined : label}>
            {values[index]}
          </td>
        )
      })}
    </tr>
  )
}

export function RecordValue({ children, note }: { readonly children: ReactNode; readonly note?: ReactNode }) {
  return (
    <div>
      <span className="font-semibold">{children}</span>
      {note ? <p className="mt-1 text-xs text-[var(--hm-text-secondary)]">{note}</p> : null}
    </div>
  )
}
