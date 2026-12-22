import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectSignals, detectArchitecturalImpact } from '../../src/architecture/detector.js'

describe('detectSignals', () => {
  test('falso positivo real: "new service" en runbook de backup no dispara', () => {
    const md = [
      '# Discovery: PROJ-55',
      '',
      '## Backup',
      '- Documentar el new service de backup con tabla de registro.',
      '- El backup es runbook operacional, restore verificado en staging.',
    ].join('\n')
    expect(detectSignals(md)).toEqual([])
  })

  test('señal arquitectónica real sí dispara', () => {
    const md = [
      '# Discovery: PROJ-56',
      '',
      '## Componentes',
      '- Se propone un new service de notificaciones con API propia.',
    ].join('\n')
    expect(detectSignals(md)).toEqual(['New layer or service'])
  })

  test('mezcla: basta una mención arquitectónica entre varias operacionales', () => {
    const md = [
      '- Rotar el service account del restore (operativo).',
      '- Nuevo patrón event-driven para la cola de auditoría.',
    ].join('\n')
    expect(detectSignals(md)).toEqual(['New architectural pattern', 'New protocol or messaging paradigm'])
  })

  test('nueva capa de datos real dispara', () => {
    expect(detectSignals('Se crea nueva base de datos de auditoría.'))
      .toEqual(['New layer or service'])
  })

  test('contenido vacío o nulo: sin señales', () => {
    expect(detectSignals('')).toEqual([])
    expect(detectSignals(null)).toEqual([])
    expect(detectSignals('Ticket de documentación, sin cambios de código.')).toEqual([])
  })
})

describe('detectArchitecturalImpact (CLI-04)', () => {
  function makeDir(discoveryJson, discoveryMd = '') {
    const dir = mkdtempSync(join(tmpdir(), 'arch-detector-'))
    mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
    if (discoveryJson) writeFileSync(join(dir, 'progress', 'T-1', 'discovery.json'), JSON.stringify(discoveryJson))
    if (discoveryMd) writeFileSync(join(dir, 'progress', 'T-1', 'discovery.md'), discoveryMd)
    return dir
  }

  test('arch_impact:false no dispara por mencionar GraphQL/WebSocket en prosa', async () => {
    const dir = makeDir(
      { arch_impact: false, arch_signals: [] },
      '# Discovery\n\n- Consulta GraphQL de metadata para objetos.\n- WebSocket no aplica.\n'
    )
    try {
      const res = await detectArchitecturalImpact('T-1', dir)
      expect(res.hasImpact).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('arch_impact:true usa las señales declaradas', async () => {
    const dir = makeDir({ arch_impact: true, arch_signals: ['new queue'] }, '')
    try {
      const res = await detectArchitecturalImpact('T-1', dir)
      expect(res.hasImpact).toBe(true)
      expect(res.signals).toEqual(['new queue'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('JSON legacy sin declaración devuelve prosa solo como advisory', async () => {
    const dir = makeDir({}, '# Discovery\nNuevo patrón event-driven.\n')
    try {
      const res = await detectArchitecturalImpact('T-1', dir)
      expect(res.hasImpact).toBe(false)
      expect(res.advisorySignals.length).toBeGreaterThan(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
