import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists, ensureDir } = fsExtra
import { join } from 'path'
import os from 'os'

const GLOBAL_DIR            = join(os.homedir(), '.harness')
const GLOBAL_CONFIG_PATH    = join(GLOBAL_DIR, 'config.json')
export const HARNESS_CORE_PATH = join(os.homedir(), '.harness_core')

const DEFAULTS = {
  chromadb: { host: 'localhost', port: 8000 },
  graphify:  { embedding_model: 'nomic-embed-text', ollama_url: 'http://localhost:11434' },
}

export async function loadGlobalConfig() {
  if (!await pathExists(GLOBAL_CONFIG_PATH)) {
    await ensureDir(GLOBAL_DIR)
    await writeFile(GLOBAL_CONFIG_PATH, JSON.stringify(DEFAULTS, null, 2) + '\n', 'utf8')
    return { ...DEFAULTS }
  }
  return JSON.parse(await readFile(GLOBAL_CONFIG_PATH, 'utf8'))
}

export async function saveGlobalConfig(config) {
  await ensureDir(GLOBAL_DIR)
  await writeFile(GLOBAL_CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf8')
}
