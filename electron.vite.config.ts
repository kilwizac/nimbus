import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {},
  preload: {
    // Electron's sandboxed preloads must be a single CommonJS file.
    build: { rolldownOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } }
  },
  renderer: {
    plugins: [svelte()],
    server: { host: '127.0.0.1' }
  }
})
