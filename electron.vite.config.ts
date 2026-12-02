import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

export default defineConfig({
  // Two entries in the main build: the Electron main process, and the agent host that main
  // forks as a utility process (providers, transcript store, usage probes).
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { watch: {}, rollupOptions: { input: {
      index: resolve('src/main/index.ts'),
      host: resolve('src/host/index.ts')
    } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin(), {
      name: 'sandboxed-newtab-preload',
      buildStart() { this.addWatchFile(resolve('src/preload/newtab.cjs')) },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'newtab.cjs', source: readFileSync(resolve('src/preload/newtab.cjs'), 'utf8') })
      }
    }],
    build: { watch: {}, rollupOptions: { input: { index: resolve('src/preload/index.ts') } } }
  },
  // Three pages: the app's UI, the address field's dropdown and the chip of "Fill with Rocket",
  // which main shows in views of their own because nothing in the UI's page can be drawn over the
  // browser.
  renderer: {
    plugins: [react()],
    build: { rollupOptions: { input: {
      index: resolve('src/renderer/index.html'),
      suggest: resolve('src/renderer/suggest.html'),
      fill: resolve('src/renderer/fill.html'),
      newtab: resolve('src/renderer/newtab.html')
    } } }
  }
})
