import { expect, test, type Page } from "@playwright/test";

import { executeLocalSql, withFreshClientIp } from "./helpers";

/**
 * T5.1. A flagged result, written straight into the local D1 the preview server uses, with a
 * random code and id so runs do not collide. Each test reviews from a fresh client IP, so the
 * daily limit of 20 reviews never gets in the way.
 */
// Seeding through Wrangler and the Turnstile check can each take seconds under parallel load.
test.describe.configure({ timeout: 60_000 });
const CAPTCHA_TIMEOUT = 25_000;

function seedFlagged(): { id: number; code: string } {
  const id = 900_000_000 + Math.floor(Math.random() * 90_000_000);
  const code = Array.from(
    { length: 4 },
    () => "ABCDEFGHJKMNPQRSTUVWXYZ"[Math.floor(Math.random() * 23)],
  ).join("");
  const participant = `e2e-review-${id}`;
  executeLocalSql(
    `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
     VALUES ('${participant}', 'Rita V.', '${code}', 'browser-${id}', 0, 'ip', 0, 9000000000000);
     INSERT INTO test_results (id, participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
       final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, agreement_score,
       ai_feedback_deepgram, ai_feedback_azure, finalized_at)
     VALUES (${id}, '${participant}', 1, 'run-${id}', 120, 95, 90, 120, 95, 90, 'needs_review',
       '["wcpm_gap"]', 80, 'DG note.', 'AZ note.', ${Date.now()});`,
  );
  return { id, code };
}

async function review(page: Page, values: { name: string; wcpm: string; note: string }) {
  const form = page.getByRole("form", { name: "Review this result" });
  await form.getByLabel("Your name").fill(values.name);
  // Pre-filled with the AI scores.
  await expect(form.getByLabel("WCPM (0-300)")).toHaveValue("120");
  await expect(form.getByLabel("Accuracy (0-100)")).toHaveValue("95");
  await form.getByLabel("WCPM (0-300)").fill(values.wcpm);
  await form.getByLabel(/^Note/).fill(values.note);
  const save = form.getByRole("button", { name: "Save review" });
  // The Turnstile test key passes on its own after a moment.
  await expect(save).toBeEnabled({ timeout: CAPTCHA_TIMEOUT });
  await save.click();
  await expect(form.getByRole("status")).toHaveText(
    "Thank you. Your review is saved and shown below.",
  );
}

test("a review on a flagged result moves it from Needs review to Completed, as Reviewed", async ({
  page,
}) => {
  const { id, code } = seedFlagged();
  await withFreshClientIp(page);

  await page.goto(`/portal?tab=needs-review&q=${code}`);
  await page.getByRole("link", { name: `Rita V. · ${code}` }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/results/${id}$`));
  await expect(page.getByTestId("review-status")).toContainText("Needs review");

  await review(page, { name: "Marta Lopes", wcpm: "104", note: "Slower in part 2." });
  await expect(page.getByTestId("review-status")).toContainText("Reviewed");
  await expect(page.getByRole("heading", { name: "Final scores (reviewed)" })).toBeVisible();
  const history = page.getByTestId("review-history");
  await expect(history).toContainText("Marta L.");
  await expect(history).toContainText("WCPM 120 → 104");
  await expect(page.getByRole("main")).toContainText("AI scores: 120 WCPM");

  await page.goto(`/portal?tab=needs-review&q=${code}`);
  await expect(page.getByRole("main")).toContainText("No results match your search.");
  await page.goto(`/portal?tab=completed&q=${code}`);
  const row = page.getByRole("row").filter({ hasText: `Rita V. · ${code}` });
  await expect(row).toContainText("Reviewed");
  await expect(row).toContainText("104");
});

test("a note with HTML is shown as text and never runs", async ({ page }) => {
  const { id } = seedFlagged();
  await withFreshClientIp(page);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto(`/portal/results/${id}`);
  const note = "<img src=x onerror=alert(1)>";
  await review(page, { name: "Hacker H", wcpm: "100", note });
  await expect(page.getByTestId("review-note")).toHaveText(note);
  await expect(page.getByTestId("review-history").locator("img")).toHaveCount(0);

  // A fresh load renders the stored note on the server too.
  await page.reload();
  await expect(page.getByTestId("review-note")).toHaveText(note);
  expect(dialogs).toEqual([]);
});

test("invalid values are refused with field messages", async ({ page }) => {
  const { id } = seedFlagged();
  await withFreshClientIp(page);
  await page.goto(`/portal/results/${id}`);
  const form = page.getByRole("form", { name: "Review this result" });
  await form.getByLabel("Your name").fill("Ana");
  await form.getByLabel("WCPM (0-300)").fill("999");
  const save = form.getByRole("button", { name: "Save review" });
  await expect(save).toBeEnabled({ timeout: CAPTCHA_TIMEOUT });
  await save.click();
  await expect(form.getByRole("alert")).toHaveText("Please check the highlighted fields.");
  await expect(form.getByLabel("WCPM (0-300)")).toHaveAttribute("aria-invalid", "true");
  await expect(form).toContainText("Enter a number from 0 to 300.");
  await expect(page.getByTestId("review-status")).toContainText("Needs review");
});

test("pages carry a Content-Security-Policy with a nonce, and still hydrate", async ({ page }) => {
  const response = await page.goto("/portal");
  const policy = response?.headers()["content-security-policy"] ?? "";
  expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' /);
  expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/);
  // T6.4: the other security headers, on pages and on the API.
  const api = await page.request.get("/api/health");
  for (const headers of [response?.headers() ?? {}, api.headers()]) {
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toContain("microphone=(self)");
  }
  // The page's own inline scripts carry the nonce, so React Router hydrates: Search works.
  await page.getByLabel("Name or code").fill("nobody-has-this-name");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=nobody-has-this-name/);
  await expect(page.getByRole("main")).toContainText("No results match your search.");
});
