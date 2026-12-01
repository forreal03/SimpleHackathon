export const demoToken = "demo";
export const demoIdentity = { email: "participant@example.com", sub: "demo" };

export function demoBackend(event) {
  const storageKey = "shk:demo:" + event.event.id;
  let application = null;
  try { application = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  const responses = new Map();
  return async ({ action, id_token, nonce, payload }) => {
    if (id_token !== demoToken) return { ok: false, error: "auth_failed" };
    const recruit = SHK.recruitState(event, Date.now());
    if (action === "me") return { ok: true, email: demoIdentity.email, recruit, application };
    if (responses.has(nonce)) return responses.get(nonce);
    if (recruit !== "open") return { ok: false, error: recruit === "before" ? "not_open" : "closed" };
    const active = application && application.status !== "cancelled";
    if (action === "apply" && active) return { ok: false, error: "already_applied" };
    if (action !== "apply" && !active) return { ok: false, error: "not_found" };
    const now = new Date().toISOString();
    if (action === "cancel") {
      application = { ...application, status: "cancelled", updated_at: now };
    } else {
      if (!Object.hasOwn(event.tracks, payload.track)) return { ok: false, error: "bad_request" };
      const check = SHK.validateApplication(event.intake, { identity: demoIdentity, ...payload });
      if (!check.ok) return { ok: false, error: "invalid", fields: check.errors, eligibility: check.eligibility };
      application = { status: "applied", track: payload.track, answers: check.values, consents: payload.accepted,
        applied_at: active ? application.applied_at : now, updated_at: now };
    }
    try { localStorage.setItem(storageKey, JSON.stringify(application)); } catch {}
    const result = { ok: true, application };
    responses.set(nonce, result);
    return result;
  };
}
