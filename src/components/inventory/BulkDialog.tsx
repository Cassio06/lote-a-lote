import { useEffect, useRef } from 'react'
import { formatBrlCents, parseBrlInputToCents } from '../../domain/acquisitions'

export type BatchKind = 'release' | 'price'

const btn =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'
const btnPrimary =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--hm-action)] px-3 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'

interface BulkDialogProps {
  readonly kind: BatchKind
  readonly count: number
  readonly priceInput: string
  readonly onPriceInput: (value: string) => void
  readonly error: string | null
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export function BulkDialog({ kind, count, priceInput, onPriceInput, error, onCancel, onConfirm }: BulkDialogProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input, button')?.focus()
  }, [])
  const title = kind === 'release' ? `Liberar ${count} ${count === 1 ? 'unidade' : 'unidades'}?` : `Definir preço de ${count} ${count === 1 ? 'unidade' : 'unidades'}`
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
        {kind === 'release' ? (
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Cada unidade recebe um registro de inspeção e passa a ficar disponível para venda. As unidades são
            processadas uma a uma e falhas não interrompem as demais.
          </p>
        ) : (
          <>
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
                  onConfirm()
                }
              }}
              placeholder="Ex.: 1.250,00"
              className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
            />
            {priceInput.trim() ? (
              (() => {
                const parsed = parseBrlInputToCents(priceInput)
                return parsed.ok && parsed.value !== null ? (
                  <p className="text-xs text-[var(--hm-text-muted)]">Será aplicado: {formatBrlCents(parsed.value)}</p>
                ) : null
              })()
            ) : null}
          </>
        )}
        {error ? <p role="alert" className="text-sm text-[var(--hm-attention)]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={btn} onClick={onCancel}>Cancelar</button>
          <button type="button" className={btnPrimary} onClick={onConfirm}>
            {kind === 'release' ? 'Liberar' : 'Aplicar preço'}
          </button>
        </div>
      </div>
    </div>
  )
}
