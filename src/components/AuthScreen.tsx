import { useState, type FormEvent } from 'react'
import { InfoHint } from './ui/InfoHint'
import type { ActionResult, AuthScreenState } from '../auth/types'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  LockIcon,
  LogOutIcon,
} from './Icons'
import { LogoMark } from './brand/LogoMark'

export interface AuthScreenProps {
  readonly appName: string
  readonly authState: Exclude<AuthScreenState, { readonly status: 'authenticated' }>
  readonly onSignIn: (email: string, password: string) => Promise<ActionResult>
  readonly onRequestPasswordReset: (email: string) => Promise<ActionResult>
  readonly onUpdatePassword: (newPassword: string) => Promise<ActionResult>
  readonly onSignOut: () => Promise<void>
  readonly onRetryAccessCheck: () => Promise<void>
  readonly onReturnToLogin: () => void
}

const NEUTRAL_RESET_CONFIRMATION =
  'Se o e-mail informado estiver autorizado neste ambiente, enviaremos instruções para redefinir a senha.'

type AuthFormError = { readonly message: string; readonly field: string }

function AuthFieldError({ id, error }: { readonly id: string; readonly error: AuthFormError | null }) {
  if (error?.field !== id) return null
  return <p id={`${id}-erro`} role="alert" className="text-sm text-[var(--hm-risk)]">{error.message}</p>
}

const INPUT_CLASS =
  'min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2.5 text-sm text-[var(--hm-text)] placeholder:text-[var(--hm-text-muted)] focus:border-[var(--hm-action)] aria-invalid:border-[var(--hm-risk)]'

export function AuthScreen({
  appName,
  authState,
  onSignIn,
  onRequestPasswordReset,
  onUpdatePassword,
  onSignOut,
  onRetryAccessCheck,
  onReturnToLogin,
}: AuthScreenProps) {
  const [view, setView] = useState<'login' | 'forgot'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [resetEmail, setResetEmail] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<AuthFormError | null>(null)
  const [resetSubmitted, setResetSubmitted] = useState(false)

  async function handleLoginSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)

    if (!email.trim() || !password) {
      setFormError({ message: 'Informe e-mail e senha para entrar.', field: email.trim() ? 'login-senha' : 'login-email' })
      return
    }

    setSubmitting(true)
    try {
      const result = await onSignIn(email, password)
      if (!result.ok) {
        setFormError({ message: result.message, field: 'login-senha' })
      } else {
        setPassword('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleForgotSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)

    if (!resetEmail.trim() || !resetEmail.includes('@')) {
      setFormError({ message: 'Informe um endereço de e-mail válido.', field: 'recuperar-email' })
      return
    }

    setSubmitting(true)
    try {
      const result = await onRequestPasswordReset(resetEmail)
      if (!result.ok) {
        setFormError({ message: result.message, field: 'recuperar-email' })
      } else {
        setResetSubmitted(true)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleUpdatePasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)

    if (newPassword.length < 8) {
      setFormError({ message: 'A nova senha precisa ter pelo menos 8 caracteres.', field: 'nova-senha' })
      return
    }

    if (newPassword !== confirmPassword) {
      setFormError({ message: 'A confirmação da senha não coincide.', field: 'confirmar-nova-senha' })
      return
    }

    setSubmitting(true)
    try {
      const result = await onUpdatePassword(newPassword)
      if (!result.ok) {
        setFormError({ message: result.message, field: 'nova-senha' })
      } else {
        setNewPassword('')
        setConfirmPassword('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  function openForgotView() {
    setFormError(null)
    setResetSubmitted(false)
    setResetEmail(email)
    setView('forgot')
  }

  function backToLoginView() {
    setFormError(null)
    setResetSubmitted(false)
    setView('login')
    if (authState.status === 'recovery_invalid' || authState.status === 'recovery_form') {
      onReturnToLogin()
    }
  }

  return (
    <div className="min-h-dvh bg-[var(--hm-bg)] text-[var(--hm-text)]">
      <a href="#conteudo-principal" className="hm-skip-link">
        Pular para o conteúdo principal
      </a>

      <main
        id="conteudo-principal"
        tabIndex={-1}
        className="grid min-h-dvh place-items-center px-4 py-6 focus:outline-none"
      >
        <section className="hm-surface flex w-full max-w-md flex-col gap-6 rounded-2xl p-6">
          <header className="flex min-w-0 items-center gap-3">
            <LogoMark size={48} className="shrink-0" />
            <div className="min-w-0 break-words">
              <p className="font-title text-lg font-semibold">{appName}</p>
              <p className="text-xs text-[var(--hm-text-muted)]">Acesso privado</p>
            </div>
          </header>

          {authState.status === 'loading' && (
            <div role="status" aria-live="polite" className="flex flex-col gap-3 py-6">
              <h1 className="text-xl font-bold tracking-tight text-[var(--hm-text)]">
                Verificando sessão
              </h1>
              <p className="text-sm text-[var(--hm-text-secondary)]">
                Confirmando autenticação e permissão de acesso à empresa...
              </p>
            </div>
          )}

          {authState.status === 'unconfigured' && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2.5 text-[var(--hm-attention)]">
                <LockIcon className="h-5 w-5 shrink-0" />
                <span className="text-xs font-semibold uppercase tracking-wide">
                  Acesso indisponível
                </span>
              </div>
              <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                {appName} indisponível no momento
              </h1>
              <div
                role="alert"
                className="hm-badge-attention flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm leading-relaxed"
              >
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{authState.reason}</span>
              </div>
              <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                Por segurança, o sistema permanece fechado até que a conexão com o serviço de
                autenticação seja configurada corretamente.
              </p>
            </div>
          )}

          {authState.status === 'unauthorized_no_company' && (
            <div className="flex flex-col gap-4">
              <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                Conta sem empresa vinculada
              </h1>
              <div
                role="alert"
                className="hm-badge-attention flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm leading-relaxed"
              >
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  A conta <strong>{authState.user.email}</strong> está autenticada, mas não
                  possui vínculo ativo com uma empresa autorizada. O acesso às telas internas
                  permanece bloqueado.
                </span>
              </div>
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void onRetryAccessCheck()}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                >
                  Verificar novamente
                </button>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                >
                  <LogOutIcon className="h-4 w-4 shrink-0" />
                  <span>Sair</span>
                </button>
              </div>
            </div>
          )}

          {authState.status === 'access_error' && (
            <div className="flex flex-col gap-4">
              <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                Não foi possível validar seu acesso
              </h1>
              <div
                role="alert"
                className="hm-badge-attention flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm leading-relaxed"
              >
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{authState.message}</span>
              </div>
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void onRetryAccessCheck()}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                >
                  Tentar novamente
                </button>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                >
                  <LogOutIcon className="h-4 w-4 shrink-0" />
                  <span>Sair</span>
                </button>
              </div>
            </div>
          )}

          {authState.status === 'recovery_invalid' && (
            <div className="flex flex-col gap-4">
              <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                Link de recuperação indisponível
              </h1>
              <div
                role="alert"
                className="hm-badge-attention flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm leading-relaxed"
              >
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{authState.message}</span>
              </div>
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onReturnToLogin()
                    openForgotView()
                  }}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                >
                  Solicitar novo link
                </button>
                <button
                  type="button"
                  onClick={backToLoginView}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                >
                  Voltar ao login
                </button>
              </div>
            </div>
          )}

          {authState.status === 'recovery_form' && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                  Definir nova senha
                </h1>
                <p className="text-sm text-[var(--hm-text-secondary)]">
                  Escolha uma nova senha com pelo menos 8 caracteres para recuperar o acesso.
                </p>
              </div>

              <form onSubmit={(e) => void handleUpdatePasswordSubmit(e)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="nova-senha" className="text-sm font-semibold text-[var(--hm-text)]">
                    Nova senha
                  </label>
                  <input
                    id="nova-senha"
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={INPUT_CLASS}
                    aria-invalid={formError?.field === 'nova-senha' || undefined}
                    aria-describedby={formError?.field === 'nova-senha' ? 'nova-senha-erro' : undefined}
                  />
                  <AuthFieldError id="nova-senha" error={formError} />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="confirmar-nova-senha"
                    className="text-sm font-semibold text-[var(--hm-text)]"
                  >
                    Confirmar nova senha
                  </label>
                  <input
                    id="confirmar-nova-senha"
                    name="confirmPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={INPUT_CLASS}
                    aria-invalid={formError?.field === 'confirmar-nova-senha' || undefined}
                    aria-describedby={formError?.field === 'confirmar-nova-senha' ? 'confirmar-nova-senha-erro' : undefined}
                  />
                  <AuthFieldError id="confirmar-nova-senha" error={formError} />
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                  >
                    {submitting ? 'Salvando...' : 'Salvar nova senha'}
                  </button>
                  <button
                    type="button"
                    onClick={backToLoginView}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            </div>
          )}

          {authState.status === 'unauthenticated' && view === 'login' && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                  Entrar no {appName}
                </h1>
                <p className="text-sm text-[var(--hm-text-secondary)]">
                  Acesso privado restrito a contas previamente autorizadas.
                </p>
              </div>

              {authState.notice && (
                <div
                  role="status"
                  className="hm-badge-attention flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm"
                >
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{authState.notice}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleLoginSubmit(e)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="login-email" className="text-sm font-semibold text-[var(--hm-text)]">
                    E-mail
                  </label>
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={INPUT_CLASS}
                    aria-invalid={formError?.field === 'login-email' || undefined}
                    aria-describedby={formError?.field === 'login-email' ? 'login-email-erro' : undefined}
                  />
                  <AuthFieldError id="login-email" error={formError} />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="login-senha" className="text-sm font-semibold text-[var(--hm-text)]">
                    Senha
                  </label>
                  <input
                    id="login-senha"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={INPUT_CLASS}
                    aria-invalid={formError?.field === 'login-senha' || undefined}
                    aria-describedby={formError?.field === 'login-senha' ? 'login-senha-erro' : undefined}
                  />
                  <AuthFieldError id="login-senha" error={formError} />
                </div>

                <div className="grid gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                  >
                    {submitting ? 'Entrando...' : 'Entrar'}
                  </button>

                  <button
                    type="button"
                    onClick={openForgotView}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                  >
                    Esqueci minha senha
                  </button>
                </div>
              </form>
            </div>
          )}

          {authState.status === 'unauthenticated' && view === 'forgot' && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <h1 className="font-title text-[28px] leading-tight font-semibold text-[var(--hm-text)]">
                  Recuperar acesso
                </h1>
                <p className="flex items-center gap-1 text-sm text-[var(--hm-text-secondary)]">
                  Informe seu e-mail para receber o link de redefinição de senha.
                  <InfoHint label="Sobre o link de redefinição">
                    Abra o link no mesmo navegador utilizado para o pedido.
                  </InfoHint>
                </p>
              </div>

              {resetSubmitted && (
                <div
                  role="status"
                  className="hm-badge-gain flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm leading-relaxed"
                >
                  <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{NEUTRAL_RESET_CONFIRMATION}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleForgotSubmit(e)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="recuperar-email" className="text-sm font-semibold text-[var(--hm-text)]">
                    E-mail
                  </label>
                  <input
                    id="recuperar-email"
                    name="resetEmail"
                    type="email"
                    autoComplete="email"
                    required
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    className={INPUT_CLASS}
                    aria-invalid={formError?.field === 'recuperar-email' || undefined}
                    aria-describedby={formError?.field === 'recuperar-email' ? 'recuperar-email-erro' : undefined}
                  />
                  <AuthFieldError id="recuperar-email" error={formError} />
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                  >
                    {submitting ? 'Enviando...' : 'Enviar instruções'}
                  </button>

                  <button
                    type="button"
                    onClick={backToLoginView}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] cursor-pointer"
                  >
                    Voltar ao login
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
