const MAX_DRAWING_BYTES = 3 * 1024 * 1024;

function fileToPayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve({ name: file.name, type: file.type, base64 });
    };
    reader.onerror = () => reject(new Error("The drawing file could not be read."));
    reader.readAsDataURL(file);
  });
}

function setStatus(form, type, message) {
  const status = form.querySelector("[data-inquiry-status]");
  if (!status) return;
  status.hidden = false;
  status.className = `inquiry-status inquiry-status-${type}`;
  status.textContent = message;
}

async function loadToken(form) {
  try {
    const response = await fetch("/api/inquiry", { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    const data = await response.json();
    const token = form.querySelector("[name=token]");
    if (token && data.token) token.value = data.token;
  } catch {
    // Token loading is optional when the server secret is not configured.
  }
}

function bindForm(form) {
  const started = form.querySelector("[name=startedAt]");
  if (started) started.value = String(Date.now());
  loadToken(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector("[type=submit]");
    const drawingInput = form.querySelector("[name=drawing]");
    const file = drawingInput?.files?.[0];
    if (file && file.size > MAX_DRAWING_BYTES) {
      setStatus(form, "error", "The drawing is larger than 3 MB. Send a smaller file, or email it to amy@railwheel.com.");
      return;
    }
    submit.disabled = true;
    setStatus(form, "pending", form.dataset.pendingMessage || "Sending your inquiry…");
    try {
      const payload = {
        name: form.name.value,
        company: form.company.value,
        email: form.email.value,
        phone: form.phone?.value || "",
        product: form.product.value,
        quantity: form.quantity?.value || "",
        destination: form.destination?.value || "",
        message: form.message.value,
        privacy: Boolean(form.privacy?.checked),
        website: form.website?.value || "",
        startedAt: Number(form.startedAt?.value || Date.now()),
        token: form.token?.value || "",
        page: location.pathname,
        locale: document.documentElement.lang || "en"
      };
      if (file) payload.drawing = await fileToPayload(file);
      window.railwheelTrack?.("inquiry_submit", { product: payload.product });
      const response = await fetch("/api/inquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok || (!data.delivered && !data.saved)) {
        const fallback = "The inquiry was not delivered. Please email amy@railwheel.com or contact Amy Sun on WhatsApp.";
        setStatus(form, "error", data.error || fallback);
        window.railwheelTrack?.("inquiry_error", { product: payload.product });
        return;
      }
      setStatus(form, "success", data.message || "Your inquiry was sent to Amy Sun at Railwheel.");
      window.railwheelTrack?.("inquiry_success", { product: payload.product });
      form.reset();
      if (started) started.value = String(Date.now());
      loadToken(form);
    } catch {
      setStatus(form, "error", "The inquiry was not delivered. Please email amy@railwheel.com or contact Amy Sun on WhatsApp.");
      window.railwheelTrack?.("inquiry_error");
    } finally {
      submit.disabled = false;
    }
  });
}

document.querySelectorAll("form.inquiry-form").forEach(bindForm);
