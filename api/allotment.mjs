import { Readable } from "node:stream";
import { handleAllotment } from "../lib/allotment-api.mjs";
import { startBrowser } from "../lib/node-browser.mjs";

export default async function handler(request, response) {
  try {
    const options = { method: request.method, headers: request.headers };
    if (!["GET", "HEAD"].includes(request.method)) {
      options.body = request.body === undefined ? Readable.toWeb(request)
        : typeof request.body === "string" ? request.body : JSON.stringify(request.body);
      options.duplex = "half";
    }
    const webRequest = new Request(new URL(request.url, "http://localhost"), options);
    const result = await handleAllotment(webRequest, { startBrowser });
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ error: "The allotment service is unavailable." }));
  }
}
