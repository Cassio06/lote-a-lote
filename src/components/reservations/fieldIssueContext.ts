import { createContext } from 'react'

export interface FieldIssue {
  readonly fieldId: string
  readonly message: string
}

export const FieldIssueContext = createContext<FieldIssue | null>(null)
