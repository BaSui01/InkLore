import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

function resolveLocalChromeExecutable() {
  if (process.env.PLAYWRIGHT_CHROME_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROME_PATH)) {
    return process.env.PLAYWRIGHT_CHROME_PATH;
  }
  const localAppData = process.env.LOCALAPPDATA || "";
  const msPlaywrightDir = path.join(localAppData, "ms-playwright");
  if (fs.existsSync(msPlaywrightDir)) {
    const entries = fs.readdirSync(msPlaywrightDir).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const dir of entries) {
      for (const rel of ["chrome-win64/chrome.exe", "chrome-win/chrome.exe", "chrome-linux/chrome"]) {
        const candidate = path.join(msPlaywrightDir, dir, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  const sysCandidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  for (const c of sysCandidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

const executablePath = resolveLocalChromeExecutable();

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [["list"]],
  use: {
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
});
