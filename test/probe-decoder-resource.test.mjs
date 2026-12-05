import assert from 'node:assert/strict'
import test from 'node:test'
import probeDecoderResource from '../packages/avformat/src/function/probeDecoderResource.ts'

test('probes a missing codec once across streams and retries it on the next file', async () => {
  const requests = []
  const load = async (type, codec) => {
    requests.push([type, codec])
    return codec === 'h264' ? undefined : { module: requests.length }
  }
  const probe = probeDecoderResource(load)
  for (let n = 0; n < 74; n++) assert.equal(await probe('video', 'h264'), undefined)
  assert.notDeepEqual(await probe('audio', 'flac'), await probe('audio', 'flac'))
  await probeDecoderResource(load)('video', 'h264')
  assert.deepEqual(requests, [['video', 'h264'], ['audio', 'flac'], ['audio', 'flac'], ['video', 'h264']])
})
