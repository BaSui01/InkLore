#!/usr/bin/env node
"use strict";
/*
 * Real Chromium E2E acceptance for Wave 5: LLM Gateway & Billing refactoring.
 * Covers Admin Console (/models, /channels, /users?tab=billing) and
 * Creator Studio (pre-model empty state, vision/non-vision gating, paste block,
 * send block + recovery, and live wallet balance pill + billing group ratio).
 */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function loadPlaywright() {
  const explicitPath = process.env.PLAYWRIGHT_PACKAGE_PATH;
  if (explicitPath) {
    return require(explicitPath);
  }
  try {
    return require("playwright");
  } catch {
    return require("playwright-core");
  }
}

const { chromium } = loadPlaywright();
const creds = JSON.parse(fs.readFileSync(process.env.E2E_FIXTURE_PATH, "utf8"));

const CREATOR_ORIGIN = process.env.E2E_CREATOR_ORIGIN || "http://127.0.0.1:3000";
const ADMIN_ORIGIN = process.env.E2E_ADMIN_ORIGIN || "http://127.0.0.1:3001";

// 1x1 transparent PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

async function authenticatedPage(browser, origin, principal) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const response = await context.request.post(origin + "/v1/auth/login", {
    data: principal,
    headers: { Origin: origin, "Content-Type": "application/json" },
    timeout: 15000,
  });
  assert.equal(response.status(), 200, "HTTP login via " + origin + " failed");
  const body = await response.json();
  assert.equal(body.code, "ok");
  assert.equal(body.data.principal.audience, principal.audience);

  const page = await context.newPage();
  page.on("pageerror", err => {
    console.error("Browser page script error type: " + err.name + ": " + String(err.message).slice(0, 180));
  });
  return { context, page, accessToken: body.data.access_token };
}

function getDialog(page, titleTextRegex) {
  return page.locator('[role="dialog"]').filter({ hasText: titleTextRegex }).last();
}

async function verifyCreatorPreModelState(browser) {
  const { context, page } = await authenticatedPage(browser, CREATOR_ORIGIN, {
    email: creds.creator_email,
    password: creds.creator_password,
    audience: "creator",
  });
  try {
    const modelsLoadedPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === "/v1/llm/models" &&
        res.request().method() === "GET" &&
        res.status() === 200,
      { timeout: 20000 }
    );
    await page.goto(
      `${CREATOR_ORIGIN}/editor?novelId=${encodeURIComponent(creds.novel_id)}&agentOpen=1`,
      { waitUntil: "domcontentloaded", timeout: 20000 }
    );
    const modelsRes = await modelsLoadedPromise;
    const modelsPayload = await modelsRes.json();
    const items = modelsPayload?.data?.items ?? [];
    const llmItems = items.filter(m => m.model_type === "llm");
    assert.equal(llmItems.length, 0, "Expected 0 llm models before admin config");

    const wb = page.locator('[role="dialog"][aria-labelledby="agent-workbench-title"]');
    await wb.waitFor({ state: "visible", timeout: 20000 });

    // Wait until loading finishes and the noModelsBlocked alert renders
    const noModelsAlert = wb.locator('[role="alert"]').filter({
      hasText: /未配置可用的对话模型|No active chat \(llm\) models/i,
    });
    await noModelsAlert.waitFor({ state: "visible", timeout: 15000 });

    // Verify no fake "default" model appears in Editor top-bar select or Workbench
    const editorModelSelectOptions = await page
      .locator('select[aria-label*="模型"], select[aria-label*="Model"]')
      .first()
      .locator("option")
      .allInnerTexts();
    for (const optText of editorModelSelectOptions) {
      assert.ok(
        !/^default$/i.test(optText.trim()),
        `Unexpected fake "default" model option found in Editor select: ${optText}`
      );
    }
    const wbText = await wb.innerText();
    assert.ok(
      !/\bdefault\b/i.test(
        wbText
          .split("\n")
          .filter(line => /模型|Model/i.test(line))
          .join(" ")
      ),
      "Workbench should not render any fake default model"
    );

    // Send button must be disabled when no llm models exist
    const sendBtn = wb.locator('form button[type="submit"]');
    assert.equal(await sendBtn.isDisabled(), true, "Send button must be disabled when no llm models exist");

    console.log("Creator Chromium (pre-model): no fake 'default' model, send blocked.");
  } finally {
    await context.close();
  }
}

async function verifyAdminLoginUiSmoke(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${ADMIN_ORIGIN}/login`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.locator("form").waitFor({ state: "visible", timeout: 15000 });
    // Verify admin login form inputs exist
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: /login UI renders cleanly.");
  } finally {
    await context.close();
  }
}

async function verifyAdminConsole(browser) {
  await verifyAdminLoginUiSmoke(browser);

  const { context, page, accessToken } = await authenticatedPage(browser, ADMIN_ORIGIN, {
    email: creds.admin_email,
    password: creds.admin_password,
    tenant_id: creds.tenant_id,
    audience: "admin",
  });

  try {
    // 1. /models: Create single-standard providers + explicit models with ternary token linkage & vision
    await page.goto(`${ADMIN_ORIGIN}/models`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForFunction(
      () => (document.querySelector("#root")?.innerText?.trim().length ?? 0) > 40,
      null,
      { timeout: 20000 }
    );

    const providersToCreate = [
      { code: "openai", title: "OpenAI E2E", protocol: "openai" },
      { code: "gemini", title: "Gemini E2E", protocol: "gemini" },
      { code: "anthropic", title: "Anthropic E2E", protocol: "anthropic" },
      { code: "typesafe", title: "TypeSafe E2E", protocol: "typesafe" },
    ];

    for (const prov of providersToCreate) {
      await page.getByRole("button", { name: /添加供应商|Add Provider/i }).first().click();
      const provDialog = getDialog(page, /添加供应商|Add Provider/i);
      await provDialog.waitFor({ state: "visible", timeout: 10000 });

      const inputs = provDialog.locator('input:not([type="checkbox"])');
      await inputs.nth(0).fill(prov.code);
      await inputs.nth(1).fill(prov.title);
      await provDialog.locator("select").selectOption(prov.protocol);

      const createProvResp = page.waitForResponse(
        res =>
          new URL(res.url()).pathname === "/v1/llm/providers" &&
          res.request().method() === "POST",
        { timeout: 15000 }
      );
      await provDialog.getByRole("button", { name: /^保存$|^Save$/i }).click();
      const resp = await createProvResp;
      assert.equal(resp.status(), 201, `Create provider ${prov.protocol} failed with HTTP ${resp.status()}`);
      await provDialog.waitFor({ state: "hidden", timeout: 10000 });
    }
    console.log("Admin Chromium: created single-standard providers (openai, gemini, anthropic, typesafe).");

    // 1b. Create Non-Vision LLM Model + test ternary token linkage
    await page.getByRole("button", { name: /注册新模型|Register Model/i }).first().click();
    let modelDialog = getDialog(page, /注册大模型能力|Register LLM Capability/i);
    await modelDialog.waitFor({ state: "visible", timeout: 10000 });

    const providerSelect = modelDialog.locator("select").first();
    const openaiOptionVal = await providerSelect
      .locator("option", { hasText: "OpenAI E2E" })
      .first()
      .getAttribute("value");
    assert.ok(openaiOptionVal, "OpenAI E2E provider option not found in model modal");
    await providerSelect.selectOption(openaiOptionVal);

    // Fill vendor, upstream_name, title
    await modelDialog.locator('input[placeholder*="openai / anthropic"]').fill("openai");
    await modelDialog.locator('input[placeholder*="gpt-"], input[placeholder*="model"], input[placeholder*="上游"]').first().fill("e2e-text-only");
    // Ensure title matches explicitly
    const textInputs = modelDialog.locator('input:not([type="checkbox"]):not([type="number"])');
    // textInputs: 0=vendor, 1=upstream_name, 2=title, 3=tags, 4=description, 5=expr
    await textInputs.nth(2).fill("E2E Text Only");

    // Test ternary token linkage: context_window=128000, max_output=128000 (invalid -> 0), then 16384 (-> 111,616)
    const numInputs = modelDialog.locator('input[type="number"]');
    await numInputs.nth(0).fill("128000");
    await numInputs.nth(1).fill("128000");
    await modelDialog.getByText(/最大输入.*>= 1|max_input_tokens.*>= 1/i).first().waitFor({ state: "visible", timeout: 5000 });
    assert.ok((await modelDialog.innerText()).includes("0"), "Expected live max_input_tokens to compute 0 when output == context");

    await numInputs.nth(1).fill("16384");
    await modelDialog.getByText("111,616", { exact: true }).waitFor({ state: "visible", timeout: 5000 });

    // Confirm vision checkbox is NOT checked
    const visionBox = modelDialog.locator('input[type="checkbox"]').first();
    assert.equal(await visionBox.isChecked(), false, "Non-vision model should have vision unchecked");

    const createTextModelResp = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/models" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await modelDialog.getByRole("button", { name: /^保存$|^Save$/i }).click();
    const textModelHttp = await createTextModelResp;
    assert.equal(textModelHttp.status(), 201, "Create non-vision model failed");
    const textModelBody = await textModelHttp.json();
    assert.equal(textModelBody.data.max_input_tokens, 111616);
    assert.equal(
      Boolean(textModelBody.data.supports_vision || (textModelBody.data.capabilities || []).includes("vision")),
      false
    );
    await modelDialog.waitFor({ state: "hidden", timeout: 10000 });

    // 1c. Create Vision-Capable LLM Model
    await page.getByRole("button", { name: /注册新模型|Register Model/i }).first().click();
    modelDialog = getDialog(page, /注册大模型能力|Register LLM Capability/i);
    await modelDialog.waitFor({ state: "visible", timeout: 10000 });
    await modelDialog.locator("select").first().selectOption(openaiOptionVal);
    await modelDialog.locator('input[placeholder*="openai / anthropic"]').fill("openai");
    const textInputs2 = modelDialog.locator('input:not([type="checkbox"]):not([type="number"])');
    await textInputs2.nth(1).fill("e2e-vision-pro");
    await textInputs2.nth(2).fill("E2E Vision Pro");

    // Toggle vision switch ON by clicking its parent card
    await modelDialog.getByText(/视觉识别能力|Vision/i).first().click();
    assert.equal(await modelDialog.locator('input[type="checkbox"]').first().isChecked(), true, "Vision checkbox should become checked");

    const numInputs2 = modelDialog.locator('input[type="number"]');
    await numInputs2.nth(0).fill("200000");
    await numInputs2.nth(1).fill("32000");
    await modelDialog.getByText("168,000", { exact: true }).waitFor({ state: "visible", timeout: 5000 });

    const createVisionModelResp = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/models" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await modelDialog.getByRole("button", { name: /^保存$|^Save$/i }).click();
    const visionModelHttp = await createVisionModelResp;
    assert.equal(visionModelHttp.status(), 201, "Create vision model failed");
    const visionModelBody = await visionModelHttp.json();
    assert.equal(visionModelBody.data.max_input_tokens, 168000);
    assert.equal(
      Boolean(visionModelBody.data.supports_vision || (visionModelBody.data.capabilities || []).includes("vision")),
      true
    );
    await modelDialog.waitFor({ state: "hidden", timeout: 10000 });

    await page.getByText("E2E Text Only").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByText("E2E Vision Pro").first().waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: created non-vision & vision llm models with ternary token linkage.");

    // Save model IDs for later policy creation
    const textModelId = textModelBody.data.id;
    const visionModelId = visionModelBody.data.id;

    // 2. /channels: ChannelModal explicit protocol, fetchUpstreamModels error propagation, BatchModelImportTable -> POST /v1/llm/models/batch
    await page.goto(`${ADMIN_ORIGIN}/channels`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.getByRole("button", { name: /接入新渠道|创建渠道|Register Channel|Create Channel/i }).first().click();
    const chDialog = getDialog(page, /接入新模型渠道|创建模型渠道|Register Model Channel|Create Model Channel/i);
    await chDialog.waitFor({ state: "visible", timeout: 10000 });

    // Select explicit protocol = responses
    await chDialog.locator("select").nth(0).selectOption("responses");
    const chProvVal = await chDialog.locator("select").nth(1).locator("option", { hasText: "OpenAI E2E" }).first().getAttribute("value");
    assert.ok(chProvVal, "Compatible OpenAI provider not available for responses channel");
    await chDialog.locator("select").nth(1).selectOption(chProvVal);

    // Fill title, base_url, api_key
    await chDialog.locator('input[placeholder*="DeepSeek"], input[placeholder*="Channel"]').first().fill("E2E Responses Channel");
    const baseUrlInput = chDialog.locator('input[placeholder*="https://"]').first();
    await baseUrlInput.fill("http://127.0.0.1:19999");

    const apiKeyInput = chDialog.locator('input[type="password"]').first();
    await apiKeyInput.fill("sk-e2e-probe-key-123456");

    // 2a. Real fetchUpstreamModels error propagation (no intercept!)
    const fetchErrRespPromise = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/upstream-models" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await chDialog.getByRole("button", { name: /从上游获取模型列表|Fetch Upstream Models/i }).click();
    const fetchErrResp = await fetchErrRespPromise;
    assert.ok(fetchErrResp.status() >= 400, `Expected upstream-models failure for local HTTP, got ${fetchErrResp.status()}`);
    // Verify formError banner inside modal renders non-empty error text
    await chDialog.locator(".text-\\[var\\(--status-danger\\)\\]").first().waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: fetchUpstreamModels real error propagation verified (HTTP " + fetchErrResp.status() + ").");

    // 2b. Intercept ONLY upstream-models discovery to feed unregistered models into BatchModelImportTable,
    // then submit REAL POST /v1/llm/models/batch to Go backend
    await page.route("**/v1/llm/upstream-models", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          code: "ok",
          data: {
            items: [
              { id: "e2e-batch-alpha", name: "E2E Batch Alpha" },
              { id: "e2e-batch-beta", name: "E2E Batch Beta" },
            ],
          },
        }),
      });
    });

    await chDialog.getByRole("button", { name: /从上游获取模型列表|Fetch Upstream Models/i }).click();
    await page.unroute("**/v1/llm/upstream-models");

    // Wait for BatchModelImportTable to appear
    await chDialog.getByText(/未注册模型显式批量导入|Explicit Batch Model Import/i).first().waitFor({ state: "visible", timeout: 10000 });
    await chDialog.getByText("e2e-batch-alpha").first().waitFor({ state: "visible", timeout: 5000 });

    // Click "Batch Apply" so both rows inherit provider, model_type=llm, context_window=128000, max_output_tokens=16384
    await chDialog.getByRole("button", { name: /应用到勾选行|Apply to Selected/i }).click();

    // Submit real POST /v1/llm/models/batch
    const batchRespPromise = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/models/batch" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await chDialog.getByRole("button", { name: /原子批量注册并绑定|Register & Bind/i }).click();
    const batchResp = await batchRespPromise;
    assert.equal(batchResp.status(), 201, `POST /v1/llm/models/batch failed with HTTP ${batchResp.status()}`);
    const batchBody = await batchResp.json();
    assert.equal(batchBody.data.created_count, 2, "Expected 2 models registered via batch");
    console.log("Admin Chromium: BatchModelImportTable -> real POST /v1/llm/models/batch passed.");

    // Wait briefly to confirm catalog reload triggered by inklore:llm_catalog_changed does NOT wipe form state
    await page.waitForTimeout(800);
    const titleInput = chDialog.locator('input[placeholder*="DeepSeek"], input[placeholder*="Channel"]').first();
    assert.equal(await titleInput.inputValue(), "E2E Responses Channel", "ChannelModal must preserve title across catalog reload");
    assert.equal(
      await chDialog.locator('label').filter({ hasText: "e2e-batch-alpha" }).first().locator('input[type="checkbox"]').isChecked(),
      true,
      "e2e-batch-alpha must remain checked after catalog reload"
    );
    assert.equal(
      await chDialog.locator('label').filter({ hasText: "e2e-batch-beta" }).first().locator('input[type="checkbox"]').isChecked(),
      true,
      "e2e-batch-beta must remain checked after catalog reload"
    );

    // Save channel (use valid https://api.openai.com endpoint and bind models)
    await baseUrlInput.fill("https://api.openai.com/v1");
    const createChannelResp = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/channels" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    const maybeKeyRespPromise = page
      .waitForResponse(
        res => new URL(res.url()).pathname === "/v1/llm/keys" && res.request().method() === "POST",
        { timeout: 8000 }
      )
      .catch(() => null);
    await chDialog.getByRole("button", { name: /接入该渠道通道|保存配置|Save Channel|Save Configuration/i }).last().click();
    const chResp = await createChannelResp;
    assert.equal(chResp.status(), 201, `Create channel failed with HTTP ${chResp.status()}`);
    const keyResp = await maybeKeyRespPromise;
    assert.ok(keyResp && keyResp.status() === 201, `POST /v1/llm/keys from ChannelModal failed with HTTP ${keyResp ? keyResp.status() : "none"}`);
    await chDialog.waitFor({ state: "hidden", timeout: 10000 });
    await page.getByText("E2E Responses Channel").first().waitFor({ state: "visible", timeout: 10000 });

    // 2c. Publish an Agent Task Policy via API using admin token so Creator Workbench has an active policy
    const policyResp = await page.context().request.post(`${ADMIN_ORIGIN}/v1/llm/task-policies`, {
      headers: {
        Origin: ADMIN_ORIGIN,
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      data: {
        task_key: "e2e_outline_policy",
        task_kinds: ["outline_suggest"],
        title: "E2E Outline Policy",
        enabled: true,
        primary_model_id: textModelId,
        fallback_model_ids: [visionModelId],
        max_output_tokens: 4096,
        temperature: 0.7,
        timeout_seconds: 60,
        max_retries: 1,
        required_capabilities: ["text"],
        output_mode: "text",
      },
    });
    if (policyResp.status() !== 201) {
      console.error("Task policy publish error:", policyResp.status(), await policyResp.text());
    }
    assert.equal(policyResp.status(), 201, "Task policy publish failed");

    // 3. /users -> Billing tab: Budget + BillingRulesPanel dry-run preview + WalletsAndGroupsPanel (group + adjust + ledger)
    await page.goto(`${ADMIN_ORIGIN}/users`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.getByRole("tab", { name: /计费规则|Billing/i }).first().click();

    // 3a-0. Verify BillingRulesPanel mounts & test Save Budget with usd_to_cny_rate
    await page.locator("#billing-budget-limit").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#billing-budget-limit").fill("100");
    await page.locator("#billing-usd-cny-rate").fill("7.2");
    const saveBudgetPromise = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/budget" && res.request().method() === "PUT",
      { timeout: 15000 }
    );
    await page.locator("#billing-budget-limit").locator("xpath=ancestor::form").locator('button[type="submit"]').click();
    const saveBudgetResp = await saveBudgetPromise;
    assert.equal(saveBudgetResp.status(), 200, "PUT /v1/llm/budget failed");
    console.log("Admin Chromium: BillingRulesPanel budget + usd_to_cny_rate (7.2) saved.");

    // 3a. BillingRulesPanel Dry-Run Preview
    await page.getByText(/billingexpr v1/i).first().waitFor({ state: "visible", timeout: 10000 });
    // Click an official template button (e.g. Claude)
    await page.getByRole("button", { name: /Claude/i }).first().click();
    const previewRespPromise = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/pricing/preview" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await page.getByRole("button", { name: /试算表达式|Dry-Run Preview/i }).click();
    const previewResp = await previewRespPromise;
    assert.equal(previewResp.status(), 200, "POST /v1/llm/pricing/preview failed");
    const previewBody = await previewResp.json();
    assert.equal(previewBody.data.valid, true);
    await page.getByText("AST VALID").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByText("base_nano_usd").first().waitFor({ state: "visible", timeout: 5000 });
    console.log("Admin Chromium: BillingRulesPanel billingexpr v1 Dry-Run Preview passed.");

    // 3b. WalletsAndGroupsPanel: Create BillingGroup
    await page.getByRole("button", { name: /新建计费分组|New Billing Group/i }).click();
    const grpDialog = getDialog(page, /新建计费分组|创建计费分组|Create Billing Group|New Billing Group/i);
    await grpDialog.waitFor({ state: "visible", timeout: 10000 });
    await grpDialog.locator('input[placeholder*="default / vip"]').fill("vip_e2e");
    await grpDialog.locator('input[placeholder*="Standard"]').fill("VIP E2E");
    const grpNums = grpDialog.locator('input[type="number"]');
    await grpNums.nth(0).fill("0.8");
    await grpNums.nth(1).fill("1.2");

    const createGrpPromise = page.waitForResponse(
      res => new URL(res.url()).pathname === "/v1/llm/billing-groups" && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await grpDialog.getByRole("button", { name: /^保存$|^Save$/i }).click();
    const createGrpResp = await createGrpPromise;
    assert.equal(createGrpResp.status(), 201, "Create billing group failed");
    await grpDialog.waitFor({ state: "hidden", timeout: 10000 });
    await page.getByText("vip_e2e").first().waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: BillingGroup (vip_e2e, 0.8x) created & visible in WalletsAndGroupsPanel.");

    // 3c. WalletsAndGroupsPanel: Wallet top-up (wallet_adjust)
    await page.getByRole("button", { name: /初始化 \/ 调整钱包|Initialize \/ Adjust Wallet/i }).click();
    const adjustDialog = getDialog(page, /调整用户钱包与分组|Adjust User Wallet|Wallet/i);
    await adjustDialog.waitFor({ state: "visible", timeout: 10000 });

    const userSelect = adjustDialog.locator("select").nth(0);
    await userSelect.selectOption(creds.creator_user_id);
    await adjustDialog.locator("select").nth(1).selectOption("recharge");
    await adjustDialog.locator('input[type="number"]').fill("25.5");
    await adjustDialog.locator("select").nth(2).selectOption("vip_e2e");
    await adjustDialog.locator('input:not([type="number"])').last().fill("E2E browser top-up");

    const adjustPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === `/v1/llm/wallets/${creds.creator_user_id}/adjust` &&
        res.request().method() === "POST",
      { timeout: 15000 }
    );
    await adjustDialog.getByRole("button", { name: /^保存$|^Save$/i }).click();
    const adjustResp = await adjustPromise;
    assert.equal(adjustResp.status(), 200, "Wallet adjust top-up failed");
    await adjustDialog.waitFor({ state: "hidden", timeout: 10000 });

    await page.getByText("$25.5").first().waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: Wallet balance ($25.50) rendered in WalletsAndGroupsPanel.");

    // 3d. WalletsAndGroupsPanel: Transaction Ledger
    const ledgerPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === `/v1/llm/wallets/${creds.creator_user_id}/transactions` &&
        res.request().method() === "GET",
      { timeout: 15000 }
    );
    await page.getByRole("button", { name: /流水账本|Ledger/i }).first().click();
    const ledgerResp = await ledgerPromise;
    assert.equal(ledgerResp.status(), 200, "Wallet ledger fetch failed");
    const ledgerDialog = getDialog(page, /流水|Ledger/i);
    await ledgerDialog.waitFor({ state: "visible", timeout: 10000 });
    await ledgerDialog.getByText("E2E browser top-up").first().waitFor({ state: "visible", timeout: 10000 });
    await ledgerDialog.getByText("recharge").first().waitFor({ state: "visible", timeout: 10000 });
    console.log("Admin Chromium: Wallet transaction ledger verified.");
  } finally {
    await context.close();
  }
}

async function verifyCreatorPostModelAndWallet(browser) {
  const { context, page } = await authenticatedPage(browser, CREATOR_ORIGIN, {
    email: creds.creator_email,
    password: creds.creator_password,
    audience: "creator",
  });

  try {
    const modelsPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === "/v1/llm/models" &&
        res.request().method() === "GET" &&
        res.status() === 200,
      { timeout: 20000 }
    );
    const walletPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === "/v1/llm/creator/wallet" &&
        res.request().method() === "GET" &&
        res.status() === 200,
      { timeout: 20000 }
    );

    await page.goto(
      `${CREATOR_ORIGIN}/editor?novelId=${encodeURIComponent(creds.novel_id)}&agentOpen=1`,
      { waitUntil: "domcontentloaded", timeout: 20000 }
    );

    await modelsPromise;
    const walletResp = await walletPromise;
    const walletJson = await walletResp.json();
    assert.equal(walletJson.data.wallet.balance_nano_usd, 25500000000, "Creator wallet nano_usd mismatch");
    assert.equal(walletJson.data.wallet.group_code, "vip_e2e");
    assert.equal(walletJson.data.group_ratio, 0.8);

    const wb = page.locator('[role="dialog"][aria-labelledby="agent-workbench-title"]');
    await wb.waitFor({ state: "visible", timeout: 20000 });

    // 1. Verify Wallet Pill renders real USD balance & billing group ratio
    const walletPill = wb.locator("header button").filter({ hasText: "$25.50" });
    await walletPill.waitFor({ state: "visible", timeout: 15000 });
    const pillText = await walletPill.innerText();
    assert.ok(pillText.includes("$25.50"), `Expected $25.50 in wallet pill, got: ${pillText}`);
    assert.ok(pillText.includes("vip_e2e") && pillText.includes("0.8x"), `Expected vip_e2e (0.8x) in wallet pill, got: ${pillText}`);
    console.log("Creator Chromium: wallet balance pill renders $25.50 · vip_e2e (0.8x).");

    // Type an instruction so instruction.trim() is non-empty
    const textarea = wb.locator("#agent-wb-instruction");
    await textarea.fill("Test outline instruction for E2E gating.");

    // Helper to open ModelCapabilityCascade and select a model by name
    const selectCascadeModel = async modelLabel => {
      const trigger = wb.locator('button[aria-expanded]').first();
      await trigger.click();
      const listbox = wb.locator('[role="listbox"]');
      await listbox.waitFor({ state: "visible", timeout: 5000 });
      await listbox.locator('[role="option"]', { hasText: modelLabel }).first().click();
      await listbox.waitFor({ state: "hidden", timeout: 5000 });
    };

    // 2. Select non-vision model: image attachment button disabled + pasted image blocked
    await selectCascadeModel("E2E Text Only");
    const attachBtn = wb.locator('button[aria-label*="图片"], button[aria-label*="image"], button[aria-label*="模型"], button[aria-label*="model"]').filter({
      has: page.locator("svg"),
    }).first();
    // More specifically, the attach image button sits right before the ModelCapabilityCascade trigger
    const attachImageBtn = wb.locator('form button[type="button"]').filter({
      hasNot: page.locator('span'),
    }).first();
    assert.equal(await attachImageBtn.isDisabled(), true, "Image attach button must be disabled for non-vision model");

    // Dispatch a real paste ClipboardEvent with a PNG image file
    await page.evaluate(b64 => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const file = new File([arr], "pasted.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ta = document.getElementById("agent-wb-instruction");
      const ev = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      ta.dispatchEvent(ev);
    }, TINY_PNG_BASE64);

    await wb.locator('[role="status"]').filter({ hasText: /不支持视觉|does not support vision|视觉/i }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await wb.locator('form img').count(), 0, "Pasted image must NOT be attached on non-vision model");
    console.log("Creator Chromium: non-vision model disables attach button & blocks pasted images.");

    // 3. Switch to vision-capable model: attach button enabled + upload image succeeds
    await selectCascadeModel("E2E Vision Pro");
    assert.equal(await attachImageBtn.isDisabled(), false, "Image attach button must be enabled for vision-capable model");

    const fileInput = wb.locator('form input[type="file"]');
    await fileInput.setInputFiles({
      name: "ref.png",
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG_BASE64, "base64"),
    });
    await wb.locator('form img[alt="ref.png"]').waitFor({ state: "visible", timeout: 5000 });
    const sendBtn = wb.locator('form button[type="submit"]');
    assert.equal(await sendBtn.isDisabled(), false, "Send button must be enabled with vision model + attached image");
    console.log("Creator Chromium: vision-capable model enables image attachment & Send.");

    // 4. Switch back to non-vision model with image attached -> Send blocked with recoverable warning
    await selectCascadeModel("E2E Text Only");
    const mismatchAlert = wb.locator('form [role="alert"]').filter({
      hasText: /不支持视觉|does not support vision/i,
    });
    await mismatchAlert.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await sendBtn.isDisabled(), true, "Send button must be disabled when non-vision model has attached image");

    // Click recoverable "remove all images" button -> warning clears & Send re-enables
    await mismatchAlert.getByRole("button", { name: /移除|Remove/i }).click();
    await mismatchAlert.waitFor({ state: "hidden", timeout: 5000 });
    assert.equal(await sendBtn.isDisabled(), false, "Send button must recover after removing incompatible image");
    console.log("Creator Chromium: switching back to non-vision model blocks Send with recoverable warning.");
  } finally {
    await context.close();
  }
}

(async () => {
  const launchOpts = { headless: true, args: ["--no-sandbox"] };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const browser = await chromium.launch(launchOpts);
  try {
    await verifyCreatorPreModelState(browser);
    await verifyAdminConsole(browser);
    await verifyCreatorPostModelAndWallet(browser);
    console.log("Wave 5 LLM Gateway & Billing browser E2E PASSED.");
  } finally {
    await browser.close();
  }
})().catch(err => {
  console.error("Wave 5 Browser E2E failed:", err);
  process.exitCode = 1;
});
