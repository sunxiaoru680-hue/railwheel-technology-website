function track(event, extra = {}) {
  const payload = {
    event,
    path: location.pathname,
    locale: document.documentElement.lang || "en",
    referrer: document.referrer || "",
    ...extra
  };
  const body = JSON.stringify(payload);
  if (navigator.sendBeacon) {
    navigator.sendBeacon("/api/analytics", new Blob([body], { type: "application/json" }));
    return;
  }
  fetch("/api/analytics", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}

window.railwheelTrack = track;
track("page_view");

document.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (!link) return;
  const href = link.getAttribute("href") || "";
  if (href.startsWith("https://wa.me/")) track("whatsapp_click");
  else if (href.startsWith("mailto:")) track("email_click");
  else if (href.startsWith("tel:")) track("phone_click");
});

const toggle = document.querySelector("[data-menu-toggle]");
const panel = document.querySelector("[data-mobile-nav]");
if (toggle && panel) {
  const setOpen = (open) => {
    toggle.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
    document.body.classList.toggle("nav-open", open);
  };
  toggle.addEventListener("click", () => setOpen(panel.hidden));
  panel.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => setOpen(false)));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setOpen(false);
  });
}
