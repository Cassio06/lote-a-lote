import type { ReactNode, Ref } from 'react'

interface PageHeaderProps {
  readonly title: string
  readonly hint?: ReactNode
  readonly context?: ReactNode
  readonly actions?: ReactNode
  readonly headingRef?: Ref<HTMLHeadingElement>
}

export function PageHeader({ title, hint, context, actions, headingRef }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-4">
      <div className="min-w-0 flex-[1_1_300px]">
        <div className="flex items-center gap-1">
          <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="font-title text-[28px] leading-tight font-semibold">
            {title}
          </h1>
          {hint}
        </div>
        {context ? <div className="mt-2 text-sm break-words text-[var(--hm-text-secondary)]">{context}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}
