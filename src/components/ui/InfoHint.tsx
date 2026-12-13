import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import './ui.css'

// Forneça um rótulo específico e o texto explicativo em children. O balão aceita foco e toque.
export function InfoHint({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)

  return (
    <span className="hm-info">
      <button type="button" aria-label={label} aria-describedby={id}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation()
            setOpen(false)
          }
        }}>
        <span aria-hidden="true">?</span>
      </button>
      <span role="tooltip" id={id} hidden={!open}>{children}</span>
    </span>
  )
}
