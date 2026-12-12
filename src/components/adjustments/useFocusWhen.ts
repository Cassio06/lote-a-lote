import { useEffect, useRef } from 'react'

/** Move o foco ao elemento quando `trigger` passa a ser verdadeiro ou muda de valor. */
export function useFocusWhen<T extends HTMLElement>(trigger: unknown) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (trigger) ref.current?.focus()
  }, [trigger])
  return ref
}
