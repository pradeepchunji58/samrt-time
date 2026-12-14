import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {normalizeBasePath} from './shared/base-path';
import {buildServiceWorkerScript, buildWebManifest} from './shared/pwa-assets';

export {buildServiceWorkerScript, buildWebManifest};

export default defineConfig(() => {
  const basePath = normalizeBasePath(process.env.BASE_PATH);

  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'inject-base-path-links',
        transformIndexHtml(html) {
          let out = html
            .replace(/href="\/manifest\.webmanifest"/g, `href="${basePath}manifest.webmanifest"`)
            .replace(/href="\/favicon\.ico"/g, `href="${basePath}favicon.ico"`);
          if (out.includes('name="app-base-path"')) {
            out = out.replace(
              /<meta name="app-base-path" content="[^"]*"\s*\/?>/i,
              `<meta name="app-base-path" content="${basePath}" />`,
            );
          } else {
            out = out.replace(
              /<head>/i,
              `<head>\n    <meta name="app-base-path" content="${basePath}" />`,
            );
          }
          return out;
        },
      },
      // Copies src/assets and favicon, and writes base-aware manifest.webmanifest & sw.js
      {
        name: 'copy-unbundled-assets-and-pwa',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (!fs.existsSync(distDir)) return;

          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }

          const rootFavicon = path.resolve(import.meta.dirname, 'favicon.ico');
          const publicFavicon = path.resolve(import.meta.dirname, 'public/favicon.ico');
          const distFavicon = path.resolve(distDir, 'favicon.ico');
          if (!fs.existsSync(distFavicon)) {
            if (fs.existsSync(publicFavicon)) {
              fs.copyFileSync(publicFavicon, distFavicon);
            } else if (fs.existsSync(rootFavicon)) {
              fs.copyFileSync(rootFavicon, distFavicon);
            }
          }

          fs.writeFileSync(
            path.join(distDir, 'manifest.webmanifest'),
            buildWebManifest(basePath),
            'utf8',
          );
          fs.writeFileSync(
            path.join(distDir, 'sw.js'),
            buildServiceWorkerScript(basePath),
            'utf8',
          );
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      ws: process.env.DISABLE_HMR === 'true' ? (false as const) : undefined,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
