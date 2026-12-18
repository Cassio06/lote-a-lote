import { createContext } from 'react'
import type { DocumentsService } from './documentsService'

export const DocumentsContext = createContext<DocumentsService | null>(null)
