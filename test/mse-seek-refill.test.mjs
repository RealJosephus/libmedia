import assert from 'node:assert/strict'
import test from 'node:test'
import { seekPacketTime, seekRefillDuration } from '../packages/avplayer/src/mse/seekRefill.ts'

test('a paused refill covers the normal pump minimum and preserves a longer configured cache', () => {
  assert.equal(seekRefillDuration(500n, false, 2), 500n)
  assert.equal(seekRefillDuration(500n, true, 2), 2000n)
  assert.equal(seekRefillDuration(3000n, true, 2), 3000n)
  assert.equal(seekRefillDuration(250n, true, 0.5), 500n)
})

test('a future reference picture cannot stop a seek before the reordered frames are available', () => {
  const missing = -9223372036854775808n
  const times = [[3125n, 2625n], [2750n, 2750n], [2875n, 2875n], [3000n, 3000n], [3625n, 3125n]]
  const end = 2600n + seekRefillDuration(500n, false, 2)
  assert.equal(times.findIndex(([pts, dts]) => seekPacketTime(pts, dts, missing) >= end), 4)
  assert.equal(seekPacketTime(3100n, missing, missing), 3100n)
  assert.equal(seekPacketTime(missing, 3000n, missing), 3000n)
  assert.equal(seekPacketTime(3000n, 3125n, missing), 3000n)
})
