// PROTOTYPE — local static server; no dependencies, persistence, or production use.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

http
  .createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const requestedPath = pathname === "/" ? "/index.html" : pathname;
    const filePath = path.join(root, requestedPath);

    fs.readFile(filePath, (error, contents) => {
      if (error) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      response.writeHead(200, {
        "Content-Type": contentTypes[path.extname(filePath)] ?? "text/plain",
        "Cache-Control": "no-store",
      });
      response.end(contents);
    });
  })
  .listen(4179, "127.0.0.1", () => {
    console.log("TransitStay prototype: http://127.0.0.1:4179/?variant=A");
  });
