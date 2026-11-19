import { expect, test } from "@playwright/test";

import { passMicCheck, recordAndSubmit, startAsParticipant } from "./helpers";

// Local and CI run with STUB_SCORER=true, so every attempt passes (Gate A). The recordings come
// from the fake microphones, which WebKit in Playwright does not have.
test.describe("reading parts", () => {
  test.skip(
    ({ browserName }) => browserName === "webkit",
    "WebKit in Playwright cannot capture audio",
  );

  test("Gate A: test 1 runs through its 3 parts to the completion page", async ({ page }) => {
    test.setTimeout(90_000);
    await startAsParticipant(page);
    await page.goto("/assessment?testId=1");
    await expect(page.getByRole("main")).toContainText("read in 3 parts, one after the other");
    await passMicCheck(page);
    await page.getByRole("button", { name: "Begin the test" }).click();

    const labels = [
      "Read part 1 aloud (2 sentences)",
      "Read part 2 aloud",
      "Read part 3 aloud (2 sentences)",
    ];
    for (const [i, label] of labels.entries()) {
      await expect(page.getByText(`Part ${i + 1} of 3`)).toBeVisible();
      await expect(page.getByRole("heading", { name: label })).toBeVisible();
      await expect(page.getByText("Attempt 1 of 3")).toBeVisible();
      await recordAndSubmit(page);
      if (i < labels.length - 1) {
        await expect(page.getByRole("status").first()).toHaveText(
          "Well done! On to the next step.",
        );
      }
    }
    // T2.5: the completion page, with the stub's fixed scores.
    await expect(page).toHaveURL(/\/assessment\/completed\?resultId=\d+$/);
    const resultId = new URL(page.url()).searchParams.get("resultId");
    const main = page.getByRole("main");
    const shown = async () => {
      await expect(page.getByRole("heading", { name: "You finished the test" })).toBeVisible();
      await expect(page.getByTestId("public-identity")).toHaveText(/^Ana S\. · [A-Z0-9]{4}$/);
      await expect(main).toContainText("150WCPM");
      await expect(main).toContainText("95/ 100");
      await expect(main).toContainText("92/ 100");
      await expect(main).toContainText("Stub scorer: no real scoring here.");
      return main.textContent();
    };
    const first = await shown();
    for (let reload = 0; reload < 5; reload++) {
      await page.reload();
      expect(await shown()).toBe(first);
    }
    // The portal entry for this result (the portal itself arrives in T4.x).
    await expect(page.getByRole("link", { name: "See your result on the portal" })).toHaveAttribute(
      "href",
      `/portal/results/${resultId}`,
    );

    // Back on the finished test's page: it goes to the same result.
    await page.goto("/assessment?testId=1");
    await expect(page).toHaveURL(`/assessment/completed?resultId=${resultId}`);
    await page.getByRole("link", { name: "Choose another test" }).click();
    await expect(page).toHaveURL(/\/tests$/);
  });

  test("Delete my result (T1.5): confirm, deleted, gone; another browser gets 403", async ({
    page,
    request,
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
    await expect(page).toHaveURL(/\/assessment\/completed\?resultId=\d+$/);
    const completedUrl = page.url();
    const resultId = new URL(completedUrl).searchParams.get("resultId");

    // Another browser (no cookie) may not delete it.
    const other = await request.delete(`/api/results/${resultId}`);
    expect(other.status()).toBe(403);
    expect(await other.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

    // "Keep it" closes the dialog and keeps the result.
    await page.getByRole("button", { name: "Delete my result" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete this result?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep it" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "You finished the test" })).toBeVisible();

    await page.getByRole("button", { name: "Delete my result" }).click();
    await dialog.getByRole("button", { name: "Delete for good" }).click();
    await expect(page.getByRole("heading", { name: "Your result was deleted" })).toBeVisible();

    // It was the participant's only result, so they are gone too: back to the start page.
    await page.goto(completedUrl);
    await expect(page).toHaveURL(/\/start$/);
  });

  test("another participant's result is not shown", async ({ page }) => {
    await startAsParticipant(page);
    await page.goto("/assessment/completed?resultId=999999");
    await expect(page.getByRole("heading", { name: "Result not available" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("This result does not exist.");
  });

  test("a reload on part 3 resumes part 3", async ({ page }) => {
    test.setTimeout(60_000);
    await startAsParticipant(page);
    await page.goto("/assessment?testId=1");
    await passMicCheck(page);
    await page.getByRole("button", { name: "Begin the test" }).click();
    for (let step = 1; step <= 2; step++) {
      await expect(page.getByText(`Part ${step} of 3`)).toBeVisible();
      await recordAndSubmit(page);
    }
    await expect(page.getByText("Part 3 of 3")).toBeVisible();
    const text = await page.getByTestId("step-text").textContent();

    await page.reload();
    await expect(page.getByText("Part 3 of 3")).toBeVisible();
    await expect(page.getByTestId("step-text")).toHaveText(text ?? "");
    await expect(
      page.getByRole("heading", { name: "Read part 3 aloud (2 sentences)" }),
    ).toBeVisible();
    // The microphone check passed earlier in this tab, so the recorder is ready.
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
  });
});

test("test 4 is read in 3 parts", async ({ page }) => {
  await startAsParticipant(page);
  await page.goto("/assessment?testId=4");
  await expect(page.getByRole("main")).toContainText("The story has 7 sentences");
  await expect(page.getByRole("main")).toContainText("read in 3 parts");
  await expect(page.getByRole("main")).toContainText("up to 2 tries per part");
});
