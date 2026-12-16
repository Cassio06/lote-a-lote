import { useEffect, useRef } from 'react'

export type BatchKind = 'release' | 'price'

const btn =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'
const btnPrimary =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--hm-action)] px-3 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'

interface BulkDialogProps {
  readonly count: number
  readonly priceInput: string
  readonly onPriceInput: (value: string) => void
  readonly error: string | null
  readonly onCancel: () => void
  readonly onReview: () => void
}

export function BulkDialog({ count, priceInput, onPriceInput, error, onCancel, onReview }: BulkDialogProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input, button')?.focus()
  }, [])
  const title = `Definir preço de ${count} ${count === 1 ? 'unidade' : 'unidades'}`
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="titulo-lote-estoque"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
        className="hm-surface flex w-full max-w-md flex-col gap-3 rounded-2xl p-5"
      >
        <h2 id="titulo-lote-estoque" className="text-lg font-bold text-[var(--hm-text)]">{title}</h2>
        <p className="text-sm text-[var(--hm-text-secondary)]">
          O mesmo preço anunciado será aplicado a cada unidade, uma a uma, com registro no histórico.
        </p>
        <label className="text-sm font-semibold text-[var(--hm-text)]" htmlFor="preco-lote">
          Preço (R$)
        </label>
        <input
          id="preco-lote"
          type="text"
          inputMode="decimal"
          value={priceInput}
          onChange={(event) => onPriceInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onReview()
            }
          }}
          placeholder="Ex.: 1.250,00"
          className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
        />
        {error ? <p role="alert" className="text-sm text-[var(--hm-attention)]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={btn} onClick={onCancel}>Cancelar</button>
          <button type="button" className={btnPrimary} onClick={onReview}>
            Revisar preço
          </button>
        </div>
      </div>
    </div>
  )
}
