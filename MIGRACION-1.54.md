# Migración a CLI 1.54.0 — configuración para un proyecto existente

Este documento responde dos cosas:

1. Cómo dejar configurado un proyecto que ya venía funcionando sin los campos nuevos.
2. Qué significa exactamente el “fallback 250k” del presupuesto Graphify.

No hace falta migrar todo de una vez. Los campos son opcionales y tienen defaults seguros.

---

## 1. “Fallback 250k”: no son 250k tokens de contexto

El default **no** inyecta 250 000 tokens.

El CLI asume una ventana de modelo de **250 000 tokens** cuando no la conoce, y aplica la fracción configurada:

| Campo | Default |
|---|---|
| `context_window_tokens` | `250000` (ventana asumida) |
| `max_context_fraction` | `0.15` (15 %) |
| `max_tokens` derivado | **`37500`** |
| `max_chars` derivado | **`150000`** (aprox. 4 chars/token) |
| `max_items` | `12` artefactos lógicos |

```text
250000 × 0.15 = 37500 tokens
37500 × 4    = 150000 chars
```

Si se configura `max_context_fraction: 0.20`:

```text
250000 × 0.20 = 50000 tokens
```

Si se declara `max_tokens` explícito, ese valor manda sobre la fracción. Si se declara `max_chars`, ese límite también se aplica: el efectivo es el más restrictivo.

En resumen:

- **250k** = ventana asumida.
- **15 %** = presupuesto por defecto.
- **37 500 tokens** = contexto inline por defecto.
- Lo que no entra completo se difiere a archivo; no se recorta.

---

## 2. Qué necesita un proyecto existente

### 2.1 Lo mínimo: no hace falta nada

Un proyecto existente sigue funcionando sin tocar archivos. Los campos nuevos son opcionales:

- `graphify.context` → defaults 250k / 15 %.
- `project.required_paths` → si falta, no se valida árbol mínimo.
- `project.merge_policy` → si falta, se mantiene el comportamiento histórico (PR si hay GitHub; local con aviso).
- `inputs` / `contract` en la matriz → si faltan, `--resume` no es selectivo y se re-ejecuta de forma conservadora.

Para que los prompts nuevos tomen efecto sí conviene regenerar el tooling:

```bash
harness regenerate-agents
```

### 2.2 Para usar el presupuesto Graphify

Si el proyecto no tiene sección `graphify`, el schema la crea con `enabled: false`. Para usarla:

```json
{
  "graphify": {
    "enabled": true,
    "context": {
      "context_window_tokens": 250000,
      "max_context_fraction": 0.15,
      "max_items": 12,
      "order": [2, 3, 4],
      "defer_dir": ".harness/graphify"
    }
  }
}
```

- `context_window_tokens`: la ventana real del modelo si se conoce; si no, 250000.
- `max_context_fraction`: 0.15–0.20.
- `max_items`: artefactos lógicos completos, no chunks.
- `defer_dir`: dónde se escriben los diferidos completos. Default `.harness/graphify`.

Si el modelo varía por máquina/runner, el override va en `harness.config.local.json`:

```json
{
  "graphify": {
    "context": {
      "context_window_tokens": 128000,
      "max_context_fraction": 0.15
    }
  }
}
```

El merge es por objeto: `enabled` y el resto de `graphify` siguen viniendo del shared.

También se puede configurar sin editar JSON:

```text
harness setup
  [x] Graphify / presupuesto de contexto
    ¿Habilitar Graphify? sí
    Ventana de contexto del modelo (tokens): 250000
    Presupuesto inline: 15% (recomendado) | 20%
    Máximo de artefactos lógicos inline: 12
```

`harness setup --check` y `harness doctor` muestran el presupuesto efectivo.
`harness setup` escribe el valor en `harness.config.json`; para un override por
máquina, el valor equivalente va en `harness.config.local.json`.

Si `graphify.enabled=true` pero falta `graphify.context`, el CLI **no falla**:
usa los defaults (15 % de 250k = 37 500 tokens). `setup --check` lo muestra y
avisa que está usando defaults; `harness setup` interactivo preselecciona la
sección “Graphify / presupuesto de contexto” para declararlo explícitamente.
`setup --apply` no inventa ni escribe defaults: solo aplica decisiones que ya
estén en el plan.

### 2.3 Para validar el árbol mínimo en `start`

Opcional. Sirve para bloquear una branch vieja que no tiene las carpetas base:

```json
{
  "project": {
    "required_paths": ["db", "src", "scripts"]
  }
}
```

- Son rutas relativas a la raíz del proyecto.
- Si falta alguna después del checkout, `start` falla antes de discovery.
- Si no se declara, no hay chequeo de completitud.

### 2.4 Para exigir PR o merge local

Opcional. Sin `merge_policy`, se mantiene el comportamiento anterior.

```json
{
  "project": {
    "merge_policy": "pr"
  }
}
```

- `pr`: exige `project.github_repo` y credenciales de GitHub en `mcp.config.json`.
- `local`: merge local aunque haya token.
- Ausente: PR si hay GitHub; si no, merge local con aviso.

### 2.5 Para que `--resume` sea selectivo

Se declara en cada test de `progress/<TICKET>/qa_matrix.json`, no en `harness.config.json`.

```json
{
  "name": "AT-UNIQUE",
  "covers": ["R1.2"],
  "inputs": {
    "files": ["db/migrations/**", "scripts/seed.sh"],
    "env": ["HARNESS_QA_DATABASE"],
    "tools": ["psql", "docker"],
    "services": ["postgres"]
  },
  "contract": {
    "requirements": ["R1.2"],
    "tasks": ["T3"],
    "decisions": ["DA-015"]
  },
  "checks": [
    { "command": "...", "expected": { "exit_code": 0 } }
  ]
}
```

- `inputs.files`: paths o globs que el check lee; si cambian, se re-ejecuta.
- `inputs.env`: nombres de variables; sus valores entran en el fingerprint.
- `contract.requirements`: secciones R que justifican el TC.
- `contract.tasks` / `contract.decisions`: secciones de tasks y DA.
- Sin `inputs` ni `contract`, el check no se reutiliza de forma selectiva.

El fingerprint es por TC/check. Cambiar R2 no re-ejecuta el TC de R1. Cambiar un documento no declarado no invalida nada. Cambiar un input declarado invalida solo los checks que lo declaran.

### 2.6 Reviews y ledger viejos

- Un `review.json` sin `scope_hash`/`impl_hash` se invalida una vez y se vuelve a estampar. No se usa mtime.
- El primer `--resume` después de la actualización puede re-ejecutar checks porque el ledger anterior guardaba un hash global. A partir de esa corrida queda el hash por check.
- No hace falta borrar `progress/` ni `state.json`.

---

## 3. Dónde va cada cosa

| Archivo | Qué va |
|---|---|
| `harness.config.json` | `project.required_paths`, `project.merge_policy`, `graphify.enabled`, `graphify.context` |
| `harness.config.local.json` | overrides de máquina: `graphify.context.context_window_tokens`, deploy targets |
| `mcp.config.json` | solo credenciales (Jira/GitHub/deploy/n8n); **no** va configuración de contexto |
| `progress/<TICKET>/qa_matrix.json` | `inputs` y `contract` por test |
| `.harness/graphify/<TICKET>/` | artefactos completos diferidos (caché local, no se commitea) |

---

## 4. Orden recomendado para un proyecto existente

1. Backup de `harness.config.json` y `mcp.config.json`.
2. Agregar `graphify.enabled`/`graphify.context` si se usa Graphify.
3. Agregar `project.required_paths` si se quiere bloquear branches incompletas.
4. Agregar `project.merge_policy` si se quiere política explícita.
5. Regenerar prompts: `harness regenerate-agents`.
6. Validar schema/estado: `harness setup --check` y `harness doctor`.
7. Agregar `inputs`/`contract` a los TCs de mayor costo primero.
8. Aceptar que la primera corrida de `--resume` puede ser completa; luego será selectiva.

No se necesita editar `mcp.config.json` para estos cambios.

---

## 5. Resumen

- **Fallback 250k** = ventana asumida, no presupuesto.
- **Default real** = 15 % = **37 500 tokens / 150 000 chars**.
- Config compartida en `harness.config.json`; override de máquina en `harness.config.local.json`.
- Matriz selectiva en `progress/<TICKET>/qa_matrix.json`.
- Los campos son opcionales; sin ellos el CLI sigue funcionando con defaults y con `--resume` conservador.
