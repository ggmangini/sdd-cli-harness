import { loadConfig } from '../config/loader.js'

export async function checkNewIntegrations(discoveryOutput, cwd = process.cwd()) {
  const detected = discoveryOutput.new_integrations_detected ?? []
  if (!detected.length) return { hasNew: false, unconfigured: [] }

  let mcp = {}
  try {
    const config = await loadConfig(cwd)
    mcp = config.mcp
  } catch { /* si no hay config aún, todo es unconfigured */ }

  const configured = Object.keys(mcp).map(k => k.toLowerCase())
  const unconfigured = detected.filter(i =>
    !configured.includes(i.system.toLowerCase())
  )

  return { hasNew: unconfigured.length > 0, unconfigured }
}
