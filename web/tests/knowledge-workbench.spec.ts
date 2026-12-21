import {
  expect,
  request,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "./uiFixture";
import { E2E_API_KEY } from "./authFixture";

const API_URL = "http://127.0.0.1:8000/api/v1/";

async function authenticateBrowser(page: Page) {
  const response = await page.request.post("/api/v1/auth/local-session", {
    data: { api_key: E2E_API_KEY },
    headers: { Origin: "http://127.0.0.1:5173" },
  });
  expect(response.ok()).toBeTruthy();
}

function authenticatedApi() {
  return request.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: { Authorization: `Bearer ${E2E_API_KEY}` },
  });
}

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json() as Promise<T>;
}

interface KnowledgeFixture {
  api: APIRequestContext;
  project: { id: number; name: string };
  root: { id: number; title: string };
  child: { id: number; title: string };
  stale: { id: number; title: string };
  archived: { id: number; title: string };
  proposal: { id: number };
}

async function seedKnowledge(): Promise<KnowledgeFixture> {
  const api = await authenticatedApi();
  const suffix = Date.now();
  const project = await json<{ id: number; name: string }>(
    await api.post("projects", {
      data: {
        name: `Knowledge workbench ${suffix}`,
        description: "Trace decisions to verified release evidence.",
      },
    }),
  );
  const root = await json<{ id: number; title: string }>(
    await api.post(`projects/${project.id}/knowledge`, {
      data: {
        title: `Release proof ${suffix}`,
        node_type: "RAW",
        content:
          "Release proof starts with verified health, accessibility, and end-to-end evidence.",
        source_refs: ["https://example.com/release-proof"],
      },
    }),
  );
  const child = await json<{ id: number; title: string }>(
    await api.post(`projects/${project.id}/knowledge`, {
      data: {
        title: `Human review policy ${suffix}`,
        node_type: "SUMMARY",
        parent_id: root.id,
        content:
          "Human review is required before durable agent knowledge changes.",
        source_refs: [
          `node:${root.id}`,
          "docs/review-policy.md",
          "node:999999",
        ],
      },
    }),
  );
  const stale = await json<{ id: number; title: string }>(
    await api.post(`projects/${project.id}/knowledge`, {
      data: {
        title: `Superseded release note ${suffix}`,
        node_type: "PRD",
        content: "Historical requirement retained for provenance.",
      },
    }),
  );
  expect(
    (
      await api.patch(`knowledge/${stale.id}`, {
        data: { status: "STALE" },
      })
    ).ok(),
  ).toBeTruthy();
  const archived = await json<{ id: number; title: string }>(
    await api.post(`projects/${project.id}/knowledge`, {
      data: {
        title: `Archived architecture ${suffix}`,
        node_type: "TDD",
        content: "Archived technical direction.",
      },
    }),
  );
  expect(
    (
      await api.patch(`knowledge/${archived.id}`, {
        data: { status: "ARCHIVED" },
      })
    ).ok(),
  ).toBeTruthy();
  const proposal = await json<{ id: number }>(
    await api.post(`knowledge/${child.id}/proposals`, {
      data: {
        proposed_changes: {
          title: `Human-reviewed policy ${suffix}`,
          content: "Human review remains explicit and accountable.",
        },
        rationale: "Clarify who owns the durable decision.",
      },
    }),
  );
  return { api, project, root, child, stale, archived, proposal };
}

async function openKnowledge(page: Page, fixture: KnowledgeFixture) {
  await authenticateBrowser(page);
  await page.goto("/app");
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page
      .getByRole("button", { name: "Open workspace navigation" })
      .click();
  }
  await page
    .getByRole("button", { name: fixture.project.name, exact: true })
    .click();
  await page
    .getByRole("button", {
      name:
        (page.viewportSize()?.width ?? 1280) < 768
          ? "Knowledge"
          : /^Knowledge Plan and review evidence/,
      exact: (page.viewportSize()?.width ?? 1280) < 768,
    })
    .click();
  await expect(
    page.getByRole("heading", { name: "Knowledge workbench" }),
  ).toBeVisible();
}

test("Knowledge workbench preserves provenance, history, review, and mutations", async ({
  page,
}) => {
  const fixture = await seedKnowledge();
  await openKnowledge(page, fixture);

  await expect(page.getByText(fixture.stale.title)).toBeVisible();
  await expect(page.getByText(fixture.archived.title)).toBeVisible();
  await expect(page.getByLabel("1 Stale nodes")).toBeVisible();
  await expect(page.getByLabel("1 Archived nodes")).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Collapse ${fixture.root.title}` }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Add child under ${fixture.root.title}` }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Root node" }).click();
  const createRoot = page.getByRole("form", {
    name: "Create root knowledge node",
  });
  await createRoot.getByLabel("Node title").fill("Temporary review checkpoint");
  await createRoot.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(
    "Temporary review checkpoint",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("region", { name: "Knowledge node review" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("Temporary review checkpoint")).toHaveCount(0);

  await page.getByText(fixture.child.title, { exact: true }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(fixture.child.title);
  await expect(page.getByRole("link", { name: /example.com/ })).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: `Open referenced node ${fixture.root.title}`,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Missing referenced node 999999" }),
  ).toBeVisible();
  await expect(page.getByText("Proposed by AGENT")).toBeVisible();
  await expect(
    page.getByText("Clarify who owns the durable decision."),
  ).toBeVisible();
  await expect(page.getByText(/Human-reviewed policy/)).toBeVisible();
  await page.getByRole("button", { name: "Reject proposal" }).click();
  await expect(page.getByText("No pending proposals.")).toBeVisible();
  const nextProposal = await fixture.api.post(
    `knowledge/${fixture.child.id}/proposals`,
    {
      data: {
        proposed_changes: {
          content: "Human review accepted this accountable update.",
        },
        rationale: "Exercise live proposal review.",
      },
    },
  );
  expect(nextProposal.ok()).toBeTruthy();
  await expect(page.getByText("Exercise live proposal review.")).toBeVisible({
    timeout: 1_000,
  });
  await page.getByRole("button", { name: "Accept as human review" }).click();
  await expect(page.getByLabel("Node content")).toHaveValue(
    "Human review accepted this accountable update.",
  );

  await page.getByLabel("Node title").fill(`${fixture.child.title} updated`);
  await page
    .getByLabel("Node content")
    .fill("Human-reviewed knowledge keeps exact source references.");
  await page
    .getByLabel("Source references")
    .fill(
      [
        `node:${fixture.root.id}`,
        "https://example.com/release-proof",
        "docs/review-policy.md",
      ].join("\n"),
    );
  await expect(page.getByText("Unsaved draft")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "https://example.com/release-proof" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(page.getByText("Unsaved draft")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "https://example.com/release-proof" }),
  ).toHaveAttribute("rel", /noopener/);

  const statusSelect = page.getByRole("combobox", {
    name: "Knowledge status",
  });
  await statusSelect.click();
  await page.getByRole("option", { name: "Stale" }).click();
  await expect(statusSelect).toContainText("Stale");
  await expect(page.getByLabel("2 Stale nodes")).toBeVisible();

  await page
    .getByLabel("Correction details")
    .fill("Verify this policy against the latest production review flow.");
  await page.getByRole("button", { name: "Request update" }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(
    `Correction request: ${fixture.child.title} updated`,
  );

  await page
    .getByLabel("What context are you trying to load?")
    .fill("release proof human review");
  await page.getByRole("button", { name: "Find trail" }).click();
  await expect(
    page.getByText("Matched:", { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save checkpoint" }).click();
  await expect(page.getByText(/Checkpoint #\d+ created with/)).toBeVisible();

  const separator = page.getByRole("separator", {
    name: "Resize knowledge map",
  });
  await separator.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      page.evaluate(`localStorage.getItem("taskable.knowledge.treeWidth")`),
    )
    .toBe("336");
});

test("Knowledge workbench preserves a dirty draft across a remote update", async ({
  page,
}) => {
  const fixture = await seedKnowledge();
  await openKnowledge(page, fixture);
  await page.getByText(fixture.child.title, { exact: true }).click();

  await page
    .getByLabel("Node content")
    .fill("Local draft that must not be overwritten.");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByText(fixture.root.title, { exact: true }).click();
  await expect(page.getByLabel("Node content")).toHaveValue(
    "Local draft that must not be overwritten.",
  );
  const remote = await fixture.api.patch(`knowledge/${fixture.child.id}`, {
    data: { content: "Remote content from another worker." },
  });
  expect(remote.ok()).toBeTruthy();

  await expect(page.getByText("Remote update available")).toBeVisible({
    timeout: 1_000,
  });
  await expect(page.getByLabel("Node content")).toHaveValue(
    "Local draft that must not be overwritten.",
  );
  await expect(
    page.getByRole("button", { name: "Save", exact: true }).last(),
  ).toBeDisabled();

  await page.getByRole("button", { name: "Load remote version" }).click();
  await expect(page.getByLabel("Node content")).toHaveValue(
    "Remote content from another worker.",
  );
  await expect(page.getByText("Remote update available")).toHaveCount(0);

  const deletion = await fixture.api.delete(`knowledge/${fixture.child.id}`);
  expect(deletion.ok()).toBeTruthy();
  await expect(page.getByText("This node was deleted remotely")).toBeVisible({
    timeout: 1_000,
  });
  await expect(page.getByLabel("Node content")).toHaveValue(
    "Remote content from another worker.",
  );
});

test("Knowledge workbench drills from map to a full-width node at 360px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const fixture = await seedKnowledge();
  await openKnowledge(page, fixture);

  await expect(
    page.getByRole("list", { name: "Knowledge hierarchy" }),
  ).toBeVisible();
  await page.getByText(fixture.root.title, { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Back to knowledge map" }),
  ).toBeVisible();
  await expect(page.getByLabel("Node title")).toHaveValue(fixture.root.title);
  const dimensions = (await page.evaluate(
    `({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    })`,
  )) as { scrollWidth: number; clientWidth: number };
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);

  await page.getByRole("button", { name: "Back to knowledge map" }).click();
  await expect(
    page.getByRole("list", { name: "Knowledge hierarchy" }),
  ).toBeVisible();
  await expect(
    page.getByRole("separator", { name: "Resize knowledge map" }),
  ).toHaveCount(0);
});

test("long titles fit the map at 1024px and a short mobile editor scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const fixture = await seedKnowledge();
  const title =
    "Mobile onboarding and accessibility review for the September release " +
    "x".repeat(55);
  const updated = await fixture.api.patch(`knowledge/${fixture.root.id}`, {
    data: { title, content: "Review rollout feedback.\n".repeat(120) },
  });
  expect(updated.ok()).toBeTruthy();
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/knowledge")) {
      reads.push(request.url());
    }
  });
  await openKnowledge(page, fixture);
  const label = page.getByText(title, { exact: true });
  await expect(label).toBeVisible();
  expect(
    await label.evaluate((node) => {
      const map = node.closest("aside")!.getBoundingClientRect();
      const title = node.getBoundingClientRect();
      return (
        title.right <= map.right &&
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight
      );
    }),
  ).toBe(true);
  expect(reads).toHaveLength(1);
  expect(reads[0]).toContain("outline=true");

  await page.setViewportSize({ width: 360, height: 640 });
  await expect(
    page.getByRole("separator", { name: "Resize knowledge map" }),
  ).toHaveCount(0);
  await label.click();
  const editor = page.getByRole("region", { name: "Node editor" });
  const detailTitle = editor.getByLabel("Node title");
  await expect(detailTitle).toHaveValue(title);
  const fits = () => detailTitle.evaluate((field) =>
    field.scrollWidth <= field.clientWidth &&
    field.scrollHeight <= field.clientHeight &&
    field.clientHeight > 44,
  );
  await expect.poll(fits).toBe(true);
  await detailTitle.fill(title + "\nextra words");
  await detailTitle.press("Enter");
  await expect(detailTitle).toHaveValue(title + " extra words");
  await expect.poll(fits).toBe(true);
  await detailTitle.fill(title);
  const content = page.getByLabel("Node content");
  await expect(content).toBeInViewport();
  const before = await content.boundingBox();
  await page.mouse.move(175, 512);
  await page.mouse.wheel(0, 480);
  await expect
    .poll(async () => (await content.boundingBox())!.y)
    .toBeLessThan(before!.y - 100);
  expect(
    await editor.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  const details = reads
    .map((url) => new URL(url))
    .filter((url) => url.pathname.endsWith(`/knowledge/${fixture.root.id}`));
  expect(details).toHaveLength(1);
  expect(details[0].searchParams.get("project_id")).toBe(
    String(fixture.project.id),
  );
  await content.fill("Keep my draft when resizing.");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(
    page.getByRole("separator", { name: "Resize knowledge map" }),
  ).toBeVisible();
  await expect(content).toHaveValue("Keep my draft when resizing.");
  await fixture.api.dispose();
});

test("context search keeps its width for a second trail at 360px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const fixture = await seedKnowledge();
  await openKnowledge(page, fixture);
  const search = page.getByLabel("What context are you trying to load?");
  const find = page.getByRole("button", { name: "Find trail" });
  await search.fill("Release proof");
  const initialWidth = (await search.boundingBox())!.width;
  await find.click();
  await expect(page.getByLabel("Node title")).toHaveValue(fixture.root.title);
  await page.getByRole("button", { name: "Back to knowledge map" }).click();
  await expect(
    page.getByRole("button", { name: "Save checkpoint" }),
  ).toBeInViewport();
  await expect(search).toBeInViewport();
  const width = (await search.boundingBox())!.width;
  expect(width).toBeGreaterThanOrEqual(240);
  // The trail can introduce a vertical scrollbar, not a second input column.
  expect(width).toBeGreaterThanOrEqual(initialWidth - 20);
  expect(
    await search.evaluate((field) => {
      const form = field.closest("form")!;
      return form.scrollWidth <= form.clientWidth;
    }),
  ).toBe(true);
  await search.fill("Human review policy");
  await find.click();
  await expect(page.getByLabel("Node title")).toHaveValue(fixture.child.title);
  await fixture.api.dispose();
});

// Dispatch events explicitly so the real server cannot refresh the page
// before a held response is released or between events in the same task.
async function openControlledEditor(page: Page) {
  await page.addInitScript(`
    window.EventSource = class extends EventTarget {
      constructor() {
        super();
        window.emitNodeEvents = (projectId, ids, action = "KNOWLEDGE_NODE_UPDATED") => {
          for (const id of ids) {
            this.onmessage(new MessageEvent("message", {
              data: JSON.stringify({
                action,
                entity: "knowledge_node",
                entity_id: id,
                parent_id: projectId,
                project_id: projectId,
              })
            }));
          }
        };
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("ready", {
          data: JSON.stringify({action: "SYNC_REQUIRED", entity: "project", entity_id: 0})
        })));
      }
      close() {}
    };
  `);
  const fixture = await seedKnowledge();
  await openKnowledge(page, fixture);
  await page.getByText(fixture.child.title, { exact: true }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(fixture.child.title);
  await fixture.api.dispose();
  const detail = (url: URL) =>
    url.pathname === `/api/v1/knowledge/${fixture.child.id}`;
  const emit = (...ids: number[]) =>
    page.evaluate(
      `window.emitNodeEvents(${fixture.project.id}, ${JSON.stringify(ids)})`,
    );
  return {
    ...fixture,
    detail,
    emit,
    content: page.getByLabel("Node content"),
    saves: page.getByRole("button", { name: "Save", exact: true }),
  };
}

async function holdPatch(page: Page, detail: (url: URL) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = page.waitForRequest(
    (request) => request.method() === "PATCH" && detail(new URL(request.url())),
  );
  await page.route(detail, async (route) => {
    if (route.request().method() === "PATCH") await gate;
    await route.continue();
  });
  return { started, release };
}

test("a late status PATCH cannot replace the next node's draft", async ({
  page,
}) => {
  const { detail, root, content, project } = await openControlledEditor(page);
  const patch = await holdPatch(page, detail);
  await page.getByRole("combobox", { name: "Knowledge status" }).click();
  await page.getByRole("option", { name: "Stale" }).click();
  await patch.started;
  await page.getByText(root.title, { exact: true }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(root.title);
  await content.fill("A draft on the newly selected node.");
  const oldReads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && detail(new URL(request.url()))) {
      oldReads.push(request.url());
    }
  });
  patch.release();
  await expect(page.getByLabel("2 Stale nodes")).toBeVisible();
  expect(oldReads).toEqual([]);
  await expect(content).toHaveValue("A draft on the newly selected node.");
  const url = new URL((await patch.started).url());
  expect(url.searchParams.get("project_id")).toBe(String(project.id));
});

test("a failed detail refresh blocks saving until the remote change is resolved", async ({
  page,
}) => {
  const { detail, child, content, emit, saves } =
    await openControlledEditor(page);
  await content.fill("Unsent work");
  const api = await authenticatedApi();
  expect(
    (
      await api.patch(`knowledge/${child.id}`, {
        data: { content: "A newer revision", title: "New map title" },
      })
    ).ok(),
  ).toBeTruthy();
  await api.dispose();
  await page.route(detail, (route) =>
    route.fulfill({ status: 503, json: { detail: "Detail unavailable" } }),
  );
  await emit(child.id);
  await expect(page.getByText("New map title", { exact: true })).toBeVisible();
  const retry = page.getByRole("button", { name: /Retry/i }).first();
  await expect(retry).toBeVisible();
  await expect(content).toHaveValue("Unsent work");
  await expect(saves.first()).toBeDisabled();
  await expect(saves.last()).toBeDisabled();
  await page.unroute(detail);
  await retry.click();
  await expect(page.getByText("Remote update available")).toBeVisible();
  await expect(content).toHaveValue("Unsent work");
});

test("a deleted draft stays recoverable and unsavable when the next map refresh fails", async ({
  page,
}) => {
  const { child, root, project, content, emit, saves } =
    await openControlledEditor(page);
  await content.fill("Recover this draft");
  const api = await authenticatedApi();
  expect((await api.delete(`knowledge/${child.id}`)).ok()).toBeTruthy();
  await api.dispose();
  await emit(child.id);
  const warning = page.getByText("This node was deleted remotely");
  await expect(warning).toBeVisible();
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${project.id}/knowledge`,
    (route) =>
      route.fulfill({ status: 503, json: { detail: "Map unavailable" } }),
  );
  await emit(root.id);
  await expect(page.getByText("Map unavailable")).toBeVisible();
  await expect(warning).toBeVisible();
  await expect(content).toHaveValue("Recover this draft");
  await expect(saves.first()).toBeDisabled();
  await expect(saves.last()).toBeDisabled();
});

test("typing during a save preserves the later draft and updates the revert baseline", async ({
  page,
}) => {
  const { detail, content, saves } = await openControlledEditor(page);
  const patch = await holdPatch(page, detail);
  await content.fill("Submitted version");
  await saves.last().click();
  await patch.started;
  await content.fill("Still typing after Save");
  patch.release();
  await expect(page.getByText("Saving…")).toHaveCount(0);
  await expect(saves.last()).toBeEnabled();
  await expect(content).toHaveValue("Still typing after Save");
  await page.getByRole("button", { name: "Revert" }).click();
  await expect(content).toHaveValue("Submitted version");
});

test("batched changes to two nodes refresh the selected detail even when its event was first", async ({
  page,
}) => {
  const { child, root, content, emit } = await openControlledEditor(page);
  const api = await authenticatedApi();
  expect(
    (
      await api.patch(`knowledge/${child.id}`, {
        data: { content: "First event, selected node" },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await api.patch(`knowledge/${root.id}`, {
        data: { title: "Second event, different node" },
      })
    ).ok(),
  ).toBeTruthy();
  await api.dispose();
  await emit(child.id, root.id);
  await expect(
    page.getByText("Second event, different node", { exact: true }).first(),
  ).toBeVisible();
  await expect(content).toHaveValue("First event, selected node");
});

test("a detail response from another project is not displayed or editable", async ({
  page,
}) => {
  const { root, project, content } = await openControlledEditor(page);
  await page.route(
    (url) => url.pathname === `/api/v1/knowledge/${root.id}`,
    async (route) => {
      const response = await route.fetch();
      const node = await response.json();
      await route.fulfill({
        json: { ...node, project_id: project.id + 1, content: "Wrong project" },
      });
    },
  );
  await page.getByText(root.title, { exact: true }).first().click();
  const review = page.getByRole("region", { name: "Knowledge node review" });
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(content).toHaveCount(0);
});

test("an unseen revision rejects stale Save and retains the draft for explicit resolution", async ({
  page,
}) => {
  const { content, child, saves, detail } = await openControlledEditor(page);
  await content.fill("Unsent local draft");
  const api = await authenticatedApi();
  const remote = await api.patch(`knowledge/${child.id}`, {
    data: { content: "Committed elsewhere" },
  });
  expect(remote.ok()).toBeTruthy();
  const rejected = page.waitForResponse(
    (response) =>
      detail(new URL(response.url())) &&
      response.request().method() === "PATCH",
  );
  await saves.last().click();
  expect((await rejected).status()).toBe(409);
  await expect(page.getByText("Remote update available")).toBeVisible();
  await expect(content).toHaveValue("Unsent local draft");
  expect((await (await api.get(`knowledge/${child.id}`)).json()).content).toBe(
    "Committed elsewhere",
  );
  await page.getByRole("button", { name: "Keep draft and overwrite" }).click();
  await saves.last().click();
  await expect(page.getByText("Unsaved draft")).toHaveCount(0);
  expect((await (await api.get(`knowledge/${child.id}`)).json()).content).toBe(
    "Unsent local draft",
  );
  await api.dispose();
});

test("a status update serializes writes without replacing a local draft", async ({
  page,
}) => {
  const { content, saves, detail } = await openControlledEditor(page);
  await content.fill("Continue after status change");
  const patch = await holdPatch(page, detail);
  const status = page.getByRole("combobox", { name: "Knowledge status" });
  await status.click();
  await page.getByRole("option", { name: "Stale" }).click();
  await patch.started;
  await expect(saves.last()).toBeDisabled();
  patch.release();
  await expect(status).toContainText("Stale");
  await expect(saves.last()).toBeEnabled();
  await expect(content).toHaveValue("Continue after status change");
  await saves.last().click();
  await expect(page.getByText("Unsaved draft")).toHaveCount(0);
  await expect(content).toHaveValue("Continue after status change");
});

test("delayed context trail does not navigate away from a new draft", async ({
  page,
}) => {
  const { content, project, child } = await openControlledEditor(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const trail = (url: URL) =>
    url.pathname === `/api/v1/projects/${project.id}/knowledge/context-trail`;
  await page.route(trail, async (route) => {
    await gate;
    await route.continue();
  });
  await page
    .getByLabel("What context are you trying to load?")
    .fill("Release proof");
  const started = page.waitForRequest((request) =>
    trail(new URL(request.url())),
  );
  await page.getByRole("button", { name: "Find trail" }).click();
  await started;
  await content.fill("Typed while loading the trail");
  release();
  await expect(
    page.getByRole("button", { name: "Save checkpoint" }),
  ).toBeVisible();
  await expect(page.getByLabel("Node title")).toHaveValue(child.title);
  await expect(content).toHaveValue("Typed while loading the trail");
});

test("a stale delete cannot discard another edit or the local draft", async ({
  page,
}) => {
  const { content, child, detail } = await openControlledEditor(page);
  await content.fill("Recoverable draft");
  const api = await authenticatedApi();
  const remote = await api.patch(`knowledge/${child.id}`, {
    data: { content: "Later version" },
  });
  expect(remote.ok()).toBeTruthy();
  const rejected = page.waitForResponse(
    (response) =>
      detail(new URL(response.url())) &&
      response.request().method() === "DELETE",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await expect(page.getByText("Remote update available")).toBeVisible();
  await expect(content).toHaveValue("Recoverable draft");
  expect((await (await api.get(`knowledge/${child.id}`)).json()).content).toBe(
    "Later version",
  );
  await api.dispose();
});

test("a reused ID requires deliberately opening the replacement, never overwriting it", async ({
  page,
}) => {
  const { content, child, project, emit, detail } =
    await openControlledEditor(page);
  await content.fill("Draft for the original");
  const outline = (url: URL) =>
    url.pathname === `/api/v1/projects/${project.id}/knowledge`;
  const replacement = {
    title: "Replacement title",
    created_at: "2099-01-01T00:00:00",
    updated_at: "2099-01-01T00:00:01",
  };
  await page.route(detail, async (route) => {
    const original = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...original, ...replacement, content: "Other content" },
    });
  });
  await page.route(outline, async (route) => {
    const original = await (await route.fetch()).json();
    await route.fulfill({
      json: original.map((item: { id: number }) =>
        item.id === child.id ? { ...item, ...replacement } : item,
      ),
    });
  });
  await emit(child.id);
  const target = page.getByText(replacement.title, { exact: true }).first();
  await expect(target).toBeVisible();
  await expect(page.getByText("This node was deleted remotely")).toBeVisible({
    timeout: 3000,
  });
  await expect(page.getByText("Keep draft and overwrite")).toHaveCount(0);
  await expect(content).toHaveValue("Draft for the original");
  page.once("dialog", (dialog) => dialog.dismiss());
  await target.click();
  await expect(content).toHaveValue("Draft for the original");
  page.once("dialog", (dialog) => dialog.accept());
  await target.click();
  await expect(content).toHaveValue("Other content");
});

test("an unsent correction also guards node navigation", async ({ page }) => {
  const { root } = await openControlledEditor(page);
  const correction = page.getByLabel("Correction details");
  await correction.fill("Important correction");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByText(root.title, { exact: true }).first().click();
  await expect(correction).toHaveValue("Important correction", {
    timeout: 2000,
  });
  await page.getByRole("button", { name: "Request update" }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(
    /^Correction request:/,
  );
  // The new correction can be selected before the map has its creation
  // timestamp. Selecting it again once visible must not remount the editor.
  const body = page.getByLabel("Node content");
  await body.fill("Still editing the same correction");
  const label = await page.getByLabel("Node title").inputValue();
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  const sameNode = page.getByText(label, { exact: true }).first();
  if (!(await sameNode.isVisible()))
    await page
      .getByRole("button", { name: /expand human review policy/i })
      .click();
  await sameNode.click();
  expect(dialogs).toEqual([]);
  await expect(body).toHaveValue("Still editing the same correction");
});

test("a late correction response cannot clear the next node's draft guard", async ({
  page,
}) => {
  const { root, child, project, content } = await openControlledEditor(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const list = (url: URL) =>
    url.pathname === `/api/v1/projects/${project.id}/knowledge`;
  await page.route(list, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  await page.getByLabel("Correction details").fill("Before navigation");
  const started = page.waitForRequest(
    (req) => req.method() === "POST" && list(new URL(req.url())),
  );
  await page.getByRole("button", { name: "Request update" }).click();
  const submission = await started;
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText(root.title, { exact: true }).first().click();
  await expect(page.getByLabel("Node title")).toHaveValue(root.title);
  await content.fill("New protected draft");
  const refresh = page.waitForResponse(
    (res) => res.request().method() === "GET" && list(new URL(res.url())),
  );
  release();
  await refresh;
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByText(child.title, { exact: true }).first().click();
  await expect(page.getByLabel("Node title")).toHaveValue(root.title, {
    timeout: 2000,
  });
  await expect(content).toHaveValue("New protected draft");
  expect(submission.postDataJSON().expected_parent_updated_at).toBeTruthy();
});

test("a correction must review a remote change before submitting", async ({
  page,
}) => {
  const { child, emit, content } = await openControlledEditor(page);
  const correction = page.getByLabel("Correction details");
  await correction.fill("Correction based on old text");
  const api = await authenticatedApi();
  const changed = await api.patch(`knowledge/${child.id}`, {
    data: { content: "New facts" },
  });
  expect(changed.ok()).toBeTruthy();
  await api.dispose();
  await emit(child.id);
  await expect(page.getByText("Remote update available")).toBeVisible({
    timeout: 3000,
  });
  const submit = page.getByRole("button", { name: "Request update" });
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "Load remote version" }).click();
  await expect(content).toHaveValue("New facts");
  await expect(correction).toHaveValue("Correction based on old text");
  await expect(submit).toBeEnabled();
});

test("a created node survives a stale outline containing a previous owner of its ID", async ({
  page,
}) => {
  const { archived, project, content, saves } = await openControlledEditor(page);
  const api = await authenticatedApi();
  // The archived node is the highest SQLite row ID. Its deletion event is
  // intentionally withheld, leaving its row visible during the next creation.
  expect((await api.delete(`knowledge/${archived.id}`)).ok()).toBeTruthy();
  await expect(page.getByText(archived.title, { exact: true })).toBeVisible();
  const path = `/api/v1/projects/${project.id}/knowledge`;
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() === "GET") await gate;
    await route.continue();
  });
  await page.getByRole("button", { name: "Root node" }).click();
  const form = page.getByRole("form", { name: "Create root knowledge node" });
  const title = "New node with recycled ID";
  const mapTitle = page
    .getByRole("list", { name: "Knowledge hierarchy", exact: true })
    .getByText(title, { exact: true });
  await form.getByLabel("Node title").fill(title);
  const created = page.waitForResponse(
    (res) => new URL(res.url()).pathname === path && res.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Create" }).click();
  try {
    expect((await (await created).json()).id).toBe(archived.id);
    await expect(page.getByLabel("Node title")).toHaveValue(title);
    await expect(mapTitle).toHaveCount(0);
    await content.fill("Typed before the outline caught up");
  } finally {
    resume();
  }
  await expect(mapTitle).toBeVisible();
  await expect(page.getByText("This node was deleted remotely")).toHaveCount(0);
  await expect(saves.last()).toBeEnabled();
  await saves.last().click();
  await expect(page.getByText("Unsaved draft")).toHaveCount(0);
  expect((await (await api.get(`knowledge/${archived.id}`)).json()).content).toBe(
    "Typed before the outline caught up",
  );
  await api.dispose();
});

test("a delayed delete event cannot disable a replacement or discard its draft", async ({
  page,
}) => {
  const { archived, project, root, content, saves, emit } =
    await openControlledEditor(page);
  const api = await authenticatedApi();
  expect((await api.delete(`knowledge/${archived.id}`)).ok()).toBeTruthy();
  const replacement = await json<{ id: number; title: string }>(
    await api.post(`projects/${project.id}/knowledge`, {
      data: { title: "Replacement before the old delete arrives" },
    }),
  );
  expect(replacement.id).toBe(archived.id);
  await emit(root.id);
  await page.getByText(replacement.title, { exact: true }).click();
  await expect(page.getByLabel("Node title")).toHaveValue(replacement.title);
  await content.fill("New draft");
  const read = page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/api/v1/knowledge/${replacement.id}` &&
      res.request().method() === "GET",
  );
  await page.evaluate(
    `window.emitNodeEvents(${project.id}, [${archived.id}], "KNOWLEDGE_NODE_DELETED")`,
  );
  expect((await read).ok()).toBeTruthy();
  await expect(saves.last()).toBeEnabled();
  await expect(content).toHaveValue("New draft");
  await expect(page.getByText("This node was deleted remotely")).toHaveCount(0);
  await saves.last().click();
  await expect(page.getByText("Unsaved draft")).toHaveCount(0);
  expect((await (await api.get(`knowledge/${replacement.id}`)).json()).content).toBe(
    "New draft",
  );
  await api.dispose();
});

test("proposal acceptance requires a fresh review of same-field changes", async ({
  page,
}) => {
  const { child, proposal } = await openControlledEditor(page);
  const title = page.getByLabel("Node title");
  const accept = page.getByRole("button", { name: "Accept as human review" });
  await expect(accept).toBeEnabled();
  const api = await authenticatedApi();
  const edit = await api.patch(`knowledge/${child.id}`, {
    data: { title: "Newer human title" },
  });
  expect(edit.ok()).toBeTruthy();
  const rejected = page.waitForResponse((res) =>
    new URL(res.url()).pathname === `/api/v1/knowledge/proposals/${proposal.id}`,
  );
  await accept.click();
  expect((await rejected).status()).toBe(409);
  await expect(title).toHaveValue("Newer human title");
  await expect(accept).toBeEnabled();
  page.once("dialog", (dialog) => dialog.dismiss());
  await accept.click();
  await expect(title).toHaveValue("Newer human title");
  page.once("dialog", (dialog) => dialog.accept());
  await accept.click();
  await expect(title).toHaveValue(/^Human-reviewed policy/);
  await expect(accept).toHaveCount(0);
  await api.dispose();
});
