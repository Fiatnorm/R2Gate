// Local preview with synthetic R2 data; no Cloudflare credentials or writes.
import http from "node:http";
import worker from "../dist/_worker.js";

const port = 8799;
const objects = [
  { key: "argo-singbox.sh.sha256", size: 82, type: "application/octet-stream" },
  { key: "argo-singbox.sh", size: 261327, type: "text/x-sh" },
  { key: "reports/报告 <Q>& ?.docx", size: 2457600, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { key: "releases/r2gate-desktop-preview-2026.12.22.zip", size: 18245248, type: "application/zip" },
  { key: "private.txt", size: 4096, type: "text/plain" },
].map(({ key, size, type }) => ({
  key,
  size,
  uploaded: new Date("2026-12-18T02:31:24Z"),
  httpMetadata: { contentType: type },
}));

const findObject = (key) => {
  const item = objects.find((entry) => entry.key === key);
  if (!item) return null;
  const body = `Preview file: ${item.key}`;
  return {
    body,
    size: Buffer.byteLength(body),
    uploaded: item.uploaded,
    httpEtag: '"preview"',
    writeHttpMetadata: (headers) => headers.set("content-type", item.httpMetadata.contentType),
  };
};

const env = {
  KEYS: "# Local preview keys\nprivate.txt: preview-key&value",
  TOKEN: "preview-token",
  BUCKET: {
    list: async () => ({ objects, truncated: false }),
    get: async (key) => findObject(key),
    head: async (key) => findObject(key),
  },
};

http.createServer(async (request, response) => {
  try {
    const result = await worker.fetch(new Request(`http://127.0.0.1:${port}${request.url}`, {
      method: request.method,
    }), env);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    console.error(error);
    response.writeHead(500);
    response.end("Local preview failed.");
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`Home (redirects to /_files): http://127.0.0.1:${port}/`);
  console.log(`Public files: http://127.0.0.1:${port}/_files`);
  console.log(`All files: http://127.0.0.1:${port}/_files?token=preview-token`);
  console.log(`Status: http://127.0.0.1:${port}/_status`);
});
