/// <reference types="vitest/config" />
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: { target: 'es2022', rollupOptions: { input: { index: resolve(import.meta.dirname, 'index.html'), debug: resolve(import.meta.dirname, 'debug.html') } } },
  server: { watch: { ignored: ['**/.cache/**'] } },
  test: { include: ['build/**/*.test.ts', 'src/**/*.test.ts'], testTimeout: 120000 },
})
