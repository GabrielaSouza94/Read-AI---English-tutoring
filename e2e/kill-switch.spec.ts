import { expect, test } from "@playwright/test";

import { executeLocalSql, loginAsAdmin, seedAdmin } from "./helpers";

/**
 * T5.3. The kill switch pauses every new test on the shared preview server, so this file runs in
 * its own project after the browser projects (playwright.config.ts). It always turns the switch
 * off again, even when a step fails.
 */
test.afterAll(() => {
  executeLocalSql("UPDATE usage_daily SET paused = 0;");
});

test("the admin pauses new tests: /start shows Demo paused; resuming restores it", async ({
  page,
}) => {
  await loginAsAdmin(page, await seedAdmin());
  await expect(page.getByTestId("kill-switch-state")).toHaveText("New tests are running.");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Pause new tests" }).click();
  await expect(page.getByTestId("kill-switch-state")).toContainText("New tests are paused");

  await page.goto("/start");
  await expect(page.getByRole("heading", { name: "Demo paused" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Demo paused. Please try again later.");

  await page.goto("/admin");
  await page.getByRole("button", { name: "Resume new tests" }).click();
  await expect(page.getByTestId("kill-switch-state")).toHaveText("New tests are running.");
  await page.goto("/start");
  await expect(page.getByRole("heading", { name: /Before you start|Welcome back/ })).toBeVisible();
});
