import type { ReactNode } from 'react'
import './ui.css'

export interface DataColumn<Row> {
  readonly label: string
  readonly cell: (row: Row) => ReactNode
  readonly numeric?: boolean
}

interface DataTableProps<Row> {
  readonly label: string
  readonly columns: readonly DataColumn<Row>[]
  readonly rows: readonly Row[]
  readonly rowKey: (row: Row) => string
  readonly openRow?: (row: Row) => { label: string; onClick: () => void } | undefined
  readonly rowActions?: (row: Row) => ReactNode
  readonly empty?: ReactNode
}

// Passe colunas e linhas; openRow cobre a linha com um botão. Use rowActions para controles independentes.
export function DataTable<Row>({ label, columns, rows, rowKey, openRow, rowActions, empty = 'Nenhum registro.' }: DataTableProps<Row>) {
  if (!rows.length) return <p className="hm-table-empty">{empty}</p>

  return (
    <div className="hm-table-container overflow-x-auto">
      <table className="hm-table" aria-label={label} role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column.label} scope="col" role="columnheader" data-numeric={column.numeric}>{column.label}</th>
            ))}
            {rowActions && <th scope="col" role="columnheader"><span className="sr-only">Ações</span></th>}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => {
            const action = openRow?.(row)
            return (
              <tr key={rowKey(row)} role="row" className={action ? 'hm-table-clickable' : undefined}>
                {columns.map((column, index) => (
                  <td key={column.label} role="cell" data-label={column.label} data-numeric={column.numeric}>
                    {index === 0 && action && (
                      <button type="button" className="hm-table-open" aria-label={action.label} onClick={action.onClick} />
                    )}
                    {column.cell(row)}
                  </td>
                ))}
                {rowActions && <td role="cell" className="hm-table-actions">{rowActions(row)}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
