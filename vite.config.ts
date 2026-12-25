import { defineConfig } from 'vitest/config';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Chemins relatifs : le site fonctionne sous n'importe quel sous-dossier, dont /ATC-sim/ sur GitHub Pages.
// `vite build --mode standalone` produit une page autonome en un seul fichier.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: mode === 'standalone' ? [viteSingleFile()] : [],
  build: { outDir: mode === 'standalone' ? 'dist-standalone' : 'dist', chunkSizeWarningLimit: 800 },
  test: { include: ['tests/**/*.test.ts'] },
}));
