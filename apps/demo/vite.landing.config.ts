import { defineConfig } from 'vite';

/**
 * СБОРКА СЕКЦИИ ДЛЯ ЛЕНДИНГА — ОТДЕЛЬНО ОТ ДИАГНОСТА.
 *
 * Диагност собирается со своим index.html и React. Секции ни то, ни другое не
 * нужно: она обязана лечь в статический лендинг двумя файлами и весить столько,
 * чтобы её появление не было заметно на канале мобильного интернета.
 *
 * IIFE, а не ES-модуль: страница подключает скрипт обычным <script src>, без
 * type="module" и без забот про порядок загрузки.
 */
export default defineConfig({
  /**
   * 🔴 PUBLIC НЕ КОПИРУЕТСЯ. По умолчанию vite кладёт в сборку весь `public/`
   * диагноста — robots.txt, sitemap.xml, og.png. Эти файлы уезжают в лендинг
   * вместе с секцией и молча затирают ЕГО robots.txt и карту сайта: чужая
   * страница получает правила индексации лид-магнита.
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
