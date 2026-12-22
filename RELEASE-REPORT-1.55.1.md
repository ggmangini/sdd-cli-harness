# Release 1.55.1 — Ola 5 + correcciones post-CRM

**Fecha:** 2026-12-02
**Versión:** 1.55.1 (supersede 1.55.0)
**Alcance:** Ola 5 completa (WP0–WP6) + correcciones surgidas del uso real en el
proyecto CRM (F1–F7).

---

## 1. Resumen funcional

Esta versión convierte al CLI en un orquestador **confiable y verificable** de
punta a punta: detecta el proyecto, ejecuta y reutiliza pruebas, controla calidad,
mantiene el conocimiento de búsqueda semántica al día, gobierna permisos por rol,
declara el entorno de QA, selecciona pruebas por impacto y **cierra tickets solo
con evidencia**.

Además, un conjunto de correcciones surgidas del uso real en el CRM hace que los
**huecos corten el flujo** en vez de pasar desapercibidos.

---

## 2. Capacidades nuevas (Ola 5)

### 2.1 Configuración por capas y perfil con procedencia
- Dos archivos con autoridad clara: `harness.config.json` (verdad compartida y
  versionada) y `harness.config.local.json` (solo claves permitidas de máquina).
- Perfil local `.harness/project-profile.json` con **procedencia** (de dónde salió
  cada valor, con qué confianza y cuándo se detectó).
- Precedencia explícita: decisión del ticket/test > config local permitida >
  config compartida > valor medido > valor detectado > fallback.
- **Nunca se inventan valores**: lo ambiguo queda pendiente de decisión humana.

### 2.2 Runner inteligente
- Detecta cómo se corren los tests según el ecosistema (Node, Go, Python, Java,
  .NET, PHP, Ruby…).
- Reutiliza resultados verdes: no repite suites si el código/entrada no cambió.
- Selecciona pruebas por nombre o por archivo.
- Mide el tiempo real y ajusta el timeout (nunca inventa un número).
- Distingue un fallo de producto de un problema de entorno/herramienta.

### 2.3 Calidad y CI
- Detecta los checks de calidad del proyecto y de CI (lint, tipos, formato,
  cobertura, seguridad).
- Lo que CI exige, bloquea; lo local, avisa (advisory).
- Reutiliza resultados de calidad sin re-ejecutar si nada relevante cambió.

### 2.4 Búsqueda semántica (Graphify) por generaciones
- Reindexa por “generaciones” nuevas y **solo activa la nueva si quedó completa y
  verificada**; la anterior queda para rollback.
- Nunca usa caché viejo.
- Calibra el umbral de similitud con datos reales.

### 2.5 Permisos por rol (capabilities)
- Cada rol tiene permisos efectivos (lectura, escritura, ejecutar checks, build,
  DB…) con reglas de seguridad que no se pueden degradar.
- Para plataformas que no permiten limitar comandos, hay un modo de respaldo
  explícito (no se simula cumplimiento).

### 2.6 Entorno de QA declarativo
- Declara contenedor/DB/esquema/API/token por entorno (local, CI…).
- Herencia entre entornos y validación de forma/secretos (el token es nombre de
  variable, nunca valor).

### 2.7 Impacto y selección
- Corre solo lo afectado por el cambio y **nunca omite** un test afectado.
- Si no hay datos de impacto, corre todo y lo marca (full run válido).
- `qa-validate --plan` explica qué se ejecuta, qué se omite y por qué.

### 2.8 Merge y cierre con evidencia
- El scope del merge sale del diff real + lo declarado + la carpeta del ticket.
- Archivos ajenos: se bloquean (nunca commit silencioso).
- El cierre solo avanza con hechos verificados (merge, tag, Jira, bookkeeping); si
  falta evidencia, **se reabre**.

### 2.9 Observabilidad
- `status --json` y `doctor --json` con un sobre estable para agentes.
- Métricas derivadas del registro de ejecuciones (no una verdad paralela).
- Códigos de salida consistentes.

### 2.10 Migraciones
- `harness migrate --check/--apply/--dry-run/--only/--json` con migraciones
  idempotentes y backup (config v1→v2, plan de setup, claves locales prohibidas,
  entorno plano→multi).

---

## 3. Correcciones del CRM (F1–F7)

| ID | Problema | Corrección (funcional) |
|---|---|---|
| **F1 (Q16)** | Un plan técnico “vacío” (secciones con marcadores generados) se podía aprobar. | Un diseño/requisito basado en marcadores `[generated]` **bloquea la aprobación** hasta que se complete con contenido real. |
| **F2 (G01)** | Contexto de búsqueda parcial: se avisaba pero no cortaba. | Ahora informa **qué nivel faltó** y exige que el descubrimiento lo declare (con escape explícito para proyectos que lo permitan). |
| **F3** | Diagnóstico no limpiaba cachés viejos; mezclaba “índice por migrar” con “caché viejo”. | `doctor` reporta e invalida cachés viejos (`--fix`); el chequeo separa reindex del índice vs cachés por ticket. |
| **F4** | El perfil no se creaba en `setup`. | `setup --apply` materializa el perfil con **detecciones reales**; el mensaje del diagnóstico refleja la realidad. |
| **F5** | El informe suponía claves de impacto inexistentes. | Documentado: la selección usa `qa.impact.mode/select/coverage_file` (no `include[]/exclude[]`). |
| **F6** | Aprobaciones viejas sin `criteria_hash`. | Se tratan como legacy: se pide re-aprobación al reabrir (no re-ejecuta todo). Documentada la regla de re-validación incremental. |
| **F7** | La detección de ecosistema estaba escrita pero **no conectada**. | El perfil y `setup` detectan entorno/DB/API/calidad/impacto/cobertura; Gate 2 resuelve el runner con detección conectada. |

---

## 4. Cómo actualizar un proyecto existente

```text
# 1) Diagnóstico (no escribe)
harness migrate --check --json
harness graphify-index --check --json
harness setup --check --json
harness doctor --json

# 2) Migraciones seguras (con backup)
harness migrate --apply

# 3) Reindex de búsqueda si corresponde (verifica antes de activar)
harness graphify-index --reindex --level 2
harness graphify-index --reindex --level 3

# 4) Detección y perfil
harness setup --apply
```

- Aliases legacy (`qa.test_command` → `qa.runner.command`, etc.) son de **lectura**;
  se persiste solo la forma nueva.
- Los cachés viejos de búsqueda se invalidan con `doctor --fix` y se regeneran en
  el próximo `start` de cada ticket.

---

## 5. Calidad y verificación

- **Suite completa:** 134 grupos / 867 pruebas, **866 verdes**. El único fallo es
  un *timeout* por carga en un test de git que pasa aislado (no es falla del producto).
- **Integración:** 143/143.
- **End-to-end (stub determinista):** 2/2.
- **Versión:** `1.55.1` (`harness --version`).

---

## 6. Fuera de alcance (explícito)

- Ola 6A (reuso/patrones), 6B (skills/agentes ECC, `spec-miner`), 6C (aprendizaje continuo).
- Orquestación de contenedores/DB por el CLI (el entorno es declarativo).
- Lock por recurso (en Ola 5 solo lock por ticket).
- `supersedes` cross-ticket.
- `harness_corporate` (nivel 4 opcional, no se crea).

---

## 7. Pasos de release (humano)

```bash
git add -A
git commit -m "release(1.55.1): Ola 5 completa + correcciones post-CRM"
git tag -a v1.55.1 -m "Ola 5 + correcciones"
git push origin main --tags
```

- Crear el release en GitHub con este reporte.
- Ejecutar una vez el **smoke real** (OpenCode/Claude + Postgres + Chroma/Ollama).
- Probar el **rollback** de release en el entorno real.

---

## 8. Evidencia mínima sugerida

```text
npm test
npm run test:integration
npm run test:e2e
harness doctor --json
harness setup --check --json
harness qa-validate --plan --json
harness migrate --check --json
harness graphify-index --level 2 --verify --json
```
