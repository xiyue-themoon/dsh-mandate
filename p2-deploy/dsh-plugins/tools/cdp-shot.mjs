// Capture a PNG screenshot of the dsh desktop renderer.
//
// Usage: node cdp-shot.mjs <port> <outputPngPath>

import { writeFileSync } from 'node:fs'

const port = process.argv[2] ?? '9333'
const out = process.argv[3] ?? 'C:/tmp/dsh-shot.png'

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

const id = 1
const data = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 30000)
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id !== id) return
    clearTimeout(timer)
    resolve(msg.result?.data)
  })
  ws.send(JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } }))
})
writeFileSync(out, Buffer.from(data, 'base64'))
console.log('saved', out)
ws.close()
