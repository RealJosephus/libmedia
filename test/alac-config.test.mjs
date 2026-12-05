import assert from 'node:assert/strict'
import test from 'node:test'
import { alacDecoderConfig, alacMagicCookie } from '../packages/avformat/src/formats/isom/alac.ts'

test('preserves the ALAC decoder settings and optional channel layout between containers', () => {
  const settings = Buffer.from('000010000018280a0e0200ff00000000000000000000bb80', 'hex')
  const layout = Buffer.from('000000186368616e00000000006500020000000000000000', 'hex')
  for (const cookie of [settings, Buffer.concat([settings, layout])]) {
    const atom = alacDecoderConfig(cookie)
    assert.equal(Buffer.from(atom).readUInt32BE(), cookie.length + 12)
    assert.deepEqual([...atom.subarray(4, 12)], [97, 108, 97, 99, 0, 0, 0, 0])
    assert.deepEqual(Buffer.from(alacMagicCookie(atom)), cookie)
  }
})

test('rejects short ALAC settings and mismatched configuration atoms', () => {
  assert.throws(() => alacDecoderConfig(new Uint8Array(23)), /Incomplete/)
  const atom = alacDecoderConfig(new Uint8Array(24))
  assert.throws(() => alacMagicCookie(atom.subarray(1)), /Incomplete/)
  for (const offset of [3, 4, 11]) {
    const changed = atom.slice()
    changed[offset] ^= 1
    assert.throws(() => alacMagicCookie(changed), /Invalid/)
  }
})
