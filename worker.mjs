import puppeteer from "@cloudflare/puppeteer";
import { handleAllotment } from "./lib/allotment-api.mjs";
import { getRegistrarCatalogue } from "./lib/registrars.mjs";

async function launchBrowser(binding) {
  try {
    return await puppeteer.launch(binding);
  } catch (error) {
    if (error?.status === 429 || error?.statusCode === 429 || /\b429\b|browser time limit/i.test(error?.message ?? "")) {
      throw Object.assign(new Error("Browser allowance reached"), { code: "browser_capacity" });
    }
    throw error;
  }
}

async function loadCatalogue(request, context) {
  const cache = caches.default;
  const key = new Request(new URL("/api/allotment", request.url));
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) return hit.json();

  const catalogue = await getRegistrarCatalogue({ shareInFlight: false });
  const remainingSeconds = Math.floor((catalogue.checkedAt + 300_000 - Date.now()) / 1000);
  if (remainingSeconds > 0) {
    const response = Response.json(catalogue, { headers: { "Cache-Control": `public, max-age=${remainingSeconds}` } });
    context.waitUntil(cache.put(key, response).catch(() => {}));
  }
  return catalogue;
}

export default {
  fetch(request, env, context) {
    if (new URL(request.url).pathname !== "/api/allotment") return new Response("Not found", { status: 404 });
    return handleAllotment(request, {
      startBrowser: () => launchBrowser(env.BROWSER),
      allowCheck: async (req) => {
        const key = req.headers.get("CF-Connecting-IP") ?? "unidentified";
        return (await env.CHECK_LIMITER.limit({ key })).success;
      },
      loadCatalogue: () => loadCatalogue(request, context),
    });
  },
};
