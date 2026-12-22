# Reporte de cierre — PRYE9Q2-644 (CLI 1.50.0)

**Fecha:** 2026-11-21  
**Origen:** reporte de defectos del cierre sobre un ticket de solo documentación/configuración.  
**Alcance:** únicamente los hallazgos D-1…D-6 y O-1…O-4 de ese reporte.  
**Validación:** 88 suites / 587 tests unitarios; 143/143 de integración. Sin commit ni bump de versión.

---

## 1. Qué se corrigió en el CLI

| ID | Corrección | Aplica a |
|---|---|---|
| D-1 | El cierre ya no declara mergeada una branch por `git branch --merged` ni por un commit que solo toca `progress/`. Exige PR mergeado o un commit de la base que mencione el ticket y haya cambiado al menos un entregable. | Todos los tickets; más riesgo en documentación, arquitectura y settings. |
| D-2 | El cierre snapshot-ea `progress/<ticket>/` antes de cambiar a la base y lo restaura antes de escribir `merge_state`. `state.json` y `timeline.jsonl` no se reemplazan por defaults. | Todos. |
| D-3 | `stash pop` decide por contenido aplicado, no por si el stash quedó en la lista. Distingue `ok`, `partial` y conflicto, e informa los paths que faltan. | Todos; más probable en documentación por archivos untracked. |
| D-4 | Las tasks solo trazan a IDs de requisito que existen. Una referencia inválida queda como open question accionable. | Todos. |
| D-5 | La timeline registra `agent.start`/`agent.end` para agentes spawneados y para esperas externas. El span es el observado por el CLI. | Todos. |
| D-6 | El `command.end` del cierre se escribe antes del commit de bookkeeping, dentro del mismo commit. | Todos. |
| O-2 | Un behavior que repite un AC del ticket se mapea a su `R1`; no se crea un `R3` duplicado. | Todos. |

**O-1 y O-4** se resolvieron en el prompt layer: precedencia del contrato de rol, handoff con `Reference (not requirements)` y validación de `review_scope` para findings blocking. **O-3** sigue siendo una decisión de proporcionalidad del proyecto: el CLI no debe ramificar por `ticket_type` ni hardcodear `docs/`.

---

## 2. Qué debe validar el CRM

### 2.1 Aplica a todos los tickets

1. **Evidencia de merge:** un entregable debe estar en la base. Una branch en el mismo SHA que la base, o un checkpoint que solo contiene `progress/`, no es un merge.
2. **Estado durable:** el cierre conserva `state.json` y `timeline.jsonl`; el equipo no debe reconstruirlos a mano.
3. **Stash parcial:** si el pop deja contenido sin aplicar, el cierre informa los paths exactos. El equipo debe resolverlos antes de dar por cerrado el ticket.
4. **Trazas de specs:** toda task debe apuntar a un `R` existente. Un `R` inexistente no debe llegar a Gate 1.
5. **Timeline:** `harness status` puede atribuir tiempo a discovery/QA/reviewer/programador cuando hay un span observado.
6. **Cierre limpio:** el timeline de un ticket cerrado no debe quedar con eventos posteriores al commit de bookkeeping.

### 2.2 Aplica específicamente a documentación

1. **D-1:** el documento es el entregable. Un ticket de documentación no puede cerrarse si el único commit es el checkpoint de `progress/`; el `docs/` debe estar en la base.
2. **D-3:** los documentos nuevos suelen ser untracked. Si el pop no los aplica, el cierre debe bloquear con el path exacto, no omitir bookkeeping en silencio.
3. **O-3:** QA debe ser proporcional. Para documentación, verificar el contrato del documento:
   - archivo y secciones obligatorias;
   - links internos/externos;
   - ejemplos/JSON/YAML que parseen;
   - ausencia de TODOs/placeholders;
   - frontmatter/schema si aplica.
   No hace falta un checker de runtime ni un test de comportamiento del CLI.
4. **O-1:** el reviewer de un ticket de documentación revisa docs/specs y su consistencia, no el código interno del CLI.
5. **O-4:** un reporte externo (por ejemplo, este reporte) es **referencia**, no requisito ni ampliación automática del alcance.

### 2.3 Criterios que el CRM debe dejar escritos

- **Entregable vs artefacto:** qué archivos son entregables del ticket y cuáles son artefactos/bookkeeping.
- **Evidencia de merge:** qué commit o PR prueba que el entregable llegó a la base.
- **QA proporcional por entregable:** una tabla para documentación, configuración/settings, arquitectura y desarrollo.
- **Reviewer scope:** qué revisa el reviewer en cada tipo de entregable y qué evidencia exige por finding.
- **Fuente del leader:** ticket, discovery, arquitectura y estado; los reportes externos son referencia.
- **Convención de IDs:** `R1` para AC del ticket, `R3` para behaviors nuevos, y tasks que trazan solo a IDs existentes.

---

## 3. Qué NO debe hacer el CRM

- No crear un “modo documentación” en el CLI.
- No agregar caps de checks ni ramas por `ticket_type`.
- No hardcodear `docs/` ni nombres del CRM en el motor.
- No pedir que el CLI decida la política de release, QA o reviewer del CRM.
- No tratar un reporte externo como requisito automático.

---

## 4. Checklist de validación

- [ ] El CRM distingue entregable de artefacto.
- [ ] Un ticket de documentación exige el `docs/` en la base, no solo el checkpoint de `progress/`.
- [ ] El equipo sabe que un stash parcial debe resolverse por path, no ignorarse.
- [ ] Las specs no emiten trazas a `R` inexistentes.
- [ ] La QA de documentación valida secciones, links, ejemplos y placeholders; no runtime.
- [ ] La QA de settings/arquitectura/desarrollo tiene su propio criterio proporcional.
- [ ] El reviewer tiene scope y evidencia definidos por entregable.
- [ ] El leader trata reportes externos como referencia.
- [ ] No se agregó lógica por tipo de ticket al CLI.

---

## 5. Evidencia

- `npm test -- --runInBand`: **91 suites, 612 tests, 0 fallos**.
- `npm run test:integration`: **143/143**.
- Versión: `1.50.0`.
- Cambios en árbol de trabajo; sin commit ni bump de versión.
