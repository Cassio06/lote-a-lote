import { useEffect, useState } from 'react'

export type Resource<T> = { value: T | null; loading?: boolean; error?: Error; retry?: () => void }

export function useSectionService<C, T, D = undefined>(
  client: C | null,
  override: T | null | undefined,
  enabled: boolean,
  load: (client: C, dependency: D) => Promise<T | null>,
  dependency?: D,
): Resource<T> {
  const [result, setResult] = useState<{
    client: C
    dependency: D | undefined
    resource: Resource<T>
  } | null>(null)
  const loaded = result !== null && result.client === client && result.dependency === dependency

  useEffect(() => {
    if (!enabled || !client || override !== undefined || loaded) return

    let cancelled = false
    void load(client, dependency as D).then(
      (value) => {
        if (!cancelled) setResult({ client, dependency, resource: { value } })
      },
      (error: unknown) => {
        if (!cancelled) setResult({
          client,
          dependency,
          resource: {
            value: null,
            error: error instanceof Error ? error : new Error('Falha ao preparar a seção.'),
            retry: () => setResult(null),
          },
        })
      },
    )
    return () => { cancelled = true }
  }, [client, override, enabled, loaded, load, dependency])

  if (override !== undefined) return { value: override }
  if (!client) return { value: null }
  if (loaded) return result.resource
  return { value: null, loading: enabled }
}
