import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    cssCodeSplit: true,
    lib: {
      entry: { state: 'src/state.ts', index: 'src/index.ts', style: 'src/chat.css' },
      formats: ['es'],
      fileName: (_, name) => name + '.js',
      cssFileName: 'style',
    },
    rollupOptions: {
      external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0'),
    },
  },
});
