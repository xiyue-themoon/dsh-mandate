// Send one prompt into the dsh desktop composer and wait for the turn to finish.
//
// Usage: node cdp-send-prompt.mjs <port> <promptText> [pollSeconds]
//
// Strategy: open a new session, click the composer with real mouse events, type
// through Input.insertText, press Enter, then poll the transcript for growth.

const port = process.argv[2] ?? '9222'
const prompt = process.argv[3]
const pollSeconds = Number(process.argv[4] ?? '120')
// Pass 'keep' as the 5th argument to reuse the session already on screen (needed
// when a preset was just selected: the new-session button resets it to default).
const keepSession = process.argv[5] === 'keep'
if (!prompt) { console.log('usage: node cdp-send-prompt.mjs <port> <prompt> [seconds]'); process.exit(2) }

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'))
if (!page) { console.log('no dsh-app page'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => { ws.onopen = resolve })

let seq = 1700
const send = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params }))
const q = (expression) => new Promise((resolve, reject) => {
  const id = ++seq
  const timer = setTimeout(() => reject(new Error('timeout')), 25000)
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

async function mouseClick(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(120)
  }
}

// 1) new session (skipped when the caller wants to keep the current one)
if (keepSession) {
  console.log('keeping current session')
} else {
  const rect = await q(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').includes('新会话'));
    if (!b) return 'none';
    const r = b.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  })()`)
  if (rect === 'none') { console.log('no new-session button'); process.exit(1) }
  const nb = JSON.parse(rect)
  await mouseClick(nb.x, nb.y)
  await sleep(3000)
}

// 2) click the composer
const composer = await q(`(() => {
  const ed = document.querySelector('[contenteditable=true]');
  if (!ed) return 'none';
  const r = ed.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
})()`)
if (composer === 'none') { console.log('no composer'); process.exit(1) }
const cb = JSON.parse(composer)
await mouseClick(cb.x, cb.y)
await sleep(400)

// 3) type and submit
send('Input.insertText', { text: prompt })
await sleep(800)
console.log('typed length:', await q(`(document.querySelector('[contenteditable=true]')||{}).innerText?.length ?? -1`))
for (const type of ['keyDown', 'keyUp']) {
  send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter', text: type === 'keyDown' ? '\r' : undefined })
}
await sleep(2000)

// 4) poll the transcript
const baseline = await q(`(document.body.innerText||'').length`)
const deadline = Date.now() + pollSeconds * 1000
let last = ''
while (Date.now() < deadline) {
  await sleep(6000)
  const snap = await q(`JSON.stringify({ len: (document.body.innerText||'').length, tail: (document.body.innerText||'').replace(/\\s+/g,' ').slice(-300) })`)
  if (snap !== last) { console.log(snap); last = snap }
  const parsed = JSON.parse(snap)
  if (parsed.len > baseline + 40 && /完成|失败|错误|pptx|sha256|Error/.test(parsed.tail)) break
}
ws.close()
