export interface TextDownloadFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
}

export function downloadFile(file: TextDownloadFile): void {
  const anchor = document.createElement('a')
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }))
  try {
    anchor.href = url
    anchor.download = file.filename
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    URL.revokeObjectURL(url)
  }
}
