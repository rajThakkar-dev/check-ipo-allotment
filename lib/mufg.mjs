const origin = "https://in.mpms.mufg.com";
const lookupPage = `${origin}/Initial_Offer/public-issues.html`;
const catalogueEndpoint = `${origin}/Initial_Offer/IPO.aspx/GetDetails`;
const catalogueCacheTime = 5 * 60 * 1000;
let catalogueCache;

export async function getMufgIssues() {
  if (catalogueCache?.expires > Date.now()) return catalogueCache.issues;

  // The public portal uses this request to populate its company picker.
  const response = await fetch(catalogueEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: "{}",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("MUFG catalogue unavailable");
  const { d: xml } = await response.json();
  if (typeof xml !== "string" || !/^\s*(?:<\?xml[^>]*>\s*)?<NewDataSet\b/i.test(xml)) {
    throw new Error("Unexpected MUFG catalogue format");
  }

  const issues = [];
  for (const [, row] of xml.matchAll(/<Table>([\s\S]*?)<\/Table>/g)) {
    const id = row.match(/<company_id>\s*(\d+)\s*<\/company_id>/)?.[1];
    const name = row.match(/<companyname>([^<]+)<\/companyname>/)?.[1].trim();
    if (id && name) issues.push({ id, name: name.replaceAll("&amp;", "&") });
  }
  catalogueCache = { issues, expires: Date.now() + catalogueCacheTime };
  return issues;
}

async function checkOne(browser, issueId, pan) {
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(8000);
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== origin) void request.abort().catch(() => {});
      else void request.continue().catch(() => {});
    });
    const response = await page.goto(lookupPage, { waitUntil: "domcontentloaded", timeout: 12000 });
    if (!response?.ok() || new URL(page.url()).origin !== origin) return { status: "unavailable" };

    await page.waitForFunction((id) => [...(document.querySelector("#ddlCompany")?.options ?? [])]
      .some((option) => option.value === id), {}, issueId);
    await page.select("#ddlCompany", issueId);

    // Use the registrar's own form and leave any verification to that form.
    const verificationRequired = await page.evaluate(() => Boolean(document.querySelector(
      '#txtCaptch, iframe[src*="recaptcha"], iframe[src*="hcaptcha"]',
    )?.getClientRects().length));
    if (verificationRequired) return { status: "verification_required" };
    await page.waitForSelector("#txtStat", { visible: true });
    await page.type("#txtStat", pan);
    await page.focus("#btnsearc");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const result = document.querySelector("#tbl_DetSec");
      const message = document.querySelector("#dialog");
      return (result?.getClientRects().length && /Securities Allotted/i.test(result.textContent))
        || (message?.getClientRects().length && message.textContent.trim());
    });

    return await page.evaluate(() => {
      const dialog = document.querySelector("#dialog");
      const message = dialog?.getClientRects().length ? dialog.textContent : "";
      if (/captcha|verification/i.test(message)) return { status: "verification_required" };
      if (/no record found/i.test(message)) return { status: "no_record" };
      if (message.trim()) return { status: "unavailable" };

      const cells = [...document.querySelectorAll("#tbl_DetSec td")];
      const shares = cells.filter((cell) => /^Securities Allotted$/i.test(cell.textContent.trim()))
        .map((cell) => cell.nextElementSibling?.textContent.trim().replaceAll(",", ""));
      if (!shares.length || shares.some((value) => !/^\d+$/.test(value ?? ""))) return { status: "unavailable" };
      const total = shares.reduce((sum, value) => sum + Number(value), 0);
      if (!Number.isSafeInteger(total)) return { status: "unavailable" };
      return { status: total > 0 ? "allotted" : "not_allotted", shares: total };
    });
  } catch {
    return { status: "unavailable" };
  } finally {
    await page.close().catch(() => {});
  }
}

export async function checkMufgAllotments(issueId, pans, startBrowser) {
  const browser = await startBrowser();
  try {
    const results = [];
    for (const pan of pans) results.push(await checkOne(browser, issueId, pan));
    return results;
  } finally {
    await browser.close().catch(() => {});
  }
}
