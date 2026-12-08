import { test, expect } from "playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve("src-tauri");
const pages = new Map([
  ["/head", ["head.html", "text/html; charset=utf-8"]],
  ["/head/xterm.js", ["head-assets/xterm.js", "text/javascript; charset=utf-8"]],
  ["/head/xterm.css", ["head-assets/xterm.css", "text/css; charset=utf-8"]],
  ["/head/addon-fit.js", ["head-assets/addon-fit.js", "text/javascript; charset=utf-8"]],
]);

let server;
let base;

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const entry = pages.get(url.pathname);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(path.join(root, entry[0]));
      res.writeHead(200, { "content-type": entry[1] }).end(body);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const task = { id: "task-1", name: "Test task", branch: "flow/task/test" };

async function openHead(page, { stateStatus = 200, tasks = [task] } = {}) {
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({
      status: stateStatus,
      contentType: stateStatus === 200 ? "application/json" : "text/plain",
      body: stateStatus === 200 ? JSON.stringify({ tasks }) : "This link has expired.",
    })
  );
  await page.goto(`${base}/head#t=test-token`);
}

async function chooseTask(page) {
  await page.getByRole("button", { name: /Test task/ }).click();
}

function closeSoon(ws, options) {
  setTimeout(() => ws.close(options), 40);
}

test("a second tab is refused while the first stays live", async ({ page, context }) => {
  let owner = null;
  const handle = (ws) => {
    if (owner) {
      closeSoon(ws, {
        code: 1013,
        reason: "This task is already open in another head terminal.",
      });
      return;
    }
    owner = ws;
  };

  await page.routeWebSocket("**/head/ws/terminal**", handle);
  await openHead(page);
  await chooseTask(page);
  await expect(page.locator("#status-text")).toHaveText("terminal live");

  const second = await context.newPage();
  await second.routeWebSocket("**/head/ws/terminal**", handle);
  await openHead(second);
  await chooseTask(second);

  await expect(second.locator("#status-text")).toHaveText("terminal ended");
  await expect(second.locator(".xterm-rows")).toContainText("already open");
  await expect(second.locator(".xterm-rows")).toContainText("another head terminal");
  await expect(page.locator("#status-text")).toHaveText("terminal live");
});

test("a failed terminal upgrade (missing task folder) shows the fallback", async ({ page }) => {
  let sockets = 0;
  await page.routeWebSocket("**/head/ws/terminal**", (ws) => {
    sockets += 1;
    // The backend refuses this upgrade with a 409. A browser cannot read the
    // response body of a failed upgrade, so the page sees a close with no reason.
    closeSoon(ws, { code: 1006 });
  });
  await openHead(page);
  await chooseTask(page);

  await expect(page.locator("#status-text")).toHaveText("terminal ended");
  await expect(page.locator(".xterm-rows")).toContainText("task may have closed");
  await expect(page.locator(".xterm-rows")).toContainText("Check the task in Flow");
  expect(sockets).toBe(1);
});

test("an empty task list explains how to make one and refreshes", async ({ page }) => {
  let tasks = [];
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tasks }),
    })
  );
  await page.goto(`${base}/head#t=test-token`);

  const empty = page.locator("#task-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("Make one above");
  await expect(empty).toContainText("NEW TASK");
  await expect(empty).toContainText("Create");
  await expect(page.locator("#start")).toBeVisible();
  await expect(page.locator("#start-title")).toHaveText("No tasks to open yet.");

  tasks = [task];
  await page.getByRole("button", { name: "Refresh task list" }).click();
  await expect(page.getByRole("button", { name: /Test task/ })).toBeVisible();
  await expect(empty).toBeHidden();
});

test("refresh closes a terminal whose task disappeared", async ({ page }) => {
  let tasks = [task];
  let closed = false;
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks }) })
  );
  await page.routeWebSocket("**/head/ws/terminal**", (ws) => {
    ws.onClose(() => { closed = true; });
  });
  await page.goto(`${base}/head#t=test-token`);
  await chooseTask(page);
  await expect(page.locator("#status-text")).toHaveText("terminal live");

  tasks = [];
  await page.getByRole("button", { name: "Refresh task list" }).click();
  await expect(page.locator("#task-empty")).toBeVisible();
  await expect(page.locator("#start-title")).toHaveText("No tasks to open yet.");
  await expect.poll(() => closed).toBe(true);
});

test("offline state replaces the creation steps", async ({ page }) => {
  await openHead(page, { stateStatus: 503 });

  await expect(page.locator("#task-empty-offline")).toBeVisible();
  await expect(page.locator("#task-empty-offline")).toContainText("Can't reach Flow");
  await expect(page.locator("#task-empty-online")).toBeHidden();
  await expect(page.locator("#start-title")).toHaveText("Flow is offline.");
});

test("an expired or missing link opens the link gate", async ({ page }) => {
  await openHead(page, { stateStatus: 401 });

  await expect(page.locator("#gate")).toBeVisible();
  await expect(page.locator("#gate-title")).toHaveText("This link has expired.");
  await expect(page.locator("#app")).toBeHidden();
  await expect(page.locator("#gate-copy")).toContainText("new head link");
});

test("an ended or expired terminal reconnects", async ({ page }) => {
  let sockets = 0;
  await page.routeWebSocket("**/head/ws/terminal**", (ws) => {
    sockets += 1;
    if (sockets === 1) {
      closeSoon(ws, { code: 1001 });
      return;
    }
    setTimeout(() => ws.send("reconnected\r\n"), 40);
  });
  await openHead(page);
  await chooseTask(page);

  await expect(page.locator("#status-text")).toHaveText("terminal ended");
  await page.getByRole("button", { name: "RECONNECT" }).click();
  await expect(page.locator("#status-text")).toHaveText("terminal live");
  await expect(page.locator(".xterm-rows")).toContainText("reconnected");
  expect(sockets).toBe(2);
});

test("a task made on the tablet opens with its note shown as plain text", async ({ page }) => {
  const note = "<b>Fix</b> the redirect loop";
  let tasks = [];
  let posted = null;
  let opened = false;
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks }) })
  );
  await page.route("**/remote/api/tasks", async (route) => {
    const req = route.request();
    posted = {
      method: req.method(),
      auth: req.headers()["authorization"],
      type: req.headers()["content-type"],
      body: JSON.parse(req.postData() || "{}"),
    };
    const made = { id: "tab-1", name: "From tablet", branch: "flow/task/from-tablet", brief: note };
    tasks = [made];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(made) });
  });
  await page.routeWebSocket("**/head/ws/terminal**", () => { opened = true; });
  await page.goto(`${base}/head#t=test-token`);

  const submit = page.getByRole("button", { name: "CREATE" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("Task name").click();
  await page.keyboard.type("From tablet");
  await page.getByLabel("Task note").click();
  await page.keyboard.type(note);
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.locator("#task-title")).toHaveText("From tablet");
  await expect(page.locator("#task-brief")).toHaveText(note);
  await expect(page.locator("#task-brief b")).toHaveCount(0);
  await expect(page.locator("#create-msg")).toContainText("Made");
  await expect(page.getByLabel("Task name")).toHaveValue("");
  await expect.poll(() => opened).toBe(true);
  expect(posted).toEqual({
    method: "POST",
    auth: "Bearer test-token",
    type: "application/json",
    body: { name: "From tablet", brief: note },
  });
});

test("a refused tablet create keeps the typing and says why", async ({ page }) => {
  await openHead(page, { tasks: [] });
  await page.route("**/remote/api/tasks", (route) =>
    route.fulfill({
      status: 400,
      contentType: "text/plain",
      body: "A task with that name is already registered — remove it first.",
    })
  );
  await page.getByLabel("Task name").fill("Login fix");
  await page.getByRole("button", { name: "CREATE" }).click();

  await expect(page.locator("#create-msg")).toHaveClass(/error/);
  await expect(page.locator("#create-msg")).toContainText("already registered");
  await expect(page.getByLabel("Task name")).toHaveValue("Login fix");
  await expect(page.getByRole("button", { name: "CREATE" })).toBeEnabled();
});

test("a night job added on the tablet joins Tonight and shows its state", async ({ page }) => {
  let jobs = [];
  let posted = null;
  const tonight = () => ({ jobs, projects: ["HANATRA FLOW", "TENANT"], maxJobs: 3, startHour: 1 });
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [], tonight: tonight() }) })
  );
  await page.route("**/remote/api/night", async (route) => {
    posted = JSON.parse(route.request().postData() || "{}");
    const made = { id: "n1", project: posted.project, task: posted.task, status: "waiting" };
    jobs = [made];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(made) });
  });
  await page.goto(`${base}/head#t=test-token`);

  const add = page.getByRole("button", { name: "ADD TO TONIGHT" });
  await expect(add).toBeDisabled();
  await page.getByLabel("Project").selectOption("TENANT");
  await page.getByLabel("Night job").fill("Add a test for the save button.");
  await page.getByLabel("What done looks like").fill("The test passes.");
  await add.click();

  await expect(page.locator("#night-list")).toContainText("Add a test for the save button.");
  await expect(page.locator("#night-list")).toContainText("Waiting for tonight");
  await expect(page.getByLabel("Night job")).toHaveValue("");
  expect(posted).toEqual({ project: "TENANT", task: "Add a test for the save button.", done: "The test passes." });
});

test("a full night says so and won't take a fourth job", async ({ page }) => {
  const jobs = [1, 2, 3].map((i) => ({ id: `n${i}`, project: "TENANT", task: `job ${i}`, status: "waiting" }));
  await page.route("**/remote/api/state", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tasks: [], tonight: { jobs, projects: ["TENANT"], maxJobs: 3, startHour: 1 } }),
    })
  );
  await page.goto(`${base}/head#t=test-token`);
  await page.getByLabel("Night job").fill("one more");
  await expect(page.getByRole("button", { name: "TONIGHT IS FULL" })).toBeDisabled();
});
