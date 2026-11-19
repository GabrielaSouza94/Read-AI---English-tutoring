import { defineConfig, devices } from "@playwright/test";

/**
 * Production smoke suite (T6.8): `smoke/` against a deployed environment, never in CI.
 *
 *   $env:SMOKE_BASE_URL = "https://<host>"; npx playwright test -c playwright.smoke.config.ts
 *
 * Headed, because the captcha is real: there is no bypass for automation. If Turnstile shows a
 * challenge, click it in the window. Chromium's fake microphone plays a recorded read of test 1,
 * part 1 (`test/fixtures/audio/t1-clean.wav`) on a loop, so the real scorers hear speech.
 * See docs/reviews/T6.8-launch.md.
 */
const BASE_URL = process.env.SMOKE_BASE_URL;
if (!BASE_URL) throw new Error("Set SMOKE_BASE_URL to the environment to test.");

export default defineConfig({
  testDir: "./smoke",
  workers: 1,
  retries: 0,
  timeout: 10 * 60_000,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    // Installed Google Chrome; SMOKE_CHANNEL=chromium uses Playwright's own build.
    channel: process.env.SMOKE_CHANNEL ?? "chrome",
    baseURL: BASE_URL,
    headless: false,
    permissions: ["microphone"],
    trace: "retain-on-failure",
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--use-file-for-fake-audio-capture=test/fixtures/audio/t1-clean.wav",
      ],
    },
  },
});
