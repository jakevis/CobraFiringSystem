/**
 * Serves the exported web build (dist/, from `npm run build:web`) over plain
 * HTTP on the local network, so a phone browser on the same WiFi can use it.
 *
 *   npm run serve:web                 # http://<this computer's LAN IP>:8090
 *   npm run serve:web -- --port 8092
 *
 * Any path that is not a file gets index.html, so direct links such as
 * /Settings or /Modules/2 work. Plain HTTP on purpose: a page loaded over
 * https may not call the bridge's http API (mixed content).
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve } from "node:path";

const args = process.argv.slice(2);
const i = args.indexOf("--port");
const PORT = Number(i >= 0 && args[i + 1] ? args[i + 1] : (process.env.PORT ?? "8090"));
const ROOT = resolve(__dirname, "..", "dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

if (!existsSync(join(ROOT, "index.html"))) {
  console.error(`No web build in ${ROOT}. Run: npm run build:web`);
  process.exit(1);
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  let rel: string;
  try {
    rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  } catch {
    rel = "";
  }
  let file = join(ROOT, rel);
  if (!file.startsWith(ROOT) || !existsSync(file) || !statSync(file).isFile()) file = join(ROOT, "index.html");
  const html = file.endsWith(".html");
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    // index.html always fresh; hashed bundles can be cached.
    "Cache-Control": html ? "no-store" : "public, max-age=31536000, immutable",
  });
  createReadStream(file).pipe(res);
}).listen(PORT, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((n) => n && n.family === "IPv4" && !n.internal)
    .map((n) => n!.address);
  console.log(`Cobra Bridge web build on http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  from a phone on the same network: http://${ip}:${PORT}`);
});
