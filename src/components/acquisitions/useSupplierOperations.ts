import { useEffect, useRef, useState } from 'react'
import { generateIdempotencyKey } from '../../domain/acquisitions'
import { isUncertainOutcomeCode, type ServiceResult } from '../../acquisitions/types'
import {
  loadPendingSupplierCommand,
  persistPendingSupplierCommand,
  type PendingSupplierCommand,
} from '../../acquisitions/pendingCommandStorage'
import type { SupplierCommand, SuppliersService, SupplierSummary, SupplierWriteResult } from '../../acquisitions/suppliers'

export function useSupplierOperations(
  service: SuppliersService | undefined,
  userId: string,
  companyId: string,
  onSessionExpired: () => void,
) {
  const [pending, setPending] = useState(() => loadPendingSupplierCommand(userId, companyId))
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [recovered, setRecovered] = useState(0)
  const [message, setMessage] = useState('')
  const inFlight = useRef(false)
  const active = useRef(false)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  function mark(marker: PendingSupplierCommand | null) {
    const saved = persistPendingSupplierCommand(userId, companyId, marker)
    if (saved || marker === null) setPending(marker)
    return saved
  }

  async function submit(command: SupplierCommand, write: (key: string) => Promise<SupplierWriteResult>): Promise<SupplierWriteResult> {
    if (pending || inFlight.current) {
      return { ok: false, code: 'validation', message: 'Verifique a gravação anterior antes de salvar novamente.' }
    }
    const key = generateIdempotencyKey(command)
    if (!mark({ command, key })) {
      return { ok: false, code: 'validation', message: 'O navegador bloqueou o armazenamento necessário para confirmar com segurança.' }
    }
    inFlight.current = true
    setBusy(true)
    setMessage('')
    try {
      const result = await write(key).catch((): SupplierWriteResult => ({ ok: false, code: 'network', message: 'A gravação perdeu a resposta.' }))
      if (!active.current) return { ok: false, code: 'network', message: 'Verifique a gravação ao voltar para Compras.' }
      if (result.ok || !isUncertainOutcomeCode(result.code)) mark(null)
      if (result.ok) setRevision(value => value + 1)
      else if (result.code === 'session_expired') onSessionExpired()
      return result
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  async function reconcile(abandon: boolean) {
    if (!pending || !service || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      const result = await service.reconcile(companyId, pending.command, pending.key, abandon)
      if (!active.current) return
      if (!result.ok) {
        if (result.code === 'session_expired') onSessionExpired()
        setMessage(result.message)
        return
      }
      switch (result.data.status) {
        case 'completed':
          mark(null)
          setRevision(value => value + 1)
          setRecovered(value => value + 1)
          setMessage('Gravação anterior confirmada. Os dados foram atualizados.')
          break
        case 'abandoned':
          mark(null)
          setRevision(value => value + 1)
          setMessage('Tentativa anterior cancelada.')
          break
        case 'not_found':
          setMessage('Ainda não há confirmação. Verifique novamente ou cancele a tentativa no servidor.')
          break
        case 'in_progress':
          setMessage('A gravação ainda está em andamento. Verifique novamente em instantes.')
      }
    } catch {
      if (active.current) setMessage('Não foi possível verificar a gravação no servidor.')
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  return { pending, busy, revision, recovered, message, submit, reconcile, onSessionExpired }
}

export type SupplierOperations = ReturnType<typeof useSupplierOperations>

export interface SupplierUI {
  readonly companyId: string
  readonly service: SuppliersService
  readonly operations: SupplierOperations
}

export function useSupplierList({ companyId, service, operations }: SupplierUI) {
  const [state, setState] = useState<ServiceResult<readonly SupplierSummary[]>>()
  const [attempt, setAttempt] = useState(0)
  const { onSessionExpired, revision } = operations
  useEffect(() => {
    let active = true
    void service.list(companyId).then(result => {
      if (!active) return
      if (!result.ok && result.code === 'session_expired') onSessionExpired()
      setState(result)
    })
    return () => { active = false }
  }, [companyId, service, revision, attempt, onSessionExpired])
  return { state, retry: () => setAttempt(value => value + 1) }
}
