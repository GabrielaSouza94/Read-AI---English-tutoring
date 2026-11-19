import { expect, test, type Page } from "@playwright/test";

import { passMicCheck, recordAndSubmit, startAsParticipant } from "./helpers";

/** Finishes test 1 with the stub scorer; returns the participant's code. */
async function finishTest1(page: Page, name: string): Promise<string> {
  await startAsParticipant(page, name);
  await page.goto("/assessment?testId=1");
  await passMicCheck(page);
  await page.getByRole("button", { name: "Begin the test" }).click();
  for (let part = 1; part <= 3; part++) {
    await expect(page.getByText(`Part ${part} of 3`)).toBeVisible();
    await recordAndSubmit(page);
  }
  await expect(page).toHaveURL(/\/assessment\/completed/);
  const identity = (await page.getByTestId("public-identity").textContent()) ?? "";
  return identity.split(" · ")[1];
}

/** Letters only (names may not contain digits), different on every run. */
const uniqueWord = (prefix: string) =>
  prefix +
  Date.now()
    .toString(36)
    .replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

/** Fills the search form, submits it and waits until the URL carries the new query. */
const search = async (page: Page, fields: { q?: string; test?: string }) => {
  if (fields.q !== undefined) await page.getByLabel("Name or code").fill(fields.q);
  const test = page.getByLabel("Test");
  if (fields.test !== undefined) await test.selectOption({ label: fields.test });
  const q = await page.getByLabel("Name or code").inputValue();
  const testId = await test.inputValue();
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL((url) => {
    const params = new URL(url).searchParams;
    return (params.get("q") ?? "") === q && (params.get("test") ?? "") === testId;
  });
};

test.describe("portal with a finished test", () => {
  test.skip(
    ({ browserName }) => browserName === "webkit",
    "WebKit in Playwright cannot capture audio",
  );

  test("search by name and by code; filter by test; the row links to its details", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    // A name unique to this run, so earlier runs' results in local D1 do not match.
    const unique = uniqueWord("Zed");
    const code = await finishTest1(page, `${unique} Portal`);

    await page.goto("/portal");
    await expect(page.getByRole("link", { name: "Completed" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await search(page, { q: code });
    await expect(page.getByRole("status")).toHaveText("1 result");
    const row = page.getByRole("row", { name: new RegExp(`${unique} P\\. · ${code}`) });
    await expect(row).toContainText("A2 · The Lost Umbrella");
    await expect(row).toContainText("150");
    await expect(row).toContainText("Auto");
    await expect(row.getByRole("link", { name: /View details/ })).toHaveAttribute(
      "href",
      /^\/portal\/results\/\d+$/,
    );

    await search(page, { q: unique });
    await expect(page.getByRole("status")).toHaveText("1 result");

    await search(page, { test: "B1 · A Market Morning" });
    await expect(page.getByRole("main")).toContainText("No results match your search.");
    await search(page, { test: "A2 · The Lost Umbrella" });
    await expect(page.getByRole("status")).toHaveText("1 result");

    await page.getByRole("link", { name: "Clear" }).click();
    await expect(page.getByLabel("Name or code")).toHaveValue("");
  });

  test("a deleted result is no longer found (T1.5)", async ({ page }) => {
    test.setTimeout(60_000);
    const code = await finishTest1(page, `${uniqueWord("Del")} Portal`);
    await page.getByRole("button", { name: "Delete my result" }).click();
    await page.getByRole("button", { name: "Delete for good" }).click();
    await expect(page.getByRole("heading", { name: "Your result was deleted" })).toBeVisible();

    await page.goto(`/portal?q=${code}`);
    await expect(page.getByRole("main")).toContainText("No results match your search.");
  });
});

test("tabs, empty search, and the loading state while a list loads", async ({ page }) => {
  await page.goto("/portal?tab=needs-review");
  await expect(page.getByRole("heading", { name: "Professor portal" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Needs review/ })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await search(page, { q: "nobody-has-this-name" });
  await expect(page.getByRole("main")).toContainText("No results match your search.");

  // Hold the next list's data so the loading state shows.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/portal\.data/, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("link", { name: "Active" }).click();
  await expect(page.getByTestId("portal-loading")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Loading…");
  release();
  await expect(page.getByTestId("portal-loading")).toBeHidden();
  await expect(page.getByRole("link", { name: "Active" })).toHaveAttribute("aria-current", "page");
});

test("CSV reports download from the portal and follow the test and group filters (T4.3)", async ({
  page,
}) => {
  await page.goto("/portal?test=1&group=eng-1&q=Ana");
  const attempts = page.getByRole("link", { name: "Attempts" });
  await expect(attempts).toHaveAttribute("href", "/api/export/attempts.csv?test=1&group=eng-1");
  await expect(page.getByRole("link", { name: "Final results" })).toHaveAttribute(
    "href",
    "/api/export/results.csv?test=1&group=eng-1",
  );

  await page.goto("/portal");
  for (const [name, header] of [
    ["Attempts", "Attempt ID,Participant,Test ID,"],
    ["Final results", "Participant,Test ID,Group Code,AI WCPM,"],
  ] as const) {
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name, exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^read-ai-(attempts|results)\.csv$/);
    const path = await file.path();
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(path, "utf8");
    expect(text.startsWith(`\uFEFF${header}`)).toBe(true);
    expect(text).not.toMatch(/ip_hash|browser_id/);
  }
});

test("the demo results show in Completed and Needs review, tagged Demo (T4.4)", async ({
  page,
}) => {
  // CI seeds them with `npm run db:seed:demo`.
  await page.goto("/portal?q=Hugo+T.");
  const hugo = page.getByRole("row").filter({ hasText: "Hugo T. · DM08" });
  await expect(hugo).toContainText("Demo");
  await expect(hugo).toContainText("Reviewed");

  await page.goto("/portal?tab=needs-review&q=DM06");
  const felipe = page.getByRole("row").filter({ hasText: "Felipe A." });
  await expect(felipe).toContainText("Demo");
  await expect(felipe).toContainText("The recording was hard to score");
  await felipe.getByRole("link").first().click();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toContainText("Felipe A. · DM06");
  await expect(heading).toContainText("Demo");
});
