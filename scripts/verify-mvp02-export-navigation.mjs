import { readdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

/** Retém o POST real no Chromium até o componente sair da tela. */
export async function verifyExportNavigation(cdp, rpc, directory, start, leave) {
  const before = await readdir(directory)
  let paused
  let delivered = false
  let downloaded = false
  const listener = (event) => {
    const { method, params } = JSON.parse(String(event.data))
    if (method === 'Fetch.requestPaused') {
      if (params.request.method === 'POST') paused = params
      else void cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    }
    if (method === 'Network.loadingFinished' && params.requestId === paused?.networkId) delivered = true
    if (method === 'Page.downloadWillBegin') downloaded = true
  }
  cdp.ws.addEventListener('message', listener)
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: `*/rest/v1/rpc/${rpc}`, requestStage: 'Response' }],
  })
  try {
    await start()
    for (let i = 0; !paused && i < 300; i++) await sleep(50)
    if (paused?.responseStatusCode !== 200) throw new Error('Não reteve a resposta 200 da exportação.')
    await leave()
    await cdp.send('Fetch.continueResponse', { requestId: paused.requestId })
    for (let i = 0; !delivered && i < 300; i++) await sleep(50)
    if (!delivered) throw new Error('O Chromium não concluiu a resposta liberada.')
    await sleep(500)
    const after = await readdir(directory)
    if (downloaded || after.length !== before.length || after.some((file) => !before.includes(file))) {
      throw new Error('Download tardio depois de sair da tela.')
    }
  } finally {
    await cdp.send('Fetch.disable')
    cdp.ws.removeEventListener('message', listener)
  }
}
