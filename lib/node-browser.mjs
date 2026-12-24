import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

export async function startBrowser() {
  const systemPaths = process.platform === "win32" ? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ] : [];
  const localBrowser = process.env.CHROME_PATH || systemPaths.find(existsSync);
  if (localBrowser) return puppeteer.launch({ executablePath: localBrowser, headless: true });

  const { default: chromium } = await import("@sparticuz/chromium");
  return puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: "shell" });
}
