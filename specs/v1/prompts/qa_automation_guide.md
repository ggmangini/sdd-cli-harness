# Guía: Automatizar Test Cases Manuales en la QA Matrix

## Principio rector
> **Si un test manual tiene un criterio de verificación objetivo y repetible, puede (y debe) automatizarse.**

El campo `check` en la QA matrix es el puente: cualquier test (manual o automático) con `check` no vacío se ejecuta por el CLI en Gate 2 y en el loop de `fail`. Exit code ≠ 0 = fallo.

---

## Categorías de tests manuales que SÍ se pueden automatizar

### 1. Verificaciones de API / HTTP
| Test manual típico | Check automatizable |
|---|---|
| "Verificar que GET /api/users retorna 200" | `curl -sf -o /dev/null -w "%{http_code}" http://localhost:3000/api/users \| grep -q 200` |
| "Validar schema de respuesta JSON" | `curl -sf http://localhost:3000/api/users \| node -e "const schema=require('./schemas/user.json'); const Ajv=require('ajv'); const ajv=new Ajv(); const validate=ajv.compile(schema); process.exit(validate(JSON.parse(require('fs').readFileSync(0,'utf8'))) ? 0 : 1)"` |
| "Comprobar header CORS" | `curl -sI http://localhost:3000/api/users \| grep -qi "access-control-allow-origin"` |

### 2. Consultas a Base de Datos
| Test manual típico | Check automatizable |
|---|---|
| "Verificar que el usuario se creó en BD" | `docker exec db psql -U app -d app -tAc "SELECT count(*) FROM users WHERE email='test@test.com'" \| grep -q 1` |
| "Confirmar migración aplicada" | `docker exec db psql -U app -d app -tAc "SELECT 1 FROM schema_migrations WHERE version='20240101'" \| grep -q 1` |
| "Validar integridad referencial" | `docker exec db psql -U app -d app -tAc "SELECT count(*) FROM orders o LEFT JOIN users u ON o.user_id=u.id WHERE u.id IS NULL" \| grep -q 0` |

### 3. Verificaciones de Sistema de Archivos
| Test manual típico | Check automatizable |
|---|---|
| "Confirmar que se generó el PDF" | `node -e "process.exit(require('fs').existsSync('./output/report.pdf') && require('fs').statSync('./output/report.pdf').size > 1000 ? 0 : 1)"` |
| "Validar contenido de config generada" | `node -e "const c=require('./config/generated.json'); process.exit(c.enabled===true && c.port===3000 ? 0 : 1)"` |
| "Verificar logs de auditoría" | `grep -q "AUDIT.*user_created" ./logs/app.log` |

### 4. Health Checks / Smoke Tests
| Test manual típico | Check automatizable |
|---|---|
| "Verificar que el servicio está arriba" | `curl -sf http://localhost:3000/health \| grep -q '"status":"ok"'` |
| "Comprobar conexión a Redis" | `docker exec redis redis-cli ping \| grep -q PONG` |
| "Validar que worker procesa cola" | `curl -sf -X POST http://localhost:3000/admin/trigger-job \| grep -q '"queued":true'` |

### 5. Contratos / Schemas
| Test manual típico | Check automatizable |
|---|---|
| "Validar OpenAPI spec contra implementación" | `npx @apidevtools/swagger-cli validate ./docs/openapi.yaml` |
| "Verificar compatibilidad de protobuf" | `buf breaking --against '.git#branch=main'` |
| "Comprobar tipos TypeScript" | `npx tsc --noEmit` |

### 6. CLI / Comandos de Administración
| Test manual típico | Check automatizable |
|---|---|
| "Ejecutar migración y verificar" | `npm run db:migrate && npm run db:verify` |
| "Generar reporte y validar salida" | `npm run generate-report -- --format=json \| jq -e '.success==true'` |
| "Verificar backup se creó" | `ls -la /backups/ \| grep -q "$(date +%Y%m%d)"` |

### 7. Integraciones Externas (Mockables)
| Test manual típico | Check automatizable |
|---|---|
| "Verificar webhook de Stripe recibido" | `curl -sf http://localhost:3000/__mocks/stripe/webhooks \| jq -e '.length > 0'` |
| "Confirmar email enviado (Mailhog)" | `curl -sf http://localhost:8025/api/v2/messages \| jq -e '.items[] \| select(.Content.Headers.Subject[0] | contains("Welcome"))'` |
| "Validar evento en Kafka" | `docker exec kafka kafka-console-consumer --topic events --from-beginning --max-messages 1 --bootstrap-server localhost:9092 \| grep -q "user.created"` |

---

## Heurísticas para el Agente QA: "¿Este manual puede ser automático?"

Aplica estas preguntas a **cada** test manual que escribas:

1. **¿El resultado esperado es binario (sí/no) y observable programáticamente?**
   - Sí → Automatizable con `check`
   - No (ej. "la UI se ve bien") → Playwright o realmente manual

2. **¿La verificación se puede hacer con un comando shell, query SQL, o HTTP request?**
   - Sí → Pon el comando en `check`, marca como `automated`
   - No → Evalúa Playwright o n8n

3. **¿El test requiere juicio humano subjetivo?**
   - Sí (UX, diseño, "se siente rápido") → Manual real
   - No → Automatizable

4. **¿El test es destructivo (fuzzing, caos, seguridad)?**
   - **SIEMPRE AUTOMATED** (regla obligatoria del prompt QA)

5. **¿El test verifica un side-effect observable (archivo, BD, log, API, cola)?**
   - Sí → Automatizable con `check`

6. **¿El test ya existe como script/comando en el proyecto?**
   - Sí → Reúsa: `check: "npm run test:existing-script"`

---

## Plantilla de decisión para el Agente QA

```markdown
## Para cada test case que vayas a escribir:

### Pregunta 1: ¿Es destructivo (fuzzing/volumen/caos/seguridad)?
→ SÍ: **automated_tests** + `check` obligatorio
→ NO: Continúa

### Pregunta 2: ¿Verifica UI visual / UX subjetiva / flujo humano completo?
→ SÍ: **manual_tests** (o Playwright si es flujo crítico)
→ NO: Continúa

### Pregunta 3: ¿El criterio de pase/fallo es objetivo y ejecutable como comando?
→ SÍ: **automated_tests** + `check: "<comando real>"`
→ NO: **manual_tests** (pero intenta encontrar un `check` parcial)

### Pregunta 4: ¿Es verificación de n8n workflow?
→ **n8n_workflows** (el CLI lo ejecuta via API)
```

---

## Ejemplos de transformación Manual → Automated

### Antes (Manual)
```json
{
  "name": "MT-UserCreatedInDB",
  "description": "Verificar que el usuario se persiste en PostgreSQL",
  "steps": "1. Ejecutar POST /users\n2. Consultar BD\n3. Confirmar fila existe",
  "expected": "Usuario existe en tabla users con email correcto",
  "granularity": ["harness:tc-integration"],
  "check": ""
}
```

### Después (Automated con check)
```json
{
  "name": "AT-UserCreatedInDB",
  "description": "Verificar que el usuario se persiste en PostgreSQL",
  "steps": "1. Ejecutar POST /users\n2. CLI verifica automáticamente en BD",
  "expected": "Usuario existe en tabla users con email correcto",
  "granularity": ["harness:tc-integration", "harness:tc-automated"],
  "check": "docker exec postgres psql -U app -d app -tAc \"SELECT count(*) FROM users WHERE email='{{EMAIL_GENERADO_EN_PASO_1}}'\" | grep -q 1"
}
```

> **Nota**: El `check` debe usar valores concretos descubiertos (no placeholders). El programador puede inyectar valores dinámicos via variables de entorno o archivos temporales.

---

## Tests que DEBEN quedar como Manual (no automatizables)

| Categoría | Ejemplo | Por qué |
|---|---|---|
| **UX/Usabilidad** | "El formulario es intuitivo" | Subjetivo |
| **Visual/Layout** | "El botón está alineado" | Requiere ojos (aunque Playwright puede hacer pixel-diff) |
| **Exploratorio** | "Probar edge cases no documentados" | Por definición no scriptable |
| **Accesibilidad real** | "Navegación solo teclado funciona" | Requiere humano + screen reader |
| **Performance percibida** | "La app se siente rápida" | Subjetivo (métricas sí son automatizables) |
| **Validación de negocio compleja** | "El reporte PDF tiene sentido para contabilidad" | Requiere conocimiento de dominio |
| **Integración física** | "La impresora imprime el ticket" | Hardware externo |
| **Flujo multi-sistema humano** | "El operador aprueba en panel admin" | Requiere acción humana real |

---

## Checklist de revisión de QA Matrix (para el humano que aprueba en Gate 1)

- [ ] ¿Todos los tests destructivos (fuzzing, volumen, caos, seguridad) están en `automated_tests`?
- [ ] ¿Cada `manual_test` tiene justificación de por qué no puede automatizarse?
- [ ] ¿Los `automated_tests` tienen `check` no vacío con comandos reales (sin placeholders)?
- [ ] ¿Hay tests manuales que verifican side-effects observables (BD, API, archivos) sin `check`?
- [ ] ¿Los `check` usan valores concretos del proyecto (puertos, rutas, credenciales de test)?
- [ ] ¿Cada requisito R{n} tiene al menos un test (automated o manual)?
- [ ] ¿Los tests de n8n están en `n8n_workflows` y no en manual/automated?

---

## Cómo añadir `check` a tests manuales existentes

Si ya tienes una QA matrix con manuales que podrían automatizarse:

1. Edita `progress/qa_matrix_<TICKET>.json`
2. Mueve el test de `manual_tests` a `automated_tests`
3. Añade `granularity: ["harness:tc-automated", ...]`
4. Escribe el `check` comando real
5. Corre `harness approve docs` → el programador implementará para que pase
6. En Gate 2 (`harness approve tests`), el CLI ejecutará el `check`

---

## Referencia rápida: Comandos `check` comunes

```bash
# Archivo existe y tiene contenido
node -e "const fs=require('fs'); const p='ruta/archivo'; process.exit(fs.existsSync(p) && fs.statSync(p).size>0 ? 0 : 1)"

# HTTP 200 + JSON válido
curl -sf http://localhost:3000/health | node -e "const d=require('fs').readFileSync(0,'utf8'); process.exit(JSON.parse(d).status==='ok' ? 0 : 1)"

# Query SQL retorna filas
docker exec db psql -U user -d db -tAc "SELECT 1 FROM tabla WHERE condicion" | grep -q 1

# Proceso corriendo
pgrep -f "nombre-proceso" > /dev/null

# Puerto escuchando
nc -z localhost 5432

# Variable de entorno seteada
node -e "process.exit(process.env.MI_VAR === 'valor-esperado' ? 0 : 1)"

# Comando CLI del proyecto pasa
npm run validate:config
```