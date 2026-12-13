import { expect, test, type BrowserContext, type Page, type Response } from "@playwright/test";

const CREATOR_URL = (process.env.E2E_CREATOR_URL || "http://127.0.0.1:29100").replace(/\/+$/, "");
const TENANT_ID = process.env.E2E_TENANT_ID || "";
const CREATOR_EMAIL = process.env.E2E_CREATOR_EMAIL || "";
const CREATOR_PASSWORD = process.env.E2E_CREATOR_PASSWORD || "";
const NOVEL_ID = process.env.E2E_NOVEL_ID || "";
const CHAPTER_ID = process.env.E2E_CHAPTER_ID || "";
const NOVEL_TITLE = process.env.E2E_NOVEL_TITLE || "Playwright E2E Novel";
const OUTLINE_TITLE = process.env.E2E_OUTLINE_TITLE || "Playwright Master Outline";
const ENTITY_NAME = process.env.E2E_ENTITY_NAME || "PW Hero";

function attachRuntimeGuards(page: Page) {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  const onPageError = (err: Error) => {
    pageErrors.push(err.message || String(err));
  };
  const onResponse = (res: Response) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  };

  page.on("pageerror", onPageError);
  page.on("response", onResponse);

  return {
    assertClean() {
      page.off("pageerror", onPageError);
      page.off("response", onResponse);
      expect(pageErrors, `Unexpected browser pageerror(s): ${pageErrors.join("; ")}`).toEqual([]);
      expect(serverErrors, `Unexpected 5xx HTTP response(s): ${serverErrors.join("; ")}`).toEqual([]);
    },
    dispose() {
      page.off("pageerror", onPageError);
      page.off("response", onResponse);
    },
  };
}

async function hydrateCreatorSession(page: Page) {
  expect(TENANT_ID, "E2E_TENANT_ID env var is required").toBeTruthy();
  expect(CREATOR_EMAIL, "E2E_CREATOR_EMAIL env var is required").toBeTruthy();
  expect(CREATOR_PASSWORD, "E2E_CREATOR_PASSWORD env var is required").toBeTruthy();

  const loginRes = await page.request.post(`${CREATOR_URL}/v1/auth/login`, {
    headers: { Origin: CREATOR_URL },
    data: {
      email: CREATOR_EMAIL,
      password: CREATOR_PASSWORD,
      tenant_id: TENANT_ID,
      audience: "creator",
    },
  });
  expect(loginRes.status(), `Creator login API failed: ${await loginRes.text()}`).toBe(200);
}

test.describe.serial("Creator Studio E2E", () => {
  let creatorCtx: BrowserContext | null = null;
  let creatorPage: Page;

  test.afterAll(async () => {
    if (creatorCtx) {
      await creatorCtx.close();
      creatorCtx = null;
    }
  });

  test("1. Login route renders & cookie session hydrates across reload", async ({ page, browser }) => {
    const unauthGuards = attachRuntimeGuards(page);
    try {
      await page.goto(`${CREATOR_URL}/login`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('input[type="password"]')).toBeVisible();
      unauthGuards.assertClean();
    } finally {
      unauthGuards.dispose();
    }

    creatorCtx = await browser.newContext();
    creatorPage = await creatorCtx.newPage();
    const guards = attachRuntimeGuards(creatorPage);
    try {
      await hydrateCreatorSession(creatorPage);

      await creatorPage.goto(`${CREATOR_URL}/books`, { waitUntil: "domcontentloaded" });
      await expect(creatorPage).not.toHaveURL(/\/login/);
      await expect(creatorPage.getByRole("heading", { name: NOVEL_TITLE })).toBeVisible();

      await creatorPage.reload({ waitUntil: "domcontentloaded" });
      await expect(creatorPage).not.toHaveURL(/\/login/);
      await expect(creatorPage.getByRole("heading", { name: NOVEL_TITLE })).toBeVisible();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("2. Chapter editor saves content via real API and persists across reload", async () => {
    const guards = attachRuntimeGuards(creatorPage);
    try {
      const editorUrl = `${CREATOR_URL}/editor?novelId=${encodeURIComponent(NOVEL_ID)}&chapterId=${encodeURIComponent(CHAPTER_ID)}`;
      await creatorPage.goto(editorUrl, { waitUntil: "domcontentloaded" });

      const editorBox = creatorPage.locator("textarea.novel-reading-font");
      await expect(editorBox).toBeVisible();
      await expect(editorBox).toBeEnabled();
      await expect(editorBox).toHaveValue(/E2E Initial Chapter Text/);

      const marker = `PW_SAVED_${Date.now()}`;
      const updatedText = `E2E Initial Chapter Text\n\n${marker}`;
      await editorBox.click();
      await editorBox.fill(updatedText);

      const savePromise = creatorPage.waitForResponse(
        (res) =>
          res.request().method() === "PUT" &&
          res.url().includes(`/v1/content/chapters/${CHAPTER_ID}/body`)
      );
      await editorBox.press("Control+s");
      const saveRes = await savePromise;
      expect(saveRes.status(), `Chapter body save failed`).toBe(200);

      await creatorPage.reload({ waitUntil: "domcontentloaded" });
      const reloadedBox = creatorPage.locator("textarea.novel-reading-font");
      await expect(reloadedBox).toBeVisible();
      await expect(reloadedBox).toHaveValue(new RegExp(marker));

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("3. Workspace sub-routes (outline, worldview, knowledge, analysis) load without 5xx or page errors", async () => {
    const guards = attachRuntimeGuards(creatorPage);
    try {
      for (const view of ["outline", "worldview", "knowledge", "analysis"]) {
        await creatorPage.goto(`${CREATOR_URL}/${view}?novelId=${encodeURIComponent(NOVEL_ID)}`, {
          waitUntil: "networkidle",
        });
        await expect(creatorPage).not.toHaveURL(/\/login/);
        await expect(creatorPage.locator("#root")).not.toBeEmpty();
      }

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("4. Unauth boundary renders cleanly & Create Novel UI dialog persists across reload", async ({ page }) => {
    const unauthGuards = attachRuntimeGuards(page);
    try {
      await page.goto(`${CREATOR_URL}/books`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('input[type="password"]')).toBeVisible();
      unauthGuards.assertClean();
    } finally {
      unauthGuards.dispose();
    }

    const guards = attachRuntimeGuards(creatorPage);
    try {
      await creatorPage.goto(`${CREATOR_URL}/books`, { waitUntil: "networkidle" });
      await expect(creatorPage).not.toHaveURL(/\/login/);

      const newNovelTitle = `PW UI Created Book ${Date.now()}`;
      await creatorPage.locator("button.home-button-primary").click();
      await expect(creatorPage.locator("#home-novel-title")).toBeVisible();
      await creatorPage.locator("#home-novel-title").fill(newNovelTitle);

      const createPromise = creatorPage.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().includes("/v1/content/novels")
      );
      await creatorPage.locator('button[type="submit"][form="home-create-novel-form"]').click();
      const createRes = await createPromise;
      expect(createRes.status(), "Create Novel API did not return 201").toBe(201);

      await creatorPage.goto(`${CREATOR_URL}/books`, { waitUntil: "networkidle" });
      await expect(creatorPage.getByRole("heading", { name: newNovelTitle })).toBeVisible();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("5. Seeded Outline & Worldview domain data render cleanly in UI", async () => {
    const guards = attachRuntimeGuards(creatorPage);
    try {
      await creatorPage.goto(`${CREATOR_URL}/outline?novelId=${encodeURIComponent(NOVEL_ID)}`, {
        waitUntil: "networkidle",
      });
      await expect(creatorPage).toHaveURL(/\/editor\?.*panel=outline/);
      await expect(creatorPage.getByText(OUTLINE_TITLE).filter({ visible: true }).first()).toBeVisible();

      await creatorPage.goto(`${CREATOR_URL}/worldview?novelId=${encodeURIComponent(NOVEL_ID)}`, {
        waitUntil: "networkidle",
      });
      await expect(creatorPage).toHaveURL(/\/editor\?.*panel=worldview/);
      await creatorPage.getByRole("radio", { name: /角色/ }).click();
      await expect(creatorPage.getByText(ENTITY_NAME).filter({ visible: true }).first()).toBeVisible();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });
});
