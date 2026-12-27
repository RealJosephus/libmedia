import assert from 'node:assert/strict'
import test from 'node:test'
import { readVC1DecoderConfig } from '../packages/avformat/src/formats/isom/vc1.ts'
import { VC1HeaderReader } from '../packages/avformat/src/formats/mpegts/vc1.ts'

const sequence = Buffer.from('0000010fc2003bf21b800000010e40a0', 'hex')
const frame = Buffer.from('0000010d9bceff', 'hex')

async function extract(payload) {
  const bytes = Buffer.concat([payload, Buffer.from('next')])
  let position = 0
  const config = await readVC1DecoderConfig({
    async readUint8() { return bytes[position++] },
    async skip(size) { position += size },
    async readBuffer(size) {
      position += size
      return bytes.subarray(position - size, position)
    }
  }, payload.length)
  assert.equal(bytes.subarray(position).toString(), 'next')
  return config
}

test('MP4 dvc1 passes only the Advanced Profile sequence and entry point to the VC-1 decoder', async () => {
  const prefix = Buffer.from('c101000000001e', 'hex')
  assert.deepEqual(await extract(Buffer.concat([prefix, sequence])), sequence)
  for (let i = 0; i <= prefix.length; i++) assert.equal(await extract(prefix.subarray(0, i)), undefined)
  const unsupported = Buffer.concat([prefix, sequence])
  unsupported[0] = 0x40
  assert.equal(await extract(unsupported), undefined)
})

test('VC-1 sequence and entry point are preserved across all PES boundaries', () => {
  const input = Buffer.concat([frame, sequence, frame])
  for (let split = 0; split <= input.length; split++) {
    const reader = new VC1HeaderReader()
    const result = reader.push(input.subarray(0, split)) ?? reader.push(input.subarray(split))
    assert.equal(result.width, 1920)
    assert.equal(result.height, 1080)
    assert.equal(result.closedEntry, true)
    assert.deepEqual(Buffer.from(result.extradata), sequence)
  }
})

test('VC-1 discards incomplete, oversized and non-advanced sequences before the next valid entry', () => {
  const reader = new VC1HeaderReader()
  assert.equal(reader.push(sequence.subarray(0, 9)), undefined)
  assert.equal(reader.push(frame), undefined)
  assert.equal(reader.push(sequence), undefined)
  assert.equal(reader.push(new Uint8Array(128 * 1024)), undefined)
  assert.equal(reader.push(frame), undefined)
  const unsupported = Buffer.from(sequence)
  unsupported[4] = 0x40
  assert.equal(reader.push(Buffer.concat([unsupported, frame])), undefined)
  assert.deepEqual(Buffer.from(reader.push(Buffer.concat([sequence, frame])).extradata), sequence)
})
