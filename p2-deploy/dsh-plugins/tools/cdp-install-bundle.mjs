// Drive the OFFICIAL plugin panel in the packaged desktop app:
// 插件 → 添加插件 → paste a local directory path → 安装.
//
// Evidence target: the app itself appends the bundle to the profile manifest.
// Nothing here edits the profile by hand.
//
// Usage: node cdp-install-bundle.mjs <bundleDir> [port]
//   bundleDir  absolute Windows path to the package directory
//   port       CDP port of the running app (dev app 9222, packaged app 9333)

const bundleDir = process.argv[2];
const port = process.argv[3] ?? '9333';
if (!bundleDir) {
  console.log('usage: node cdp-install-bundle.mjs <bundleDir> [port]');
  process.exit(2);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'));
if (!page) {
  console.log('no dsh-app page');
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => { ws.onopen = resolve; });

let seq = 400;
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

console.log('open panel:', await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').trim() === '插件');
  if (!b) return 'no panel button';
  b.click(); return 'ok';
})()`));
await sleep(1800);

console.log('open dialog:', await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').trim() === '添加插件');
  if (!b) return 'no add button';
  b.click(); return 'ok';
})()`));
await sleep(1500);

console.log('fill:', await evaluate(`(() => {
  const inputs = [...document.querySelectorAll('input')];
  const t = inputs.find(i => (i.placeholder||'').includes('dsh-plugin-whale-pet')) || inputs[inputs.length-1];
  if (!t) return 'no input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  t.focus();
  setter.call(t, ${JSON.stringify(bundleDir)});
  t.dispatchEvent(new Event('input', { bubbles: true }));
  t.dispatchEvent(new Event('change', { bubbles: true }));
  return 'filled: ' + t.value;
})()`));
await sleep(600);

console.log('submit:', await evaluate(`(() => {
  const bs = [...document.querySelectorAll('button')].filter(b => (b.innerText||'').trim() === '安装');
  if (!bs.length) return 'no install button';
  const b = bs[bs.length-1];
  if (b.disabled) return 'install button disabled';
  b.click(); return 'clicked (' + bs.length + ' candidates)';
})()`));

for (let i = 0; i < 14; i++) {
  await sleep(3000);
  const tail = await evaluate(`JSON.stringify({ tail: (document.body.innerText||'').replace(/\\s+/g,' ').slice(-600) })`);
  console.log(`t+${(i + 1) * 3}s`, tail);
  if (/成功|失败|错误|installed|完成|已安装/.test(tail ?? '')) break;
}
ws.close();
