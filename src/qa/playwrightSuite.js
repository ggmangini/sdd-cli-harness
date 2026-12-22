import fsExtra from 'fs-extra'
const { pathExists } = fsExtra
import { readdir, readFile } from 'fs/promises'
import { createHash } from 'crypto'
import { join, relative } from 'path'
import { parse } from '@babel/parser'

const UI_LABELS = new Set(['ui', 'playwright', 'browser', 'harness:tc-ui'])
const TEST_CALL_RE = /^(?:test|it)(?:\.(?:only|skip|fixme|todo|concurrent|sequential))*$/
const SKIP_CALL_RE = /\.(?:skip|fixme|todo)$/
const ONLY_CALL_RE = /\.only(?:\.|$)/
const ASSERT_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual'])
const NULL_MATCHERS = new Set([
  'toBeNull', 'toBeUndefined', 'toBeDefined', 'toBeTruthy', 'toBeFalsy',
])

export function isUiAutomatedTest(test = {}) {
  if (test?.ui === true) return true
  const labels = Array.isArray(test?.granularity) ? test.granularity : []
  return labels
    .map(label => String(label).trim().toLowerCase())
    .some(label => UI_LABELS.has(label))
}

export function uiAutomatedTests(qaMatrix = {}) {
  return (qaMatrix?.automated_tests ?? []).filter(isUiAutomatedTest)
}

async function listSpecFiles(dir) {
  try {
    const entries = await readdir(dir, { recursive: true })
    return entries
      .map(entry => String(entry))
      .filter(file => /\.spec\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(file))
      .map(file => join(dir, file))
      .sort()
  } catch {
    return []
  }
}

function normalizeTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function walk(node, parents, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, parents, visit)
    return
  }
  if (!node.type) return
  visit(node, parents)
  const next = [...parents, node]
  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'start', 'end', 'range', 'tokens', 'comments', 'leadingComments',
      'trailingComments', 'innerComments', 'extra'].includes(key)) continue
    walk(value, next, visit)
  }
}

function calleePath(node) {
  if (!node) return ''
  if (node.type === 'Identifier') return node.name
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = calleePath(node.object)
    return object ? `${object}.${node.property?.name ?? ''}` : ''
  }
  return ''
}

function literalString(node) {
  if (node?.type === 'StringLiteral') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis.map(q => q.value.cooked ?? q.value.raw).join('')
  }
  return null
}

function literalValue(node) {
  if (!node) return { literal: false }
  if (node.type === 'StringLiteral' || node.type === 'NumericLiteral' ||
      node.type === 'BooleanLiteral' || node.type === 'NullLiteral') {
    return { literal: true, value: node.value ?? null }
  }
  if (node.type === 'Identifier' && node.name === 'undefined') {
    return { literal: true, value: undefined }
  }
  return { literal: false }
}

function bodyStatements(body) {
  if (!body) return []
  if (body.type === 'BlockStatement') {
    return body.body.filter(statement => statement.type !== 'EmptyStatement')
  }
  return [body]
}

function matcherFor(call, parents) {
  let current = call
  let index = parents.length - 1
  while (index >= 0 &&
         parents[index]?.type === 'MemberExpression' &&
         parents[index].object === current) {
    current = parents[index]
    index--
  }
  const matcherCall = parents[index]
  if (matcherCall?.type !== 'CallExpression' || matcherCall.callee !== current) return null
  return { matcher: current.property?.name ?? '', matcherCall }
}

function hasTautology(assertions) {
  for (const { call, parents } of assertions) {
    const expected = call.arguments[0]
    const expectedValue = literalValue(expected)
    if (expected?.type === 'BooleanLiteral') return true
    if (!expectedValue.literal) continue

    const match = matcherFor(call, parents)
    if (!match) continue
    const actualValue = literalValue(match.matcherCall.arguments[0])
    if (NULL_MATCHERS.has(match.matcher)) return true
    if (actualValue.literal && ASSERT_MATCHERS.has(match.matcher)) return true
    if (actualValue.literal) return true
  }
  return false
}

function expectHasMatcher(call, parents) {
  return Boolean(matcherFor(call, parents))
}

function collectHelpers(ast) {
  const helpers = new Map()
  walk(ast, [], (node) => {
    if (node.type === 'FunctionDeclaration' && node.id?.name && node.body) {
      helpers.set(node.id.name, node.body)
      return
    }
    if (node.type === 'VariableDeclarator' && node.id?.name &&
        (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression')) {
      helpers.set(node.id.name, node.init.body)
    }
  })
  // Objetos locales: `const page = { check() { expect(...) } }`.
  walk(ast, [], (node, parents) => {
    if (node.type !== 'ObjectMethod' || !node.key?.name || !node.body) return
    const object = [...parents].reverse().find(p => p.type === 'ObjectExpression')
    const declarator = [...parents].reverse().find(p => p.type === 'VariableDeclarator')
    if (!object || !declarator?.id?.name) return
    helpers.set(`${declarator.id.name}.${node.key.name}`, node.body)
  })
  return helpers
}

function collectAssertions(body, helpers, visited = new Set()) {
  const assertions = []
  let expectWithoutMatcher = false
  if (!body) return { assertions, expectWithoutMatcher }

  walk(body, [], (child, childParents) => {
    if (child.type !== 'CallExpression') return
    const childPath = calleePath(child.callee)
    if ((childPath === 'expect' || childPath === 'expect.soft' || childPath === 'expect.poll') &&
        child.arguments.length > 0) {
      if (expectHasMatcher(child, childParents)) {
        assertions.push({ call: child, parents: childParents })
      } else {
        expectWithoutMatcher = true
      }
      return
    }
    if ((childPath === 'assert' || childPath.startsWith('assert.')) &&
        child.arguments.length > 0) {
      assertions.push({ call: child, parents: childParents })
      return
    }
    // Aserciones dentro de helpers locales del mismo archivo.
    if (helpers.has(childPath) && !visited.has(childPath)) {
      visited.add(childPath)
      const nested = collectAssertions(helpers.get(childPath), helpers, visited)
      assertions.push(...nested.assertions)
      if (nested.expectWithoutMatcher) expectWithoutMatcher = true
    }
  })
  return { assertions, expectWithoutMatcher }
}

function analyzeTestCall(node, helpers) {
  const path = calleePath(node.callee)
  const title = literalString(node.arguments[0])
  const callback = node.arguments.length >= 3 ? node.arguments[2] : node.arguments[1]
  const skipped = SKIP_CALL_RE.test(path)
  const only = ONLY_CALL_RE.test(path)
  const body = callback?.body ?? null
  const statements = bodyStatements(body)
  const { assertions, expectWithoutMatcher } = collectAssertions(body, helpers)

  const errors = []
  if (skipped) errors.push('está marcado skip/fixme/todo')
  if (only) errors.push('usa test.only (deja el resto de la suite sin ejecutar)')
  if (statements.length === 0) errors.push('tiene el cuerpo vacío')
  if (!skipped && expectWithoutMatcher) errors.push('usa expect() sin un matcher real')
  if (!skipped && assertions.length === 0) errors.push('no tiene ninguna aserción expect/assert')
  if (!skipped && hasTautology(assertions)) errors.push('usa una aserción tautológica con literales')

  return { path, title, skipped, only, errors }
}

export function inspectPlaywrightSource(source, file = 'spec') {
  let ast
  try {
    ast = parse(String(source ?? ''), {
      sourceType: 'module',
      plugins: ['typescript', 'jsx', 'decorators-legacy'],
    })
  } catch (err) {
    return { tests: [], errors: [`${file}: no se pudo parsear (${err.message}).`] }
  }

  const helpers = collectHelpers(ast)
  const tests = []
  const errors = []
  walk(ast, [], (node) => {
    if (node.type !== 'CallExpression') return
    const path = calleePath(node.callee)
    if (/^(?:test\.)?describe\.(?:only|skip|fixme)$/.test(path)) {
      errors.push(`${file}: usa ${path}; la suite completa debe ejecutarse en Gate 2.`)
      return
    }
    if (!TEST_CALL_RE.test(path)) return
    const info = analyzeTestCall(node, helpers)
    if (!info.title) {
      errors.push(`${file}: test con nombre no literal; usa un string estable.`)
      return
    }
    tests.push({ ...info, file })
  })
  if (tests.some(test => test.only)) {
    errors.push(`${file}: usa test.only; la suite completa debe ejecutarse en Gate 2.`)
  }
  return { tests, errors }
}

export async function playwrightSuiteHash(featureId, cwd = process.cwd()) {
  const dir = join(cwd, 'progress', featureId, 'playwright')
  const files = await listSpecFiles(dir)
  if (files.length === 0) return null
  const hash = createHash('sha256')
  for (const file of files) {
    const rel = relative(cwd, file).replace(/\\/g, '/')
    hash.update(rel)
    hash.update('\0')
    hash.update(await readFile(file, 'utf8').catch(() => ''))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export async function checkPlaywrightSuite(featureId, qaMatrix, cwd = process.cwd()) {
  const required = uiAutomatedTests(qaMatrix)
  if (required.length === 0) return { required: false, errors: [], files: [], tests: [], hash: null }

  const dir = join(cwd, 'progress', featureId, 'playwright')
  if (!await pathExists(dir)) {
    return {
      required: true,
      errors: [
        `progress/${featureId}/playwright no existe: la matriz tiene ${required.length} test(s) ` +
        `automatizado(s) de UI. El rol QA debe escribir la suite antes de Gate 2 ` +
        `(marca los tests con "ui": true o granularity "harness:tc-ui").`,
      ],
      files: [],
      tests: required,
      hash: null,
    }
  }

  const files = await listSpecFiles(dir)
  if (files.length === 0) {
    return {
      required: true,
      errors: [
        `progress/${featureId}/playwright no contiene ningún *.spec.*: ` +
        `la matriz exige suite Playwright para ${required.length} test(s) de UI.`,
      ],
      files: [],
      tests: required,
      hash: null,
    }
  }

  const errors = []
  const tests = []
  for (const file of files) {
    const source = await readFile(file, 'utf8').catch(() => '')
    if (/\bTODO:\s*implementar\b/i.test(source) || /\bthrow new Error\(['"]TODO/i.test(source)) {
      errors.push(`${relative(cwd, file)}: contiene TODOs sin implementar.`)
    }
    const inspected = inspectPlaywrightSource(source, relative(cwd, file))
    errors.push(...inspected.errors)
    tests.push(...inspected.tests)
  }

  const byTitle = new Map()
  for (const test of tests) {
    const key = normalizeTitle(test.title)
    if (!byTitle.has(key)) byTitle.set(key, [])
    byTitle.get(key).push(test)
  }
  for (const test of required) {
    const title = normalizeTitle(test?.name)
    const matches = byTitle.get(title) ?? []
    if (matches.length === 0) {
      errors.push(`La suite Playwright no contiene el test de UI "${title}".`)
    } else if (matches.length > 1) {
      errors.push(`La suite Playwright declara más de una vez el test de UI "${title}".`)
    } else {
      for (const error of matches[0].errors) {
        errors.push(`La suite Playwright: "${title}" ${error}.`)
      }
    }
  }

  return {
    required: true,
    errors,
    files,
    tests: required,
    hash: await playwrightSuiteHash(featureId, cwd),
  }
}
