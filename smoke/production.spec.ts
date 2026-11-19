import { expect, type Page, test } from "@playwright/test";

/**
 * Production smoke suite (T6.8): start, a whole test 1 with the real scorers, portal search, a
 * review, admin login, the test alert, then the smoke result is deleted so nothing is left.
 * One run uses one of the IP's 3 daily tests and about a minute of speech. Run with
 * playwright.smoke.config.ts; see docs/reviews/T6.8-launch.md.
 *
 * The admin part needs SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD in the environment. They are
 * read here and typed into the login form, never printed. Without them, the smoke result is
 * deleted with "Delete my result" instead.
 */
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD;
/** A real captcha may show a challenge: time for a person to click it. */
const CAPTCHA_WAIT = 120_000;
const NAME = "Smoke Check";

test.describe.configure({ mode: "serial" });

let resultId = "";
let code = "";

/** Waits for the captcha to pass; a person may need to click it in the window. */
async function waitForCaptcha(page: Page, button: string) {
  console.log(`Waiting for the captcha: if the browser window shows a checkbox, click it.`);
  await expect(page.getByRole("button", { name: button })).toBeEnabled({ timeout: CAPTCHA_WAIT });
}

async function acknowledgeWords(page: Page) {
  // After a failed attempt, Record waits until each highlighted word is reviewed (T2.4).
  for (const word of await page.locator("button[aria-pressed=false]").all()) await word.click();
}

test("health: database, storage and config are ok", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "ok",
    checks: { database: "ok", storage: "ok", config: "ok" },
  });
});

test("a participant takes test 1 with the real scorers, reviews it, and an admin cleans up", async ({
  page,
}) => {
  // 1. Start, with the real captcha.
  await page.goto("/start");
  await page.getByLabel("Name or nickname").fill(NAME);
  await page.getByLabel(/I am 18 or older/).check();
  await waitForCaptcha(page, "Continue");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/tests$/, { timeout: 30_000 });

  // 2. Test 1: microphone check, then every part until the completion page.
  await page.goto("/assessment?testId=1");
  await page.getByRole("button", { name: "Check my microphone" }).click();
  await page.getByRole("button", { name: "Begin the test" }).click({ timeout: 15_000 });
  for (let sent = 0; sent < 12 && !/\/assessment\/completed/.test(page.url()); sent++) {
    await acknowledgeWords(page);
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await page.waitForTimeout(7000);
    await page.getByRole("button", { name: "Stop" }).click();
    const scored = page.waitForResponse((r) => r.url().endsWith("/api/attempts"), {
      timeout: 60_000,
    });
    await page.getByRole("button", { name: "Use this recording" }).click();
    const response = await scored;
    expect(response.status(), "attempt").toBe(200);
    const body = (await response.json()) as { providerError?: string; done: boolean };
    // Both real scorers answered.
    expect(body.providerError, "provider error").toBeUndefined();
    if (body.done) break;
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
  }
  await page.waitForURL(/\/assessment\/completed\?resultId=\d+$/, { timeout: 30_000 });
  resultId = new URL(page.url()).searchParams.get("resultId") ?? "";
  const identity = (await page.getByTestId("public-identity").textContent()) ?? "";
  code = identity.split("·")[1]?.trim() ?? "";
  expect(code).toMatch(/^[A-Z0-9]{4}$/);

  // 3. The portal finds it by code.
  await page.goto(`/portal?q=${code}`);
  await expect(page.getByRole("row").filter({ hasText: code })).toBeVisible();

  // 4. A review on it, with the real captcha.
  await page.goto(`/portal/results/${resultId}`);
  await page.getByLabel("Your name").fill("Smoke Reviewer");
  await page.getByLabel("Note").fill("Smoke test of the launch. Deleted right after.");
  await waitForCaptcha(page, "Save review");
  await page.getByRole("button", { name: "Save review" }).click();
  await expect(page.getByTestId("review-status")).toContainText("Reviewed", { timeout: 15_000 });

  // 5. Admin: log in, send the test alert, delete the smoke result.
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    await page.goto("/admin");
    await page.getByLabel("Email").fill(ADMIN_EMAIL);
    await page.getByLabel("Password").fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByTestId("admin-identity")).toBeVisible();

    await page.getByRole("button", { name: "Send a test alert" }).click();
    await expect(page.getByRole("status")).toContainText(/Test alert sent|No alert sent/);

    const row = page.getByTestId(`result-${resultId}`);
    page.once("dialog", (dialog) => void dialog.accept());
    await row.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("status")).toHaveText("Result deleted.");
  } else {
    test.info().annotations.push({
      type: "skipped",
      description: "No SMOKE_ADMIN_EMAIL/SMOKE_ADMIN_PASSWORD: admin part skipped",
    });
    await page.goto(`/assessment/completed?resultId=${resultId}`);
    await page.getByRole("button", { name: "Delete my result" }).click();
    await page
      .getByRole("dialog", { name: "Delete this result?" })
      .getByRole("button", { name: "Delete for good" })
      .click();
    await expect(page.getByRole("heading", { name: "Your result was deleted" })).toBeVisible();
  }

  // Nothing is left of the smoke run.
  expect((await page.request.get(`/api/results/${resultId}`)).status()).toBe(404);
});
