import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { loadCatalog } from "./catalog.js";

const html = (value) => value.replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);

function page(title, content) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${html(title)}</title>
<style>
  :root { color-scheme: light dark; font: 1rem/1.6 system-ui, sans-serif; }
  body { max-width: 48rem; margin: 2rem auto; padding-inline: 1rem; overflow-wrap: anywhere; }
  input, button { font: inherit; }
  input { max-width: 100%; }
  li { margin-block: .4rem; }
</style>
<main>${content}</main></html>`;
}

export function directoryServer(files) {
  const paths = [...files.keys()].sort();
  const server = createServer((req, res) => {
    const send = (status, title, content) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        ...(status === 405 ? { Allow: "GET, HEAD" } : {}),
      });
      res.end(req.method === "HEAD" ? undefined : page(title, content));
    };
    const port = server.address().port;
    if (req.headers.host !== "127.0.0.1:" + port && req.headers.host !== "localhost:" + port) {
      return send(403, "Local requests only", "<h1>Local requests only</h1>");
    }
    if (!["GET", "HEAD"].includes(req.method)) return send(405, "Read-only directory", "<h1>Read-only directory</h1>");
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) return send(400, "Invalid request", "<h1>Invalid request</h1>");
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/") {
      const q = url.searchParams.get("q") ?? "";
      const matches = paths.filter((path) => path.toLowerCase().includes(q.toLowerCase()));
      return send(200, "IPFS forward directory", `
        <h1>IPFS forward directory</h1>
        <p>Browse locally, then choose where to open a file.</p>
        <form action="/" method="get"><label for="q">Filter paths</label>
          <input id="q" name="q" value="${html(q)}"><button>Filter</button></form>
        <p>${matches.length} of ${paths.length} files</p>
        ${matches.length ? "<ul>" + matches.map((path) =>
          `<li><a href="/file?path=${encodeURIComponent(path)}">${html(path)}</a></li>`).join("") + "</ul>" : "<p>No matching files.</p>"}`);
    }
    if (url.pathname === "/file") {
      const path = url.searchParams.get("path");
      const destinations = files.get(path);
      if (destinations) return send(200, path, `
        <p><a href="/">Back to directory</a></p>
        <h1>${html(path)}</h1>
        <p>Opening one of these links hands the file request to that service or protocol handler. This directory has not verified availability or that the copies match.</p>
        <ul>${destinations.map(([label, href]) =>
          `<li><a href="${html(href)}">${html(label)}</a></li>`).join("")}</ul>`);
    }
    return send(404, "File not found", '<h1>File not found</h1><p><a href="/">Back to directory</a></p>');
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [catalogPath, portString = "8080", ...extra] = process.argv.slice(2);
    const port = Number(portString);
    if (!catalogPath || !/^\d+$/.test(portString) || port < 0 || port > 65535 || extra.length) {
      throw new Error("Usage: npm start -- <catalog.json> [port]");
    }
    const files = loadCatalog(JSON.parse(await readFile(catalogPath, "utf8")));
    const server = directoryServer(files);
    server.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
    server.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
