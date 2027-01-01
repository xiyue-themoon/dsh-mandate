// Render a set of chart deliverables through the PPA capability bundle and
// verify each receipt with the stage-A ruler.
//
// Usage: node run_chart_set.mjs <pluginDir> <specsJson> <outDir> <verifyReceiptMjs>

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, specsFile, outDir, verifier] = process.argv.slice(2)
if (!pluginDir || !specsFile || !outDir || !verifier) {
  console.log('usage: node run_chart_set.mjs <pluginDir> <specsJson> <outDir> <verifyReceiptMjs>')
  process.exit(2)
}

const module = await import(pathToFileURL(join(pluginDir, 'index.js')).href)
const tools = []
module.apply({ tools: { register: (definition) => { tools.push(definition); return () => {} } } })
const chart = tools.find((tool) => tool.name === 'ppa_chart_build')
if (!chart) { console.log('ppa_chart_build not found'); process.exit(1) }

const specs = JSON.parse(readFileSync(specsFile, 'utf8'))
let failures = 0

for (const entry of specs) {
  const result = await chart.execute({
    spec: entry.spec,
    csv_path: entry.csv_path,
    out_dir: outDir,
    stem: entry.stem,
  })
  const verify = spawn(process.execPath, [verifier, `receipt=${result.receipt}`], { encoding: 'utf8' })
  let out = ''
  verify.stdout.on('data', (chunk) => { out += String(chunk) })
  verify.stderr.on('data', (chunk) => { out += String(chunk) })
  const code = await new Promise((resolvePromise) => verify.on('close', resolvePromise))

  const passCount = (out.match(/PASS /g) || []).length
  const failCount = (out.match(/FAIL /g) || []).length
  console.log(`${entry.stem}: verify exit=${code} pass=${passCount} fail=${failCount}`)
  console.log(`  png ${result.outputs[0].bytes} B  ${result.outputs[0].sha256.slice(0, 16)}…`)
  if (code !== 0) {
    failures += 1
    console.log(out)
  }
}

console.log(failures === 0 ? 'ALL RECEIPTS PASS' : `${failures} RECEIPT(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
