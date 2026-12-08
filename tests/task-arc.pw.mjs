import { test, expect } from "playwright/test";

// Desktop Task Space with a mocked backend: a real pointer creates a task with
// a note, then removes it with "branch too" and reads why the branch stayed.
const shots = process.env.FLOW_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.route("http://127.0.0.1:19474/api/v1/settings/**", (route) => {
    const key = decodeURIComponent(route.request().url().split("/settings/")[1]);
    const value =
      key === "terminal-cwd"
        ? "D:/demo-project"
        : key === "task-notes:t1"
          ? "Fix the redirect loop after sign-in."
          : null;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ key, value }) });
  });
  await page.route("http://127.0.0.1:19474/api/v1/settings", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' })
  );
  await page.addInitScript(() => {
    const task = {
      id: "t1", repo: "D:/demo-project", name: "Login fix", slug: "login-fix",
      path: "D:/demo-project-tasks/login-fix", branch: "flow/task/login-fix",
      base: "abc", created_at: "2026-12-08T00:00:00Z", shared_deps: 0,
    };
    window.__calls = [];
    let tasks = [];
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        window.__calls.push([cmd, args]);
        if (cmd === "cmd_api_token") return "test-token";
        if (cmd === "cmd_api_port") return 19474;
        if (cmd === "cmd_vitals") return { cpu: 1, memUsedGb: 1, memTotalGb: 2, gpu: 0, vramGb: 0, aiTokens: 0, aiReplies: 0, projects: [] };
        if (cmd === "cmd_task_list") return window.__external ?? tasks;
        if (cmd === "cmd_task_create") { tasks = [{ ...task, name: args.name }]; return tasks[0]; }
        if (cmd === "cmd_task_status") return { id: "t1", branch: task.branch, ahead: 2, behind: 0, upstream: null, dirty: false, changed: [], changed_truncated: false, missing: false, error: null };
        if (cmd === "cmd_task_changes") return { files: [], truncated: false };
        if (cmd === "cmd_task_remove") {
          tasks = [];
          return { folder_removed: true, branch: task.branch, branch_outcome: { kind: "has_commits", count: 2 } };
        }
        return null;
      },
      transformCallback: () => 1,
    };
  });
  await page.goto("http://127.0.0.1:1420/");
});

test("a task made with a note opens on it; removing with branch too explains a kept branch", async ({ page }) => {
  await page.getByRole("button", { name: "NEW TASK" }).click();
  await page.getByLabel("Task name").click();
  await page.keyboard.type("Login fix");
  await page.getByLabel("Task note").click();
  await page.keyboard.type("Fix the redirect loop after sign-in.");
  if (shots) await page.screenshot({ path: `${shots}/desk-create.png` });
  await page.getByRole("button", { name: "Create" }).click();

  const create = await page.evaluate(() => window.__calls.find(([c]) => c === "cmd_task_create"));
  expect(create[1]).toMatchObject({ repo: "D:/demo-project", name: "Login fix", brief: "Fix the redirect loop after sign-in." });
  // Opens on the notes tab with the note the backend saved at creation.
  await expect(page.getByPlaceholder(/Scratch notes for this task/)).toHaveValue(
    "Fix the redirect loop after sign-in."
  );

  await page.getByTitle("Remove this task workspace").click();
  const branchBox = page.getByRole("checkbox", { name: /Remove branch/ });
  await expect(branchBox).not.toBeChecked();
  await branchBox.click();
  if (shots) await page.screenshot({ path: `${shots}/desk-remove.png` });
  await page.getByRole("button", { name: "Remove", exact: true }).click();

  await expect(page.getByRole("status")).toHaveText(/Branch kept: it has 2 saved changes of its own/);
  const remove = await page.evaluate(() => window.__calls.find(([c]) => c === "cmd_task_remove"));
  expect(remove[1]).toEqual({ id: "t1", force: false, deleteBranch: true });
  if (shots) await page.screenshot({ path: `${shots}/desk-notice.png` });
});

test("a task made elsewhere appears in the left bar with no Task Space window open", async ({ page }) => {
  // Boot finishes with no tasks and no Task Space window open.
  await expect(page.getByRole("button", { name: "NEW TASK" })).toBeVisible();
  await page.mouse.move(30, 400);
  await expect(page.getByText("No tasks yet").first()).toBeVisible();
  await page.mouse.move(700, 400);
  await page.keyboard.press("Escape");
  await expect(page.getByText("No tasks yet")).toHaveCount(0);

  // Then the tablet makes one; the desktop is not touched.
  await page.evaluate(() => {
    window.__external = [{
      id: "tab-1", repo: "D:/demo-project", name: "hello-world", slug: "hello-world",
      path: "D:/demo-project-tasks/hello-world", branch: "flow/task/hello-world",
      base: "abc", created_at: "2026-12-08T16:29:31Z", shared_deps: 0,
    }];
  });
  await page.waitForTimeout(9000);
  await page.mouse.move(30, 400);
  await expect(page.getByText("hello-world").first()).toBeVisible({ timeout: 3000 });
  if (shots) await page.screenshot({ path: `${shots}/spine-sync.png` });
});
