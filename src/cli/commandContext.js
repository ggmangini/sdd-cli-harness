// Clasificación viva de comandos. No ejecuta nada: es el contrato que usa el
// test de cobertura para impedir que un comando nuevo quede sin política de
// ticket/branch.
//
// branch:
// - switch: puede alinear la branch si es seguro (preflight antes del checkout)
// - require: ejecuta código/artefactos del ticket; exige branch correcta
// - read: solo lectura; avisa pero no bloquea
// - display: status/list; solo muestra
// - none: comando global o sin branch de ticket

export const COMMAND_CONTEXT = {
  init:               { ticket: 'none',    branch: 'none' },
  start:              { ticket: 'arg',     branch: 'switch' },
  status:             { ticket: 'active',  branch: 'display' },
  questions:          { ticket: 'optional',branch: 'read' },
  lease:              { ticket: 'optional',branch: 'none' },
  mcp:                { ticket: 'none',    branch: 'none' },
  list:               { ticket: 'none',    branch: 'none' },
  sync:               { ticket: 'none',    branch: 'none' },
  approve:            { ticket: 'optional',branch: 'switch' },
  run:                { ticket: 'arg',     branch: 'switch' },
  roast:              { ticket: 'active',  branch: 'switch' },
  pause:              { ticket: 'optional',branch: 'switch' },
  resume:             { ticket: 'optional',branch: 'switch' },
  unblock:            { ticket: 'arg',     branch: 'switch' },
  recover:            { ticket: 'optional',branch: 'switch' },
  doctor:             { ticket: 'optional',branch: 'read' },
  setup:              { ticket: 'none',    branch: 'none' },
  'qa-validate':      { ticket: 'optional',branch: 'require' },
  migrate:            { ticket: 'none',    branch: 'none' },
  fail:               { ticket: 'optional',branch: 'switch' },
  scan:               { ticket: 'arg',     branch: 'none' },
  deploy:             { ticket: 'none',    branch: 'none' },
  rollback:           { ticket: 'none',    branch: 'none' },
  'deploy-config':    { ticket: 'none',    branch: 'none' },
  stash:              { ticket: 'none',    branch: 'none' },
  base:               { ticket: 'none',    branch: 'none' },
  promote:            { ticket: 'none',    branch: 'none' },
  'core-template':    { ticket: 'none',    branch: 'none' },
  core:               { ticket: 'none',    branch: 'none' },
  'regenerate-agents':{ ticket: 'none',    branch: 'none' },
  'review-decisions': { ticket: 'none',    branch: 'none' },
  'review-resolve':   { ticket: 'arg',     branch: 'switch' },
  sessions:           { ticket: 'none',    branch: 'none' },
  'graphify-index':   { ticket: 'none',    branch: 'none' },
  'graphify-query':   { ticket: 'none',    branch: 'none' },
}

export function commandPolicy(name) {
  return COMMAND_CONTEXT[name] ?? null
}
