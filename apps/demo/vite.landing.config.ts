import { defineConfig } from 'vite';

/**
 * BUILD OF THE LANDING SECTION — SEPARATE FROM THE DIAGNOSTIC.
 *
 * The diagnostic is built with its own index.html and React. The section needs
 * neither: it must drop into a static landing page as two files and weigh
 * little enough that its arrival is not noticeable on a mobile connection.
 *
 * IIFE, not an ES module: the page includes the script with a plain <script src>,
 * without type="module" and without worrying about load order.
 */
export default defineConfig({
  /**
   * 🔴 PUBLIC IS NOT COPIED. By default vite puts the diagnostic's whole
   * `public/` into the build — robots.txt, sitemap.xml, og.png. These files
   * would ship to the landing page with the section and silently overwrite ITS
   * robots.txt and sitemap: a foreign page would get the indexing rules of the
   * lead magnet.
   */
  publicDir: false,
  build: {
    outDir: 'dist-landing',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: 'src/landing/entry.ts',
      name: 'NercyOpsMap',
      formats: ['iife'],
      fileName: () => 'ops-map.js',
    },
    rollupOptions: {
      output: { assetFileNames: 'ops-map.[ext]' },
    },
  },
});
