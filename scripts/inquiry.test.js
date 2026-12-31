import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  handleInquiry,
  issueFormToken,
  resetRateLimit,
  validateInquiry
} from "../lib/inquiry.js";
import { recordAnalyticsEvent, validateAnalyticsEvent } from "../lib/analytics.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function baseBody(overrides = {}) {
  return {
    name: "Test Buyer",
    company: "Example Rail",
    email: "buyer@example.com",
    phone: "+1 555 0100",
    product: "Railway Brake Shoe",
    quantity: "20",
    destination: "Hamburg",
    message: "Please quote brake shoes against the attached drawing.",
    privacy: true,
    website: "",
    startedAt: Date.now() - 5000,
    page: "/products/brake-shoes/",
    locale: "en",
    ...overrides
  };
}

const config = {
  to: "amy@railwheel.com",
  from: "website@railwheelchina.com",
  smtpHost: "",
  smtpPort: 587,
  smtpUser: "",
  smtpPass: "",
  smtpSecure: false,
  secret: "test-secret",
  storeDir: "",
  allowLocalSave: false
};

resetRateLimit();

const token = issueFormToken(Date.now() - 5000, config).token;
const valid = validateInquiry(baseBody({ token }), Date.now(), config);
assert(valid.product === "Railway Brake Shoe", "product should be preserved");

let failed = false;
try {
  validateInquiry(baseBody({ token, website: "http://spam.test" }), Date.now(), config);
} catch (error) {
  failed = error.silentSpam === true;
}
assert(failed, "honeypot submissions must be rejected");

failed = false;
try {
  validateInquiry(baseBody({ token, email: "not-an-email" }), Date.now(), config);
} catch {
  failed = true;
}
assert(failed, "invalid email must be rejected");

resetRateLimit();
const undelivered = await handleInquiry(baseBody({ token: issueFormToken(Date.now() - 5000, config).token }), { headers: {}, socket: { remoteAddress: "1.1.1.1" } }, { config });
assert(undelivered.status === 503, "missing mail delivery must fail");
assert(undelivered.body.ok === false, "undelivered inquiry must not report success");
assert(undelivered.body.delivered === false && undelivered.body.saved === false, "undelivered inquiry must not claim delivery or save");

resetRateLimit();
let mailed = null;
const delivered = await handleInquiry(
  baseBody({ token: issueFormToken(Date.now() - 5000, config).token }),
  { headers: {}, socket: { remoteAddress: "2.2.2.2" } },
  {
    config,
    sendMail: async (inquiry) => {
      mailed = inquiry;
    }
  }
);
assert(delivered.status === 200 && delivered.body.ok === true && delivered.body.delivered === true, "mocked delivery should succeed");
assert(mailed?.email === "buyer@example.com", "mocked mailer should receive the inquiry");

resetRateLimit();
const failedMail = await handleInquiry(
  baseBody({ token: issueFormToken(Date.now() - 5000, config).token }),
  { headers: {}, socket: { remoteAddress: "3.3.3.3" } },
  {
    config,
    sendMail: async () => {
      throw new Error("SMTP unavailable");
    }
  }
);
assert(failedMail.status === 503 && failedMail.body.ok === false, "mail failure must not report success");

const storeDir = await mkdtemp(path.join(os.tmpdir(), "railwheel-inquiry-"));
resetRateLimit();
const saved = await handleInquiry(
  baseBody({ token: issueFormToken(Date.now() - 5000, config).token }),
  { headers: {}, socket: { remoteAddress: "4.4.4.4" } },
  { config: { ...config, storeDir, allowLocalSave: true } }
);
assert(saved.status === 200 && saved.body.saved === true && saved.body.delivered === false, "local save may succeed only when explicitly enabled");
const savedName = (await (await import("node:fs/promises")).readdir(storeDir)).find((file) => file.endsWith(".json"));
const savedFiles = await readFile(path.join(storeDir, savedName), "utf8");
assert(savedFiles.includes("buyer@example.com"), "saved inquiry should include the buyer email");
await rm(storeDir, { recursive: true, force: true });

const event = validateAnalyticsEvent({ event: "inquiry_success", path: "/contact/", locale: "en" });
assert(event.event === "inquiry_success", "analytics should accept conversion events");
await recordAnalyticsEvent({ event: "page_view", path: "/", locale: "en" });

console.log("Inquiry and analytics mocked tests passed.");
