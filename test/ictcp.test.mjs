import assert from 'node:assert/strict'
import test from 'node:test'
import { rgbToLms, lmsPrimeToIctcp } from '../packages/avrender/src/image/colorSpace/ictcp.ts'

function apply(matrix, rgb) {
  return [0, 4, 8].map(row => matrix[row] * rgb[0] + matrix[row + 1] * rgb[1] + matrix[row + 2] * rgb[2] + matrix[row + 3])
}

function pq(v) {
  const power = v ** (2610 / 16384)
  return ((3424 / 4096 + 2413 / 128 * power) / (1 + 2392 / 128 * power)) ** (2523 / 32)
}

function hlg(v) {
  const a = 0.17883277
  return v <= 1 / 12 ? Math.sqrt(3 * v) : a * Math.log(12 * v - (1 - 4 * a)) + 0.5 - a * Math.log(4 * a)
}

for (const [curve, level, vectors] of [
  [pq, 0.01, [[509, 512, 512], [398, 411, 845], [467, 165, 415], [316, 737, 318]]],
  [hlg, 0.1, [[541, 512, 512], [316, 497, 787], [441, 194, 390], [205, 757, 396]]],
]) {
  test(`BT.2100 ${curve.name} maps neutral and RGB primaries to their 10-bit limited-range codes`, () => {
    const colors = [[level, level, level], [level, 0, 0], [0, level, 0], [0, 0, level]]
    for (const [i, color] of colors.entries()) {
      const nonlinear = apply(rgbToLms, color).map(curve)
      const [intensity, ct, cp] = apply(lmsPrimeToIctcp(curve === hlg, 0), nonlinear)
      assert.deepEqual([Math.round(64 + 876 * intensity), Math.round(512 + 896 * ct), Math.round(512 + 896 * cp)], vectors[i])
    }
  })
}
