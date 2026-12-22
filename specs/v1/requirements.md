# Requirements — harness-sdd-cli v1
> Notación EARS estricta. Versión 5 — spec completo para implementación.
> Extiende v4 (R1–R17 vigentes sin cambios) con R18–R22.

---

## R18 — Graphify / Context Engine

R18.1 — THE SYSTEM SHALL denominar el motor de conocimiento exclusivamente como "Graphify" o "Context Engine". PROHIBIDO usar el término "RAG" en código, prompts, documentación o logs.

R18.2 — THE SYSTEM SHALL operar con ChromaDB y el modelo de embedding `nomic-embed-text` vía Ollama como único stack de indexación. El puerto de ChromaDB SHALL ser configurable en `~/.harness/config.json` con default `8000`.

R18.3 — THE SYSTEM SHALL organizar el conocimiento en cuatro niveles de taxonomía con aislamiento estricto:
- **Nivel 1 — Business Data:** PROHIBIDA indexación. Nunca se almacena ni consulta.
- **Nivel 2 — Project Specific:** `.harness/graphify/` en el proyecto, aislado por proyecto, en `.gitignore`.
- **Nivel 3 — Core/Agencia:** `~/.harness_core/` en el host. Agentes tienen SOLO LECTURA.
- **Nivel 4 — Corporate:** `~/.harness_core/corporate/` en el host. Lectura obligatoria transversal para todo agente antes de iniciar cualquier tarea.

R18.4 — WHEN `harness init` es ejecutado en cualquier modo THE SYSTEM SHALL instalar automáticamente git hooks en `.git/hooks/post-commit` y `.git/hooks/post-merge` que disparen la indexación del Nivel 2. PROHIBIDA la indexación manual.

R18.5 — WHEN cualquier agente inicia una tarea THE SYSTEM SHALL consultar Graphify en todos los niveles disponibles y construir un bloque `[GRAPHIFY CONTEXT]` que se inyecta al final de `progress/current.md` antes de que el agente lo lea.

R18.6 — THE SYSTEM SHALL estructurar el bloque `[GRAPHIFY CONTEXT]` con cuatro secciones en orden fijo:
1. Nivel 4 — Lineamientos corporativos aplicables
2. Nivel 3 — Lecciones aprendidas y componentes globales relevantes
3. Nivel 2 — Componentes existentes del proyecto
4. Nivel 2 — Decisiones arquitecturales previas del proyecto

R18.7 — THE SYSTEM SHALL variar la profundidad de consulta por tipo de ticket:
- Epic / Feature: Niveles 3 + 4
- Story / Task / Dev Task / Design Task: Niveles 2 + 3 + 4
- Bug: Nivel 2 (componentes afectados) + historial de bugs similares
- Spike: Niveles 3 + 4 (hallazgos globales relevantes al tema)

R18.8 — THE SYSTEM SHALL implementar el comando `harness promote <path> --category <tipo>` con las siguientes categorías válidas: `component`, `lesson`, `guideline`, `decision`.

R18.9 — WHEN el usuario ejecuta `harness promote` THE SYSTEM SHALL:
1. Verificar que existe `.core.md` junto al artefacto con todas las secciones requeridas para su categoría.
2. Mostrar el contenido completo del `.core.md` al humano.
3. Presentar: `[A] Aprobar y promover | [E] Editar metadata primero | [X] Cancelar`
4. Con `[A]` explícito: copiar a `~/.harness_core/<category>/<nombre>/`, versionar sin borrar versiones anteriores, indexar en ChromaDB Nivel 3, crear ticket Task en Jira bajo el Epic de Arquitectura Base.

R18.10 — THE SYSTEM SHALL estructurar `.core.md` por categoría:

**component:**
```
# Component: <nombre>
category: component | version: | project_origin: | promoted_at:
## Descripción
## Cómo instanciar
## Dependencias
## Zonas mutables
## Zonas estables
## Contexto de origen
```

**lesson:**
```
# Lesson: <título>
category: lesson | project_origin: | ticket_origin: | promoted_at:
## Qué pasó
## Contexto
## Qué se intentó antes
## Qué resolvió el problema
## Señales de alerta
## Aplica a
```

**guideline:**
```
# Guideline: <título>
category: guideline | scope: corporate | core | promoted_at:
## La regla
## Por qué existe
## Qué viola esta regla
## Excepciones conocidas
## Cómo verificar cumplimiento
```

**decision:**
```
# Decision: <título>
category: decision | project_origin: | ticket_origin: | promoted_at: | review_after:
## El problema que resolvía
## Alternativas descartadas (tabla)
## La decisión tomada
## Trade-offs aceptados
## Cuándo revisarla
```

R18.11 — THE SYSTEM SHALL implementar versionado en promote-to-core: si ya existe una versión activa con el mismo nombre, la nueva versión se crea como `v{N+1}`, la anterior se marca `status: "superseded"` en su `meta.json` sin borrar archivos. Las versiones superseded son preservadas para no romper dependencias existentes.

R18.12 — THE SYSTEM SHALL implementar el comando `harness review-decisions` que lista todas las decisiones en `~/.harness_core/decisions/` cuyo campo `review_after` sea anterior a la fecha actual, mostrando: nombre, proyecto de origen, fecha de review_after, y resumen del trade-off aceptado.

R18.13 — THE SYSTEM SHALL validar que el Programador escriba `.core.md` como parte obligatoria de su output antes de que `harness approve tests` sea ejecutado cuando el feature modifica componentes candidatos a promoción.

---

## R19 — QA Real Simulation

R19.1 — THE SYSTEM SHALL actualizar el prompt del agente QA para incluir instrucciones de matriz destructiva obligatoria:
- **Fuzzing:** inputs malformados, boundary values, null injection, unicode extremo
- **Volumen:** datasets mínimo 100MB, stress de endpoints con carga concurrente
- **Caos/Timeout:** servicios caídos, respuestas lentas (5s+), conexiones interrumpidas
- **Seguridad:** SQL injection, XSS, auth bypass, path traversal, rate limit evasion

R19.2 — WHEN `harness approve tests` es ejecutado y el feature tiene tests de UI THE SYSTEM SHALL ejecutar Playwright en modo headed por default:
```
npx playwright test --headed          ← default
npx playwright test --headless        ← flag opcional
```

R19.3 — WHEN un test de Playwright falla THE SYSTEM SHALL abrir automáticamente el reporte HTML:
```
npx playwright show-report
→ Reporte disponible en http://localhost:9323
```

R19.4 — WHEN `harness init` es ejecutado THE SYSTEM SHALL verificar si Playwright está instalado. IF no está instalado THE SYSTEM SHALL incluirlo en el checklist de entorno con instrucción de instalación.

R19.5 — WHEN el feature tiene workflows de n8n THE SYSTEM SHALL durante `harness approve tests`:
1. Conectar a n8n vía MCP usando credenciales de `mcp.config.json`
2. Crear o actualizar el workflow en estado inactivo/draft
3. Activar temporalmente el workflow para ejecutar la prueba
4. Consultar Active Executions API para obtener el resultado
5. Validar resultado contra el `expected` del test case
6. Desactivar el workflow
7. Marcar el Test Case en Jira como Pass o Fail

R19.6 — WHEN `harness approve merge` es ejecutado y el feature tiene workflows de n8n THE SYSTEM SHALL activar definitivamente los workflows en n8n via MCP. Los workflows permanecen activos en producción desde ese momento.

---

## R20 — Deployment Multi-target

R20.1 — THE SYSTEM SHALL implementar el comando `harness deploy` que lee la configuración de `targets` en `harness.config.json` y ejecuta cada target en orden.

R20.2 — THE SYSTEM SHALL soportar los siguientes adaptadores de deployment:
- `root` — VPS con acceso SSH directo + Docker Compose
- `panel` — CloudPanel u otro panel con API REST
- `restricted` — hosting compartido sin Docker, via rsync/SFTP/API
- `n8n` — workflows de n8n vía MCP directo, independiente de los demás adaptadores
- `gcp` — Google Cloud Run/GCP vía gcloud CLI
- `aws` — AWS EC2/ECS vía aws CLI
- `azure` — Azure vía az CLI

R20.3 — THE SYSTEM SHALL estructurar la configuración de targets en `harness.config.json`:
```json
{
  "deploy": {
    "targets": [
      {
        "name": "app",
        "adapter": "root",
        "host": "<IP o hostname>",
        "user": "<usuario SSH>",
        "path": "/var/www/proyecto",
        "compose_file": "docker-compose.yml"
      },
      {
        "name": "workflows",
        "adapter": "n8n",
        "instance_url": "<URL n8n>",
        "workflows": ["wf_id_1", "wf_id_2"]
      }
    ]
  }
}
```

R20.4 — THE SYSTEM SHALL implementar Zero-Data Loss: los volúmenes persistentes (bases de datos, uploads, configs) nunca se tocan durante un redeploy. Los contenedores se reemplazan; los volúmenes montados desde rutas fijas del host se preservan intactos.

R20.5 — THE SYSTEM SHALL implementar el comando `harness rollback <tag>` que:
1. Hace checkout del tag en el servidor via el adaptador configurado
2. Reconstruye los contenedores con esa versión del código
3. Preserva todos los volúmenes de datos intactos
4. Comenta en Jira: "Rollback a `<tag>` ejecutado en `<timestamp>`"

R20.6 — THE SYSTEM SHALL gestionar el ciclo de vida de branches:
1. `harness start <TICKET>` → `git checkout -b <TICKET>` desde main
2. `harness approve merge` → crea PR vía GitHub API, squash merge a main, elimina branch local, preserva branch remota en GitHub

R20.7 — WHEN `harness approve merge` es ejecutado THE SYSTEM SHALL crear el PR automáticamente vía GitHub API:
```
POST /repos/{owner}/{repo}/pulls
  title: "<TICKET>: <título del ticket>"
  base: main
  head: <TICKET>
  body: resumen automático + link a Jira
```

R20.8 — WHEN se crea el PR en R20.7 THE SYSTEM SHALL ejecutar squash merge inmediatamente:
```
PUT /repos/{owner}/{repo}/pulls/{number}/merge
  merge_method: squash
```

R20.9 — WHEN `harness init` ejecuta el wizard de deployment THE SYSTEM SHALL asistir al humano campo por campo para configurar cada target, guardando secrets en `mcp.config.json` (gitignoreado) y configuración no sensible en `harness.config.json`.

R20.10 — THE SYSTEM SHALL verificar durante `harness init` qué CLIs de cloud están disponibles (`gcloud`, `aws`, `az`) y reportar los faltantes con instrucciones de instalación si el adaptador elegido los requiere.

R20.11 — THE SYSTEM SHALL soportar proyectos de tipo n8n donde el único deliverable son workflows. En este caso el único target es de tipo `n8n` y no existe target de aplicación.

---

## R21 — Capas de Infraestructura

R21.1 — THE SYSTEM SHALL gestionar una capa global en el host (`~/.harness/`) compartida entre todos los proyectos:
- `~/.harness/config.json` — configuración global (puerto ChromaDB, embedding model)
- `~/.harness_core/` — Nivel 3 y 4 de Graphify

R21.2 — THE SYSTEM SHALL crear `~/.harness/config.json` durante la primera ejecución de `harness init` si no existe:
```json
{
  "chromadb": {
    "host": "localhost",
    "port": 8000
  },
  "graphify": {
    "embedding_model": "nomic-embed-text",
    "ollama_url": "http://localhost:11434"
  }
}
```

R21.3 — THE SYSTEM SHALL mantener aislamiento Zero-Trust entre niveles: los agentes NO pueden escribir al Nivel 3 o 4 directamente. Solo el comando `harness promote` escribe al Nivel 3. El Nivel 4 solo lo escribe el humano directamente.

---

## R22 — Detección de Nuevas Integraciones

R22.1 — THE SYSTEM SHALL incluir en el schema de output del agente Discovery el campo `new_integrations_detected[]` con objetos `{ system, reason }`.

R22.2 — WHEN el CLI valida el output de Discovery y `new_integrations_detected` tiene entradas THE SYSTEM SHALL verificar cada sistema contra `mcp.config.json`. IF falta configuración THE SYSTEM SHALL pausar el flujo y presentar:
```
⚠ Discovery detectó integraciones no configuradas:
  [1] <sistema> — <razón>

[C] Configurar ahora
[S] Saltar — configuraré antes de implementar
[X] Cancelar — replantear el ticket
```

R22.3 — WHEN el humano selecciona `[C]` en R22.2 THE SYSTEM SHALL ejecutar el wizard de configuración de integración campo por campo, guardando secrets en `mcp.config.json` y configuración en `harness.config.json`.

R22.4 — THE SYSTEM SHALL detectar nuevas integraciones no solo en Discovery sino en cualquier punto del flujo donde un agente produzca output: `harness approve docs`, `harness approve tests`, `harness approve merge`.
