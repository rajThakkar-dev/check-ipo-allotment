import { copyFile, mkdir } from "node:fs/promises";

const assetsDir = new URL("../worker-assets/", import.meta.url);
await mkdir(assetsDir, { recursive: true });
await Promise.all(["index.html", "app.js", "styles.css"].map((file) =>
  copyFile(new URL(`../${file}`, import.meta.url), new URL(file, assetsDir)),
));
