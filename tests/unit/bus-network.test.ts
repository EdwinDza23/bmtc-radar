import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { buildStopPlaces } from '../../src/features/bmtc/bmtc-helpers.ts'
import {
  packBusNetwork,
  unpackBusRoutes,
  unpackBusStops,
  type PackedBusRoutes,
  type PackedBusStops,
} from '../../src/features/bmtc/bus-network.ts'
import type { Network } from '../../src/types.ts'

const read = (name: string) => JSON.parse(readFileSync(resolve('public/data', name), 'utf8'))
const network = read('network.json') as Network
const packedRoutes = read('bus/routes.json') as PackedBusRoutes
const packedStops = read('bus/stops.json') as PackedBusStops

describe('packed bus network', () => {
  it('ships files made from the current network.json', () => {
    // If this fails, run: node scripts/pack_bmtc_network.ts
    assert.deepEqual({ routes: packedRoutes, stops: packedStops }, packBusNetwork(network))
  })

  it('unpacks to exactly the imported routes, stops and places', async () => {
    const routes = unpackBusRoutes(packedRoutes)
    const unpacked = await unpackBusStops(packedStops, routes)
    const expected = buildStopPlaces(network.stops)
    assert.deepEqual(routes.routes, network.routes)
    assert.deepEqual(unpacked.stops, network.stops)
    assert.deepEqual(unpacked.places, expected.places)
    assert.deepEqual(unpacked.placeByStopId, expected.placeByStopId)
    assert.equal(routes.counts.places, expected.places.length)
  })

  it('refuses stops that were packed with another set of routes', async () => {
    const routes = { ...unpackBusRoutes(packedRoutes), builtAt: 'another import' }
    await assert.rejects(unpackBusStops(packedStops, routes), /different imports/)
  })
})
