import http from "node:http";

const PORT = Number(process.env.S3_STUB_PORT || 9000);
const HOST = process.env.S3_STUB_HOST || "127.0.0.1";
const BUCKET = process.env.S3_BUCKET || "p2027-pms-dev";

const buckets = new Set([BUCKET]);
const objects = new Map();

function normalizePath(rawUrl) {
  const pathOnly = (rawUrl || "/").split("?")[0];
  try {
    return decodeURIComponent(pathOnly);
  } catch {
    return pathOnly;
  }
}

function isBucketPath(pathname) {
  const trimmed = pathname.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return false;
  const parts = trimmed.slice(1).split("/");
  return parts.length === 1;
}

function bucketNameFromPath(pathname) {
  return pathname.replace(/^\/+/, "").replace(/\/+$/, "");
}

function normalizeObjectKey(pathname) {
  const trimmed = pathname.replace(/^\/+/, "");
  if (trimmed.startsWith(`${BUCKET}/`)) {
    return trimmed;
  }
  return trimmed;
}

const server = http.createServer((req, res) => {
  const method = (req.method || "GET").toUpperCase();
  const pathname = normalizePath(req.url);
  const commonHeaders = {
    etag: '"ci-stub"',
    "x-amz-request-id": "ci-s3-stub",
  };

  if (isBucketPath(pathname)) {
    const bucket = bucketNameFromPath(pathname);
    if (method === "PUT") {
      buckets.add(bucket);
      console.error(`[s3-stub] ${method} ${pathname} -> 200 (bucket ensured)`);
      res.writeHead(200, commonHeaders);
      res.end();
      return;
    }
    if (method === "HEAD") {
      const status = buckets.has(bucket) ? 200 : 404;
      console.error(`[s3-stub] ${method} ${pathname} -> ${status} (bucket)`);
      res.writeHead(status, commonHeaders);
      res.end();
      return;
    }
    if (method === "GET") {
      const exists = buckets.has(bucket);
      console.error(`[s3-stub] ${method} ${pathname} -> ${exists ? 200 : 404} (list bucket)`);
      res.writeHead(exists ? 200 : 404, {
        ...commonHeaders,
        "content-type": "application/xml",
      });
      res.end(
        exists
          ? `<ListBucketResult><Name>${bucket}</Name></ListBucketResult>`
          : "<Error><Code>NoSuchBucket</Code></Error>",
      );
      return;
    }
  }

  const key = normalizeObjectKey(pathname);

  if (method === "PUT" || method === "POST") {
    const chunks = [];
    req.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const contentType = req.headers["content-type"] || "application/octet-stream";
      objects.set(key, { body, contentType: String(contentType) });
      console.error(`[s3-stub] ${method} ${key} -> 200 (${body.length}B)`);
      res.writeHead(200, commonHeaders);
      res.end();
    });
    return;
  }

  if (method === "DELETE") {
    objects.delete(key);
    console.error(`[s3-stub] DELETE ${key} -> 204`);
    res.writeHead(204, { "x-amz-request-id": "ci-s3-stub" });
    res.end();
    return;
  }

  if (method === "HEAD") {
    const entry = objects.get(key);
    if (!entry) {
      console.error(`[s3-stub] HEAD ${key} -> 404`);
      res.writeHead(404, commonHeaders);
      res.end();
      return;
    }
    console.error(`[s3-stub] HEAD ${key} -> 200 (${entry.body.length}B)`);
    res.writeHead(200, {
      ...commonHeaders,
      "content-length": entry.body.length,
      "content-type": entry.contentType,
    });
    res.end();
    return;
  }

  const entry = objects.get(key);
  if (!entry) {
    console.error(`[s3-stub] ${method} ${key} -> 404 (MISS)`);
    res.writeHead(404, {
      ...commonHeaders,
      "content-type": "application/xml",
    });
    res.end("<Error><Code>NoSuchKey</Code></Error>");
    return;
  }

  console.error(`[s3-stub] ${method} ${key} -> 200 (${entry.body.length}B)`);
  res.writeHead(200, {
    ...commonHeaders,
    "content-length": entry.body.length,
    "content-type": entry.contentType,
  });
  res.end(entry.body);
});

server.listen(PORT, HOST, () => {
  console.error(`[s3-stub] listening on http://${HOST}:${PORT} (bucket=${BUCKET})`);
});
