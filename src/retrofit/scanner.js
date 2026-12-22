import fsExtra from 'fs-extra'
const { pathExists, readFile, writeFile } = fsExtra
import { join } from 'path'
import inquirer from 'inquirer'
import chalk from 'chalk'
import { appendHistory, writeCurrent, SESSION_BEHAVIOR } from '../state/progress.js'

const HARNESS_PORTS = [8000, 8001, 8080]
const HARNESS_SERVICES = ['chromadb', 'harness-daemon', 'harness-mcp']
const HARNESS_VARS = ['HARNESS_', 'MCP_']

export async function scanProject(cwd = process.cwd()) {
  console.log(chalk.cyan('\n🔍 Scanning existing project for conflicts...\n'))

  const inventory = await buildInventory(cwd)
  const conflicts = analyzeConflicts(inventory)
  const adaptation = generateAdaptationMd(inventory, conflicts)

  await writeFile(join(cwd, 'ADAPTATION.md'), adaptation, 'utf8')
  console.log(chalk.green('  ✓ ADAPTATION.md generated\n'))

  const reds = conflicts.filter(c => c.severity === 'red')
  const yellows = conflicts.filter(c => c.severity === 'yellow')

  console.log(`  🔴 Critical conflicts: ${reds.length}`)
  console.log(`  🟡 Warnings: ${yellows.length}`)
  console.log(`  🟢 Clear: ${conflicts.filter(c => c.severity === 'green').length}\n`)

  if (reds.length > 0) {
    console.log(chalk.red('Critical conflicts must be resolved before continuing:\n'))
    reds.forEach(r => console.log(chalk.red(`  - ${r.resource}: ${r.description}`)))

    const { action } = await inquirer.prompt([{
      type: 'list', name: 'action',
      message: 'How would you like to resolve the critical conflicts?',
      choices: [
        { name: '[A] Resolve manually (edit ADAPTATION.md)', value: 'A' },
        { name: '[B] Agent proposes solution', value: 'B' },
      ],
    }])

    if (action === 'B') {
      await writeCurrent(
        SESSION_BEHAVIOR +
        `# Retrofit Conflict Resolution\n\nRead ADAPTATION.md and resolve all 🔴 conflicts.\n` +
        `Modify docker-compose files, .env files, or port configurations as needed.\n` +
        `After resolving, update ADAPTATION.md to reflect the resolution.\n`,
        cwd
      )
      console.log(chalk.yellow('\n→ Agent instructions written to progress/current.md'))
      console.log(chalk.gray('  Run the agent, then re-run harness init --retrofit\n'))
    } else {
      console.log(chalk.yellow('\nEdit ADAPTATION.md to resolve conflicts, then re-run harness init --retrofit\n'))
    }
    return false
  }

  await appendHistory('Retrofit scan complete — no critical conflicts', cwd)
  return true
}

// ─── Build inventory ──────────────────────────────────────────────────────────

async function buildInventory(cwd) {
  const inventory = { ports: [], services: [], envVars: [], dependencies: [] }

  // docker-compose
  const composePaths = ['docker-compose.yml', 'docker-compose.yaml', 'docker-compose.dev.yml']
  for (const cp of composePaths) {
    if (await pathExists(join(cwd, cp))) {
      const content = await readFile(join(cwd, cp), 'utf8')
      const portMatches = content.match(/["']?(\d{4,5}):(\d{4,5})["']?/g) ?? []
      portMatches.forEach(m => {
        const [host] = m.replace(/["']/g, '').split(':')
        inventory.ports.push({ port: parseInt(host), source: cp })
      })
      const serviceMatches = content.match(/^\s{2}(\w[\w-]+):/gm) ?? []
      serviceMatches.forEach(m => {
        inventory.services.push({ name: m.trim().replace(':', ''), source: cp })
      })
    }
  }

  // package.json
  if (await pathExists(join(cwd, 'package.json'))) {
    const pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
    Object.keys(pkg.dependencies ?? {}).forEach(d => inventory.dependencies.push(d))
  }

  // .env.example
  if (await pathExists(join(cwd, '.env.example'))) {
    const content = await readFile(join(cwd, '.env.example'), 'utf8')
    const vars = content.match(/^[A-Z_]+=.*/gm) ?? []
    vars.forEach(v => inventory.envVars.push(v.split('=')[0]))
  }

  return inventory
}

// ─── Analyze conflicts ────────────────────────────────────────────────────────

function analyzeConflicts(inventory) {
  const conflicts = []

  // Port conflicts
  for (const { port, source } of inventory.ports) {
    if (HARNESS_PORTS.includes(port)) {
      conflicts.push({
        resource: `Port ${port}`,
        project: source,
        harness: 'harness daemon / ChromaDB',
        severity: 'red',
        description: `Port ${port} is used by ${source} and required by harness`,
      })
    } else {
      conflicts.push({ resource: `Port ${port}`, project: source, harness: '—', severity: 'green', description: 'No conflict' })
    }
  }

  // Service conflicts
  for (const { name, source } of inventory.services) {
    if (HARNESS_SERVICES.includes(name)) {
      conflicts.push({
        resource: `Service ${name}`,
        project: source,
        harness: 'harness service',
        severity: 'red',
        description: `Service name "${name}" conflicts with harness`,
      })
    }
  }

  return conflicts
}

// ─── Generate ADAPTATION.md ───────────────────────────────────────────────────

function generateAdaptationMd(inventory, conflicts) {
  const reds    = conflicts.filter(c => c.severity === 'red')
  const yellows = conflicts.filter(c => c.severity === 'yellow')
  const greens  = conflicts.filter(c => c.severity === 'green')

  return `# ADAPTATION.md

_Generated by harness-sdd-cli retrofit scanner_

---

## Inventory of Existing Project

### Ports in use
${inventory.ports.map(p => `- ${p.port} (${p.source})`).join('\n') || '- None detected'}

### Services
${inventory.services.map(s => `- ${s.name} (${s.source})`).join('\n') || '- None detected'}

### Environment Variables
${inventory.envVars.join(', ') || 'None detected'}

### Dependencies
${inventory.dependencies.slice(0, 20).join(', ')}${inventory.dependencies.length > 20 ? '...' : ''}

---

## What the Harness Needs to Add

- \`.harness/\` directory with MCP config
- \`progress/\` directory for state management
- \`specs/\` directory for SDD specs
- \`docs/architecture.md\`
- Agent configuration in \`.claude/agents/\` and \`.opencode/agents/\`

---

## Conflict Analysis

| Resource | Project | Harness | Status |
|----------|---------|---------|--------|
${conflicts.map(c => `| ${c.resource} | ${c.project} | ${c.harness} | ${c.severity === 'red' ? '🔴 Conflict' : c.severity === 'yellow' ? '🟡 Review' : '🟢 OK'} |`).join('\n')}

${reds.length > 0 ? `### 🔴 Critical Conflicts\n${reds.map(r => `- **${r.resource}**: ${r.description}`).join('\n')}` : ''}
${yellows.length > 0 ? `### 🟡 Warnings\n${yellows.map(y => `- **${y.resource}**: ${y.description}`).join('\n')}` : ''}
`
}
