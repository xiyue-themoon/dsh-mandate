// Minimal CDP evaluator for the dsh desktop renderer.
//
// Usage: node cdp-eval.mjs <port> <expression-file-or-inline>
// Prints the JSON value returned by the expression.

const port = process.argv[2] ?? '9333';
const expression = process.argv[3];
if (!expression) {
  console.log('usage: node cdp-eval.mjs <port> <expression>');
  process.exit(2);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.filter((t) => t.type === 'page').find((p) => p.url.startsWith('dsh-app://'));
if (!page) { console.log('no dsh-app page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => { ws.onopen = resolve; });

const id = 1;
const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 60000);
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== id) return;
    clearTimeout(timer);
    resolve(msg.result?.result?.value ?? JSON.stringify(msg.result));
  });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
});
console.log(typeof result === 'string' ? result : JSON.stringify(result));
ws.close();
