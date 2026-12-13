import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

/** Cada visita ao recorte tem identidade própria, inclusive na volta A → B → A. */
export function useCsvExport<State>(scope: string, query: object | string, service: unknown) {
  const visit = useMemo(() => ({ scope, query, service }), [scope, query, service])
  const [result, setResult] = useState<{ visit: typeof visit; state: State } | null>(null)
  const active = useRef<symbol | null>(null)

  useLayoutEffect(() => {
    return () => {
      active.current = null
    }
  }, [visit])

  const start = useCallback((loading: State) => {
    const request = Symbol()
    active.current = request
    setResult({ visit, state: loading })
    return {
      isCurrent: () => active.current === request,
      finish: (state: State) => {
        if (active.current === request) setResult({ visit, state })
      },
    }
  }, [visit])

  return { state: result?.visit === visit ? result.state : null, start }
}
