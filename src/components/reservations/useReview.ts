import { useEffect, useRef, useState } from 'react'

/**
 * Passo de revisão de um formulário. Um resultado definitivo (`revision`) descarta a
 * revisão, para a próxima confirmação usar chave e versão novas; o rascunho permanece.
 * Uma recusa por armazenamento indisponível não muda `revision`: a mesma chave é reusada.
 */
export function useReview<T>(revision: number, firstFieldId: string) {
  const [review, setReview] = useState<T | null>(null)
  const [seenRevision, setSeenRevision] = useState(revision)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const restoreFocus = useRef(false)

  if (seenRevision !== revision) {
    setSeenRevision(revision)
    setReview(null)
  }

  useEffect(() => {
    if (review) {
      headingRef.current?.focus()
    } else if (restoreFocus.current) {
      restoreFocus.current = false
      document.getElementById(firstFieldId)?.focus()
    }
  }, [firstFieldId, review])

  return {
    review,
    setReview,
    headingRef,
    edit() {
      restoreFocus.current = true
      setReview(null)
    },
  }
}
