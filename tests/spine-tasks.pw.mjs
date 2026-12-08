import { test, expect } from "playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd) => {
        if (cmd === "cmd_api_token") return "test-token";
        if (cmd === "cmd_api_port") return 19474;
        if (cmd === "cmd_vitals") {
          return {
            cpu: 18,
            memUsedGb: 12,
            memTotalGb: 32,
            gpu: 7,
            vramGb: 8,
            aiTokens: 12000,
            aiReplies: 4,
            projects: [],
          };
        }
        if (cmd === "cmd_load_settings") return { value: null };
        if (cmd === "cmd_save_settings") return null;
        return null;
      },
      transformCallback: () => 1,
    };
  });
  await page.goto("http://127.0.0.1:1420/");
});

test("NEW TASK opens the creator with the name field focused", async ({ page }) => {
  await page.getByRole("button", { name: "NEW TASK" }).click();

  await expect(page.getByText("Make your first task")).toBeVisible();
  await expect(page.getByLabel("Task name")).toBeFocused();
});
