import type { ReactNode } from 'react'
import './ui.css'

interface StatItem {
  readonly label: string
  readonly value: string | number | null | undefined
  readonly note?: string
  readonly hint?: ReactNode
}

// Passe de dois a cinco indicadores. Valores nulos aparecem como «Sem dado».
export function StatStrip({ items }: { readonly items: readonly StatItem[] }) {
  return (
    <dl className="hm-stat-strip">
      {items.map(({ label, value, note, hint }) => (
        <div key={label} className="hm-stat">
          <dt>{label}{hint}</dt>
          <dd>{value ?? 'Sem dado'}</dd>
          {note && <dd className="hm-stat-note">{note}</dd>}
        </div>
      ))}
    </dl>
  )
}
