const origin = "https://ipostatus.kfintech.com";
const queryEndpoint = "https://0uz601ms56.execute-api.ap-south-1.amazonaws.com/prod/api/query?type=pan";
const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const cacheTime = 5 * 60 * 1000;
let issuesCache;

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent, Accept: "text/html,application/javascript" },
    redirect: "follow",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("KFin page unavailable");
  return response.text();
}

function parseIssueList(bundle) {
  const match = bundle.match(/rf\s*=\s*JSON\.parse\(\s*'((?:\\.|[^'])*)'\s*\)/);
  if (!match) throw new Error("Unexpected KFin issue list format");
  const raw = match[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Unexpected KFin issue list format");
  return parsed
    .filter((item) => item && item.clientId && typeof item.name === "string")
    .map((item) => ({ id: String(item.clientId), name: item.name.trim() }));
}

export async function getKfinIssues() {
  if (issuesCache?.expires > Date.now()) return issuesCache.issues;
  const page = await fetchText(`${origin}/`);
  const scriptPath = page.match(/<script[^>]+src=["']([^"']*main\.[^"']+\.js)["']/i)?.[1];
  if (!scriptPath) throw new Error("KFin app bundle not found");
  const bundle = await fetchText(new URL(scriptPath, `${origin}/`).href);
  const issues = parseIssueList(bundle);
  if (!issues.length) throw new Error("KFin issue list is empty");
  issuesCache = { issues, expires: Date.now() + cacheTime };
  return issues;
}

function parseCount(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

async function checkOne(clientId, pan) {
  let response;
  try {
    response = await fetch(queryEndpoint, {
      headers: {
        reqparam: pan,
        client_id: clientId,
        Origin: origin,
        Referer: `${origin}/`,
        Accept: "application/json, text/plain, */*",
        "User-Agent": userAgent,
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { status: "unavailable" };
  }
  if (response.status === 404) return { status: "no_record" };
  if (response.status === 429) return { status: "busy" };
  if (!response.ok) return { status: "unavailable" };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { status: "unavailable" };
  }
  const records = Array.isArray(payload?.data?.data) ? payload.data.data : null;
  if (!records) return { status: "unavailable" };
  if (records.length === 0) return { status: "no_record" };

  let total = 0;
  let applied = 0;
  for (const record of records) {
    const shares = parseCount(record?.All_Shares);
    if (shares === null) return { status: "unavailable" };
    total += shares;
    applied += parseCount(record?.App_Shares) ?? 0;
  }
  if (!Number.isSafeInteger(total)) return { status: "unavailable" };
  return total > 0 ? { status: "allotted", shares: total, applied } : { status: "not_allotted", applied };
}

export async function checkKfinAllotments(clientId, pans) {
  const results = [];
  for (const pan of pans) results.push(await checkOne(clientId, pan));
  return results;
}
