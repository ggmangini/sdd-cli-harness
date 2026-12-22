import { testCheckCommands } from './matrixChecks.js'

export const CHECK_TYPES = ['static', 'live-db', 'live-api', 'live-ui', 'manual']
export const LIVE_TYPES = new Set(['live-db', 'live-api', 'live-ui'])

function commandText(test) {
  return testCheckCommands(test).join(' ')
}

export function inferCheckType(test = {}, { manual = false } = {}) {
  const declared = String(test?.type ?? '').trim().toLowerCase()
  if (CHECK_TYPES.includes(declared)) return declared
  if (manual) return 'manual'
  if (test?.ui === true || (Array.isArray(test?.granularity) && test.granularity.includes('harness:tc-ui'))) {
    return 'live-ui'
  }
  const text = [
    commandText(test),
    test?.artifact,
    test?.name,
    test?.description,
  ].filter(Boolean).join(' ').toLowerCase()
  if (/(playwright|puppeteer|selenium|cypress|browser|page\.)/.test(text)) return 'live-ui'
  if (/(psql|postgres|mysql|sqlite|pg_isready|docker\s+exec|database|db\b)/.test(text)) return 'live-db'
  if (/(curl|wget|https?:\/\/|\/api\/|endpoint|webhook|n8n)/.test(text)) return 'live-api'
  return 'static'
}
