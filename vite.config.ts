import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

function performanceExtras(): Plugin {
  let outDir = resolve(process.cwd(), 'dist')

  const walk = (directory: string): string[] => {
    const entries = readdirSync(directory)
    const files: string[] = []
    for (const entry of entries) {
      const path = join(directory, entry)
      if (statSync(path).isDirectory()) files.push(...walk(path))
      else files.push(path)
    }
    return files
  }

  return {
    name: 'performance-extras',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const indexPath = join(outDir, 'index.html')
      let html = readFileSync(indexPath, 'utf8')
      if (!html.includes('rel="modulepreload"')) {
        const entry = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"[^>]*>/)
        if (entry?.[1]) {
          const preload = `<link rel="modulepreload" crossorigin href="${entry[1]}">`
          html = html.replace(entry[0], `${preload}\n    ${entry[0]}`)
          writeFileSync(indexPath, html)
        }
      }

      const compressible = new Set(['.js', '.css', '.html', '.svg', '.json'])
      for (const file of walk(outDir)) {
        if (!compressible.has(extname(file))) continue
        if (file.endsWith('.gz')) continue
        writeFileSync(`${file}.gz`, gzipSync(readFileSync(file), { level: 9 }))
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), performanceExtras()],
  build: {
    target: 'es2022',
    cssCodeSplit: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
})
