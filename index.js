import http from "node:http";
import https from "node:https";

// ───────── تنظیمات ─────────
const env = process.env;
const rawTarget = (env.TARGET || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
const pm = rawTarget.match(/^(.+):(\d+)$/);
const TARGET = pm ? pm[1] : rawTarget;
const SCHEME = (env.TARGET_SCHEME || "https").toLowerCase() === "http" ? "http" : "https";
const TARGET_PORT = Number(env.TARGET_PORT) || (pm ? Number(pm[2]) : 0) || (SCHEME === "https" ? 443 : 80);
const PORT = Number(env.PORT) || 3000;
const HOST_HEADER = TARGET_PORT === (SCHEME === "https" ? 443 : 80) ? TARGET : `${TARGET}:${TARGET_PORT}`;
const ALLOW_ALL = env.ALLOW_ALL === "1";
const ALLOWED = (env.ALLOWED_PATHS || "")
  .split(",").map((s) => s.trim()).filter(Boolean)
  .map((p) => (p.startsWith("/") ? p : "/" + p));
const KEEPALIVE_MIN = env.KEEPALIVE_MIN === undefined ? 10 : Number(env.KEEPALIVE_MIN) || 0;
const MAX_CONNS = Number(env.MAX_CONNS) || 2000;

if (!TARGET) {
  console.error("TARGET is not set (e.g. my-app.onrender.com)");
  process.exit(1);
}
if (!ALLOWED.length && !ALLOW_ALL) {
  console.error("ALLOWED_PATHS is not set (e.g. /my-ws-path). Set ALLOW_ALL=1 to proxy every path.");
  process.exit(1);
}

const lib = SCHEME === "https" ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: 256 });

const HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

// ───────── صفحه‌ی طعمه برای مسیرهای غیرمجاز ─────────
const INDEX_HTML =
  "<!DOCTYPE html><html><head><title>Welcome to nginx!</title></head><body>" +
  "<h1>Welcome to nginx!</h1><p>If you see this page, the nginx web server is successfully installed and working.</p>" +
  "</body></html>";
const NOT_FOUND_HTML =
  "<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center>" +
  "<hr><center>nginx</center></body></html>";

function decoy(req, res) {
  const pathname = (req.url || "/").split("?")[0];
  const ok = pathname === "/" && (req.method === "GET" || req.method === "HEAD");
  const body = ok ? INDEX_HTML : NOT_FOUND_HTML;
  res.writeHead(ok ? 200 : 404, {
    server: "nginx",
    "content-type": "text/html",
    "content-length": Buffer.byteLength(body),
    connection: "close",
  });
  res.end(body);
}

const RAW_404 =
  `HTTP/1.1 404 Not Found\r\nServer: nginx\r\nContent-Type: text/html\r\n` +
  `Content-Length: ${Buffer.byteLength(NOT_FOUND_HTML)}\r\nConnection: close\r\n\r\n${NOT_FOUND_HTML}`;

// ───────── کمکی‌ها ─────────
function allowed(url) {
  if (ALLOW_ALL) return true;
  const pathname = (url || "/").split("?")[0];
  return ALLOWED.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : p + "/"));
}

function upstreamHeaders(req, isUpgrade) {
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase();
    if (lk.startsWith("x-railway") || lk.startsWith("cf-") || lk === "x-real-ip") continue;
    if (!isUpgrade && HOP.has(lk)) continue;
    h[lk] = v;
  }
  h.host = HOST_HEADER;
  h["x-forwarded-for"] = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
  h["x-forwarded-proto"] = "https";
  h["x-forwarded-host"] = HOST_HEADER;
  return h;
}

function baseOpts(req, isUpgrade) {
  return {
    host: TARGET,
    port: TARGET_PORT,
    method: req.method,
    path: req.url,
    headers: upstreamHeaders(req, isUpgrade),
    servername: TARGET,
  };
}

// ───────── سرور ─────────
let active = 0;

const server = http.createServer((req, res) => {
  if (!allowed(req.url)) return decoy(req, res);

  const up = lib.request({ ...baseOpts(req, false), agent }, (upRes) => {
    const headers = {};
    for (const [k, v] of Object.entries(upRes.headers)) if (!HOP.has(k)) headers[k] = v;
    res.writeHead(upRes.statusCode, headers);
    upRes.pipe(res);
  });
  up.setTimeout(120_000, () => up.destroy());
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-length": 0 });
    res.end();
  });
  res.on("close", () => up.destroy());
  req.pipe(up);
});

server.on("upgrade", (req, socket, head) => {
  const isWs = String(req.headers.upgrade || "").toLowerCase() === "websocket";
  if (!isWs || !allowed(req.url) || active >= MAX_CONNS) {
    socket.on("error", () => {});
    socket.end(RAW_404);
    return;
  }

  active++;
  let released = false;
  const release = () => { if (!released) { released = true; active--; } };

  socket.setNoDelay(true);
  socket.setKeepAlive(true, 30_000);
  socket.on("error", () => {});
  socket.on("close", release);

  const up = lib.request({ ...baseOpts(req, true), agent: false }); // سوکت اختصاصی
  up.setTimeout(15_000, () => up.destroy()); // فقط تا زمان برقراری اتصال
  socket.on("close", () => up.destroy());

  up.on("upgrade", (upRes, upSocket, upHead) => {
    upSocket.setTimeout(0);
    upSocket.setNoDelay(true);
    upSocket.setKeepAlive(true, 30_000);
    upSocket.on("error", () => socket.destroy());
    if (socket.destroyed) return upSocket.destroy();
    socket.on("close", () => upSocket.destroy());
    upSocket.on("close", () => socket.destroy());

    let headText = `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\n`;
    for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
      headText += `${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}\r\n`;
    }
    socket.write(headText + "\r\n");
    if (upHead && upHead.length) socket.write(upHead);
    if (head && head.length) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
  });
  // مقصد آپگرید را رد کرد: به‌جای افشای پاسخ پنل، همان صفحه‌ی طعمه
  up.on("response", (upRes) => {
    socket.end(RAW_404);
    upRes.resume();
  });
  up.on("error", () => socket.destroy());
  up.end();
});

server.requestTimeout = 0;
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// ───────── بیدار نگه‌داشتن Render (پلن رایگان بعد از بی‌کاری می‌خوابد) ─────────
if (KEEPALIVE_MIN > 0) {
  setInterval(() => {
    const r = lib.request({
      host: TARGET, port: TARGET_PORT, method: "GET", path: "/", agent,
      servername: TARGET, timeout: 20_000,
      headers: { host: HOST_HEADER, "user-agent": "Mozilla/5.0" },
    }, (rr) => rr.resume());
    r.on("error", () => {});
    r.on("timeout", () => r.destroy());
    r.end();
  }, KEEPALIVE_MIN * 60_000).unref();
}

process.on("uncaughtException", (e) => console.error("uncaught:", e && e.message));
process.on("unhandledRejection", (e) => console.error("unhandled:", e && e.message));
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    server.close();
    setTimeout(() => process.exit(0), 5_000);
  });
}

server.listen(PORT, "0.0.0.0", () => {
  // عمداً هیچ آدرس کلاینت یا مسیری لاگ نمی‌شود
  console.log(`relay up on :${PORT} -> ${SCHEME}://${HOST_HEADER}, paths=${ALLOW_ALL ? "ALL" : ALLOWED.length}`);
});
