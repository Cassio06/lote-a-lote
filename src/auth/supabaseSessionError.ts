export function isExpiredSessionError(code: string | undefined, message: string | undefined): boolean {
  const normalizedCode = code?.toLowerCase() ?? ''
  const normalizedMsg = message?.toLowerCase() ?? ''
  return (
    normalizedCode === 'pgrst301' ||
    normalizedCode === 'pgrst302' ||
    normalizedCode === 'pgrst303' ||
    normalizedMsg.includes('jwt expired') ||
    normalizedMsg.includes('invalid jwt')
  )
}
