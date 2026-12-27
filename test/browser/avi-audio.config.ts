import { resolve } from 'node:path'
import configure from '../../webpack.config'

// Keep the same pointer transforms, built-in codec definitions and browser
// runtime as the player without adding test APIs to the shipped bundle.
export default async (...[env, argv]: Parameters<typeof configure>) => {
  const config = await configure({ ...env, avplayer: true, release: true }, argv)
  config.entry = resolve('test/browser/avi-audio.ts')
  config.output.filename = 'avi-audio.js'
  config.output.library = { type: 'umd', name: 'DemuxCases', export: 'default' }
  return config
}
