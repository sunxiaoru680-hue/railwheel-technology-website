import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

const ALLOWED_EVENTS = new Set(["page_view", "inquiry_submit", "inquiry_success", "inquiry_error", "whatsapp_click", "email_click", "phone_click"]);

function clean(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function validateAnalyticsEvent(body) {
  const event = clean(body?.event, 40);
  if (!ALLOWED_EVENTS.has(event)) {
    throw Object.assign(new Error("Unsupported analytics event."), { status: 400 });
  }
  return {
    event,
    path: clean(body.path, 300) || "/",
    locale: clean(body.locale, 12) || "en",
    product: clean(body.product, 120),
    referrer: clean(body.referrer, 300),
    ts: new Date().toISOString()
  };
}

export async function recordAnalyticsEvent(body) {
  const event = validateAnalyticsEvent(body);
  const line = `${JSON.stringify(event)}\n`;
  console.log(`[railwheel-analytics] ${line.trim()}`);
  const storeDir = String(process.env.ANALYTICS_STORE_DIR || process.env.INQUIRY_STORE_DIR || "").trim();
  if (storeDir) {
    await mkdir(storeDir, { recursive: true });
    await appendFile(path.join(storeDir, "analytics.jsonl"), line);
  }
  return event;
}
