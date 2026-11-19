import { expect, test } from "@playwright/test";

import { executeLocalSql, passMicCheck, recordAndSubmit, startAsParticipant } from "./helpers";

/**
 * A flagged and a reviewed result, written straight into the local D1 the preview server uses
 * (the stub scorer never flags). Ids and codes are random, so runs do not collide.
 */
function seedResults(): { flagged: number; reviewed: number } {
  const base = 800_000_000 + Math.floor(Math.random() * 100_000_000);
  const code = () =>
    Array.from(
      { length: 4 },
      () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[Math.floor(Math.random() * 24)],
    ).join("");
  const participant = `e2e-${base}`;
  const metrics = (step: number) =>
    JSON.stringify({
      stepNumber: step,
      passed: true,
      flags: step === 2 ? ["accuracy_gap"] : [],
      deepgram: { wcpm: 120, accuracy: 95, fluency: 90, confidence: 0.95 },
      azure: { wcpm: 110, accuracy: 70, fluency: 88, completeness: 98, prosody: 80 },
    }).replaceAll("'", "''");
  const result = (id: number, status: string, flags: string) =>
    `INSERT INTO test_results (id, participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
       final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, agreement_score,
       ai_feedback_deepgram, ai_feedback_azure, finalized_at)
     VALUES (${id}, '${participant}', 1, 'run-${id}', 120, 95, 90, ${status === "reviewed" ? 100 : 120}, 95, 90,
       '${status}', '${flags}', 80, 'Coach DG note.', 'Coach AZ note.', 1794000000000);` +
    [1, 2, 3]
      .map(
        (step) =>
          `INSERT INTO test_step_result (test_results_id, sentence_id, step_type, attempts, metrics_json)
           VALUES (${id}, ${[102, 103, 105][step - 1]}, 'part', 1, '${metrics(step)}');`,
      )
      .join("");
  const sql =
    `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
     VALUES ('${participant}', 'Flag F.', '${code()}', 'browser-${base}', 0, 'ip', 0, 9000000000000);` +
    result(base, "needs_review", '["accuracy_gap"]') +
    result(base + 1, "reviewed", "[]") +
    `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at)
     VALUES (${base + 1}, 'Prof. Lima', 1, '{"wcpm":120,"accuracy":95,"fluency":90}',
       '{"wcpm":100,"accuracy":95,"fluency":90}', 'Read slower than scored.', 'ip', 1794100000000);`;
  executeLocalSql(sql);
  return { flagged: base, reviewed: base + 1 };
}

test.describe("result details (T4.2)", () => {
  let ids: { flagged: number; reviewed: number };
  test.beforeAll(() => {
    ids = seedResults();
  });

  test("a flagged result shows its reasons, both coaches and every part", async ({ page }) => {
    await page.goto(`/portal/results/${ids.flagged}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Flag F\. · [A-Z]{4}$/);
    await expect(page.getByTestId("review-status")).toContainText("Needs review");
    const flags = page.getByRole("region", { name: "Why this result was flagged" });
    await expect(flags).toContainText("The scorers disagree on accuracy");
    await expect(page.getByRole("main")).toContainText("Coach DG note.");
    await expect(page.getByRole("main")).toContainText("Coach AZ note.");

    const table = page.getByRole("table", { name: /Scores per part/ });
    await expect(table.getByRole("row")).toHaveCount(5); // 2 header rows + 3 parts
    await expect(table.getByRole("rowheader", { name: "Part 2" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Original text" })).toContainText("umbrella");
    await expect(page.getByRole("region", { name: "Review history" })).toContainText(
      "No reviews yet.",
    );
    // Not the participant's browser: no delete button.
    await expect(page.getByRole("button", { name: "Delete my result" })).toHaveCount(0);
  });

  test("a reviewed result shows the final scores and its history", async ({ page }) => {
    await page.goto(`/portal/results/${ids.reviewed}`);
    await expect(page.getByRole("heading", { name: "Final scores (reviewed)" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("AI scores: 120 WCPM");
    const history = page.getByTestId("review-history");
    await expect(history).toContainText("Prof. Lima");
    await expect(history).toContainText("Trusted");
    await expect(history).toContainText("WCPM 120 → 100");
    await expect(history).toContainText("Read slower than scored.");
  });

  test("an unknown result is not found, as page and as API", async ({ page, request }) => {
    await page.goto("/portal/results/999999999999");
    await expect(page.getByRole("heading", { name: "Result not found" })).toBeVisible();
    const api = await request.get("/api/results/999999999");
    expect(api.status()).toBe(404);
    const found = await request.get(`/api/results/${ids.flagged}`);
    expect(await found.json()).toMatchObject({ flagReasons: ["accuracy_gap"] });
    expect(await found.json()).not.toHaveProperty("browserId");
  });
});

test.describe("the participant's own entry", () => {
  test.skip(
    ({ browserName }) => browserName === "webkit",
    "WebKit in Playwright cannot capture audio",
  );

  test("the completion page's portal link opens it, with Delete my result", async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    await startAsParticipant(page);
    await page.goto("/assessment?testId=1");
    await passMicCheck(page);
    await page.getByRole("button", { name: "Begin the test" }).click();
    for (let part = 1; part <= 3; part++) {
      await expect(page.getByText(`Part ${part} of 3`)).toBeVisible();
      await recordAndSubmit(page);
    }
    await page.getByRole("link", { name: "See your result on the portal" }).click();
    await expect(page).toHaveURL(/\/portal\/results\/\d+$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Ana S\. · /);
    await expect(page.getByRole("table", { name: /Scores per part/ }).getByRole("row")).toHaveCount(
      5,
    );
    await expect(page.getByRole("button", { name: "Delete my result" })).toBeVisible();

    // Anyone else sees the same page without the button.
    const other = await browser.newPage();
    await other.goto(page.url());
    await expect(other.getByRole("heading", { level: 1 })).toHaveText(/^Ana S\. · /);
    await expect(other.getByRole("button", { name: "Delete my result" })).toHaveCount(0);
    await other.close();
  });
});
