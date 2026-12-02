import { defineConfig, devices } from '@playwright/test';

// The app is only meaningful when cross-origin isolated, so tests run against a real server.
// VARIA_E2E_PORT lets a run use a free port instead of the project's 4174.
const port = Number(process.env.VARIA_E2E_PORT ?? 4174);

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'dot' : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
    // The app suite starts as a returning user, so it gets no welcome note.
    storageState: {
      cookies: [],
      origins: [{ origin: `http://localhost:${port}`, localStorage: [{ name: 'varia:entered', value: '1' }] }],
    },
  },
  // VARIA_E2E_BROWSERS=chromium,firefox,webkit — chromium by default for speed.
  projects: (process.env.VARIA_E2E_BROWSERS ?? 'chromium').split(',').map((name) => {
    const device = { chromium: devices['Desktop Chrome'], firefox: devices['Desktop Firefox'], webkit: devices['Desktop Safari'] }[name.trim()];
    if (!device) throw new Error(`unknown browser ${name}`);
    return { name: name.trim(), use: { ...device } };
  }),
  // The built app, not the dev server: no HMR reloads can land in the middle of a test.
  webServer: {
    command: `npm run build && npx vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
