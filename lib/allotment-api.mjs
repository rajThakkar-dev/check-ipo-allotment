import { getRegistrarCatalogue, registrars } from "./registrars.mjs";
import { checkMufgAllotments } from "./mufg.mjs";
import { checkKfinAllotments } from "./kfin.mjs";
import { checkBigshareAllotments } from "./bigshare.mjs";

const panFormat = /^[A-Z]{5}\d{4}[A-Z]$/;
const issueIdFormat = /^[A-Za-z0-9_-]{1,32}$/;
const maxBodyBytes = 1024;
let activeChecks = 0;

function send(status, payload, headers = {}) {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > maxBodyBytes) {
        await reader.cancel();
        throw new Error("Body too large");
      }
      bytes.set(value, length);
      length += value.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
  } finally {
    reader.releaseLock();
  }
}

export async function handleAllotment(request, {
  startBrowser, allowCheck, loadCatalogue = getRegistrarCatalogue,
}) {
  if (request.method === "GET") {
    try {
      return send(200, await loadCatalogue());
    } catch {
      return send(502, { error: "The registrar IPO lists are unavailable. Try again shortly." });
    }
  }
  if (request.method !== "POST") return send(405, { error: "Use GET or POST." }, { Allow: "GET, POST" });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    return send(415, { error: "Send a JSON request." });
  }
  if (["cross-site", "same-site"].includes(request.headers.get("Sec-Fetch-Site"))) {
    return send(403, { error: "Open the allotment checker to make a request." });
  }

  let body;
  try {
    body = await readBody(request);
  } catch {
    return send(400, { error: "Invalid request." });
  }
  const { registrar, issueId, pans } = body ?? {};
  if (typeof registrar !== "string" || !Object.hasOwn(registrars, registrar)) {
    return send(400, { error: "Choose a supported registrar and one to three distinct PANs." });
  }
  if (!registrars[registrar].automated) {
    return send(400, { error: "Automatic checks are not available for this registrar. Open their portal instead." });
  }
  if (typeof issueId !== "string" || !issueIdFormat.test(issueId) || !Array.isArray(pans)
      || pans.length < 1 || pans.length > 3 || new Set(pans).size !== pans.length
      || !pans.every((pan) => typeof pan === "string" && panFormat.test(pan))) {
    return send(400, { error: "Choose a supported IPO and one to three distinct PANs." });
  }

  if (activeChecks >= 2) {
    return send(429, { error: "The checker is busy. Try again shortly." }, { "Retry-After": "20" });
  }
  activeChecks += 1;
  try {
    if (allowCheck && !await allowCheck(request)) {
      return send(429, { error: "Too many checks. Please try again in a minute." }, { "Retry-After": "60" });
    }
    const { issues } = await loadCatalogue();
    if (!issues.some((issue) => issue.registrar === registrar && issue.id === issueId)) {
      return send(404, { error: "This IPO is no longer listed with that registrar. Reload the IPO list and try again." });
    }

    const checkers = {
      mufg: () => checkMufgAllotments(issueId, pans, startBrowser),
      kfin: () => checkKfinAllotments(issueId, pans),
      bigshare: () => checkBigshareAllotments(issueId, pans),
    };
    return send(200, { results: await checkers[registrar]() });
  } catch (error) {
    if (error?.code === "browser_capacity") {
      return send(429, { error: "MUFG’s browser allowance is busy or used up. You can check on MUFG’s portal." }, { "Retry-After": "60" });
    }
    return send(502, { error: "The registrar lookup is unavailable. Try again shortly." });
  } finally {
    activeChecks -= 1;
  }
}
