import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:17364';
export default defineConfig({
  testDir: 'e2e',
  use: { baseURL },
  webServer: {
    command: 'pnpm exec vite playground --host 127.0.0.1 --port 17364 --strictPort',
    url: baseURL,
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 850 } } },
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
});
