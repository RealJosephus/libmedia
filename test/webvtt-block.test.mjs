import assert from 'node:assert/strict'
import test from 'node:test'
import readBlock from '../packages/avformat/src/formats/webvtt/readBlock.ts'

test('preserves the final cue and reports exhaustion after returning it', async () => {
  const timing = '00:00:00.000 --> 00:00:18.000'
  for (const ending of [[], ['']]) {
    const lines = [timing, 'First line', 'Second line', ...ending]
    const eof = new Error('End of input')
    const readLine = async () => {
      if (!lines.length) throw eof
      return lines.shift()
    }
    assert.equal(await readBlock(readLine, () => true), timing + '\nFirst line\nSecond line')
    await assert.rejects(readBlock(readLine, () => true), error => error === eof)
  }
})

test('propagates read failures within a partial cue', async () => {
  let first = true
  await assert.rejects(readBlock(async () => {
    if (first) { first = false; return '00:00:00.000 --> 00:00:01.000' }
    throw new Error('Interrupted')
  }, () => false), /Interrupted/)
})
