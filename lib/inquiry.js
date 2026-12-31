import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";

export const INQUIRY_TO = "amy@railwheel.com";
export const MAX_DRAWING_BYTES = 3 * 1024 * 1024;
export const ALLOWED_DRAWING_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/zip",
  "application/x-zip-compressed",
  "application/acad",
  "application/dxf",
  "image/vnd.dwg",
  "image/vnd.dxf",
  "application/octet-stream"
]);
export const ALLOWED_DRAWING_EXTENSIONS = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".zip", ".dwg", ".dxf"]);

const rateBuckets = new Map();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT = 8;

function env(name, fallback = "") {
  return String(process.env[name] || fallback).trim();
}

export function inquiryConfig() {
  return {
    to: env("INQUIRY_TO", INQUIRY_TO),
    from: env("INQUIRY_FROM", env("INQUIRY_SMTP_USER", INQUIRY_TO)),
    smtpHost: env("INQUIRY_SMTP_HOST"),
    smtpPort: Number(env("INQUIRY_SMTP_PORT", "587")),
    smtpUser: env("INQUIRY_SMTP_USER"),
    smtpPass: env("INQUIRY_SMTP_PASS"),
    smtpSecure: env("INQUIRY_SMTP_SECURE") === "1" || env("INQUIRY_SMTP_PORT") === "465",
    secret: env("INQUIRY_SECRET"),
    storeDir: env("INQUIRY_STORE_DIR"),
    allowLocalSave: env("INQUIRY_ALLOW_LOCAL_SAVE") === "1"
  };
}

export function smtpConfigured(config = inquiryConfig()) {
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPass && config.from && config.to);
}

function sign(secret, value) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

export function issueFormToken(now = Date.now(), config = inquiryConfig()) {
  const issuedAt = String(now);
  const nonce = randomBytes(8).toString("hex");
  const payload = `${issuedAt}.${nonce}`;
  const secret = config.secret || "railwheel-inquiry-dev";
  return { token: `${payload}.${sign(secret, payload)}`, issuedAt: now, required: Boolean(config.secret) };
}

export function verifyFormToken(token, now = Date.now(), config = inquiryConfig()) {
  if (!config.secret) return { ok: true, skipped: true };
  if (!token || typeof token !== "string") return { ok: false, error: "The inquiry form expired. Refresh the page and try again." };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, error: "The inquiry form expired. Refresh the page and try again." };
  const [issuedAt, nonce, signature] = parts;
  const expected = sign(config.secret, `${issuedAt}.${nonce}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "The inquiry form could not be verified. Refresh the page and try again." };
  const age = now - Number(issuedAt);
  if (!Number.isFinite(age) || age < 2500 || age > 2 * 60 * 60 * 1000) {
    return { ok: false, error: "Please wait a moment and submit the inquiry again." };
  }
  return { ok: true };
}

function clientIp(req) {
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

export function checkRateLimit(ip, now = Date.now()) {
  const current = rateBuckets.get(ip) || [];
  const recent = current.filter((stamp) => now - stamp < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    rateBuckets.set(ip, recent);
    return false;
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  return true;
}

export function resetRateLimit() {
  rateBuckets.clear();
}

function clean(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function looksLikeEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function decodeDrawing(drawing) {
  if (!drawing || !drawing.base64) return null;
  const name = clean(drawing.name, 180) || "drawing";
  const ext = path.extname(name).toLowerCase();
  const type = clean(drawing.type, 120).toLowerCase();
  if (!ALLOWED_DRAWING_EXTENSIONS.has(ext)) {
    throw Object.assign(new Error("Please upload a PDF, image, ZIP, DWG or DXF drawing."), { status: 400 });
  }
  if (type && !ALLOWED_DRAWING_TYPES.has(type)) {
    throw Object.assign(new Error("That drawing file type is not supported."), { status: 400 });
  }
  const buffer = Buffer.from(String(drawing.base64), "base64");
  if (!buffer.length) throw Object.assign(new Error("The drawing file could not be read."), { status: 400 });
  if (buffer.length > MAX_DRAWING_BYTES) {
    throw Object.assign(new Error("The drawing is larger than 3 MB. Send a smaller file, or email the drawing to amy@railwheel.com."), { status: 400 });
  }
  return { name, type: type || "application/octet-stream", buffer };
}

export function validateInquiry(body, now = Date.now(), config = inquiryConfig()) {
  if (!body || typeof body !== "object") {
    throw Object.assign(new Error("The inquiry could not be read."), { status: 400 });
  }
  if (clean(body.website, 200)) {
    throw Object.assign(new Error("The inquiry could not be accepted."), { status: 400, silentSpam: true });
  }
  const startedAt = Number(body.startedAt);
  if (Number.isFinite(startedAt)) {
    const elapsed = now - startedAt;
    if (elapsed < 2500) throw Object.assign(new Error("Please wait a moment and submit the inquiry again."), { status: 400 });
  }
  const tokenCheck = verifyFormToken(body.token, now, config);
  if (!tokenCheck.ok) throw Object.assign(new Error(tokenCheck.error), { status: 400 });

  const inquiry = {
    name: clean(body.name, 120),
    company: clean(body.company, 160),
    email: clean(body.email, 160).toLowerCase(),
    phone: clean(body.phone, 60),
    product: clean(body.product, 120),
    quantity: clean(body.quantity, 60),
    destination: clean(body.destination, 120),
    message: String(body.message || "").trim().slice(0, 8000),
    page: clean(body.page, 300),
    locale: clean(body.locale, 12) || "en"
  };
  if (!inquiry.name) throw Object.assign(new Error("Please enter your name."), { status: 400 });
  if (!looksLikeEmail(inquiry.email)) throw Object.assign(new Error("Please enter a valid email address."), { status: 400 });
  if (!inquiry.message || inquiry.message.length < 10) throw Object.assign(new Error("Please describe the product, drawing or standard, quantity and destination."), { status: 400 });
  if (!body.privacy) throw Object.assign(new Error("Please confirm that Railwheel may use these details to reply to your inquiry."), { status: 400 });
  inquiry.drawing = decodeDrawing(body.drawing);
  return inquiry;
}

function encodeHeader(value) {
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function buildMime(inquiry, config) {
  const boundary = `railwheel_${randomBytes(12).toString("hex")}`;
  const lines = [
    `Name: ${inquiry.name}`,
    `Company: ${inquiry.company || "-"}`,
    `Email: ${inquiry.email}`,
    `Phone / WhatsApp: ${inquiry.phone || "-"}`,
    `Product: ${inquiry.product || "-"}`,
    `Quantity: ${inquiry.quantity || "-"}`,
    `Destination: ${inquiry.destination || "-"}`,
    `Page: ${inquiry.page || "-"}`,
    `Language: ${inquiry.locale}`,
    "",
    inquiry.message
  ];
  const text = lines.join("\n");
  if (!inquiry.drawing) {
    return {
      headers: [
        `From: ${config.from}`,
        `To: ${config.to}`,
        `Reply-To: ${inquiry.email}`,
        `Subject: ${encodeHeader(`Railwheel inquiry: ${inquiry.product || "railway components"}`)}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8"
      ],
      body: text
    };
  }
  const body = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    text,
    `--${boundary}`,
    `Content-Type: ${inquiry.drawing.type}; name="${inquiry.drawing.name}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${inquiry.drawing.name}"`,
    "",
    inquiry.drawing.buffer.toString("base64").replace(/(.{76})/g, "$1\n"),
    `--${boundary}--`,
    ""
  ].join("\n");
  return {
    headers: [
      `From: ${config.from}`,
      `To: ${config.to}`,
      `Reply-To: ${inquiry.email}`,
      `Subject: ${encodeHeader(`Railwheel inquiry: ${inquiry.product || "railway components"}`)}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`
    ],
    body
  };
}

function readSmtp(socket) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      if (/^\d{3} /m.test(buffer.split("\n").filter(Boolean).pop() || "")) {
        socket.off("data", onData);
        socket.off("error", reject);
        resolve(buffer);
      }
    };
    socket.on("data", onData);
    socket.on("error", reject);
  });
}

async function smtpCommand(socket, command, expected) {
  if (command) socket.write(`${command}\r\n`);
  const response = await readSmtp(socket);
  const code = Number(response.slice(0, 3));
  if (!expected.includes(code)) {
    throw new Error(`Mail server rejected the inquiry (${code}).`);
  }
  return response;
}

export async function sendSmtpMail(inquiry, config = inquiryConfig()) {
  const mime = buildMime(inquiry, config);
  const port = config.smtpPort || 587;
  let socket = config.smtpSecure
    ? tls.connect({ host: config.smtpHost, port, servername: config.smtpHost })
    : net.connect({ host: config.smtpHost, port });
  socket.setTimeout(20000, () => socket.destroy(new Error("Mail server timed out.")));
  await new Promise((resolve, reject) => {
    socket.once(config.smtpSecure ? "secureConnect" : "connect", resolve);
    socket.once("error", reject);
  });
  try {
    await smtpCommand(socket, null, [220]);
    await smtpCommand(socket, `EHLO railwheelchina.com`, [250]);
    if (!config.smtpSecure) {
      await smtpCommand(socket, "STARTTLS", [220]);
      socket = tls.connect({ socket, servername: config.smtpHost });
      await new Promise((resolve, reject) => {
        socket.once("secureConnect", resolve);
        socket.once("error", reject);
      });
      await smtpCommand(socket, `EHLO railwheelchina.com`, [250]);
    }
    await smtpCommand(socket, "AUTH LOGIN", [334]);
    await smtpCommand(socket, Buffer.from(config.smtpUser).toString("base64"), [334]);
    await smtpCommand(socket, Buffer.from(config.smtpPass).toString("base64"), [235]);
    await smtpCommand(socket, `MAIL FROM:<${config.from}>`, [250]);
    await smtpCommand(socket, `RCPT TO:<${config.to}>`, [250, 251]);
    await smtpCommand(socket, "DATA", [354]);
    socket.write(`${mime.headers.join("\r\n")}\r\n\r\n${mime.body.replace(/\n/g, "\r\n")}\r\n.\r\n`);
    await smtpCommand(socket, null, [250]);
    await smtpCommand(socket, "QUIT", [221, 250]);
  } finally {
    socket.end();
  }
}

async function saveInquiry(inquiry, config) {
  if (!config.storeDir) return null;
  await mkdir(config.storeDir, { recursive: true });
  const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const record = {
    id,
    receivedAt: new Date().toISOString(),
    ...inquiry,
    drawing: inquiry.drawing ? { name: inquiry.drawing.name, type: inquiry.drawing.type, bytes: inquiry.drawing.buffer.length } : null
  };
  await writeFile(path.join(config.storeDir, `${id}.json`), JSON.stringify(record, null, 2));
  if (inquiry.drawing) {
    await writeFile(path.join(config.storeDir, `${id}-${inquiry.drawing.name}`), inquiry.drawing.buffer);
  }
  return id;
}

export async function handleInquiry(body, req = { headers: {}, socket: {} }, options = {}) {
  const config = options.config || inquiryConfig();
  const now = options.now || Date.now();
  const ip = clientIp(req);
  if (!checkRateLimit(ip, now)) {
    return { status: 429, body: fail("Too many inquiries were sent from this network. Please wait and try again, or email Amy Sun directly.") };
  }
  let inquiry;
  try {
    inquiry = validateInquiry(body, now, config);
  } catch (error) {
    if (error.silentSpam) return { status: 400, body: fail("The inquiry could not be accepted.") };
    return { status: error.status || 400, body: fail(error.message) };
  }

  const mailer = options.sendMail || sendSmtpMail;
  let delivered = false;
  let savedId = null;
  let deliveryError = "";

  if (smtpConfigured(config) || options.sendMail) {
    try {
      await mailer(inquiry, config);
      delivered = true;
    } catch (error) {
      deliveryError = error.message || "The inquiry email could not be sent.";
    }
  } else {
    deliveryError = "Website inquiry email is not configured yet.";
  }

  if (!delivered && config.allowLocalSave && config.storeDir) {
    savedId = await saveInquiry(inquiry, config);
  }

  if (!delivered && !savedId) {
    return {
      status: 503,
      body: fail(deliveryError || "The inquiry was not delivered. Please email or WhatsApp Amy Sun so the request is not lost.", {
        delivered: false,
        saved: false
      })
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      delivered,
      saved: Boolean(savedId),
      message: delivered
        ? "Your inquiry was sent to Amy Sun at Railwheel. She will reply by email."
        : "Your inquiry was saved for the Railwheel sales team. If you need a faster reply, also contact Amy Sun by email or WhatsApp."
    }
  };
}

function fail(message, extra = {}) {
  return {
    ok: false,
    delivered: false,
    saved: false,
    error: message,
    alternatives: {
      email: INQUIRY_TO,
      whatsapp: "https://wa.me/8617755518921",
      phone: "+86 17755518921"
    },
    ...extra
  };
}

export function jsonResponse(result) {
  return {
    status: result.status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(result.body)
  };
}
