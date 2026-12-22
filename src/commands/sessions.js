const FLOWS = {
  setup: {
    title: '/harness-setup — clasifica source/no-source una vez por proyecto',
    usage: '/harness-setup',
    config: 'Nada por ticket: solo el proyecto. Se corre una vez o cuando cambia el stack.',
    asks: 'confirmar el plan de frontera (source, excepciones, non-source) antes de aplicar.',
    creates: 'Config, .gitignore, git rm --cached y manifest de tooling; no toca Jira.',
    resume: 'Repite /harness-setup; el plan queda en .harness/setup/plan.json.',
  },
  run: {
    title: '/harness-run — encárgate del ticket de principio a fin (leader en rol humano)',
    usage: '/harness-run <TICKET-ID>',
    config: '<TICKET-ID> (obligatorio): ID del ticket en Jira.',
    asks: 'el leader revisa y decide como humano specs, arch_diff, matriz de QA, TCs, re-aprobaciones, merge, versión y preguntas; la única excepción son los tests manuales, que ejecuta y confirma el humano.',
    creates: 'test cases con evidencia al validar, bugs con el error exacto si un fallo persiste.',
    resume: 'Repite /harness-run <TICKET-ID> y continúa sin duplicar.',
  },
  start: {
    title: '/harness-start — investiga y presenta specs para aprobar',
    usage: '/harness-start <TICKET-ID>',
    config: '<TICKET-ID> (obligatorio): ID del ticket en Jira.',
    asks: 'resolver dudas de la investigación, elegir arquitectura, elegir ticket hijo si es Epic, aprobar specs.',
    creates: 'Nada aún en Jira: solo propone qué tickets crear para tu visto bueno.',
    resume: 'Repite /harness-start <TICKET-ID> y continúa donde quedó.',
  },
  docs: {
    title: '/harness-docs — matriz de QA e implementación',
    usage: '/harness-docs [TICKET-ID]',
    config: '[TICKET-ID] (opcional): si lo omites usa el ticket activo y te dice cuál.',
    asks: 'aprobar la matriz de QA (resumen + ruta; el detalle no se imprime) antes de programar.',
    creates: 'Test cases en Jira al aprobar la matriz (Gate 1).',
    resume: 'Repite /harness-docs [TICKET-ID] y continúa sin re-confirmar lo aprobado.',
  },
  tests: {
    title: '/harness-tests — validación, test cases y revisión',
    usage: '/harness-tests [TICKET-ID]',
    config: '[TICKET-ID] (opcional): si lo omites usa el ticket activo y te dice cuál.',
    asks: 'revisar test cases, probar los manuales en tu entorno y marcarlos en Pass en Jira, decidir qué hacer si un fallo se repite 5 veces, confirmar el merge en el menú de OpenCode.',
    creates: 'Evidencia de test cases automáticos y pendientes manuales. Bugs con el error exacto cuando un fallo persiste.',
    resume: 'Repite /harness-tests [TICKET-ID] y continúa sin duplicar test cases.',
  },
  fail: {
    title: '/harness-fail — resuelve un test case en fallo hasta cerrarlo',
    usage: '/harness-fail <TEST-CASE-ID>',
    config: '<TEST-CASE-ID> (obligatorio): ID del test case en Jira.',
    asks: 'verificar en tu entorno si el test case es manual, corregir el texto del bug en Jira si no aplica.',
    creates: 'Reutiliza el bug abierto del test case, no duplica.',
    resume: 'Repite /harness-fail <TEST-CASE-ID> y continúa donde quedó.',
  },
  'core-template': {
    title: '/harness-core-template — guarda un artefacto en el core',
    usage: '/harness-core-template <RUTA> --category <TIPO>',
    config: '<RUTA> (obligatorio): ruta del archivo a documentar. --category <TIPO> (obligatorio): component | lesson | guideline | decision.',
    asks: 'aprobar el documento final, editar o cancelar.',
    creates: 'Nada en Jira: guarda en el core global del proyecto.',
    resume: 'Repite /harness-core-template <RUTA> --category <TIPO> y continúa sin rehacer.',
  },
}

const ORDER = ['setup', 'run', 'start', 'docs', 'tests', 'fail', 'core-template']

export async function sessionsCommand(name = null) {
  if (!name) {
    console.log('\nUso: harness sessions [nombre]')
    console.log('Muestra cómo usar los flujos de sesión: qué datos debes dar,')
    console.log('qué te va a pedir y qué deja creado en Jira.\n')
    for (const key of ORDER) {
      const f = FLOWS[key]
      console.log(`  ${f.usage}`)
      console.log(`    ${f.title.split(' — ')[1]}. Pide: ${f.config}`)
    }
    console.log('\nEjemplo: harness sessions run\n')
    return
  }
  const key = String(name).toLowerCase()
  const f = FLOWS[key]
  if (!f) {
    console.log(`\nFlujo desconocido: ${name}. Usa: harness sessions\n`)
    process.exit(1)
  }
  console.log(`\n${f.title}\n`)
  console.log(`Uso en sesión: ${f.usage}\n`)
  console.log(`Tú configuras:\n  ${f.config}\n`)
  console.log(`Te pedirá decidir en:\n  ${f.asks}\n`)
  console.log(`Crea en Jira:\n  ${f.creates}\n`)
  console.log(`Si se interrumpe:\n  ${f.resume}\n`)
}
