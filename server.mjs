import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import handler from "./api/allotment.mjs";

const staticFiles = {
  "/": ["index.html", "text/html"],
  "/index.html": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/styles.css": ["styles.css", "text/css"],
};
const port = Number(process.env.PORT ?? 4173);

createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  if (pathname === "/api/allotment") {
    void handler(request, response);
    return;
  }
  const file = Object.hasOwn(staticFiles, pathname) ? staticFiles[pathname] : null;
  if (!file || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": `${file[1]}; charset=utf-8`, "X-Content-Type-Options": "nosniff" });
  if (request.method === "HEAD") response.end();
  else createReadStream(new URL(file[0], import.meta.url)).pipe(response);
}).listen(port, "127.0.0.1", () => console.log(`IPO tracker listening at http://127.0.0.1:${port}`));
