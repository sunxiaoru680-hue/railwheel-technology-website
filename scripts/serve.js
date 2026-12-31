import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const port = Number(process.env.PORT || 3001);
const root = path.resolve("dist");
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp4": "video/mp4",
  ".json": "application/json; charset=utf-8"
};

if (!process.env.INQUIRY_STORE_DIR) process.env.INQUIRY_STORE_DIR = path.resolve("tmp/inquiries");
if (!process.env.INQUIRY_ALLOW_LOCAL_SAVE) process.env.INQUIRY_ALLOW_LOCAL_SAVE = "1";
if (!process.env.ANALYTICS_STORE_DIR) process.env.ANALYTICS_STORE_DIR = path.resolve("tmp/inquiries");

const apiHandlers = {
  "/api/inquiry": (await import(pathToFileURL(path.resolve("api/inquiry.js")).href)).default,
  "/api/analytics": (await import(pathToFileURL(path.resolve("api/analytics.js")).href)).default
};

const host = "127.0.0.1";

createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${port}`);
  if (apiHandlers[url.pathname]) {
    await apiHandlers[url.pathname](req, res);
    return;
  }
  let filePath = path.join(root, decodeURIComponent(url.pathname));
  if (url.pathname.endsWith("/")) filePath = path.join(filePath, "index.html");
  const missing = !existsSync(filePath) || statSync(filePath).isDirectory();
  if (missing) filePath = path.join(root, "404.html");
  if (!existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  res.writeHead(missing ? 404 : 200, { "Content-Type": types[path.extname(filePath)] || "application/octet-stream" });
  createReadStream(filePath).pipe(res);
}).listen(port, host, () => {
  console.log(`Railwheel site preview: http://localhost:${port}/`);
});
