import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawnSync } from 'child_process'
import {
  preflightCheckCommand,
  preflightCheckResult,
  extractInlineNodeScript,
  validateSql,
  validateCmdText,
  MAX_GATE_ARGS,
} from '../../src/qa/checkPreflight.js'

describe('preflight de checks', () => {
  test('acepta un node -e válido y comandos que no son JS inline', () => {
    expect(preflightCheckCommand('node -e "process.exit(0)"')).toEqual([])
    expect(preflightCheckCommand('npm test')).toEqual([])
  })

  test('extrae el script de node -e/--eval', () => {
    expect(extractInlineNodeScript('node -e "process.exit(0)"')).toBe('process.exit(0)')
    expect(extractInlineNodeScript("node --eval 'process.exit(0)'")).toBe('process.exit(0)')
    expect(extractInlineNodeScript('npm test')).toBe(null)
  })

  test('rechaza gate() con más de la aridad máxima', () => {
    const errors = preflightCheckCommand('node -e "gate(1, 2, 3, 4)"')
    expect(errors.join(' ')).toContain('gate()')
    expect(errors.join(' ')).toContain(String(MAX_GATE_ARGS))
    const result = preflightCheckResult('node -e "gate(1, 2, 3, 4)"')
    expect(result.issues[0]).toMatchObject({
      error: expect.stringContaining('gate()'),
      command: 'node -e "gate(1, 2, 3, 4)"',
      line: 1,
    })
  })

  test('rechaza gate() con argumento undefined', () => {
    const errors = preflightCheckCommand('node -e "gate(1, undefined, 3)"')
    expect(errors.join(' ')).toContain('undefined')
  })

  test('rechaza sintaxis JS rota antes de ejecutar', () => {
    const errors = preflightCheckCommand('node -e "function ("')
    expect(errors.join(' ')).toMatch(/sintaxis JS inválida/i)
  })

  test('valida SQL y detecta el caso real undefined', () => {
    expect(validateSql('select * from users where id = undefined')).toContain('SQL contiene "undefined"')
    expect(validateSql("select 'undefined' as label")).toEqual([])
    expect(validateSql('select (1')).toContain('SQL con paréntesis desbalanceados')
    expect(validateSql("select 'sin cerrar")).toContain('SQL con comillas simples sin cerrar')
    expect(validateSql('select 1')).toEqual([])
  })

  test('preflight detecta SQL inválido en psql/mysql', () => {
    const errors = preflightCheckCommand('psql -c "select * from t where id = undefined"')
    expect(errors.join(' ')).toContain('undefined')
    expect(preflightCheckCommand('psql -c "select 1"')).toEqual([])
  })

  test('valida archivos JavaScript externos', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preflight-js-'))
    try {
      writeFileSync(join(dir, 'broken.js'), 'function (\n')
      writeFileSync(join(dir, 'ok.js'), 'process.exit(0)\n')
      expect(preflightCheckCommand('node broken.js', { cwd: dir }).join(' ')).toMatch(/sintaxis JS inválida/i)
      expect(preflightCheckCommand('node ok.js', { cwd: dir })).toEqual([])
      expect(preflightCheckCommand('node missing.js', { cwd: dir }).join(' ')).toContain('archivo no encontrado')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('valida sintaxis de shell cuando bash está disponible', () => {
    const hasBash = spawnSync('bash', ['-n'], {
      input: 'echo ok', encoding: 'utf8', timeout: 2000,
    }).status === 0
    if (!hasBash) {
      expect(preflightCheckResult('bash -c "echo ok"').skipped).toBe(true)
      return
    }
    expect(preflightCheckCommand('bash -c "echo ok"')).toEqual([])
    expect(preflightCheckCommand('bash -c "if then"').join(' ')).toMatch(/sintaxis de shell inválida/i)
  })

  test('valida cmd.exe de forma conservadora', () => {
    expect(validateCmdText('echo "ok"')).toEqual([])
    expect(validateCmdText('echo "sin cerrar')).toContain('cmd: comillas dobles sin cerrar')
    expect(validateCmdText('echo ^')).toContain('cmd: escape final ^ sin continuación')
    expect(preflightCheckCommand('cmd /c "echo ok"')).toEqual([])
  })

  test('valida PowerShell si pwsh/powershell existe', () => {
    const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8', timeout: 10000,
    }).status === 0
    const hasWindowsPs = spawnSync('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8', timeout: 10000,
    }).status === 0
    if (!hasPwsh && !hasWindowsPs) {
      expect(preflightCheckResult('pwsh -Command "Write-Output ok"').skipped).toBe(true)
      return
    }
    const bin = hasPwsh ? 'pwsh' : 'powershell'
    expect(preflightCheckCommand(`${bin} -Command "Write-Output ok"`)).toEqual([])
    expect(preflightCheckCommand(`${bin} -Command "if ("`).join(' ')).toMatch(/sintaxis de PowerShell inválida/i)
  })
})
