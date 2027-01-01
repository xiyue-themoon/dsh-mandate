// Create a new session and select an agent preset by display name.
//
// Usage: node cdp-select-preset.mjs <port> <presetDisplayName>

const port = process.argv[2] ?? '9222'
const want = process.argv[3]
if (!want) { console.log('usage: node cdp-select-preset.mjs <port> <presetName>'); process.exit(2) }

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 1900
const send = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params }))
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

async function clickRect(rectJson) {
  const { x, y } = JSON.parse(rectJson)
  for (const type of ['mousePressed', 'mouseReleased']) {
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
}

const rectOf = (label, exact = true) => q(`(() => {
  const hits = [...document.querySelectorAll('button,div,span')].filter(e => {
    const t = (e.innerText || '').trim();
    return ${exact ? `t === ${JSON.stringify(label)}` : `t.includes(${JSON.stringify(label)})`} && e.getBoundingClientRect().width > 0;
  });
  const e = hits[hits.length - 1];
  if (!e) return 'none';
  const r = e.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
})()`)

const newSession = await rectOf('新会话', false)
if (newSession === 'none') { console.log('no new-session button'); process.exit(1) }
await clickRect(newSession)
await sleep(3000)

console.log('presets before:', await q(`JSON.stringify([...document.querySelectorAll('button,div,span')].map(e => (e.innerText||'').trim()).filter(t => /模式$/.test(t)).slice(0, 10))`))

const current = await q(`(() => {
  const e = [...document.querySelectorAll('button,div,span')].filter(x => /模式$/.test((x.innerText||'').trim()) && x.getBoundingClientRect().width > 0).pop();
  if (!e) return 'none';
  const r = e.getBoundingClientRect();
  return JSON.stringify({ label: (e.innerText||'').trim(), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
})()`)
console.log('current:', current)
if (current === 'none') { console.log('no preset control'); process.exit(1) }
await clickRect(current.replace(/^\{"label":"[^"]*",/, '{'))
await sleep(1500)

console.log('options:', await q(`JSON.stringify([...document.querySelectorAll('button,div,span')].map(e => (e.innerText||'').trim()).filter(t => /模式$/.test(t)).slice(0, 12))`))

const target = await rectOf(want)
console.log('target:', target)
if (target === 'none') { console.log('preset not listed'); ws.close(); process.exit(1) }
await clickRect(target)
await sleep(1500)
console.log('after:', await q(`JSON.stringify([...document.querySelectorAll('button,div,span')].map(e => (e.innerText||'').trim()).filter(t => /模式$/.test(t)).slice(0, 6))`))
ws.close()
