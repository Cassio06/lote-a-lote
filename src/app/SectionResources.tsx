import type { ReactNode } from 'react'
import type { Resource } from './useSectionService'

export function SectionResources({ resources, children }: {
  resources: readonly Resource<unknown>[]
  children: ReactNode
}) {
  const failed = resources.find((resource) => resource.error)
  if (failed) throw failed.error
  if (resources.some((resource) => resource.loading)) {
    return <SectionLoading />
  }
  return children
}

export function SectionLoading() {
  return <p role="status" className="hm-surface rounded-xl p-5 text-sm text-[var(--hm-text-secondary)]">Carregando…</p>
}
