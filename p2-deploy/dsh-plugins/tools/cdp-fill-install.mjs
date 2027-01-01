// Fill the plugin-install dialog's source field and press 安装 using real input events.
//
// Usage: node cdp-fill-install.mjs <port> <absoluteDirPath> [waitSeconds]

const port = process.argv[2] ?? '9222'
const target = process.argv[3]
const waitSeconds = Number(process.argv[4] ?? '60')
if (!target) { console.log('usage: node cdp-fill-install.mjs <port> <dir> [seconds]'); process.exit(2) }

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 1500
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

async function clickLabel(label) {
  const rect = await q(`(() => {
    const hits = [...document.querySelectorAll('button,div,span')]
      .filter(e => (e.innerText||'').trim() === ${JSON.stringify(label)} && e.getBoundingClientRect().width > 0);
    const e = hits[hits.length - 1];
    if (!e) return 'none';
    const r = e.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  })()`)
  if (rect === 'none') return `not found: ${label}`
  const { x, y } = JSON.parse(rect)
  for (const type of ['mousePressed', 'mouseReleased']) {
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
  return `clicked ${label} @${x},${y}`
}

console.log('fill:', await q(`(() => {
  const inputs = [...document.querySelectorAll('input')];
  const t = inputs.find(i => (i.placeholder||'').includes('dsh-plugin-whale-pet')) || inputs[inputs.length - 1];
  if (!t) return 'no input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  t.focus();
  setter.call(t, ${JSON.stringify(target)});
  t.dispatchEvent(new Event('input', { bubbles: true }));
  t.dispatchEvent(new Event('change', { bubbles: true }));
  return 'filled: ' + t.value;
})()`))
await sleep(500)
console.log(await clickLabel('安装'))

const deadline = Date.now() + waitSeconds * 1000
while (Date.now() < deadline) {
  await sleep(4000)
  const snap = await q(`JSON.stringify({ installed: (document.body.innerText||'').includes('已安装'), enabled: (document.body.innerText||'').includes('立即启用'), tail: (document.body.innerText||'').replace(/\\s+/g,' ').slice(-180) })`)
  console.log(`t+${Math.round((waitSeconds * 1000 - (deadline - Date.now())) / 1000)}s`, snap)
  if (/"installed":true/.test(snap ?? '')) break
}
ws.close()
