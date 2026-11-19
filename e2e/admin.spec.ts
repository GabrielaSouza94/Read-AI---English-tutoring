import { readFileSync } from "node:fs";

import { expect as baseExpect, test } from "@playwright/test";

import { executeLocalSql, loginAsAdmin, seedAdmin, type TestAdmin } from "./helpers";

/**
 * T5.2 and T5.3. An admin with a random email and password is written straight into the local D1
 * the preview server uses. The failed-login limit is tested in test/admin-auth.int.test.ts: the
 * browsers here share one IP, so each makes one failed login at most, and a success clears it.
 * The kill switch has its own file (kill-switch.spec.ts), run after everything else.
 */
// Every admin action is a form post, a redirect and a reload of the console; with all browsers
// running at once locally, that can take longer than the default 5 s.
const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ timeout: 60_000 });

let admin: TestAdmin;
let EMAIL = "";
let PASSWORD = "";

test.beforeAll(async () => {
  admin = await seedAdmin();
  ({ email: EMAIL, password: PASSWORD } = admin);
});

/** Every `/api/admin/*` route in app/routes.ts except login. */
const adminApiRoutes = () =>
  [...readFileSync("app/routes.ts", "utf8").matchAll(/route\("(api\/admin\/[^"]+)"/g)]
    .map((m) => `/${m[1]}`)
    .filter((path) => path !== "/api/admin/login");

test("every admin API route answers 401 without a session", async ({ request }) => {
  const routes = adminApiRoutes();
  expect(routes.length).toBeGreaterThan(0);
  for (const path of routes) {
    const response = await request.get(path.replace(/:\w+/g, "1"));
    expect(response.status(), path).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  }
});

test("a cross-origin POST is rejected", async ({ request, baseURL }) => {
  const evil = await request.post("/api/admin/login", {
    headers: { origin: "https://evil.example" },
    data: { email: EMAIL, password: PASSWORD },
  });
  expect(evil.status()).toBe(403);
  // The same request from the site's own origin works.
  const own = await request.post("/api/admin/login", {
    headers: { origin: new URL(baseURL ?? "").origin },
    data: { email: EMAIL, password: PASSWORD },
  });
  expect(own.status()).toBe(204);
  expect(own.headers()["set-cookie"]).toMatch(/HttpOnly; SameSite=Strict/);
});

test("log in on /admin, see the session, log out", async ({ page }) => {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Admin login" })).toBeVisible();

  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Wrong email or password.");

  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByTestId("admin-identity")).toContainText(`Signed in as ${EMAIL}`);
  const session = await page.request.get("/api/admin/session");
  expect(session.status()).toBe(200);
  expect(await session.json()).toEqual({ email: EMAIL });

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { name: "Admin login" })).toBeVisible();
  expect((await page.request.get("/api/admin/session")).status()).toBe(401);
});

/** A finished, flagged result with one review, both new, so they head the console's lists. */
function seedReviewed(): { resultId: number; reviewId: number; code: string } {
  const resultId = 700_000_000 + Math.floor(Math.random() * 99_000_000);
  const reviewId = resultId;
  const code = Array.from(
    { length: 4 },
    () => "ABCDEFGHJKMNPQRSTUVWXYZ"[Math.floor(Math.random() * 23)],
  ).join("");
  const participant = `e2e-admin-${resultId}`;
  const now = Date.now();
  executeLocalSql(
    `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
     VALUES ('${participant}', 'Moder M.', '${code}', 'b-${resultId}', 0, 'ip', 0, 9000000000000);
     INSERT INTO test_results (id, participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
       final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
     VALUES (${resultId}, '${participant}', 1, 'run-${resultId}', 120, 95, 90, 100, 95, 90, 'reviewed',
       '["wcpm_gap"]', ${now});
     INSERT INTO review_events (id, test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at)
     VALUES (${reviewId}, ${resultId}, 'Rev${code} R.', 0, '{"wcpm":120,"accuracy":95,"fluency":90}',
       '{"wcpm":100,"accuracy":95,"fluency":90}', 'Too fast.', 'ip', ${now});`,
  );
  return { resultId, reviewId, code };
}

test.describe("the console (T5.3)", () => {
  test("hide and unhide a result, then delete it", async ({ page }) => {
    const { resultId, code } = seedReviewed();
    await loginAsAdmin(page, admin);
    const row = page.getByTestId(`result-${resultId}`);
    await expect(row).toContainText(`Moder M. · ${code}`);

    await row.getByRole("button", { name: "Hide" }).click();
    await expect(page.getByRole("status")).toContainText("Hidden");
    await expect(row).toContainText("Hidden");
    await page.goto(`/portal?q=${code}`);
    await expect(page.getByRole("main")).toContainText("No results match your search.");
    expect((await page.request.get(`/api/results/${resultId}`)).status()).toBe(404);

    await page.goto("/admin");
    await row.getByRole("button", { name: "Unhide" }).click();
    await expect(page.getByRole("status")).toContainText("Shown again");
    await page.goto(`/portal?q=${code}`);
    await expect(page.getByRole("row").filter({ hasText: code })).toBeVisible();

    await page.goto("/admin");
    page.once("dialog", (dialog) => void dialog.accept());
    await row.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("status")).toHaveText("Result deleted.");
    await expect(row).toHaveCount(0);
  });

  test("trust a reviewer, then revert the review: the result goes back to Needs review", async ({
    page,
  }) => {
    const { resultId, reviewId } = seedReviewed();
    await loginAsAdmin(page, admin);
    const review = page.getByTestId(`review-${reviewId}`);

    await review.getByRole("button", { name: "Trust reviewer" }).click();
    await expect(page.getByRole("status")).toContainText("Reviewer trusted");
    await expect(review).toContainText("Trusted");

    page.once("dialog", (dialog) => void dialog.accept());
    await review.getByRole("button", { name: "Revert" }).click();
    await expect(page.getByRole("status")).toContainText("Review reverted");
    await expect(review).toContainText("Reverted");

    // The only review is reverted and the result was flagged: Needs review, with the AI scores.
    await page.goto(`/portal/results/${resultId}`);
    await expect(page.getByTestId("review-status")).toContainText("Needs review");
    await expect(page.getByTestId("review-history")).toContainText("Reverted by the admin");
  });

  test("the API runs the same actions, and refuses unknown ones", async ({ page, baseURL }) => {
    const { resultId } = seedReviewed();
    await loginAsAdmin(page, admin);
    const origin = new URL(baseURL ?? "").origin;
    const post = (data: object) =>
      page.request.post("/api/admin/actions", { headers: { origin }, data });
    expect(await (await post({ action: "hide", id: resultId })).json()).toEqual({
      outcome: "done",
    });
    expect(await (await post({ action: "hide", id: resultId })).json()).toEqual({
      outcome: "unchanged",
    });
    expect((await post({ action: "drop", id: resultId })).status()).toBe(400);
    expect((await post({ action: "delete", id: 9_999_999_999 })).status()).toBe(404);
    const overview = await page.request.get("/api/admin/overview");
    expect(await overview.json()).toMatchObject({ usage: { dailyCap: expect.any(Number) } });
  });
});
