import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { it } from 'node:test'
import {
  CHRISTMAS_SONGS,
  nextChristmasSongIndex,
} from '../../src/features/christmas/christmas-sound.ts'

it('ships three different Christmas songs as real MP3 files', () => {
  assert.equal(CHRISTMAS_SONGS.length, 3)
  assert.equal(new Set(CHRISTMAS_SONGS.map((song) => song.title)).size, 3)
  for (const { src } of CHRISTMAS_SONGS) {
    const bytes = readFileSync(`public${src}`)
    assert.ok(bytes.length > 500_000 && bytes.length < 3_000_000, `${src}: ${bytes.length} bytes`)
    assert.equal(bytes.toString('latin1', 0, 3), 'ID3')
  }
})

it('plays every song once before repeating', () => {
  const order = [0]
  while (order.length < 4) order.push(nextChristmasSongIndex(order.at(-1)!))
  assert.deepEqual(order, [0, 1, 2, 0])
})
