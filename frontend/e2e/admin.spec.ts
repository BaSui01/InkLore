import { expect, test, type BrowserContext, type Page, type Response } from "@playwright/test";

const ADMIN_URL = (process.env.E2E_ADMIN_URL || "http://127.0.0.1:29101").replace(/\/+$/, "");
const CREATOR_URL = (process.env.E2E_CREATOR_URL || "http://127.0.0.1:29100").replace(/\/+$/, "");
const TENANT_ID = process.env.E2E_TENANT_ID || "";
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || "";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "";
const CREATOR_EMAIL = process.env.E2E_CREATOR_EMAIL || "";
const CREATOR_PASSWORD = process.env.E2E_CREATOR_PASSWORD || "";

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

async function hydrateAdminSession(page: Page) {
  expect(TENANT_ID, "E2E_TENANT_ID env var is required").toBeTruthy();
  expect(ADMIN_EMAIL, "E2E_ADMIN_EMAIL env var is required").toBeTruthy();
  expect(ADMIN_PASSWORD, "E2E_ADMIN_PASSWORD env var is required").toBeTruthy();

  const loginRes = await page.request.post(`${ADMIN_URL}/v1/auth/login`, {
    headers: { Origin: ADMIN_URL },
    data: {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      tenant_id: TENANT_ID,
      audience: "admin",
    },
  });
  expect(loginRes.status(), `Admin login API failed: ${await loginRes.text()}`).toBe(200);
}

test.describe.serial("Admin Console E2E", () => {
  let adminCtx: BrowserContext | null = null;
  let adminPage: Page;

  test.afterAll(async () => {
    if (adminCtx) {
      await adminCtx.close();
      adminCtx = null;
    }
  });

  test("1. Login route renders & dashboard hydrates cleanly across reload", async ({ page, browser }) => {
    const unauthGuards = attachRuntimeGuards(page);
    try {
      await page.goto(`${ADMIN_URL}/login`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('input[type="password"]')).toBeVisible();
      unauthGuards.assertClean();
    } finally {
      unauthGuards.dispose();
    }

    adminCtx = await browser.newContext();
    adminPage = await adminCtx.newPage();
    const guards = attachRuntimeGuards(adminPage);
    try {
      await hydrateAdminSession(adminPage);

      await adminPage.goto(`${ADMIN_URL}/dashboard`, { waitUntil: "networkidle" });
      await expect(adminPage).not.toHaveURL(/\/login/);
      await expect(adminPage.locator("#root")).not.toBeEmpty();

      await adminPage.reload({ waitUntil: "networkidle" });
      await expect(adminPage).not.toHaveURL(/\/login/);
      await expect(adminPage.locator("#root")).not.toBeEmpty();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("2. LLM management routes (channels, models, quotas) render real tenant data", async () => {
    const guards = attachRuntimeGuards(adminPage);
    try {
      const channelsApiPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "GET" && res.url().includes("/v1/llm/channels")
      );
      await adminPage.goto(`${ADMIN_URL}/channels`, { waitUntil: "networkidle" });
      const chRes = await channelsApiPromise;
      expect(chRes.status()).toBe(200);

      const modelsApiPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "GET" && res.url().includes("/v1/llm/models")
      );
      await adminPage.goto(`${ADMIN_URL}/models`, { waitUntil: "networkidle" });
      const modRes = await modelsApiPromise;
      expect(modRes.status()).toBe(200);

      await adminPage.goto(`${ADMIN_URL}/quotas`, { waitUntil: "networkidle" });
      await expect(adminPage.locator("#root")).not.toBeEmpty();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("3. Platform Ops routes (agents, mcp-servers, logs) load cleanly without 5xx", async () => {
    const guards = attachRuntimeGuards(adminPage);
    try {
      for (const view of ["agents", "mcp-servers", "logs"]) {
        await adminPage.goto(`${ADMIN_URL}/${view}`, { waitUntil: "networkidle" });
        await expect(adminPage).not.toHaveURL(/\/login/);
        await expect(adminPage.locator("#root")).not.toBeEmpty();
      }

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("4. Admin /users & /logs render real tenant data", async () => {
    const guards = attachRuntimeGuards(adminPage);
    try {
      const membersPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "GET" && res.url().includes("/v1/platform/members")
      );
      await adminPage.goto(`${ADMIN_URL}/users`, { waitUntil: "networkidle" });
      const membersRes = await membersPromise;
      expect(membersRes.status()).toBe(200);
      await expect(adminPage.getByText(CREATOR_EMAIL).filter({ visible: true }).first()).toBeVisible();

      const logsPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "GET" && res.url().includes("/v1/platform/logs")
      );
      await adminPage.goto(`${ADMIN_URL}/logs`, { waitUntil: "networkidle" });
      const logsRes = await logsPromise;
      expect(logsRes.status()).toBe(200);

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });

  test("5. Unauth admin gate & creator-audience session cannot enter admin dashboard", async ({ page }) => {
    const guards = attachRuntimeGuards(page);
    try {
      await page.goto(`${ADMIN_URL}/channels`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('input[type="password"]')).toBeVisible();

      // Cross-origin creator login attempt from admin origin must be blocked (403)
      const blockedLoginRes = await page.request.post(`${ADMIN_URL}/v1/auth/login`, {
        headers: { Origin: ADMIN_URL },
        data: {
          email: CREATOR_EMAIL,
          password: CREATOR_PASSWORD,
          tenant_id: TENANT_ID,
          audience: "creator",
        },
      });
      expect(blockedLoginRes.status(), "Cross-origin creator login on admin origin should be blocked").toBe(403);

      // Valid creator cookie authenticated on creator origin must not grant admin dashboard access
      const creatorLoginRes = await page.request.post(`${CREATOR_URL}/v1/auth/login`, {
        headers: { Origin: CREATOR_URL },
        data: {
          email: CREATOR_EMAIL,
          password: CREATOR_PASSWORD,
          tenant_id: TENANT_ID,
          audience: "creator",
        },
      });
      expect(creatorLoginRes.status(), `Creator login on creator origin failed: ${await creatorLoginRes.text()}`).toBe(200);

      await page.goto(`${ADMIN_URL}/dashboard`, { waitUntil: "networkidle" });
      await expect(page.locator('input[type="password"]')).toBeVisible();

      guards.assertClean();
    } finally {
      guards.dispose();
    }
  });
});
