// Run one PPA tool outside dsh: load the bundle, register into a fake context,
// call the named tool with the JSON args file, print the result.
//
// Usage: node run_tool_once.mjs <pluginDir> <toolName> <argsJsonFile>

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [pluginDir, toolName, argsFile] = process.argv.slice(2)
if (!pluginDir || !toolName || !argsFile) {
  console.log('usage: node run_tool_once.mjs <pluginDir> <toolName> <argsJsonFile>')
  process.exit(2)
}

const module = await import(pathToFileURL(join(pluginDir, 'index.js')).href)
const tools = []
module.apply({ tools: { register: (definition) => { tools.push(definition); return () => {} } } })

const tool = tools.find((candidate) => candidate.name === toolName)
if (!tool) {
  console.log(`tool not found: ${toolName}; available: ${tools.map((t) => t.name).join(', ')}`)
  process.exit(1)
}

const args = JSON.parse(readFileSync(argsFile, 'utf8'))
const result = await tool.execute(args)
console.log(JSON.stringify(result, null, 2))
