import type { ReactNode } from 'react'
import { FieldIssueContext, type FieldIssue } from './fieldIssueContext'

export function WizardSteps({ review }: { readonly review: boolean }) {
  return (
    <nav aria-label="Etapas do assistente" className="hm-surface rounded-2xl p-3 sm:p-4">
      <ol className="grid grid-cols-2 gap-2 text-sm font-semibold">
        {['Preenchimento', 'Revisão'].map((label, index) => {
          const current = review === (index === 1)
          return (
            <li key={label} aria-current={current ? 'step' : undefined}
              className={`flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] px-2 sm:px-3 ${current ? 'hm-badge-action' : 'hm-surface-subtle text-[var(--hm-text-secondary)]'}`}>
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px]">
                {index + 1}
              </span>
              {label}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export function WizardEditor({ children, summary, actions, alert, issue }: {
  readonly children: ReactNode
  readonly summary: ReactNode
  readonly actions: ReactNode
  readonly alert?: ReactNode
  readonly issue?: FieldIssue | null
}) {
  return (
    <div role="group" aria-label="Resumo e ação principal"
      className={`grid min-w-0 items-start gap-4 ${summary ? 'xl:grid-cols-[minmax(0,1fr)_minmax(14rem,18rem)]' : ''}`}>
      <section aria-label="Preenchimento" className="hm-surface min-w-0 rounded-2xl p-4 sm:p-6">
        <FieldIssueContext value={issue ?? null}>
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
        </FieldIssueContext>
        <footer className="mt-6 flex flex-col gap-3 border-t border-[var(--hm-border-strong)] pt-4">
          {alert}
          <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">{actions}</div>
        </footer>
      </section>
      {summary ? <aside aria-label="Resumo de valores" className="hm-surface rounded-2xl p-4 xl:sticky xl:top-6 sm:p-6">
        <h2 className="mb-4 text-xl font-semibold">Resumo de valores</h2>
        <dl className="grid gap-4 sm:grid-cols-3 xl:grid-cols-1">{summary}</dl>
      </aside> : null}
    </div>
  )
}
