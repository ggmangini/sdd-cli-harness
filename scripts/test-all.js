#!/usr/bin/env node
// Corre Jest + integración siempre, aunque una de las dos falle.
// Así un fallo no oculta los resultados de la otra suite.
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const extraArgs = process.argv.slice(2)

function run(label, args) {
  return new Promise((resolve) => {
    console.log(`\n──────── ${label} ────────\n`)
    let settled = false
    const done = (code) => {
      if (settled) return
      settled = true
      resolve(code)
    }

    const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' })
    child.on('error', (err) => {
      console.error(`\n[${label}] no se pudo ejecutar: ${err.message}`)
      done(1)
    })
    child.on('close', (code) => done(code ?? 1))
  })
}

const jestArgs = [
  '--experimental-vm-modules',
  'node_modules/jest/bin/jest.js',
  '--verbose',
  '--runInBand',
  ...extraArgs,
]

const results = []
results.push({ label: 'Jest', code: await run('Jest', jestArgs) })
results.push({ label: 'Integración', code: await run('Integración', ['tests/integration_v1.js']) })

console.log('\n========== TEST SUMMARY ==========')
for (const r of results) {
  const state = r.code === 0 ? 'PASSED' : `FAILED (exit ${r.code})`
  console.log(`  ${r.label}: ${state}`)
}
const failed = results.some(r => r.code !== 0)
console.log(`  Overall:  ${failed ? 'FAILED' : 'PASSED'}`)
console.log('==================================\n')

process.exitCode = failed ? 1 : 0
