import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Strips legacy .woff and .ttf fallbacks from KaTeX CSS so only modern .woff2 fonts
 * are emitted (saves ~40 unused font files / ~800 KB with zero visual difference in modern browsers).
 */
function stripLegacyKatexFonts(): Plugin {
  return {
    name: 'strip-legacy-katex-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('/katex/dist/katex')) return null;
      if (!id.endsWith('.css')) return null;
      const cleaned = code.replace(
        /,?\s*url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
        '',
      );
      return { code: cleaned, map: null };
    },
  };
}

// PDF.js requests these files only for pages that need the respective font or decoder.
// Use the same explicit local file list in development and in an offline portable build.
function pdfResources(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const paths = ['LICENSE'];
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    for (const name of readdirSync(resolve(root, folder))) {
      if (!name.startsWith('quickjs')) paths.push(folder + '/' + name);
    }
  }
  return {
    name: 'local-pdf-resources',
    configureServer(server) {
      server.middlewares.use('/pdf-assets', (req, res, next) => {
        const name = req.url?.slice(1).split('?')[0];
        if (!name || !paths.includes(name)) return next();
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' :
          name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        res.end(readFileSync(resolve(root, name)));
      });
    },
    generateBundle() {
      for (const name of paths) {
        this.emitFile({type:'asset', fileName:'pdf-assets/' + name, source:readFileSync(resolve(root, name))});
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), stripLegacyKatexFonts(), pdfResources()],
  publicDir: false,
  resolve: {
    dedupe: ['katex', 'react', 'react-dom'],
    alias: {
      katex: resolve(__dirname, '../node_modules/katex'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.STUDY_BOOK_WEB_PORT ?? 5173),
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${Number(process.env.STUDY_BOOK_PORT ?? 4310)}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
