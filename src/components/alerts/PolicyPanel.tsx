/**
 * Política de envelhecimento por categoria (RF-09 / D-08): limites crescentes de atenção, parado e
 * crítico, mais a escolha de avisar ou suspender unidades reservadas e em manutenção. Atualizar ou
 * remover exige a versão exibida; quando outra pessoa já alterou a política (`version_conflict`), a
 * tela recarrega a versão atual, mostra o que mudou e só grava de novo com uma confirmação explícita.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  DEFAULT_AGING_THRESHOLDS,
  DEFAULT_STATUS_ALERT_POLICY,
  normalizeCategoryKey,
  type CategoryAgingPolicyRecord,
  type CategoryPolicyChangeResult,
  type DeleteCategoryAgingPolicyInput,
  type EvaluateStockAlertsOnOpenResult,
  type StockAlertResult,
  type UpsertCategoryAgingPolicyInput,
} from '../../alerts'
import { ReadError } from '../exchanges/exchangeUi'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON, ATTENTION_BUTTON } from '../finance/financeStyles'
import { Card, EmptyNote, LoadingBlock, Notice } from './alertsUi'
import {
  CATEGORY_MAX_LENGTH,
  describeDraftDifferences,
  describeEvaluation,
  describeThresholds,
  draftFromRecord,
  emptyPolicyDraft,
  formatEvaluatedAt,
  sameDraft,
  validatePolicyDraft,
  type PolicyDraft,
  type PolicyErrors,
} from './alertsModel'

export interface PolicyPanelService {
  readonly list: () => Promise<StockAlertResult<readonly CategoryAgingPolicyRecord[]>>
  readonly upsert: (
    input: Omit<UpsertCategoryAgingPolicyInput, 'companyId'>,
  ) => Promise<StockAlertResult<CategoryPolicyChangeResult>>
  readonly remove: (
    input: Omit<DeleteCategoryAgingPolicyInput, 'companyId'>,
  ) => Promise<StockAlertResult<{ readonly deletedCategory: string; readonly evaluation: EvaluateStockAlertsOnOpenResult }>>
}

type Editing =
  | { readonly kind: 'new' }
  | { readonly kind: 'edit'; readonly record: CategoryAgingPolicyRecord }

interface ConflictState {
  readonly draft: PolicyDraft
  /** Versão atual no servidor; `null` quando a política foi removida enquanto o formulário estava aberto. */
  readonly server: CategoryAgingPolicyRecord | null
  readonly mode: 'save' | 'delete'
  readonly category: string
}

type PoliciesLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly policies: readonly CategoryAgingPolicyRecord[] }

export interface PolicyPanelProps {
  readonly service: PolicyPanelService
  readonly categoryOptions: readonly string[]
  readonly timezone: string
  readonly onSessionExpired: () => void
  /** A política mudou e a fila foi reavaliada: o chamador recarrega avisos e capital e repassa as contagens. */
  readonly onPolicyChanged: (evaluation: EvaluateStockAlertsOnOpenResult) => void
}

function flagLabel(on: boolean, subject: string): string {
  return on ? `${subject}: geram aviso` : `${subject}: suspendem o aviso`
}

export function PolicyPanel({ service, categoryOptions, timezone, onSessionExpired, onPolicyChanged }: PolicyPanelProps) {
  const [load, setLoad] = useState<PoliciesLoad>({ kind: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [removing, setRemoving] = useState<CategoryAgingPolicyRecord | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const feedbackRef = useRef<HTMLParagraphElement>(null)
  const policies = load.kind === 'ready' ? load.policies : []

  useEffect(() => {
    let active = true
    async function run() {
      const result = await service.list()
      if (!active) return
      if (!result.ok) {
        if (result.code === 'session_expired') {
          onSessionExpired()
          return
        }
        setLoad({ kind: 'error', message: result.message })
        return
      }
      setLoad({ kind: 'ready', policies: result.data })
    }
    void run()
    return () => {
      active = false
    }
  }, [service, onSessionExpired, reloadToken])

  function reload() {
    setLoad({ kind: 'loading' })
    setReloadToken((previous) => previous + 1)
  }

  async function refreshPolicies(): Promise<readonly CategoryAgingPolicyRecord[] | null> {
    const result = await service.list()
    if (!result.ok) {
      if (result.code === 'session_expired') onSessionExpired()
      else setActionError(result.message)
      return null
    }
    setLoad({ kind: 'ready', policies: result.data })
    return result.data
  }

  function announce(message: string) {
    setFeedback(message)
    // Move o foco para o aviso: o formulário que estava em foco acabou de sumir.
    queueMicrotask(() => feedbackRef.current?.focus())
  }

  async function save(draft: PolicyDraft, expectedVersion: number | null, confirmedAfterConflict: boolean) {
    const validation = validatePolicyDraft(draft, { isNew: expectedVersion === null && !confirmedAfterConflict })
    if (!validation.thresholds || Object.keys(validation.errors).length > 0) return validation.errors
    setSaving(true)
    setActionError(null)
    const result = await service.upsert({
      category: validation.category,
      thresholds: validation.thresholds,
      alertOnReserved: draft.alertOnReserved,
      alertOnInMaintenance: draft.alertOnInMaintenance,
      expectedVersion,
    })
    setSaving(false)
    if (!result.ok) {
      if (result.code === 'session_expired') {
        onSessionExpired()
        return null
      }
      if (result.code === 'version_conflict') {
        const fresh = await refreshPolicies()
        const server = fresh?.find((record) => normalizeCategoryKey(record.category) === normalizeCategoryKey(validation.category)) ?? null
        setConflict({ draft, server, mode: 'save', category: validation.category })
        return null
      }
      setActionError(result.message)
      return null
    }
    setEditing(null)
    setConflict(null)
    await refreshPolicies()
    announce(`Política de ${result.data.policy.category} salva (versão ${result.data.policy.version}). Fila reavaliada: ${describeEvaluation(result.data.evaluation)}.`)
    onPolicyChanged(result.data.evaluation)
    return null
  }

  async function remove(record: CategoryAgingPolicyRecord) {
    setSaving(true)
    setActionError(null)
    const result = await service.remove({ category: record.category, expectedVersion: record.version })
    setSaving(false)
    if (!result.ok) {
      if (result.code === 'session_expired') {
        onSessionExpired()
        return
      }
      if (result.code === 'version_conflict') {
        const fresh = await refreshPolicies()
        const server = fresh?.find((candidate) => normalizeCategoryKey(candidate.category) === normalizeCategoryKey(record.category)) ?? null
        setRemoving(null)
        setConflict({ draft: draftFromRecord(record), server, mode: 'delete', category: record.category })
        return
      }
      setActionError(result.message)
      return
    }
    setRemoving(null)
    await refreshPolicies()
    announce(`Política de ${result.data.deletedCategory} removida. A categoria volta aos limites padrão. Fila reavaliada: ${describeEvaluation(result.data.evaluation)}.`)
    onPolicyChanged(result.data.evaluation)
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card
        id="alt-politicas"
        title="Limites por categoria"
        description="Cada categoria pode ter os próprios limites de idade. Sem política, vale o padrão. Cada mudança reavalia a fila."
        actions={
          editing === null && conflict === null ? (
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => {
                setFeedback(null)
                setActionError(null)
                setRemoving(null)
                setEditing({ kind: 'new' })
              }}
            >
              Nova política
            </button>
          ) : null
        }
      >
        <p
          ref={feedbackRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          className={feedback ? 'hm-badge-gain rounded-xl p-3 text-sm' : 'sr-only'}
        >
          {feedback}
        </p>

        {actionError ? (
          <Notice tone="loss" role="alert">
            {actionError}
          </Notice>
        ) : null}

        <section aria-label="Política padrão" className="hm-surface-subtle flex flex-col gap-1 rounded-xl p-3.5">
          <h3 className="text-sm font-bold text-[var(--hm-text)]">Padrão (categorias sem política)</h3>
          <p className="text-xs text-[var(--hm-text-secondary)]">
            {describeThresholds(DEFAULT_AGING_THRESHOLDS)}. {flagLabel(DEFAULT_STATUS_ALERT_POLICY.alertOnReserved, 'Reservadas')}.{' '}
            {flagLabel(DEFAULT_STATUS_ALERT_POLICY.alertOnInMaintenance, 'Em manutenção')}.
          </p>
        </section>

        {conflict ? (
          <ConflictReview
            conflict={conflict}
            timezone={timezone}
            saving={saving}
            onKeepMine={async () => {
              if (conflict.mode === 'delete') {
                if (conflict.server) {
                  setConflict(null)
                  setRemoving(conflict.server)
                } else {
                  setConflict(null)
                  announce(`A política de ${conflict.category} já tinha sido removida.`)
                }
                return
              }
              await save(conflict.draft, conflict.server ? conflict.server.version : null, true)
            }}
            onUseCurrent={() => {
              const server = conflict.server
              setConflict(null)
              if (server && conflict.mode === 'save') setEditing({ kind: 'edit', record: server })
            }}
            onDismiss={() => setConflict(null)}
          />
        ) : null}

        {editing && !conflict ? (
          <PolicyForm
            key={editing.kind === 'edit' ? `${editing.record.id}:${editing.record.version}` : 'new'}
            editing={editing}
            existingCategories={policies.map((policy) => policy.category)}
            categoryOptions={categoryOptions}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSubmit={(draft) => save(draft, editing.kind === 'edit' ? editing.record.version : null, false)}
          />
        ) : null}

        {removing ? (
          <section
            role="group"
            aria-label={`Remover política de ${removing.category}`}
            className="hm-alt-band-critical flex flex-col gap-2 rounded-xl p-3.5"
          >
            <p className="text-sm font-semibold">
              Remover a política de {removing.category} (versão {removing.version})?
            </p>
            <p className="text-xs">
              A categoria volta aos limites padrão e a fila é reavaliada. Avisos que deixarem de valer vão para o histórico com o motivo.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={ATTENTION_BUTTON} disabled={saving} onClick={() => void remove(removing)}>
                {saving ? 'Removendo…' : 'Confirmar remoção'}
              </button>
              <button type="button" className={SECONDARY_BUTTON} disabled={saving} onClick={() => setRemoving(null)}>
                Cancelar
              </button>
            </div>
          </section>
        ) : null}

        {load.kind === 'loading' ? <LoadingBlock label="Carregando políticas…" /> : null}
        {load.kind === 'error' ? <ReadError title="Não foi possível carregar as políticas" message={load.message} onRetry={reload} /> : null}
        {load.kind === 'ready' && policies.length === 0 ? (
          <EmptyNote>Nenhuma política própria. Todas as categorias usam os limites padrão.</EmptyNote>
        ) : null}
        {load.kind === 'ready' && policies.length > 0 ? (
          <ul aria-label="Políticas por categoria" className="flex flex-col gap-2">
            {policies.map((record) => (
              <li key={record.id} className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold break-words text-[var(--hm-text)]">{record.category}</h3>
                    <p className="text-xs text-[var(--hm-text-secondary)]">{describeThresholds(record.thresholds)}</p>
                  </div>
                  <p className="text-xs text-[var(--hm-text-secondary)] tabular-nums">
                    Versão {record.version} · {formatEvaluatedAt(record.updatedAt, timezone)}
                  </p>
                </div>
                <p className="text-xs text-[var(--hm-text-secondary)]">
                  {flagLabel(record.alertOnReserved, 'Reservadas')}. {flagLabel(record.alertOnInMaintenance, 'Em manutenção')}.
                </p>
                {editing === null && conflict === null && removing === null ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      aria-label={`Editar política de ${record.category}`}
                      onClick={() => {
                        setFeedback(null)
                        setActionError(null)
                        setEditing({ kind: 'edit', record })
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      aria-label={`Remover política de ${record.category}`}
                      onClick={() => {
                        setFeedback(null)
                        setActionError(null)
                        setRemoving(record)
                      }}
                    >
                      Remover
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  )
}

function PolicyForm({
  editing,
  existingCategories,
  categoryOptions,
  saving,
  onCancel,
  onSubmit,
}: {
  readonly editing: Editing
  readonly existingCategories: readonly string[]
  readonly categoryOptions: readonly string[]
  readonly saving: boolean
  readonly onCancel: () => void
  readonly onSubmit: (draft: PolicyDraft) => Promise<PolicyErrors | null>
}) {
  const [draft, setDraft] = useState<PolicyDraft>(() => (editing.kind === 'edit' ? draftFromRecord(editing.record) : emptyPolicyDraft()))
  const [errors, setErrors] = useState<PolicyErrors>({})
  const baseId = useId()
  const firstRef = useRef<HTMLInputElement>(null)
  const isEdit = editing.kind === 'edit'
  const unchanged = isEdit && sameDraft(draft, draftFromRecord(editing.record))

  useEffect(() => {
    firstRef.current?.focus()
  }, [])

  function update<K extends keyof PolicyDraft>(key: K, value: PolicyDraft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }))
    setErrors((previous) => {
      if (key === 'category' || key === 'attention' || key === 'stalled' || key === 'critical') {
        // Os limites se validam em conjunto: qualquer edição limpa os erros dos três.
        if (key === 'category') return { ...previous, category: undefined }
        return { ...previous, attention: undefined, stalled: undefined, critical: undefined }
      }
      return previous
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const validation = validatePolicyDraft(draft, { existingCategories, isNew: !isEdit })
    setErrors(validation.errors)
    if (Object.keys(validation.errors).length > 0) {
      const order = ['category', 'attention', 'stalled', 'critical'] as const
      const firstInvalid = order.find((field) => validation.errors[field])
      if (firstInvalid) document.getElementById(`${baseId}-${firstInvalid}`)?.focus()
      return
    }
    const serverErrors = await onSubmit(draft)
    if (serverErrors) setErrors(serverErrors)
  }

  const fieldErrorId = (field: keyof PolicyErrors) => `${baseId}-${field}-error`
  const daysField = (field: 'attention' | 'stalled' | 'critical', label: string) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`${baseId}-${field}`} className={FIELD_LABEL}>
        {label} (dias)
      </label>
      <input
        id={`${baseId}-${field}`}
        inputMode="numeric"
        autoComplete="off"
        value={draft[field]}
        onChange={(event) => update(field, event.target.value)}
        aria-invalid={errors[field] ? 'true' : undefined}
        aria-describedby={errors[field] ? fieldErrorId(field) : undefined}
        className={FIELD}
      />
      {errors[field] ? (
        <p id={fieldErrorId(field)} role="alert" className="text-xs font-semibold text-[var(--hm-attention)]">
          {errors[field]}
        </p>
      ) : null}
    </div>
  )

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel()
      }}
      noValidate
      aria-label={isEdit ? `Editar política de ${editing.record.category}` : 'Nova política de categoria'}
      className="hm-surface-subtle flex flex-col gap-4 rounded-xl p-4"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={`${baseId}-category`} className={FIELD_LABEL}>
          Categoria
        </label>
        <input
          ref={firstRef}
          id={`${baseId}-category`}
          list={`${baseId}-options`}
          value={draft.category}
          maxLength={CATEGORY_MAX_LENGTH}
          readOnly={isEdit}
          onChange={(event) => update('category', event.target.value)}
          aria-invalid={errors.category ? 'true' : undefined}
          aria-describedby={errors.category ? fieldErrorId('category') : undefined}
          className={FIELD}
        />
        <datalist id={`${baseId}-options`}>
          {categoryOptions
            .filter((option) => !existingCategories.some((existing) => normalizeCategoryKey(existing) === normalizeCategoryKey(option)))
            .map((option) => (
              <option key={option} value={option} />
            ))}
        </datalist>
        {errors.category ? (
          <p id={fieldErrorId('category')} role="alert" className="text-xs font-semibold text-[var(--hm-attention)]">
            {errors.category}
          </p>
        ) : null}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={FIELD_LABEL}>Limites de idade (a partir de quantos dias)</legend>
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Em ordem crescente. Padrão: {DEFAULT_AGING_THRESHOLDS.attentionMinDays}, {DEFAULT_AGING_THRESHOLDS.stalledMinDays} e{' '}
          {DEFAULT_AGING_THRESHOLDS.criticalMinDays} dias.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {daysField('attention', 'Atenção')}
          {daysField('stalled', 'Parado')}
          {daysField('critical', 'Crítico')}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className={FIELD_LABEL}>Unidades que não estão disponíveis</legend>
        <label className="flex min-h-11 items-start gap-2 text-sm text-[var(--hm-text)]">
          <input
            type="checkbox"
            checked={draft.alertOnReserved}
            onChange={(event) => update('alertOnReserved', event.target.checked)}
            className="mt-1 h-4 w-4"
          />
          <span>Avisar também quando a unidade estiver reservada</span>
        </label>
        <label className="flex min-h-11 items-start gap-2 text-sm text-[var(--hm-text)]">
          <input
            type="checkbox"
            checked={draft.alertOnInMaintenance}
            onChange={(event) => update('alertOnInMaintenance', event.target.checked)}
            className="mt-1 h-4 w-4"
          />
          <span>Avisar também quando a unidade estiver em manutenção</span>
        </label>
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Desmarcado, o aviso fica suspenso enquanto a unidade estiver nesse estado e volta quando ela ficar disponível.
        </p>
      </fieldset>

      {isEdit ? (
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Você está editando a versão {editing.record.version}. Se outra pessoa salvar antes, a tela mostra a versão atual para você revisar.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PRIMARY_BUTTON} disabled={saving || unchanged}>
          {saving ? 'Salvando…' : isEdit ? 'Salvar política' : 'Criar política'}
        </button>
        <button type="button" className={SECONDARY_BUTTON} onClick={onCancel} disabled={saving}>
          Cancelar
        </button>
      </div>
    </form>
  )
}

function ConflictReview({
  conflict,
  timezone,
  saving,
  onKeepMine,
  onUseCurrent,
  onDismiss,
}: {
  readonly conflict: ConflictState
  readonly timezone: string
  readonly saving: boolean
  readonly onKeepMine: () => Promise<void>
  readonly onUseCurrent: () => void
  readonly onDismiss: () => void
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    headingRef.current?.focus()
  }, [])
  const { server, draft, mode, category } = conflict
  const differences = server ? describeDraftDifferences(draft, server) : []

  return (
    <section role="group" aria-labelledby="alt-conflict-title" className="hm-badge-attention flex flex-col gap-3 rounded-xl p-4">
      <h3 id="alt-conflict-title" ref={headingRef} tabIndex={-1} className="text-sm font-bold">
        A política de {category} mudou em outra operação
      </h3>
      {server ? (
        <>
          <p className="text-xs">
            A versão atual é a {server.version}, salva em {formatEvaluatedAt(server.updatedAt, timezone)}. Nada foi gravado pelo seu envio.
            {mode === 'save' ? ' Revise as diferenças antes de decidir.' : ' Revise antes de remover.'}
          </p>
          {mode === 'save' ? (
            differences.length === 0 ? (
              <p className="text-xs font-semibold">Seu rascunho já é igual à versão atual. Não há o que gravar.</p>
            ) : (
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Diferenças entre o seu rascunho e a versão atual</caption>
                <thead>
                  <tr>
                    <th scope="col" className="py-1 pr-2">Campo</th>
                    <th scope="col" className="py-1 pr-2">Seu rascunho</th>
                    <th scope="col" className="py-1">Versão {server.version}</th>
                  </tr>
                </thead>
                <tbody>
                  {differences.map((row) => (
                    <tr key={row.field}>
                      <th scope="row" className="py-1 pr-2 font-semibold">{row.field}</th>
                      <td className="py-1 pr-2">{row.mine}</td>
                      <td className="py-1">{row.current}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : (
            <p className="text-xs">Limites atuais: {describeThresholds(server.thresholds)}.</p>
          )}
        </>
      ) : (
        <p className="text-xs">
          {mode === 'save'
            ? 'A política foi removida por outra operação. Salvar de novo cria a política com o seu rascunho.'
            : 'A política já foi removida por outra operação.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {mode === 'save' && (differences.length > 0 || !server) ? (
          <button type="button" className={PRIMARY_BUTTON} disabled={saving} onClick={() => void onKeepMine()}>
            {saving ? 'Salvando…' : server ? `Gravar meu rascunho sobre a versão ${server.version}` : 'Criar com meu rascunho'}
          </button>
        ) : null}
        {mode === 'delete' && server ? (
          <button type="button" className={ATTENTION_BUTTON} disabled={saving} onClick={() => void onKeepMine()}>
            Remover a versão {server.version}
          </button>
        ) : null}
        {mode === 'save' && server ? (
          <button type="button" className={SECONDARY_BUTTON} disabled={saving} onClick={onUseCurrent}>
            Editar a partir da versão atual
          </button>
        ) : null}
        <button type="button" className={SECONDARY_BUTTON} disabled={saving} onClick={onDismiss}>
          Descartar e fechar
        </button>
      </div>
    </section>
  )
}
