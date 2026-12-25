/**
 * Splits public/data/network.json into the two small files the app downloads:
 * routes first, then stops. Run after every BMTC import (npm run data:import does it).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { packBusNetwork } from '../src/features/bmtc/bus-network.ts'
import type { Network } from '../src/types.ts'

const dataDir = new URL('../public/data/', import.meta.url)
const network = JSON.parse(readFileSync(new URL('network.json', dataDir), 'utf8')) as Network
mkdirSync(new URL('bus/', dataDir), { recursive: true })
for (const [name, content] of Object.entries(packBusNetwork(network))) {
  const json = JSON.stringify(content)
  writeFileSync(new URL(`bus/${name}.json`, dataDir), json)
  console.log(`bus/${name}.json: ${Math.round(json.length / 1024)} KB`)
}
