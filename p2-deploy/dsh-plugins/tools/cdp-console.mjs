// Capture renderer console + exception output while an action runs.
//
// Usage: node cdp-console.mjs <port> <x> <y> [seconds]
// Clicks at (x, y) after subscribing, then prints every console/exception entry.

const port = process.argv[2] ?? '9333'
const x = Number(process.argv[3])
const y = Number(process.argv[4])
const seconds = Number(process.argv[5] ?? '12')

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 1300
const send = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ')
    console.log(`[console.${msg.params.type}] ${String(text).slice(0, 400)}`)
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails
    console.log(`[exception] ${(d.exception?.description || d.text || '').slice(0, 500)}`)
  } else if (msg.method === 'Log.entryAdded') {
    const e = msg.params.entry
    console.log(`[log.${e.level}] ${String(e.text).slice(0, 400)}`)
  }
})

send('Runtime.enable', {})
send('Log.enable', {})
await sleep(500)

if (Number.isFinite(x) && Number.isFinite(y)) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
}
await sleep(seconds * 1000)
ws.close()
