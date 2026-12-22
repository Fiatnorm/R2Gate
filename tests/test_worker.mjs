import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import worker from "../dist/_worker.js";
import { onRequest } from "../functions/_middleware.js";

const REPO_LICENSE = readFileSync(new URL("../LICENSE", import.meta.url), "utf8").trim();

function makeObject(key) {
  const body = `body:${key}`;
  return {
    body,
    size: Buffer.byteLength(body),
    uploaded: new Date("2026-08-25T00:00:00.000Z"),
    httpEtag: `etag-${encodeURIComponent(key)}`,
    writeHttpMetadata(headers) {
      headers.set("content-type", "text/plain");
    },
  };
}

function makeListedObject(key, size = 128) {
  return {
    key,
    size,
    uploaded: new Date("2026-08-25T00:00:00.000Z"),
    httpMetadata: { contentType: "text/plain" },
  };
}

function makeBucket({
  missing = [],
  failing = [],
  listed = [],
  listPages = {},
  listFailing = false,
} = {}) {
  const calls = { get: [], head: [], list: [] };

  return {
    calls,
    async get(key) {
      calls.get.push(key);
      if (failing.includes(key)) throw new Error("R2 unavailable");
      return missing.includes(key) ? null : makeObject(key);
    },
    async head(key) {
      calls.head.push(key);
      if (failing.includes(key)) throw new Error("R2 unavailable");
      return missing.includes(key) ? null : makeObject(key);
    },
    async list(options = {}) {
      calls.list.push({ ...options });
      if (listFailing) throw new Error("R2 unavailable");
      const cursor = options.cursor || "";
      return Object.hasOwn(listPages, cursor)
        ? listPages[cursor]
        : { objects: listed, truncated: false };
    },
  };
}

async function assertErrorPage(response, status, messages) {
  const expectedMessages = Array.isArray(messages) ? messages : [messages];
  const isClientError = status >= 400 && status < 500;
  assert.equal(response.status, status);
  assert.match(response.headers.get("content-type"), /^text\/html/);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, HEAD, OPTIONS");
  assert.equal(response.headers.get("access-control-max-age"), "86400");
  const body = await response.text();
  assert.match(body, /<h1>Status<\/h1>/);
  for (const message of expectedMessages) assert.ok(body.includes(message));
  if (expectedMessages.length > 1) {
    assert.ok(body.includes(`${expectedMessages.length} configuration issues found`));
    assert.equal((body.match(/<li>/g) || []).length, expectedMessages.length);
  }
  assert.match(body, new RegExp(`ERROR ${status}`));
  if (isClientError) {
    assert.match(body, /href="\/_files" data-nav[\s\S]*Files/);
    assert.match(body, /Request error/);
  } else {
    assert.match(body, /class="nav-item disabled" aria-disabled="true"[\s\S]*Files/);
    assert.doesNotMatch(body, /<a class="nav-item" href="\/_files" data-nav>[\s\S]*Files/);
  }
  assert.match(body, /<button class="nav-item license" type="button" popovertarget="license-dialog" aria-haspopup="dialog">/);
  assert.match(body, /id="license-dialog" popover role="dialog" aria-labelledby="license-title"/);
  assert.doesNotMatch(body, /aria-modal="true"/);
  const licenseBody = REPO_LICENSE
    .replace(/\r\n/g, "\n")
    .replace(/^MIT License\n\n/, "")
    .replace(/"/g, "&quot;");
  assert.ok(body.includes(licenseBody));
  assert.match(body, /popovertargetaction="hide" aria-label="Close MIT License" autofocus/);
  assert.doesNotMatch(body, /raw\.githubusercontent\.com\/Fiatnorm\/R2Gate\/refs\/heads\/main\/LICENSE/);
}

test("UI scripts are hash-authorized and Copy preserves encoded file access links", async () => {
  const key = 'folder/报告 <script>& "?.txt';
  const env = {
    BUCKET: makeBucket({ missing: ["missing.txt"], listed: [makeListedObject(key), makeListedObject("public.txt")] }),
    KEYS: JSON.stringify({ [key]: 'key&"value' }),
    TOKEN: "browse-token",
  };
  for (const path of ["/_files", "/_status", "/_files?token=browse-token", "/missing.txt"]) {
    const response = await worker.fetch(new Request(`https://example.com${path}`), env);
    const body = await response.text();
    assert.match(body, /<title>R2Gate<\/title>/);
    const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    const hash = createHash("sha256").update(scripts[0][1]).digest("base64");
    const csp = response.headers.get("content-security-policy");
    assert.ok(csp.includes(`script-src 'sha256-${hash}'`));
    assert.ok(csp.includes("connect-src 'self'"));
    assert.doesNotMatch(csp, /script-src 'unsafe-inline'/);
    assert.match(body, /class="theme-toggle"/);
    assert.match(body, /:root\[data-theme="light"\]/);
    assert.doesNotMatch(scripts[0][1], /browse-token|key&amp;/);
    if (path.startsWith("/_files")) {
      const rows = [...body.matchAll(/<li class="file-row">([\s\S]*?)<\/li>/g)];
      assert.equal(rows.length, path === "/_files" ? 1 : 2);
      for (const [, row] of rows) {
        assert.match(row, /class="copy-button"[\s\S]*class="open-button"[\s\S]*class="download-button"/);
        const open = row.match(/class="open-button" href="([^"]+)"/)[1];
        const copy = row.match(/class="copy-button" type="button" data-copy-href="([^"]+)"/)[1];
        assert.equal(copy, open);
        assert.doesNotMatch(copy, /download=|token=|sig=/);
      }
      if (path.includes("token=")) {
        assert.match(body, /data-copy-href="\/_files\?object=folder%2F[^\"]+&amp;key=key%26%22value"/);
      }
      assert.doesNotMatch(body, /<script>&/);
      assert.doesNotMatch(body, /Protected access|Public access|class="top-meta"/);
    }
  }
});

test("Pages middleware routes requests directly to dist/_worker.js without leaking repo files", async () => {
  const bucket = makeBucket({ missing: ["upload_r2.py", "dist/_worker.js"] });
  const env = { BUCKET: bucket, KEYS: "{}", TOKEN: "my-token" };
  let nextCalled = false;
  const next = () => {
    nextCalled = true;
    return new Response("static leak", { status: 200 });
  };

  const ok = await onRequest({ request: new Request("https://example.pages.dev/_status"), env, next });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /R2Gate is running successfully\./);
  assert.equal(nextCalled, false);

  const rootRedirect = await onRequest({ request: new Request("https://example.pages.dev/"), env, next });
  assert.equal(rootRedirect.status, 302);
  assert.equal(rootRedirect.headers.get("location"), "/_files");
  assert.equal(nextCalled, false);

  const files = await onRequest({ request: new Request("https://example.pages.dev/_files"), env, next });
  assert.equal(files.status, 200);
  assert.match(await files.text(), /Public files/);
  assert.equal(nextCalled, false);

  const blocked = await onRequest({
    request: new Request("https://example.pages.dev/upload_r2.py"),
    env,
    next,
  });
  await assertErrorPage(blocked, 404, "Not Found");
  assert.equal(nextCalled, false);
});

test("root reports deployment configuration and rejects legacy variable names", async () => {
  let response = await worker.fetch(new Request("https://example.com/"), {});
  await assertErrorPage(response, 500, [
    "R2 bucket binding is not configured",
    "KEYS variable is not configured",
    "TOKEN variable is not configured",
  ]);

  const bucket = makeBucket();
  response = await worker.fetch(new Request("https://example.com/"), {
    BUCKET: bucket,
    ACCESS_KEYS: "{}",
    BROWSE_UUID: "legacy-uuid",
    DISPLAY_TIME_ZONE: "UTC",
  });
  await assertErrorPage(response, 500, [
    "KEYS variable is not configured",
    "TOKEN variable is not configured",
  ]);

  response = await worker.fetch(new Request("https://example.com/"), { BUCKET: bucket });
  await assertErrorPage(response, 500, [
    "KEYS variable is not configured",
    "TOKEN variable is not configured",
  ]);

  response = await worker.fetch(new Request("https://example.com/"), {
    BUCKET: bucket,
    KEYS: "{}",
  });
  await assertErrorPage(response, 500, "TOKEN variable is not configured");

  for (const invalidKeys of [
    "[]",
    "null",
    '"string"',
    "123",
    "{not-json",
    JSON.stringify({ "private.txt": 123 }),
    JSON.stringify({ "private.txt": "" }),
    JSON.stringify({ "private.txt": "   " }),
    JSON.stringify({ "": "file-key" }),
    JSON.stringify({ "   ": "file-key" }),
    JSON.stringify({ "private.txt": "x".repeat(4097) }),
    JSON.stringify({ ["x".repeat(4097)]: "file-key" }),
    "# All files are public",
    "private.txt: file-key",
    "private.txt = file-key",
    "missing-separator",
  ]) {
    response = await worker.fetch(new Request("https://example.com/"), {
      BUCKET: bucket,
      KEYS: invalidKeys,
      TOKEN: "browse-token",
    });
    await assertErrorPage(response, 500, "Invalid KEYS configuration");
  }

  for (const invalidToken of ["x".repeat(129), " browse-token", "browse-token\n"]) {
    response = await worker.fetch(new Request("https://example.com/"), {
      BUCKET: bucket,
      KEYS: "{}",
      TOKEN: invalidToken,
    });
    await assertErrorPage(response, 500, "Invalid TOKEN configuration");
  }

  response = await worker.fetch(new Request("https://example.com/"), {
    BUCKET: bucket,
    KEYS: "{not-json",
    TZ: "Not/A_Time_Zone",
  });
  await assertErrorPage(response, 500, [
    "Invalid KEYS configuration",
    "TOKEN variable is not configured",
    "Invalid TZ configuration",
  ]);

  response = await worker.fetch(new Request("https://example.com/_status"), {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "my-token",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/html/);
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const body = await response.text();
  assert.match(body, /<title>R2Gate<\/title>/);
  assert.match(body, /R2Gate is running successfully\./);
  assert.match(body, /<h1>Status<\/h1>/);
  assert.match(body, /class="nav-item active" aria-current="page"[\s\S]*Status/);
  assert.match(body, /href="\/_files" data-nav[\s\S]*Files/);
  assert.match(body, /href="https:\/\/github\.com\/Fiatnorm\/R2Gate" target="_blank" rel="noopener noreferrer"/);
  assert.match(body, /<button class="nav-item license" type="button" popovertarget="license-dialog" aria-haspopup="dialog">/);
  assert.match(body, /href="\/favicon\.svg"/);
  assert.match(body, /id="brand-orange"/);
  assert.match(body, /\.files-view, \.status-view \{ width: min\(1200px, 100%\); margin: 0 auto; \}/);
  assert.match(body, /\.status-view \{ display: grid; align-content: center; min-height: calc\(100vh - 240px\); \}/);
  assert.doesNotMatch(body, /class="file-list"/);

  const listCallsBeforeRedirect = bucket.calls.list.length;
  const rootResponse = await worker.fetch(new Request("https://example.com/"), {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "my-token",
  });
  assert.equal(rootResponse.status, 302);
  assert.equal(rootResponse.headers.get("location"), "/_files");
  assert.equal(rootResponse.headers.get("cache-control"), "private, no-store");
  assert.equal(rootResponse.headers.get("referrer-policy"), "no-referrer");
  assert.equal(rootResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(rootResponse.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(rootResponse.headers.get("access-control-allow-origin"), "*");
  assert.equal(await rootResponse.text(), "");
  assert.equal(bucket.calls.list.length, listCallsBeforeRedirect);

  const rootHeadResponse = await worker.fetch(new Request("https://example.com/", { method: "HEAD" }), {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "my-token",
  });
  assert.equal(rootHeadResponse.status, 302);
  assert.equal(rootHeadResponse.headers.get("location"), "/_files");
  assert.equal(bucket.calls.list.length, listCallsBeforeRedirect);

  for (const rejectedRoot of [
    "https://example.com/?token=my-token",
    "https://example.com/?object=public.txt",
    "https://example.com/?cursor=next",
    "https://example.com/?sig=abc",
    "https://example.com/?foo=bar",
  ]) {
    const rejected = await worker.fetch(new Request(rejectedRoot), {
      BUCKET: bucket,
      KEYS: "{}",
      TOKEN: "my-token",
    });
    await assertErrorPage(rejected, 400, "Bad Request");
  }
  const rejectedHead = await worker.fetch(
    new Request("https://example.com/?token=my-token", { method: "HEAD" }),
    { BUCKET: bucket, KEYS: "{}", TOKEN: "my-token" },
  );
  assert.equal(rejectedHead.status, 400);
  assert.equal(await rejectedHead.text(), "");
  assert.equal(bucket.calls.list.length, listCallsBeforeRedirect);

  const homeResponse = await worker.fetch(new Request("https://example.com/_files"), {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "my-token",
  });
  assert.equal(homeResponse.status, 200);
  const homeBody = await homeResponse.text();
  assert.match(homeBody, /<title>R2Gate<\/title>/);
  assert.match(homeBody, /<h1>Public files<\/h1>/);
  assert.match(homeBody, /<a class="brand-lockup" href="\/_files" aria-label="R2Gate home">/);
  assert.match(homeBody, /<nav>[\s\S]*Status[\s\S]*Files[\s\S]*License[\s\S]*GitHub[\s\S]*<\/nav>/);
  assert.match(homeBody, /class="nav-item active" aria-current="page"[\s\S]*Files/);
  assert.match(homeBody, /href="\/_status" data-nav[\s\S]*Status/);

  response = await worker.fetch(new Request("https://example.com/"), {
    BUCKET: { get: bucket.get, head: bucket.head },
    KEYS: "{}",
    TOKEN: "my-token",
  });
  await assertErrorPage(response, 500, "R2 bucket binding is not configured");

  response = await worker.fetch(new Request("https://example.com/"), undefined);
  await assertErrorPage(response, 500, [
    "R2 bucket binding is not configured",
    "KEYS variable is not configured",
    "TOKEN variable is not configured",
  ]);
});

test("KEYS supports single-line and multi-line JSON formats only", async () => {
  const bucket = makeBucket({
    listed: [makeListedObject("a.txt"), makeListedObject("b.txt"), makeListedObject("public.txt")],
  });

  const formats = [
    '{"a.txt":"key:one","b.txt":"key=two"}',
    '{\n  "a.txt": "key:one",\n  "b.txt": "key=two"\n}',
  ];

  for (const rawKeys of formats) {
    const env = { BUCKET: bucket, KEYS: rawKeys, TOKEN: "short", TZ: "UTC" };

    const statusResponse = await worker.fetch(new Request("https://example.com/_status"), env);
    assert.equal(statusResponse.status, 200);

    const denied = await worker.fetch(new Request("https://example.com/a.txt"), env);
    assert.equal(denied.status, 403);

    const allowedA = await worker.fetch(new Request("https://example.com/a.txt?key=key%3Aone"), env);
    assert.equal(allowedA.status, 200);
    assert.equal(await allowedA.text(), "body:a.txt");

    const allowedB = await worker.fetch(new Request("https://example.com/b.txt?key=key%3Dtwo"), env);
    assert.equal(allowedB.status, 200);
    assert.equal(await allowedB.text(), "body:b.txt");

    const publicList = await worker.fetch(new Request("https://example.com/_files"), env);
    const publicHtml = await publicList.text();
    assert.match(publicHtml, /public\.txt/);
    assert.doesNotMatch(publicHtml, /a\.txt|b\.txt/);
    assert.match(publicHtml, /Uploaded \(UTC\)/);
  }

  const allPublicEnv = {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "short",
  };
  const allPublicList = await worker.fetch(new Request("https://example.com/_files"), allPublicEnv);
  assert.equal(allPublicList.status, 200);
  const allPublicHtml = await allPublicList.text();
  assert.match(allPublicHtml, /a\.txt/);
  assert.match(allPublicHtml, /b\.txt/);
  assert.match(allPublicHtml, /public\.txt/);

  for (const rejectedKeys of [
    "# All files are public",
    "a.txt: key-one",
    "b.txt = key=two",
  ]) {
    const rejected = await worker.fetch(new Request("https://example.com/_status"), {
      BUCKET: bucket,
      KEYS: rejectedKeys,
      TOKEN: "short",
    });
    await assertErrorPage(rejected, 500, "Invalid KEYS configuration");
  }
});

test("favicon is available without R2 configuration", async () => {
  let response = await worker.fetch(new Request("https://example.com/favicon.svg"), {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^image\/svg\+xml/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(await response.text(), /^<svg[\s\S]*<\/svg>$/);

  response = await worker.fetch(
    new Request("https://example.com/favicon.ico", { method: "HEAD" }),
    {},
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
});

test("OPTIONS returns global CORS headers without touching configuration", async () => {
  const response = await worker.fetch(
    new Request("https://example.com/private.txt?key=unverified", {
      method: "OPTIONS",
      headers: {
        Origin: "https://optidomain.example",
        "Access-Control-Request-Method": "GET",
      },
    }),
    {},
  );

  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, HEAD, OPTIONS");
  assert.equal(response.headers.get("access-control-max-age"), "86400");
});

test("file access handles CORS, keys, metadata headers, downloads, GET, HEAD, 404, and 405", async () => {
  const bucket = makeBucket({ missing: ["missing.txt"] });
  const env = {
    BUCKET: bucket,
    KEYS: JSON.stringify({ "private.txt": "file-key" }),
    TOKEN: "browse-token",
  };

  let response = await worker.fetch(new Request("https://example.com/private.txt"), env);
  await assertErrorPage(response, 403, "Forbidden");
  assert.equal(bucket.calls.get.length, 0);

  response = await worker.fetch(
    new Request("https://example.com/private.txt?key=file-key"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "body:private.txt");
  assert.equal(response.headers.get("etag"), "etag-private.txt");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-length"), String(Buffer.byteLength("body:private.txt")));
  assert.equal(response.headers.get("last-modified"), new Date("2026-08-25T00:00:00.000Z").toUTCString());

  response = await worker.fetch(
    new Request("https://example.com/public.txt?download=1"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-disposition"), "attachment; filename=\"public.txt\"; filename*=UTF-8''public.txt");
  assert.equal(await response.text(), "body:public.txt");

  response = await worker.fetch(
    new Request("https://example.com/_files?object=private.txt&key=file-key&download=1"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), "attachment; filename=\"private.txt\"; filename*=UTF-8''private.txt");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(await response.text(), "body:private.txt");

  response = await worker.fetch(
    new Request("https://example.com/_files?object=folder%2F%E6%8A%A5%E5%91%8A%20%22Q%22.txt&download=1"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-disposition"),
    "attachment; filename=\"__ _Q_.txt\"; filename*=UTF-8''%E6%8A%A5%E5%91%8A%20%22Q%22.txt",
  );

  response = await worker.fetch(
    new Request("https://example.com/folder/%E6%8A%A5%E5%91%8A%20%22Q%22.txt"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'body:folder/报告 "Q".txt');

  const readsBeforeInvalidPath = bucket.calls.get.length;
  response = await worker.fetch(new Request("https://example.com/bad%ZZpath"), env);
  await assertErrorPage(response, 400, "Bad Request");
  assert.equal(bucket.calls.get.length, readsBeforeInvalidPath);

  const readsBeforeInvalidDownload = bucket.calls.get.length;
  response = await worker.fetch(
    new Request("https://example.com/public.txt?download=0"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");
  assert.equal(bucket.calls.get.length, readsBeforeInvalidDownload);

  response = await worker.fetch(
    new Request("https://example.com/public.txt?download=1&download=1"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");
  assert.equal(bucket.calls.get.length, readsBeforeInvalidDownload);

  const readsAfterAuthorizedGet = bucket.calls.get.length;
  response = await worker.fetch(
    new Request("https://example.com/private.txt?key=file-key&key=file-key"),
    env,
  );
  await assertErrorPage(response, 403, "Forbidden");
  assert.equal(bucket.calls.get.length, readsAfterAuthorizedGet);

  response = await worker.fetch(
    new Request("https://example.com/private.txt?key=file-key", { method: "HEAD" }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), String(Buffer.byteLength("body:private.txt")));
  assert.equal(await response.text(), "");
  assert.deepEqual(bucket.calls.head, ["private.txt"]);

  response = await worker.fetch(
    new Request("https://example.com/private.txt?key=file-key&download=1", { method: "HEAD" }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), "attachment; filename=\"private.txt\"; filename*=UTF-8''private.txt");
  assert.equal(await response.text(), "");

  response = await worker.fetch(new Request("https://example.com/missing.txt"), env);
  await assertErrorPage(response, 404, "Not Found");

  response = await worker.fetch(
    new Request("https://example.com/private.txt", { method: "POST" }),
    env,
  );
  await assertErrorPage(response, 405, "Method Not Allowed");
  assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS");
});

test("R2 failures return a controlled error", async () => {
  const bucket = makeBucket({ failing: ["error.txt"] });
  const originalError = console.error;
  console.error = () => {};

  try {
    const response = await worker.fetch(new Request("https://example.com/error.txt"), {
      BUCKET: bucket,
      KEYS: "{}",
      TOKEN: "browse-token",
    });
    await assertErrorPage(response, 500, "Internal Server Error");
  } finally {
    console.error = originalError;
  }
});

test("public file listing excludes protected objects and safely links exact keys", async () => {
  const unusualKey = "folder/<script>& ?.txt";
  const bucket = makeBucket({
    listed: [
      makeListedObject("public.txt"),
      makeListedObject("private.txt"),
      makeListedObject(unusualKey, 2048),
    ],
  });
  const env = {
    BUCKET: bucket,
    KEYS: JSON.stringify({ "private.txt": "file-key" }),
    TOKEN: "browse-token",
  };

  let response = await worker.fetch(new Request("https://example.com/_files"), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.text();
  assert.match(body, /Public files/);
  assert.match(body, /class="scope-chip public">Public Access<\/span>/);
  assert.doesNotMatch(body, /Public access|Protected access|class="top-meta"/);
  assert.match(body, /class="files-view"/);
  assert.match(body, /\.files-view, \.status-view \{ width: min\(1200px, 100%\); margin: 0 auto; \}/);
  assert.match(body, /\.type-cell \{[^}]*direction: rtl;[^}]*text-overflow: ellipsis;/);
  assert.match(body, /<span class="type-cell" title="text\/plain"><bdi>text\/plain<\/bdi><\/span>/);
  assert.match(body, /class="file-list"/);
  assert.match(body, /<li class="file-row"><div class="file-main"/);
  assert.doesNotMatch(body, /class="file-open"|<div class="file-main"[^>]*href=/);
  assert.match(body, /\.file-row:hover \{ background: var\(--surface-container-high\); \}/);
  assert.match(body, /<span>Object key<\/span><span>Access<\/span><span>Type<\/span><span>Size<\/span><span>Uploaded \(GMT\+8\)<\/span><\/span><span>Copy<\/span><span>Open<\/span><span>Download<\/span>/);
  assert.match(body, /text\/plain/);
  assert.match(body, /25 Aug 2026 08:00:00/);
  assert.doesNotMatch(body, /Uploaded \(UTC\)| UTC/);
  assert.match(body, /<a class="open-button" href="\/_files\?object=public\.txt" rel="noreferrer" aria-label="Open public\.txt"/);
  for (const row of body.matchAll(/<li class="file-row">([\s\S]*?)<\/li>/g)) {
    assert.equal((row[1].match(/<a /g) || []).length, 2);
    assert.doesNotMatch(row[1].split("</div>")[0], /<a /);
  }
  assert.match(body, /class="nav-item active" aria-current="page"[\s\S]*Files/);
  assert.match(body, /href="https:\/\/github\.com\/Fiatnorm\/R2Gate" target="_blank" rel="noopener noreferrer"/);
  assert.match(body, /<button class="nav-item license" type="button" popovertarget="license-dialog" aria-haspopup="dialog">/);
  assert.doesNotMatch(body, /R2Gate is running successfully\./);
  assert.match(body, /href="\/_files\?object=public\.txt"/);
  assert.match(body, /href="\/_files\?object=public\.txt&amp;download=1" download="public\.txt"/);
  assert.doesNotMatch(body, /private\.txt/);
  assert.doesNotMatch(body.replace(/<script>[\s\S]*?<\/script>/g, ""), /<script>/);
  assert.match(body, /folder\/&lt;script&gt;&amp; \?\.txt/);
  assert.match(body, /object=folder%2F%3Cscript%3E%26\+%3F\.txt/);
  assert.match(body, /object=folder%2F%3Cscript%3E%26\+%3F\.txt&amp;download=1/);
  assert.deepEqual(bucket.calls.list, [{ limit: 200, include: ["httpMetadata"] }]);

  response = await worker.fetch(
    new Request("https://example.com/_files?object=folder%2F%3Cscript%3E%26+%3F.txt"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), `body:${unusualKey}`);
  assert.deepEqual(bucket.calls.get, [unusualKey]);
});

test("file listing supports an optional IANA display time zone", async () => {
  const bucket = makeBucket({ listed: [makeListedObject("public.txt")] });
  const response = await worker.fetch(new Request("https://example.com/_files"), {
    BUCKET: bucket,
    KEYS: "{}",
    TOKEN: "browse-token",
    TZ: "America/New_York",
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /Uploaded \(America\/New_York\)/);
  assert.match(body, /24 Aug 2026 20:00:00/);
});

test("formatter reuse preserves timezone changes and rejects invalid zones after warmup", async () => {
  const bucket = makeBucket({ listed: [makeListedObject("public.txt")] });
  const env = { BUCKET: bucket, KEYS: "{}", TOKEN: "browse-token" };
  for (const [timeZone, displayed] of [
    ["Asia/Singapore", "25 Aug 2026 08:00:00"],
    ["Asia/Singapore", "25 Aug 2026 08:00:00"],
    ["America/New_York", "24 Aug 2026 20:00:00"],
    ["UTC", "25 Aug 2026 00:00:00"],
    ["Asia/Singapore", "25 Aug 2026 08:00:00"],
  ]) {
    const response = await worker.fetch(new Request("https://example.com/_files"), {
      ...env,
      TZ: timeZone,
    });
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(displayed));
  }
  for (const timeZone of ["Not/A_Timezone", "Not/A_Timezone"]) {
    await assertErrorPage(await worker.fetch(new Request("https://example.com/_files"), {
      ...env,
      TZ: timeZone,
    }), 500, "Invalid TZ configuration");
  }
  assert.equal(bucket.calls.list.length, 5);
});

test("TOKEN listing requires the configured variable and creates working keyed links", async () => {
  const bucket = makeBucket({
    listed: [makeListedObject("public.txt"), makeListedObject("private.txt")],
  });
  const keys = JSON.stringify({ "private.txt": "file-key&value" });

  let response = await worker.fetch(
    new Request("https://example.com/_files?token=browse-token"),
    { BUCKET: bucket, KEYS: keys },
  );
  await assertErrorPage(response, 500, "TOKEN variable is not configured");
  assert.equal(bucket.calls.list.length, 0);

  const env = { BUCKET: bucket, KEYS: keys, TOKEN: "browse-token" };
  response = await worker.fetch(
    new Request("https://example.com/_files?token=wrong"),
    env,
  );
  await assertErrorPage(response, 403, "Forbidden");
  assert.equal(bucket.calls.list.length, 0);

  response = await worker.fetch(
    new Request("https://example.com/_files?token=browse-token&token=browse-token"),
    env,
  );
  await assertErrorPage(response, 403, "Forbidden");
  assert.equal(bucket.calls.list.length, 0);

  response = await worker.fetch(
    new Request("https://example.com/_files?token=browse-token"),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /All files/);
  assert.match(body, /<span class="scope-chip protected">Protected Access<\/span>/);
  assert.doesNotMatch(body, /Protected access|Public access/);
  assert.doesNotMatch(body, /<span class="scope-chip">All<\/span>|Public \+ Protected/);
  assert.match(body, /Protected links contain an access key\./);
  assert.match(body, /public\.txt/);
  assert.match(body, /private\.txt/);
  assert.match(body, /href="\/_files\?object=private\.txt&amp;key=file-key%26value"/);
  assert.match(body, /href="\/_files\?object=private\.txt&amp;key=file-key%26value&amp;download=1" download="private\.txt"/);
  assert.doesNotMatch(body, /file-key&amp;value/);
  assert.doesNotMatch(body, /browse-token/);

  response = await worker.fetch(
    new Request("https://example.com/_files?download=1"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");

  response = await worker.fetch(
    new Request("https://example.com/_files?object=private.txt"),
    env,
  );
  await assertErrorPage(response, 403, "Forbidden");

  response = await worker.fetch(
    new Request("https://example.com/_files?object=private.txt&token=browse-token&key=file-key%26value"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");

  response = await worker.fetch(
    new Request("https://example.com/_files?object=private.txt&key=file-key%26value"),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await response.text(), "body:private.txt");

  const readsAfterKeyedQuery = bucket.calls.get.length;
  response = await worker.fetch(
    new Request("https://example.com/_files?object=private.txt&key=file-key%26value&key=file-key%26value"),
    env,
  );
  await assertErrorPage(response, 403, "Forbidden");
  assert.equal(bucket.calls.get.length, readsAfterKeyedQuery);

  const listCalls = bucket.calls.list.length;
  response = await worker.fetch(
    new Request("https://example.com/_files?token=browse-token", { method: "HEAD" }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.equal(bucket.calls.list.length, listCalls);
});

test("full pages stay bounded under concurrent requests and recover after an R2 failure", async () => {
  const objects = Array.from({ length: 200 }, (_, index) => makeListedObject(`file-${index}.txt`));
  const calls = { list: 0, reads: 0 };
  let failing = false;
  const env = {
    KEYS: "{}",
    TOKEN: "browse-token",
    BUCKET: {
      async list(options) {
        calls.list += 1;
        assert.deepEqual(options, { limit: 200, include: ["httpMetadata"] });
        if (failing) throw new Error("Temporary R2 failure");
        return { objects, truncated: false };
      },
      async get() { calls.reads += 1; throw new Error("Unexpected object read"); },
      async head() { calls.reads += 1; throw new Error("Unexpected metadata read"); },
    },
  };
  const fetchPage = () => worker.fetch(new Request("https://example.com/_files"), env);
  const responses = await Promise.all(Array.from({ length: 20 }, fetchPage));
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal((await response.text()).match(/<li class="file-row">/g).length, 200);
  }
  assert.equal(calls.list, 20);
  assert.equal(calls.reads, 0);
  failing = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    await assertErrorPage(await fetchPage(), 500, "Internal Server Error");
  } finally {
    console.error = originalError;
  }
  failing = false;
  assert.equal((await fetchPage()).status, 200);
  assert.equal(calls.list, 22);
  assert.equal(calls.reads, 0);
});

test("file listing uses bounded cursor pagination and controls R2 errors", async () => {
  const bucket = makeBucket({
    listPages: {
      "": {
        objects: [makeListedObject("first.txt")],
        truncated: true,
        cursor: "next/page+1",
      },
      "next/page+1": {
        objects: [makeListedObject("second.txt")],
        truncated: false,
      },
    },
  });
  const env = { BUCKET: bucket, KEYS: "{}", TOKEN: "browse-token" };

  let response = await worker.fetch(
    new Request("https://example.com/?object=public.txt"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");

  response = await worker.fetch(new Request("https://example.com/"), env);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/_files");

  response = await worker.fetch(new Request("https://example.com/_files"), env);
  assert.equal(response.status, 200);
  let body = await response.text();
  assert.match(body, /href="\/_files\?cursor=next%2Fpage%2B1" data-nav/);

  response = await worker.fetch(
    new Request("https://example.com/_files?cursor=next%2Fpage%2B1"),
    env,
  );
  assert.equal(response.status, 200);
  body = await response.text();
  assert.match(body, /second\.txt/);
  assert.deepEqual(bucket.calls.list, [
    { limit: 200, include: ["httpMetadata"] },
    { limit: 200, include: ["httpMetadata"], cursor: "next/page+1" },
  ]);

  const protectedBucket = makeBucket({
    listPages: {
      "": {
        objects: [makeListedObject("first.txt")],
        truncated: true,
        cursor: "protected-page",
      },
      "protected-page": {
        objects: [makeListedObject("private.txt")],
        truncated: false,
      },
    },
  });
  const protectedEnv = {
    BUCKET: protectedBucket,
    KEYS: JSON.stringify({ "private.txt": "private-key" }),
    TOKEN: "browse-token",
  };
  response = await worker.fetch(
    new Request("https://example.com/_files?token=browse-token"),
    protectedEnv,
  );
  assert.equal(response.status, 200);
  body = await response.text();
  assert.doesNotMatch(body, /browse-token/);
  const nextMatch = body.match(/href="(\/_files\?cursor=protected-page&amp;sig=[A-Za-z0-9_-]+)"/);
  assert.ok(nextMatch);

  response = await worker.fetch(
    new Request(`https://example.com${nextMatch[1].replace(/&amp;/g, "&")}`),
    protectedEnv,
  );
  assert.equal(response.status, 200);
  body = await response.text();
  assert.match(body, /private\.txt/);
  assert.match(body, /key=private-key/);

  response = await worker.fetch(
    new Request("https://example.com/_files?cursor=protected-page&sig=wrong"),
    protectedEnv,
  );
  await assertErrorPage(response, 403, "Forbidden");

  response = await worker.fetch(
    new Request("https://example.com/_files?cursor=one&cursor=two"),
    env,
  );
  await assertErrorPage(response, 400, "Bad Request");

  const invalidPaginationBuckets = [
    makeBucket({
      listPages: { "": { objects: [], truncated: true } },
    }),
    makeBucket({
      listPages: {
        repeated: { objects: [], truncated: true, cursor: "repeated" },
      },
    }),
  ];

  const failingBucket = makeBucket({ listFailing: true });
  const originalError = console.error;
  console.error = () => {};
  try {
    response = await worker.fetch(new Request("https://example.com/_files"), {
      BUCKET: invalidPaginationBuckets[0],
      KEYS: "{}",
      TOKEN: "browse-token",
    });
    await assertErrorPage(response, 500, "Internal Server Error");

    response = await worker.fetch(
      new Request("https://example.com/_files?cursor=repeated"),
      {
        BUCKET: invalidPaginationBuckets[1],
        KEYS: "{}",
        TOKEN: "browse-token",
      },
    );
    await assertErrorPage(response, 500, "Internal Server Error");

    response = await worker.fetch(new Request("https://example.com/_files"), {
      BUCKET: failingBucket,
      KEYS: "{}",
      TOKEN: "browse-token",
    });
    await assertErrorPage(response, 500, "Internal Server Error");
  } finally {
    console.error = originalError;
  }
});
