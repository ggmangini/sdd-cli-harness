import { queryCollection, collectionExists, GraphifyQueryError } from './client.js'

export function getQueryDepth(ticketType = '', labels = []) {
  // El nivel 2 (proyecto) es siempre relevante y no depende de si el nivel 3
  // (core) existe o está disponible. Los niveles 3/4 se consultan aparte y son
  // opcionales según sus colecciones.
  return [2, 3, 4]
}

export async function queryLevel4(queryText) {
  // El nivel corporativo es opcional: si no existe la colección, no es un
  // error del ticket ni debe dejar el contexto en partial. El indexador no la
  // crea en proyectos normales.
  if (!await collectionExists('harness_corporate')) return []
  const results = await queryCollection('harness_corporate', queryText, 3)
  return formatResults(results, 4)
}

function versionNumber(value) {
  const match = /^v?(\d+)$/i.exec(String(value ?? '').trim())
  return match ? Number(match[1]) : 0
}

function latestByName(results) {
  const docs = results.documents?.[0] ?? []
  const metas = results.metadatas?.[0] ?? []
  const distances = results.distances?.[0] ?? []
  const best = new Map()
  for (let i = 0; i < docs.length; i++) {
    const meta = metas[i] ?? {}
    const name = String(meta.name ?? '').trim()
    const version = versionNumber(meta.version)
    const current = best.get(name)
    if (!name) continue
    if (!current || version > current.version) {
      best.set(name, { index: i, version })
    }
  }
  const indexes = [...best.values()].map(entry => entry.index).sort((a, b) => a - b)
  return {
    documents: [indexes.map(i => docs[i])],
    metadatas: [indexes.map(i => metas[i])],
    distances: [indexes.map(i => distances[i])],
  }
}

export async function queryLevel3(queryText, collectionName = 'harness_core') {
  // Por defecto, solo versiones activas. Si el ?ndice es legacy y no tiene
  // metadata.status, se consulta sin filtro y se queda la última versión por
  // nombre para no devolver viejas.
  // Una sola consulta (un solo embedding) y filtrado del lado del cliente:
  // el contrato actual exige `status: active` explícito en el core. Un chunk
  // sin status es legacy que debe repararse con la migración, no un activo.
  const all = await queryCollection(collectionName, queryText, 20)
  if (all.error) return formatResults(all, 3)
  const docs = all.documents?.[0] ?? []
  const metas = all.metadatas?.[0] ?? []
  const distances = all.distances?.[0] ?? []
  const kept = { documents: [[]], metadatas: [[]], distances: [[]] }
  for (let i = 0; i < docs.length; i++) {
    const meta = metas[i] ?? {}
    const status = String(meta.status ?? '').trim().toLowerCase()
    if (status !== 'active') continue
    kept.documents[0].push(docs[i])
    kept.metadatas[0].push(meta)
    kept.distances[0].push(distances[i])
  }
  return formatResults(latestByName(kept), 3)
}

export async function queryLevel2(queryText, collectionName, category = null) {
  const whereFilter = category ? { category: { '$eq': category } } : undefined
  const results = await queryCollection(collectionName, queryText, 5, whereFilter)
  return formatResults(results, 2)
}

function formatResults(results, level) {
  // Un error de consulta no es "cero resultados": se propaga para que el
  // llamador pueda distinguir empty de degraded/unavailable.
  if (results?.error) {
    throw new GraphifyQueryError(results.error.code, results.error.message)
  }
  const docs  = results.documents?.[0] ?? []
  const metas = results.metadatas?.[0] ?? []
  const distances = results.distances?.[0] ?? []
  return docs.map((doc, i) => {
    const distance = Number(distances[i])
    const score = Number.isFinite(distance) ? 1 / (1 + Math.max(0, distance)) : null
    return {
      level,
      content:  doc,
      metadata: metas[i] ?? {},
      ...(score === null ? {} : { score }),
    }
  }).filter(r => r.content)
}
