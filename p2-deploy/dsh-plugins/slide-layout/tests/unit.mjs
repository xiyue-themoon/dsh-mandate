/**
 * Unit harness for the PPA capability bundle.
 *
 * Boots the plugin against a fake cordis context and asserts both tools'
 * contracts (name/parameters/output/execute), then:
 *   - renders the same deck spec twice across a 3 s gap and asserts the two
 *     containers are byte-identical (stage S2-3 reproducibility criterion);
 *   - renders a chart from a real CSV and asserts png+svg+csv plus a receipt
 *     whose bytes/sha256 recompute (stage S2-4 input to verify-receipt.mjs).
 *
 * No dsh process required.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, name as pluginName, inject } from '../index.js'

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`PASS ${label}`)
  } else {
    failures.push(label)
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

// --- contract -------------------------------------------------------------

check('plugin name', pluginName === 'ppa-slide-layout', pluginName)
check('inject declares tools', Array.isArray(inject) && inject.includes('tools'))

const registered = []
const ctx = { tools: { register: (definition) => { registered.push(definition); return () => {} } } }

let loadError = null
try {
  apply(ctx)
} catch (error) {
  loadError = error
}
check('apply() does not throw', loadError === null, loadError && loadError.message)
check('registers three tools', registered.length === 3, registered.length)
check('registered names match TOOLS',
  registered.map((t) => t.name).join(',') === 'ppa_slide_build,ppa_chart_build,ppa_read_sampled',
  registered.map((t) => t.name).join(','))

const slide = registered.find((t) => t.name === 'ppa_slide_build') ?? {}
const chart = registered.find((t) => t.name === 'ppa_chart_build') ?? {}

for (const [label, tool] of [['slide', slide], ['chart', chart]]) {
  check(`${label} tool present`, Boolean(tool.name), tool.name)
  check(`${label} has description`, typeof tool.description === 'string' && tool.description.length > 20)
  check(`${label} parameters is a JSON schema object`,
    tool.parameters && tool.parameters.type === 'object' && Array.isArray(tool.parameters.required))
  check(`${label} output.schema present`, Boolean(tool.output && tool.output.schema))
  check(`${label} output.render is a function`, typeof tool.output?.render === 'function')
  check(`${label} execute is a function`, typeof tool.execute === 'function')
}

// --- slide determinism ----------------------------------------------------

const spec = {
  title: 'PPA 图表与排版交付（验证样例）',
  subtitle: '图表还原 + PPT 排版两类都做',
  sections: [
    { heading: '一、结论', bullets: ['防效 74.74%', '6 县市 32 万亩'] },
    { heading: '二、口径', bullets: ['仅此口径可用'] },
  ],
}

const outA = mkdtempSync(join(tmpdir(), 'ppa-unit-a-'))
const outB = mkdtempSync(join(tmpdir(), 'ppa-unit-b-'))

const runSlide = (outDir) => slide.execute({ spec, out_dir: outDir, file_name: 'deck.pptx' })

let a = null
let b = null
try {
  a = await runSlide(outA)
  // Sleep past the DOS timestamp window (2 s granularity): without the
  // container normalisation this gap is what exposes non-determinism.
  await new Promise((r) => setTimeout(r, 3000))
  b = await runSlide(outB)
} catch (error) {
  failures.push('slide execute() failed')
  console.log(`FAIL slide execute() :: ${error.message}`)
}

if (a && b) {
  check('slide artifact path exists', a.pptx.endsWith('deck.pptx'), a.pptx)
  check('slide count is 3', a.slides === 3, a.slides)
  check('same spec -> identical sha256', a.sha256 === b.sha256, `${a.sha256} vs ${b.sha256}`)
  const onDisk = createHash('sha256').update(readFileSync(a.pptx)).digest('hex')
  check('slide reported sha256 matches file on disk', onDisk === a.sha256, `${onDisk} vs ${a.sha256}`)
  check('slide byte size matches', readFileSync(a.pptx).length === a.bytes)
  const rendered = slide.output.render({}, a)
  check('slide render returns a text block', Array.isArray(rendered) && rendered[0]?.type === 'text')
}

// --- chart ----------------------------------------------------------------

const work = mkdtempSync(join(tmpdir(), 'ppa-unit-chart-'))
const csvPath = join(work, 'series.csv')
writeFileSync(csvPath, [
  'year,series,area',
  '2021,treatment,12.4',
  '2022,treatment,9.8',
  '2023,treatment,6.1',
  '2021,control,12.1',
  '2022,control,11.7',
  '2023,control,11.2',
].join('\n'))

const chartSpec = {
  title: '处理组与对照组发生面积',
  x: { column: 'year', label: '年份', scale: 'linear' },
  y: { column: 'area', label: '发生面积（万亩）', scale: 'linear' },
  series: { column: 'series', include: ['treatment', 'control'] },
  style: { grid: true, dpi: 160 },
}

let c = null
try {
  c = await chart.execute({ spec: chartSpec, csv_path: csvPath, out_dir: join(work, 'out'), stem: 'chart' })
} catch (error) {
  failures.push('chart execute() failed')
  console.log(`FAIL chart execute() :: ${error.message}`)
}

if (c) {
  check('chart png exists', existsSync(c.png), c.png)
  check('chart svg exists', existsSync(c.svg), c.svg)
  check('chart csv copied', existsSync(c.csv), c.csv)
  check('chart receipt exists', existsSync(c.receipt), c.receipt)
  check('chart outputs count is 3', c.outputs.length === 3, c.outputs.length)

  const receipt = JSON.parse(readFileSync(c.receipt, 'utf8'))
  check('receipt ok/dispatched', receipt.ok === true && receipt.dispatched === true)
  check('receipt has no tool/call', (receipt.event_types?.['tool/call'] ?? 0) === 0)
  const bad = receipt.outputs.filter((o) => {
    const p = String(o.locator).replace(/^file:\/\/\//, '')
    if (!existsSync(p)) return true
    const buf = readFileSync(p)
    return buf.length === 0 || buf.length !== o.bytes
      || createHash('sha256').update(buf).digest('hex') !== o.sha256
  })
  check('receipt outputs recompute', bad.length === 0, bad.map((o) => o.locator).join(','))
  const exts = receipt.outputs.map((o) => String(o.locator).split('.').pop()).sort().join(',')
  check('receipt outputs are png+svg+csv', exts === 'csv,png,svg', exts)
  const rendered = chart.output.render({}, c)
  check('chart render returns a text block', Array.isArray(rendered) && rendered[0]?.type === 'text')
}

console.log(`\nassertions: ${failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`}`)
process.exit(failures.length === 0 ? 0 : 1)
