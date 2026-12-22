# Master Prompt — harness-sdd-cli v1

## Contexto del proyecto
Estás implementando `harness-sdd-cli`, un CLI Node.js 20 ESM que actúa como orquestador determinista para Spec Driven Development. El código base ya existe en el directorio actual con los Bloques 0–12 implementados.

## Reglas absolutas que no puedes violar

1. **ESM nativo únicamente.** Todo import usa `import ... from '...'`. Nunca `require()`.

2. **fs-extra se importa como default.** Siempre:
   ```js
   import fsExtra from 'fs-extra'
   const { readFile, writeFile, pathExists, ensureDir } = fsExtra
   ```
   Nunca: `import { readFile } from 'fs-extra'` — esto rompe en Node 20 ESM.

3. **Ningún archivo de agente contiene campo `model`.** Los archivos en `.harness/agents/prompts/`, `.claude/agents/`, `.opencode/agents/` nunca tienen un campo `model` en ningún formato.

4. **Secrets solo en `mcp.config.json`.** Nunca en `harness.config.json`, nunca en código, nunca en archivos de agentes.

5. **El CLI no consume tokens.** Es Node.js puro. No llama a ninguna API de LLM directamente.

6. **Graphify se llama Graphify o Context Engine.** Nunca "RAG" en código, prompts, comentarios, o logs.

7. **ChromaDB usa `nomic-embed-text` vía Ollama.** El modelo es fijo, no configurable.

8. **Antes de completar cada bloque, ejecuta los tests correspondientes.** Si un test falla, corrígelo antes de continuar.

## Estructura del proyecto
```
src/
  commands/    ← comandos CLI
  graphify/    ← motor de conocimiento (nuevo)
  deploy/      ← adaptadores de deployment (nuevo)
  qa/          ← Playwright + n8n (nuevo)
  integrations/ ← detección y wizard (nuevo)
  config/      ← loader.js, schema.js, global.js (global.js es nuevo)
  jira/        ← cliente y utilidades Jira
  github/      ← cliente GitHub (pendiente)
  architecture/ ← detector, diff, wizard
  discovery/   ← runner, validator, planning
  state/       ← featureList, progress
  scaffold/    ← generator, templates, agentRoles
  gates/       ← checkpoint
  retrofit/    ← scanner
```

## Orden de ejecución de bloques
Ejecuta en este orden exacto — cada bloque depende del anterior:

1. `prompts/bloque_13_graphify.md`
2. `prompts/bloque_14_github.md`
3. `prompts/bloque_15_qa.md`
4. `prompts/bloque_16_deploy.md`
5. `prompts/bloque_17_integraciones.md`
6. `prompts/bloque_18_infraestructura.md`
7. `prompts/bloque_19_tests.md`

## Cómo verificar que un bloque está completo
Al terminar cada bloque ejecuta:
```bash
node --input-type=module << 'EOF'
import './src/<modulo>/index.js'
console.log('Módulo carga sin errores ✓')
EOF
```

Y los tests del bloque correspondiente.

## Si algo no está claro
Lee primero:
- `specs/v1/requirements.md` — qué debe hacer
- `specs/v1/design.md` — cómo debe hacerlo
- `specs/v1/tasks.md` — la lista de tareas

No improvises comportamientos que no están en el spec.
