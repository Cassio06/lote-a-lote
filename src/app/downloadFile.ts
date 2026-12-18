export interface TextDownloadFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
}

export interface BinaryDownloadFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: Uint8Array
}

function triggerDownload(filename: string, blob: Blob): void {
  const anchor = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    anchor.href = url
    anchor.download = filename
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    URL.revokeObjectURL(url)
  }
}

export function downloadFile(file: TextDownloadFile): void {
  triggerDownload(file.filename, new Blob([file.content], { type: file.mimeType }))
}

export function downloadBinaryFile(file: BinaryDownloadFile): void {
  const copy = new Uint8Array(file.content.byteLength)
  copy.set(file.content)
  triggerDownload(file.filename, new Blob([copy], { type: file.mimeType }))
}
