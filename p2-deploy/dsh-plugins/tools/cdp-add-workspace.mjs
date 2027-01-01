// Click the workspace picker, then its "add workspace" item, with real input events.
// Brings the dsh page to the front first, because the add-workspace path opens a
// native folder picker owned by the app window.
//
// Usage: node cdp-add-workspace.mjs [port]

const port = process.argv[2] ?? '9333'
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 700
const q = (expression) => new Promise((resolve, reject) => {
  const id = ++seq
  const timer = setTimeout(() => reject(new Error('timeout')), 20000)
  const handler = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id !== id) return
    ws.removeEventListener('message', handler)
    clearTimeout(timer)
    resolve(msg.result?.result?.value)
  }
  ws.addEventListener('message', handler)
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

ws.send(JSON.stringify({ id: ++seq, method: 'Page.bringToFront' }))
await sleep(800)

async function clickText(label) {
  const rect = await q(`(() => {
    const hits = [...document.querySelectorAll('button,div,span')]
      .filter(e => (e.innerText||'').trim() === ${JSON.stringify(label)} && e.getBoundingClientRect().width > 0);
    const e = hits[hits.length - 1];
    if (!e) return 'none';
    const r = e.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  })()`)
  if (rect === 'none') return `${label}: not found`
  const { x, y } = JSON.parse(rect)
  for (const type of ['mousePressed', 'mouseReleased']) {
    ws.send(JSON.stringify({ id: ++seq, method: 'Input.dispatchMouseEvent', params: { type, x, y, button: 'left', clickCount: 1 } }))
    await sleep(110)
  }
  return `${label}: clicked at ${x},${y}`
}

console.log(await clickText('选择工作区'))
await sleep(1600)
console.log('menu text:', (await q(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(-160)`)))
console.log(await clickText('添加工作区…'))
await sleep(3000)
console.log('after add:', (await q(`JSON.stringify({ dialogs: document.querySelectorAll('[role=dialog]').length, tail: (document.body.innerText||'').replace(/\\s+/g,' ').slice(-160) })`)))
ws.close()
