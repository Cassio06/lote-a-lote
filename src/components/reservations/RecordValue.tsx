import type { ReactNode } from 'react'

export function RecordValue({ children, note }: { readonly children: ReactNode; readonly note?: ReactNode }) {
  return (
    <div>
      <span className="font-semibold">{children}</span>
      {note ? <p className="mt-1 text-xs text-[var(--hm-text-secondary)]">{note}</p> : null}
    </div>
  )
}
