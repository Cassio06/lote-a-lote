import { Component, Fragment, type ReactNode } from 'react'

import { ChunkLoadError } from './lazySection'

type BoundaryState = { error: boolean; chunk: boolean; attempt: number }

type BoundaryProps = {
  children: ReactNode
  onRetry?: () => void
  /** Quando informado (inclusive `null`), substitui o cartão de erro. Use em partes que não têm tela própria. */
  fallback?: ReactNode
}

/**
 * Isola falhas de renderização e de carregamento de partes do aplicativo.
 * Não envia nada para fora, não recarrega sozinho e não afirma o resultado de nenhuma gravação.
 */
export class AppErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state = { error: false, chunk: false, attempt: 0 }

  static getDerivedStateFromError(error: unknown) {
    return { error: true, chunk: error instanceof ChunkLoadError }
  }

  render() {
    if (!this.state.error) return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
    if (this.props.fallback !== undefined) return this.props.fallback

    return (
      <section className="hm-surface mx-auto my-6 max-w-lg rounded-xl p-5 text-[var(--hm-text)]">
        <div role="alert">
          <h1 className="text-lg font-semibold">Algo deu errado</h1>
          {this.state.chunk ? (
            <p className="mt-2 text-sm">Esta parte do aplicativo não pôde ser carregada. Recarregue para buscar a versão atual.</p>
          ) : (
            <p className="mt-2 text-sm">Esta tela parou de funcionar. Se você acabou de salvar algo, confira na lista antes de repetir.</p>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {!this.state.chunk ? (
            <button type="button" className="min-h-11 rounded-lg bg-[var(--hm-action)] px-4 text-[var(--hm-action-text)]"
              onClick={() => {
                this.props.onRetry?.()
                this.setState(({ attempt }) => ({ error: false, attempt: attempt + 1 }))
              }}>
              Tentar de novo
            </button>
          ) : null}
          <button type="button" className="min-h-11 rounded-lg border border-[var(--hm-control-border)] px-4"
            onClick={() => window.location.reload()}>
            Recarregar
          </button>
        </div>
      </section>
    )
  }
}
