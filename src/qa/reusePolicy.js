// Política única de reuso para las dos superficies que ejecutan checks.
//
// `qa-validate` y el gate comparten la misma regla: se reutiliza evidencia
// certificada del ledger si input/código/entorno no cambiaron. `gate_run_id` es
// identidad de observabilidad, no una clave que invalide la evidencia. Dentro
// del gate, la etapa QA ejecuta lo que falta y Gate 2 consume esas ejecuciones
// por identidad de test/check sin volver a ejecutarlas.
//
// `--full` (o `--force`) fuerza ejecución fresca en ambas superficies.
export function resolveQaReusePolicy({ surface = 'qa-validate', options = {} } = {}) {
  const full = options.full === true
  const force = options.force === true || full
  return {
    surface,
    reuse: options.test ? false : !force,
    force,
    full,
    consumeWithinGate: surface === 'gate',
    reason: options.test ? 'single-test' : (force ? 'forced' : 'certified-if-unchanged'),
  }
}
