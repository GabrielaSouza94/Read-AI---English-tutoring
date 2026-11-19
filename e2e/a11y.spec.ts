import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  executeLocalSql,
  loginAsAdmin,
  passMicCheck,
  recordAndSubmit,
  seedAdmin,
  waitForCaptcha,
  withFreshClientIp,
} from "./helpers";

/**
 * T6.2 (TRD 7.1, WCAG 2.1 AA). axe-core on every page and the states that change what is on it
 * (recording, word review, errors, the admin console), plus keyboard-only runs of UC-1 (take a test)
 * and UC-2 (review a result). Chromium only: axe's rules do not depend on the browser, and the
 * journey needs the fake microphone. NVDA and VoiceOver runs are the owner's (docs/reviews/T6.2-accessibility.md).
 */
test.skip(({ browserName }) => browserName !== "chromium", "axe and the keyboard runs: Chromium");
test.describe.configure({ timeout: 90_000 });

/**
 * Scans the page as it is now: WCAG 2.1 A and AA rules plus axe's best practices (landmarks,
 * heading order). The acceptance criterion is no serious or critical finding; the MVP has none of
 * any level, so any finding fails, to keep it that way. Also one H1, and the skip link's target.
 * The Turnstile iframe is Cloudflare's, not ours.
 */
async function scan(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
    .exclude('iframe[src*="challenges.cloudflare.com"]')
    .analyze();
  const found = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(found, `${label}: axe findings`).toEqual([]);
  await expect(page.locator("h1"), `${label}: one H1`).toHaveCount(1);
  await expect(page.locator("main#main"), `${label}: the skip link's target`).toHaveCount(1);
}

/** Presses Tab until `target` has focus, as a keyboard user would. Fails if it is never reached. */
async function tabTo(page: Page, target: Locator, max = 60): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === el.ownerDocument.activeElement)) {
      // The focused control shows a ring (WCAG 2.4.7).
      const outline = await target.evaluate(
        (el) => el.ownerDocument.defaultView?.getComputedStyle(el).outlineStyle,
      );
      expect(outline, "focus ring").toMatch(/^(solid|auto)$/);
      return;
    }
  }
  throw new Error(`Not reachable with Tab: ${target.toString()}`);
}

test.describe("axe-core on every page", () => {
  test("public pages", async ({ page }) => {
    for (const path of ["/", "/privacy", "/start", "/portal", "/portal?tab=needs-review"]) {
      await page.goto(path);
      if (path === "/start") await waitForCaptcha(page);
      await scan(page, path);
    }
    await page.goto("/portal?q=nobody-has-this-name");
    await expect(page.getByRole("main")).toContainText("No results match your search.");
    await scan(page, "portal, empty search");

    // A seeded demo result (T4.4): coaches, parts, word tables and review history.
    await page.goto("/portal?tab=needs-review&q=DM06");
    await page.getByRole("row").filter({ hasText: "Felipe A." }).getByRole("link").first().click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("DM06");
    await scan(page, "result details");
    await page.goto("/portal?q=DM08");
    await page.getByRole("row").filter({ hasText: "DM08" }).getByRole("link").first().click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("DM08");
    await scan(page, "reviewed result details");
  });

  test("not-found pages and the start form's errors", async ({ page }) => {
    await page.goto("/no-such-page");
    await scan(page, "404");
    await page.goto("/portal/results/999999999999");
    await scan(page, "unknown result");

    await page.goto("/start");
    await waitForCaptcha(page);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /\S/ }).first()).toBeVisible();
    await scan(page, "start, errors shown");
  });

  test("admin login and console", async ({ page }) => {
    await page.goto("/admin");
    await scan(page, "admin login");
    await loginAsAdmin(page, await seedAdmin());
    await scan(page, "admin console");
  });

  test("a test from start to result: tests, intro, recording, word review, completion, details", async ({
    page,
  }) => {
    await withFreshClientIp(page);
    await page.goto("/start");
    await page.getByLabel("Name or nickname").fill("Ana Silva");
    await page.getByLabel(/I am 18 or older/).check();
    await waitForCaptcha(page);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/tests$/, { timeout: 20_000 });
    await scan(page, "tests");

    await page.goto("/assessment?testId=1");
    await scan(page, "assessment intro");
    await passMicCheck(page);
    await page.getByRole("button", { name: "Begin the test" }).click();
    await expect(page.getByText("Part 1 of 3")).toBeVisible();
    await scan(page, "recording step");

    // A failed attempt, mocked (the stub scorer always passes): the word review.
    await page.route("**/api/attempts", (route) =>
      route.fulfill({
        json: {
          outcome: "retry",
          passed: false,
          message: "Not quite yet. Look at the highlighted words and try again.",
          stepNumber: 1,
          attempt: 1,
          done: false,
          highlightedWords: ["Maria", "bus", "morning"],
        },
      }),
    );
    await recordAndSubmit(page);
    await expect(page.getByText("3 words to review")).toBeVisible();
    await scan(page, "word review");
    await page.unrouteAll();
    for (const word of ["Maria", "bus", "morning"]) {
      await page.getByRole("button", { name: new RegExp(word) }).click();
    }

    for (let part = 1; part <= 3; part++) {
      await expect(page.getByText(`Part ${part} of 3`)).toBeVisible();
      await recordAndSubmit(page);
    }
    await expect(page).toHaveURL(/\/assessment\/completed\?resultId=\d+$/);
    await scan(page, "completion");

    await page.getByRole("link", { name: "See your result on the portal" }).click();
    await expect(page.getByRole("button", { name: "Delete my result" })).toBeVisible();
    await scan(page, "own result details, with the review form");
  });
});

test.describe("keyboard only", () => {
  test("UC-1: skip link, start, choose a test, check the microphone, read all 3 parts", async ({
    page,
  }) => {
    await withFreshClientIp(page);
    await page.goto("/");
    // The first Tab reaches the skip link, which moves focus past the header.
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);

    await page.goto("/start");
    await tabTo(page, page.getByLabel("Name or nickname"));
    await page.keyboard.type("Kim Keyboard");
    await tabTo(page, page.getByLabel(/I am 18 or older/));
    await page.keyboard.press("Space");
    await expect(page.getByLabel(/I am 18 or older/)).toBeChecked();
    await waitForCaptcha(page);
    await tabTo(page, page.getByRole("button", { name: "Continue" }));
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/tests$/, { timeout: 20_000 });

    // Test 1 is the first test link on the page.
    await tabTo(page, page.getByRole("main").getByRole("link").first());
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/assessment\?testId=1$/);

    await tabTo(page, page.getByRole("button", { name: "Check my microphone" }));
    await page.keyboard.press("Enter");
    const begin = page.getByRole("button", { name: "Begin the test" });
    await expect(begin).toBeVisible({ timeout: 10_000 });
    await tabTo(page, begin);
    await page.keyboard.press("Enter");

    for (let part = 1; part <= 3; part++) {
      await expect(page.getByText(`Part ${part} of 3`)).toBeVisible();
      await tabTo(page, page.getByRole("button", { name: "Record", exact: true }));
      await page.keyboard.press("Enter");
      const stop = page.getByRole("button", { name: "Stop" });
      await expect(stop).toBeVisible();
      await page.waitForTimeout(1200);
      // Focus may stay on the swapped control; Tab from wherever it is.
      if (!(await stop.evaluate((el) => el === el.ownerDocument.activeElement)))
        await tabTo(page, stop);
      await page.keyboard.press("Enter");
      await tabTo(page, page.getByRole("button", { name: "Use this recording" }));
      await page.keyboard.press("Enter");
    }
    await expect(page).toHaveURL(/\/assessment\/completed\?resultId=\d+$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "You finished the test" })).toBeVisible();
  });

  test("word review: the highlighted words are toggle buttons for the keyboard", async ({
    page,
  }) => {
    await withFreshClientIp(page);
    await page.goto("/start");
    await page.getByLabel("Name or nickname").fill("Kim Words");
    await page.getByLabel(/I am 18 or older/).check();
    await waitForCaptcha(page);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/tests$/, { timeout: 20_000 });
    await page.goto("/assessment?testId=1");
    await passMicCheck(page);
    await page.getByRole("button", { name: "Begin the test" }).click();
    await page.route("**/api/attempts", (route) =>
      route.fulfill({
        json: {
          outcome: "retry",
          passed: false,
          message: "Not quite yet. Look at the highlighted words and try again.",
          stepNumber: 1,
          attempt: 1,
          done: false,
          highlightedWords: ["Maria", "bus", "morning"],
        },
      }),
    );
    await recordAndSubmit(page);
    await expect(page.getByText("3 words to review")).toBeVisible();

    for (const word of ["Maria", "bus", "morning"]) {
      const button = page.getByRole("button", { name: new RegExp(word) });
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await tabTo(page, button);
      await page.keyboard.press("Enter");
      await expect(button).toHaveAttribute("aria-pressed", "true");
    }
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeEnabled();
  });

  test("UC-2: search the portal, open a result and save a review", async ({ page }) => {
    const code = seedFlagged();
    await withFreshClientIp(page);
    await page.goto("/portal?tab=needs-review");
    await tabTo(
      page,
      page
        .getByRole("searchbox")
        .or(page.getByLabel(/Search/))
        .first(),
    );
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
    const row = page.getByRole("row").filter({ hasText: code });
    await expect(row).toBeVisible();
    await tabTo(page, row.getByRole("link").first());
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(code);

    await tabTo(page, page.getByLabel("Your name"));
    await page.keyboard.type("Kim Reviewer");
    await tabTo(page, page.getByLabel("WCPM (0-300)"));
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("101");
    await tabTo(page, page.getByLabel(/^Note/));
    await page.keyboard.type("Checked by keyboard.");
    const save = page.getByRole("button", { name: "Save review" });
    await expect(save).toBeEnabled({ timeout: 25_000 });
    await tabTo(page, save);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /\S/ }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("review-status")).toContainText("Reviewed");
  });
});

/** A flagged result with a fresh code, so the keyboard review changes nothing other tests use. */
function seedFlagged(): string {
  const id = 600_000_000 + Math.floor(Math.random() * 99_000_000);
  const code = Array.from(
    { length: 4 },
    () => "ABCDEFGHJKMNPQRSTUVWXYZ"[Math.floor(Math.random() * 23)],
  ).join("");
  executeLocalSql(
    `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
     VALUES ('e2e-a11y-${id}', 'Keys K.', '${code}', 'b-${id}', 0, 'ip', 0, 9000000000000);
     INSERT INTO test_results (id, participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
       final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
     VALUES (${id}, 'e2e-a11y-${id}', 1, 'run-${id}', 120, 95, 90, 120, 95, 90, 'needs_review',
       '["wcpm_gap"]', ${Date.now()});`,
  );
  return code;
}

test("motion is reduced when the system asks for it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/portal");
  // Hold the next list's data so the loading skeleton shows.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/portal\.data/, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("link", { name: /Needs review/ }).click();
  const skeleton = page.getByTestId("portal-loading").locator(".animate-pulse").first();
  await expect(skeleton).toBeVisible();
  const animation = await skeleton.evaluate(
    (el) => el.ownerDocument.defaultView?.getComputedStyle(el).animationName,
  );
  expect(animation).toBe("none");
  release();
});
