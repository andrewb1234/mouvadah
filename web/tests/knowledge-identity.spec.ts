import { expect, test } from "./uiFixture";
import { E2E_API_KEY } from "./authFixture";

test("a reused node ID cannot redirect a child, checkpoint or proposal list", async ({
  page,
}) => {
  // Deliver one resync after both mutations, so the old form remains mounted.
  await page.addInitScript(`
    window.EventSource = class extends EventTarget { close() {} };
  `);
  const headers = { Origin: "http://127.0.0.1:5173" };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const login = await page.request.post("/api/v1/auth/local-session", {
    headers,
    data: { api_key: E2E_API_KEY },
  });
  expect(login.ok()).toBeTruthy();
  const project = await post("/api/v1/projects", {
    name: `Recycled identity ${Date.now()}`,
  });
  const tree = `/api/v1/projects/${project.id}/knowledge`;
  const original = await post(tree, { title: "Original parent" });
  const path = `/api/v1/knowledge/${original.id}`;
  await page.goto(`/app?project=${project.id}`);
  await page.getByRole("button", { name: /^Knowledge Plan/ }).click();
  await page.getByLabel("What context are you trying to load?").fill("Original");
  const proposals = page.waitForRequest(
    (req) => new URL(req.url()).pathname === `${path}/proposals`,
  );
  await page.getByRole("button", { name: "Find trail" }).click();
  const params = new URL((await proposals).url()).searchParams;
  expect(params.get("project_id")).toBe(String(project.id));
  expect(params.get("expected_created_at")).toBe(original.created_at);
  await expect(page.getByText("No pending proposals.")).toBeVisible();
  await page.getByLabel("Node content").fill("Keep the original draft");
  await page.getByRole("button", { name: "Add child under Original parent" }).click();
  const form = page.getByRole("form", { name: /Create child knowledge node/ });
  await form.getByLabel("Node title").fill("Child for original");

  expect((await page.request.delete(path, { headers })).ok()).toBeTruthy();
  const replacement = await post(tree, { title: "Replacement parent" });
  expect(replacement.id).toBe(original.id);
  await post(`${path}/proposals`, {
    proposed_changes: { title: "Replacement proposal" },
  });
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  await expect(page.getByText("This node was deleted remotely")).toBeVisible();
  await expect(page.getByText("Human review proposals")).toHaveCount(0);
  await expect(page.getByLabel("Node content")).toHaveValue("Keep the original draft");
  await expect(page.getByText("Replacement parent", { exact: true })).toBeVisible();

  for (const button of [
    form.getByRole("button", { name: "Create" }),
    page.getByRole("button", { name: "Save checkpoint" }),
  ]) {
    const response = page.waitForResponse(
      (res) => new URL(res.url()).pathname === tree && res.request().method() === "POST",
    );
    await button.click();
    const rejected = await response;
    expect(rejected.status()).toBe(409);
    expect(rejected.request().postDataJSON().expected_parent_created_at).toBe(
      original.created_at,
    );
    expect(rejected.request().postDataJSON().expected_parent_updated_at).toBe(
      original.updated_at,
    );
  }
  await expect(form.getByLabel("Node title")).toHaveValue("Child for original");
  expect(await (await page.request.get(tree)).json()).toEqual([replacement]);
});
