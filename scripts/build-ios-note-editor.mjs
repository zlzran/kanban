import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

export async function bundleEditor(outfile) {
  return build({
    entryPoints: [fileURLToPath(new URL('../src/renderer/src/features/notes/iosNoteEditor.ts', import.meta.url))],
    platform: 'browser', target: 'safari16', format: 'iife', globalName: 'YishanEditor',
    bundle: true, minify: true, outfile, write: Boolean(outfile),
    define: { 'process.env.NODE_ENV': '"production"' }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error('Missing iOS editor output path')
  await bundleEditor(process.argv[2])
}
