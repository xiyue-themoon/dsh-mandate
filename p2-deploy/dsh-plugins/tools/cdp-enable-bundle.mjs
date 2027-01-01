// Click 立即启用 for an installed-but-disabled bundle in the official plugin panel.
//
// Usage: node cdp-enable-bundle.mjs <label> [port]

const label = process.argv[2];
const port = process.argv[3] ?? '9333';
if (!label) {
  console.log('usage: node cdp-enable-bundle.mjs <label> [port]');
  process.exit(2);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'));
if (!page) { console.log('no dsh-app page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => { ws.onopen = resolve; });

let seq = 900;
const evaluate = (expression) => new Promise((resolve, reject) => {
  const id = ++seq;
  const timer = setTimeout(() => reject(new Error('timeout')), 30000);
  const onMsg = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== id) return;
    ws.removeEventListener('message', onMsg);
    clearTimeout(timer);
    resolve(msg.result?.result?.value);
  };
  ws.addEventListener('message', onMsg);
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('enable:', await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('button')];
  const hit = buttons.find(b => (b.innerText||'').trim() === '立即启用');
  if (!hit) return 'no enable button; buttons=' + buttons.map(b=>(b.innerText||'').trim()).filter(Boolean).slice(0,20).join('|');
  hit.click();
  return 'clicked';
})()`));

for (let i = 0; i < 10; i++) {
  await sleep(2500);
  const tail = await evaluate(`JSON.stringify({ tail: (document.body.innerText||'').replace(/\\s+/g,' ').slice(-400) })`);
  console.log(`t+${(i + 1) * 2.5}s`, tail);
  if (/已启用|启用成功|失败|错误/.test(tail ?? '')) break;
}
ws.close();
