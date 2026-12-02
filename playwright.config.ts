import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

function resolveLocalPlaywrightChromium(): string | undefined {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;
  const headlessShell = path.join(
    localAppData,
    'ms-playwright',
    'chromium_headless_shell-1243',
    'chrome-headless-shell-win64',
    'chrome-headless-shell.exe'
  );
  if (fs.existsSync(headlessShell)) return headlessShell;
  const cachedExe = path.join(
    localAppData,
    'ms-playwright',
    'chromium-1243',
    'chrome-win64',
    'chrome.exe'
  );
  return fs.existsSync(cachedExe) ? cachedExe : undefined;
}

const cachedChromiumExe = resolveLocalPlaywrightChromium();

export default defineConfig({
  testDir: './src/tests',
  testMatch: /.*\.spec\.ts/,
  timeout: 60000,
  webServer: {
    command: 'npm run dev',
    port: 5173,
    reuseExistingServer: !process.env.CI,
  },
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    ...(cachedChromiumExe ? { launchOptions: { executablePath: cachedChromiumExe } } : {}),
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
