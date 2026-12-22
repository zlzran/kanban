import { resolve } from 'node:path'
import { statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const linked = statSync('.git', { throwIfNoEntry: false })?.isFile()
const devPort = 15000 + createHash('sha256').update(process.cwd()).digest().readUInt16BE() % 20000

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    server: linked ? { port: devPort, strictPort: false, host: '127.0.0.1' } : {},
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
