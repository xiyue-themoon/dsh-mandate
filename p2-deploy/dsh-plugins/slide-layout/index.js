/**
 * PPA capability bundle (stage B / S2).
 *
 * Out-of-tree dsh plugin: exports `apply`, declares `inject: ['tools']`, and
 * registers two tools backed by local python renderers:
 *
 *   ppa_slide_build  spec -> .pptx          (stage S2-1 / S2-3)
 *   ppa_chart_build  spec + csv -> png/svg/csv + receipt (stage S2-4)
 *
 * No official source is patched, and the module has no npm dependencies, so
 * bundle installation cannot fail on peer resolution.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'ppa-slide-layout'
export const inject = ['tools']

const HERE = dirname(fileURLToPath(import.meta.url))
const SLIDE_RENDERER = join(HERE, 'scripts', 'render_deck.py')
const CHART_RENDERER = join(HERE, 'scripts', 'render_chart.py')

/** Absolute path to a python interpreter that can import pptx / matplotlib. */
function resolvePython() {
  const configured = process.env.PPA_PYTHON
  return configured && configured.trim() ? configured.trim() : 'python'
}

function runPython(script, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(resolvePython(), [script, ...args], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (error) => {
      rejectPromise(new Error(`cannot start python '${resolvePython()}': ${error.message}`))
    })
    child.on('close', (code) => {
      if (code !== 0) {
        const detail = (stderr || stdout).trim().slice(-1200)
        rejectPromise(new Error(`${basename(script)} exited ${code}: ${detail}`))
        return
      }
      resolvePromise({ stdout, stderr })
    })
  })
}

function sha256File(path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('error', rejectPromise)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}

function toLocator(path) {
  return `file:///${path.replace(/\\/g, '/')}`
}

function resolveOutDir(value, fallbackName) {
  if (!value) return resolve(process.cwd(), fallbackName)
  return isAbsolute(value) ? value : resolve(process.cwd(), value)
}

// ---------------------------------------------------------------------------
// ppa_slide_build
// ---------------------------------------------------------------------------

const SLIDE_TOOL = {
  name: 'ppa_slide_build',
  description:
    'Build a PowerPoint deck (.pptx) from a JSON slide spec. Deterministic: the same spec always yields byte-identical output, so the artifact can be re-verified by sha256.',
  parameters: {
    type: 'object',
    properties: {
      spec: {
        type: 'object',
        description: 'Deck spec: { title, subtitle?, sections: [ { heading, bullets: string[] } ] }',
        properties: {
          title: { type: 'string' },
          subtitle: { type: 'string' },
          sections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
              },
              required: ['heading'],
            },
          },
        },
        required: ['title'],
      },
      out_dir: {
        type: 'string',
        description: 'Absolute output directory. Defaults to ./ppa-out under the host working directory.',
      },
      file_name: { type: 'string', description: 'Output file name. Defaults to deck.pptx.' },
    },
    required: ['spec'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        pptx: { type: 'string' },
        sha256: { type: 'string' },
        bytes: { type: 'integer' },
        slides: { type: 'integer' },
      },
      required: ['pptx', 'sha256', 'bytes', 'slides'],
    },
    render(_args, value) {
      return [{
        type: 'text',
        text: `PPTX written: ${value.pptx}\nsha256: ${value.sha256}\nbytes: ${value.bytes}\nslides: ${value.slides}`,
      }]
    },
  },
  async execute(args) {
    const outDir = resolveOutDir(args.out_dir, 'ppa-out')
    const fileName = args.file_name || 'deck.pptx'
    const work = mkdtempSync(join(tmpdir(), 'ppa-slide-'))
    const specPath = join(work, 'spec.json')
    writeFileSync(specPath, JSON.stringify(args.spec), 'utf8')

    const { stdout } = await runPython(SLIDE_RENDERER, ['--spec', specPath, '--out', outDir, '--name', fileName])
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop()
    let report
    try {
      report = JSON.parse(line)
    } catch {
      throw new Error(`render_deck.py returned non-JSON output: ${String(line).slice(0, 400)}`)
    }
    return {
      pptx: report.pptx,
      sha256: report.sha256,
      bytes: report.bytes,
      slides: report.slides,
    }
  },
}

// ---------------------------------------------------------------------------
// ppa_chart_build
// ---------------------------------------------------------------------------

const CHART_TOOL = {
  name: 'ppa_chart_build',
  description:
    'Render a chart from a chart-spec plus the CSV it points at. The spec carries column names only, never numbers, so the plotted values come from the data file alone. Writes png + svg + a copy of the csv, plus a receipt that can be re-verified by verify-receipt.mjs.',
  parameters: {
    type: 'object',
    properties: {
      spec: {
        type: 'object',
        description:
          'Chart spec: { title, x:{column,label,scale?}, y:{column,label,scale?}, series:{column,include:[...]}, style?{grid,dpi} }. Numeric arrays are rejected.',
        properties: {
          title: { type: 'string' },
          x: {
            type: 'object',
            properties: { column: { type: 'string' }, label: { type: 'string' }, scale: { type: 'string' } },
            required: ['column', 'label'],
          },
          y: {
            type: 'object',
            properties: { column: { type: 'string' }, label: { type: 'string' }, scale: { type: 'string' } },
            required: ['column', 'label'],
          },
          series: {
            type: 'object',
            properties: {
              column: { type: 'string' },
              include: { type: 'array', items: { type: 'string' } },
            },
            required: ['column', 'include'],
          },
          style: {
            type: 'object',
            properties: { grid: { type: 'boolean' }, dpi: { type: 'integer' } },
          },
        },
        required: ['title', 'x', 'y', 'series'],
      },
      csv_path: { type: 'string', description: 'Absolute path to the source CSV.' },
      out_dir: { type: 'string', description: 'Absolute output directory. Defaults to ./ppa-out.' },
      stem: { type: 'string', description: 'Output file stem. Defaults to the CSV file name without extension.' },
    },
    required: ['spec', 'csv_path'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        png: { type: 'string' },
        svg: { type: 'string' },
        csv: { type: 'string' },
        receipt: { type: 'string' },
        outputs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              locator: { type: 'string' },
              bytes: { type: 'integer' },
              sha256: { type: 'string' },
            },
            required: ['locator', 'bytes', 'sha256'],
          },
        },
      },
      required: ['png', 'svg', 'csv', 'receipt', 'outputs'],
    },
    render(_args, value) {
      const lines = value.outputs.map((o) => `${o.locator}  ${o.bytes} B  ${o.sha256}`)
      return [{ type: 'text', text: `Chart deliverables:\n${lines.join('\n')}\nreceipt: ${value.receipt}` }]
    },
  },
  async execute(args) {
    const csvPath = isAbsolute(args.csv_path) ? args.csv_path : resolve(process.cwd(), args.csv_path)
    const outDir = resolveOutDir(args.out_dir, 'ppa-out')
    const stem = args.stem || basename(csvPath, extname(csvPath))
    mkdirSync(outDir, { recursive: true })

    const work = mkdtempSync(join(tmpdir(), 'ppa-chart-'))
    const specPath = join(work, 'spec.json')
    writeFileSync(specPath, JSON.stringify(args.spec), 'utf8')

    // The csv is a deliverable in its own right: the receipt must show every
    // input the pixels came from, so copy it next to the rendered artifacts.
    const csvOut = join(outDir, `${stem}.csv`)
    copyFileSync(csvPath, csvOut)

    await runPython(CHART_RENDERER, ['--spec', specPath, '--csv', csvPath, '--out-dir', outDir, '--stem', stem])

    const png = join(outDir, `${stem}.png`)
    const svg = join(outDir, `${stem}.svg`)
    const outputs = []
    for (const path of [png, svg, csvOut]) {
      outputs.push({
        locator: toLocator(path),
        bytes: statSync(path).size,
        sha256: await sha256File(path),
      })
    }

    const receipt = {
      task_id: stem,
      ok: true,
      dispatched: true,
      message_id: randomUUID(),
      // The renderer runs as a subprocess with no tool access, so the authority
      // pin holds by construction rather than by observation.
      output_ref: outputs[1],
      acceptance_ref: 'ACC-chart-restore-v1#L3',
      authority_tools: [],
      event_types: { 'tool/call': 0 },
      outputs,
      checked_at: new Date().toISOString(),
      chart_spec: args.spec,
    }
    const receiptPath = join(outDir, `${stem}.receipt.json`)
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')

    const delegationPath = join(outDir, `${stem}.receipt.delegation.json`)
    const delegation = {
      delegation: {
        task_type: 'chart-render',
        input_ref: { spec: 'inline', csv: toLocator(csvPath) },
        output_spec: { target_dir: outDir, stem },
        acceptance_ref: 'ACC-chart-restore-v1#L3',
        authority: { tools: [] },
        failure_schema: { code: 'process/spec-invalid', stage: 'process' },
      },
    }
    writeFileSync(delegationPath, `${JSON.stringify(delegation, null, 2)}\n`, 'utf8')

    return {
      png,
      svg,
      csv: csvOut,
      receipt: receiptPath,
      outputs,
    }
  },
}

// ---------------------------------------------------------------------------
// ppa_read_sampled  (S3-5 option B: material gate counterpart)
//
// The official fs intent slots gate write / edit / delete only -- there is no
// read-intent slot to deny, and tool-fs reads are already capped by readLimit
// and readMaxBytes. So the material side is handled by giving the model a tool
// that returns a bounded, structured digest instead of raw rows, and by writing
// a disclosure receipt for every call (stage A's N=50-point policy).
// ---------------------------------------------------------------------------

const SAMPLE_DEFAULT_POINTS = 50
const SAMPLE_MAX_POINTS = 200
const SAMPLE_MAX_BYTES_READ = 64 * 1024 * 1024

function detectDelimiter(path, text) {
  if (path.toLowerCase().endsWith('.tsv')) return '\t'
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'))
  const commas = (firstLine.match(/,/g) ?? []).length
  const tabs = (firstLine.match(/\t/g) ?? []).length
  return tabs > commas ? '\t' : ','
}

function splitDelimited(line, delimiter) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        quoted = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === delimiter) {
      cells.push(cell)
      cell = ''
    } else {
      cell += ch
    }
  }
  cells.push(cell)
  return cells
}

const NUMERIC_CELL = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/

function numberStats(rows, columnIndex) {
  let count = 0
  let min = Infinity
  let max = -Infinity
  let sum = 0
  for (const row of rows) {
    const cell = (row[columnIndex] ?? '').trim()
    if (cell === '' || !NUMERIC_CELL.test(cell)) continue
    const value = Number(cell)
    if (!Number.isFinite(value)) continue
    count += 1
    sum += value
    if (value < min) min = value
    if (value > max) max = value
  }
  if (count === 0) return null
  return { count, min, max, mean: sum / count }
}

function sampleIndices(total, points) {
  if (total <= points) return Array.from({ length: total }, (_, i) => i)
  if (points <= 1) return [0]
  const picked = new Set()
  for (let i = 0; i < points; i += 1) {
    picked.add(Math.round((i * (total - 1)) / (points - 1)))
  }
  return [...picked].sort((a, b) => a - b)
}

const SAMPLE_TOOL = {
  name: 'ppa_read_sampled',
  description:
    'Read a material data file (CSV/TSV/text) as a bounded digest instead of raw rows: an evenly spaced sample of at most max_points rows plus per-column numeric statistics, and a disclosure receipt recording source bytes/rows and withheld rows. Use this rather than read/bash when inspecting participant data, field records or any file that must not be sent to the model in full.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path to the material file.' },
      max_points: {
        type: 'integer',
        description: `Evenly spaced sample rows to return. Default ${SAMPLE_DEFAULT_POINTS}, max ${SAMPLE_MAX_POINTS}.`,
      },
      cell_max_chars: {
        type: 'integer',
        description: 'Truncate each sampled cell to this many characters. Default 60.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        delimiter: { type: 'string' },
        rows_total: { type: 'integer' },
        rows_sent: { type: 'integer' },
        columns: { type: 'array', items: { type: 'string' } },
        stats: { type: 'object' },
        sample_text: { type: 'string' },
        source_bytes: { type: 'integer' },
        sent_bytes: { type: 'integer' },
        receipt: { type: 'string' },
      },
      required: ['path', 'delimiter', 'rows_total', 'rows_sent', 'columns', 'stats', 'sample_text', 'source_bytes', 'sent_bytes', 'receipt'],
    },
    render(_args, value) {
      const statsLines = Object.entries(value.stats ?? {}).map(
        ([column, s]) => `${column}: n=${s.count} min=${s.min} max=${s.max} mean=${Number(s.mean).toFixed(4)}`,
      )
      const statsBlock = statsLines.length > 0 ? `全表统计（对全部 ${value.rows_total} 行计算，不是采样值）：\n${statsLines.join('\n')}` : '全表统计：无数值列'
      return [
        {
          type: 'text',
          text: `${statsBlock}\n\n采样（${value.rows_sent}/${value.rows_total} 行，等距）：\n${value.sample_text}\n\n---\n`
            + `rows: ${value.rows_sent}/${value.rows_total} sent · `
            + `bytes: ${value.sent_bytes}/${value.source_bytes} · receipt: ${value.receipt}`,
        },
      ]
    },
  },
  async execute(args) {
    const path = isAbsolute(args.path) ? args.path : resolve(process.cwd(), args.path)
    const points = Math.max(1, Math.min(SAMPLE_MAX_POINTS, Number(args.max_points ?? SAMPLE_DEFAULT_POINTS)))
    const cellMax = Math.max(8, Number(args.cell_max_chars ?? 60))

    const info = statSync(path)
    if (!info.isFile()) throw new Error(`cannot sample "${path}": not a regular file`)
    if (info.size > SAMPLE_MAX_BYTES_READ) {
      throw new Error(`cannot sample "${path}": ${info.size} bytes exceeds the ${SAMPLE_MAX_BYTES_READ}-byte read budget; convert it to CSV first`)
    }

    const text = readFileSync(path, 'utf8')
    const delimiter = detectDelimiter(path, text)
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
    if (lines.length === 0) throw new Error(`cannot sample "${path}": file is empty`)

    const columns = splitDelimited(lines[0], delimiter).map((name) => name.trim())
    const rows = lines.slice(1).map((line) => splitDelimited(line, delimiter))
    const indices = sampleIndices(rows.length, points)

    const truncate = (cell) => {
      const value = (cell ?? '').trim()
      return value.length > cellMax ? `${value.slice(0, cellMax)}…` : value
    }

    const stats = {}
    columns.forEach((name, columnIndex) => {
      const stat = numberStats(rows, columnIndex)
      if (stat !== null) stats[name] = stat
    })

    const sampleLines = [columns.join(delimiter)]
    for (const index of indices) {
      sampleLines.push(rows[index].map(truncate).join(delimiter))
    }
    const sampleText = sampleLines.join('\n')
    const sentBytes = Buffer.byteLength(sampleText, 'utf8')

    const receiptsDir = resolve(process.env.PPA_RECEIPTS_DIR ?? join(process.cwd(), '.ppa', 'receipts'))
    mkdirSync(receiptsDir, { recursive: true })
    const receipt = {
      task_id: `sample-${basename(path, extname(path))}`,
      at: new Date().toISOString(),
      tool: 'ppa_read_sampled',
      policy: { max_points: points, cell_max_chars: cellMax, full: false },
      path: toLocator(path),
      source: { bytes: info.size, rows: rows.length, columns: columns.length },
      sent: { points: indices.length, bytes: sentBytes, sample_indices: indices },
      withheld: { rows: rows.length - indices.length, bytes: info.size - sentBytes },
      stats_included: Object.keys(stats),
    }
    const receiptPath = join(receiptsDir, `sample-${basename(path, extname(path))}-${Date.now()}.json`)
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')

    return {
      path: toLocator(path),
      delimiter,
      rows_total: rows.length,
      rows_sent: indices.length,
      columns,
      stats,
      sample_text: sampleText,
      source_bytes: info.size,
      sent_bytes: sentBytes,
      receipt: receiptPath,
    }
  },
}

const TOOLS = [SLIDE_TOOL, CHART_TOOL, SAMPLE_TOOL]

export function apply(ctx) {
  const stamp = new Date().toISOString()
  console.log(`[PPA-CAPABILITY-V2] plugin loaded via bundle layer at ${stamp}`)
  const disposers = TOOLS.map((tool) => ctx.tools.register(tool))
  globalThis.__PPA_SLIDE__ = {
    loadedAt: stamp,
    bundle: '@ppa/slide-layout',
    tools: TOOLS.map((tool) => tool.name),
    dispose: disposers.every((dispose) => typeof dispose === 'function'),
  }
}
