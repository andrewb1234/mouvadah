import { expect, test } from "./uiFixture";
import { E2E_API_KEY } from "./authFixture";

test("leaving Knowledge requires consent for edits and unsent corrections", async ({
  page,
}) => {
  const origin = "http://127.0.0.1:5173";
  const login = await page.request.post("/api/v1/auth/local-session", {
    data: { api_key: E2E_API_KEY },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();
  async function create(path: string, data: Record<string, string>) {
    const response = await page.request.post(`/api/v1/${path}`, {
      data,
      headers: { Origin: origin },
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const suffix = Date.now();
  const project = await create("projects", { name: `Draft ${suffix}` });
  const other = await create("projects", { name: `Other ${suffix}` });
  const board = await create(`projects/${project.id}/subprojects`, {
    name: `Board ${suffix}`,
  });
  const node = await create(`projects/${project.id}/knowledge`, {
    title: `Note ${suffix}`,
    content: "Original",
  });

  await page.goto(`/app?project=${project.id}`);
  const tabs = page.getByRole("navigation", { name: "Workspace views" });
  const knowledge = tabs.getByRole("button", { name: /^Knowledge/ });
  await knowledge.click();
  await page.getByLabel("Knowledge hierarchy").getByText(node.title, { exact: true }).click();
  const content = page.getByLabel("Node content");
  const correction = page.getByLabel("Correction details");
  await expect(content).toHaveValue("Original");
  const originalUrl = page.url();
  const messages: string[] = [];
  let consent = false;
  page.on("dialog", async (dialog) => {
    messages.push(dialog.message());
    if (consent) await dialog.accept();
    else await dialog.dismiss();
  });

  await content.fill("Unsent edit");
  await knowledge.click();
  expect(messages).toHaveLength(0);
  await tabs.getByRole("button", { name: /^Control Room/ }).click();
  await expect(content).toHaveValue("Unsent edit");
  await page.getByRole("button", { name: "Revert" }).click();
  await expect(content).toHaveValue("Original");

  await correction.fill("Check this decision");
  const otherProject = page.getByRole("button", {
    name: other.name,
    exact: true,
  });
  for (const destination of [
    otherProject,
    page.locator("aside button", { hasText: board.name }).first(),
    page.getByRole("button", { name: "Profile & settings" }),
    page.getByRole("button", { name: "Sign out" }),
  ]) {
    await destination.click();
    await expect(page).toHaveURL(originalUrl);
    await expect(correction).toHaveValue("Check this decision");
  }
  expect(messages).toEqual(Array(5).fill("Discard unsaved knowledge changes?"));

  consent = true;
  await otherProject.click();
  await expect(page).toHaveURL(`${origin}/app?project=${other.id}`);
  await expect(page.getByRole("heading", { name: "Control Room" })).toBeVisible();
  await knowledge.click();
  await expect(
    page.getByRole("heading", { name: "Knowledge workbench" }),
  ).toBeVisible();
  await tabs.getByRole("button", { name: /^Control Room/ }).click();
  await expect(page.getByRole("heading", { name: "Control Room" })).toBeVisible();
  expect(messages).toHaveLength(6);

  // Create a history entry on each side of the edited project.
  await page.getByRole("button", { name: project.name, exact: true }).click();
  await expect(page).toHaveURL(originalUrl);
  await otherProject.click();
  await page.goBack();
  await expect(page).toHaveURL(originalUrl);
  await knowledge.click();
  await page.getByLabel("Knowledge hierarchy").getByText(node.title, { exact: true }).click();
  await content.fill("Keep across history");
  consent = false;
  for (const direction of ["back", "forward"]) {
    const count = messages.length;
    await page.evaluate(`history.${direction}()`);
    await expect.poll(() => messages.length).toBe(count + 1);
    await expect(page).toHaveURL(originalUrl);
    await expect(content).toHaveValue("Keep across history");
  }
  consent = true;
  await page.goForward();
  await expect(page).toHaveURL(`${origin}/app?project=${other.id}`);
  await expect(content).toHaveCount(0);
});
