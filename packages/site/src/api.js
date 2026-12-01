export function api(ctx) {
  if (ctx.demo) return import("./demo-backend.js").then(module => module.demoBackend(ctx.event));
  return Promise.resolve(async request => {
    try {
      const response = await fetch(ctx.endpoint, {
        method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(request),
      });
      if (!response.ok) throw Error();
      return await response.json();
    } catch {
      return { ok: false, error: "network" };
    }
  });
}

const errors = {
  network: "error.network", auth_failed: "error.sign_in_again", busy: "error.busy",
  not_ready: "error.not_ready", closed: "error.closed", already_applied: "error.already_applied",
  not_found: "error.not_found", invalid: "error.fix_fields", not_open: "error.closed",
};

export function errorText(ctx, code) {
  if (code === "not_open") {
    const open = ctx.event.schedule.recruit?.open;
    if (open) return ctx.t("error.not_open_yet", { date: ctx.date(open) });
  }
  return ctx.t(Object.hasOwn(errors, code) ? errors[code] : "error.generic");
}

export function googleButton(clientId, mount, onCredential) {
  const setup = () => {
    const identity = globalThis.google.accounts.id;
    identity.initialize({ client_id: clientId, callback: ({ credential }) => {
      try {
        const base64 = credential.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))));
        onCredential(credential, claims);
      } catch {
        onCredential(null);
      }
    } });
    mount.replaceChildren();
    identity.renderButton(mount, { theme: "outline", size: "large", text: "continue_with" });
  };
  if (globalThis.google?.accounts?.id) {
    setup();
    return;
  }
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = setup;
  script.onerror = () => { script.remove(); onCredential(null); };
  document.head.append(script);
}
