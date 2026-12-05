import assert from 'node:assert/strict'
import test from 'node:test'
import { assTimestamp, matroskaAssDialogue, matroskaAssHeader } from '../packages/avformat/src/formats/matroska/assDialogue.ts'

test('carries rounded Matroska cue boundaries across seconds, minutes and hours', () => {
  for (const [ms, time] of [[-1n, '0:00:00.00'], [994n, '0:00:00.99'], [995n, '0:00:01.00'],
    [59999n, '0:01:00.00'], [3599995n, '1:00:00.00'], [360000001n, '100:00:00.00']]) {
    assert.equal(assTimestamp(ms), time)
  }
})

test('restores ASS layers and SSA marked fields without changing literal dialogue text', () => {
  const fields = 'Main,Speaker,0,0,0,,  First, second,  third  '
  assert.equal(matroskaAssDialogue('17,3,' + fields, 995n, 2300n, false), 'Dialogue: 3,0:00:01.00,0:00:02.30,' + fields)
  assert.equal(matroskaAssDialogue('6,,' + fields, 100n, 400n, true), 'Dialogue: Marked=0,0:00:00.10,0:00:00.40,' + fields)
  const legacy = matroskaAssHeader('[Script Info]\r\nScriptType: v4.00\r\n[Events]\r\n; note\r\nFormat: Start, End, Text\r\n[Fonts]\r\nfontname: extra', 'S_TEXT/ASS')
  assert.ok(legacy.ssa)
  assert.match(legacy.header, /; note\nFormat: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\[Fonts\]/)
  const modern = matroskaAssHeader('[V4+ Styles]\nFormat: Name, Fontname\n[Events]\n[Graphics]', 'S_TEXT/ASS')
  assert.equal(modern.ssa, false)
  assert.match(modern.header, /Format: Name, Fontname\n\[Events\]\nFormat: Layer,.*\n\[Graphics\]/)
  assert.match(matroskaAssHeader('', 'S_SSA').header, /ScriptType: v4\.00\n\[Events\]\nFormat: Marked,/)
})
