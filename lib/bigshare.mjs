const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const origin = "https://ipo.bigshareonline.com";
const statusPage = `${origin}/IPO_Status.html`;
const queryEndpoint = `${origin}/Data.aspx/FetchIpodetails`;
const cacheTime = 5 * 60 * 1000;
let issuesCache;

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseIssueList(html) {
  const select = html.match(/<select[^>]*id=["']?ddlCompany["']?[\s\S]*?<\/select>/i)?.[0];
  if (!select) throw new Error("Unexpected Bigshare status page format");
  const issues = [];
  for (const match of select.matchAll(/<option[^>]*value=["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi)) {
    const id = match[1].trim();
    const name = decodeEntities(match[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (id && name && !/^-+$/.test(name)) issues.push({ id, name });
  }
  return issues;
}

export async function getBigshareIssues() {
  if (issuesCache?.expires > Date.now()) return issuesCache.issues;
  const response = await fetch(statusPage, {
    headers: { "User-Agent": userAgent, Accept: "text/html,application/xhtml+xml" },
    redirect: "follow",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Bigshare status page unavailable");
  const issues = parseIssueList(await response.text());
  if (!issues.length) throw new Error("Bigshare issue list is empty");
  issuesCache = { issues, expires: Date.now() + cacheTime };
  return issues;
}

function parseCount(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.replace(/[,\s]/g, "");
  if (text === "") return null;
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

async function checkOne(companyId, pan) {
  let response;
  try {
    response = await fetch(queryEndpoint, {
      method: "POST",
      headers: {
        "User-Agent": userAgent,
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json, text/javascript, */*; q=0.01",
        Origin: origin,
        Referer: statusPage,
        "X-Requested-With": "XMLHttpRequest",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
      },
      body: JSON.stringify({
        Applicationno: "",
        Company: companyId,
        SelectionType: "PN",
        PanNo: pan,
        txtcsdl: "",
        txtDPID: "",
        txtClId: "",
        ddlType: "0",
        lang: "en",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { status: "unavailable" };
  }
  if (response.status === 429 || response.status === 503) return { status: "busy" };
  if (!response.ok) return { status: "unavailable" };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { status: "unavailable" };
  }
  const data = payload?.d;
  if (!data) return { status: "unavailable" };
  if (data.Status === "NOTFOUND") return { status: "no_record" };
  if (data.Status === "RATELIMIT") return { status: "busy" };
  if (data.Status && data.Status !== "OK") return { status: "unavailable" };

  const records = data.MatchCount > 1 && Array.isArray(data.Records) && data.Records.length ? data.Records : [data];
  let total = 0;
  let applied = 0;
  for (const record of records) {
    const shares = parseCount(record?.ALLOTED);
    if (shares === null) return { status: "unavailable" };
    total += shares;
    applied += parseCount(record?.APPLIED) ?? 0;
  }
  if (!Number.isSafeInteger(total)) return { status: "unavailable" };
  return total > 0 ? { status: "allotted", shares: total, applied } : { status: "not_allotted", applied };
}

export async function checkBigshareAllotments(companyId, pans) {
  const results = [];
  for (const pan of pans) results.push(await checkOne(companyId, pan));
  return results;
}
