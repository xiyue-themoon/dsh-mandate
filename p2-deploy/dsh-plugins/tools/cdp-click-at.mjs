// Click an absolute coordinate in the dsh renderer with real input events.
//
// Usage: node cdp-click-at.mjs <port> <x> <y>

const port = process.argv[2] ?? '9333'
const x = Number(process.argv[3])
const y = Number(process.argv[4])
if (!Number.isFinite(x) || !Number.isFinite(y)) {
  console.log('usage: node cdp-click-at.mjs <port> <x> <y>')
  process.exit(2)
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 1100
const send = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

send('Page.bringToFront', {})
await sleep(600)
for (const type of ['mousePressed', 'mouseReleased']) {
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  await sleep(120)
}
await sleep(2000)
const tail = await new Promise((resolve) => {
  const id = ++seq
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id !== id) return
    resolve(msg.result?.result?.value)
  })
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(document.body.innerText||'').replace(/\\s+/g,' ').slice(-200)`, returnByValue: true } }))
})
console.log('clicked', x, y, '->', tail)
ws.close()
