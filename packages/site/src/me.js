import { api, errorText, googleButton } from "./api.js";
import { draftStore, renderApplication } from "./apply.js";
import { dateLabel, focusTitle, node as h, recruitText } from "./ui.js";

export async function participant(ctx) {
  const { main, t, event } = ctx;
  const send = await api(ctx);
  ctx.date = date => dateLabel(ctx, date);
  let page = ctx.page;
  let session;
  let reading = false;
  let pending;
  let message;
  let generation = 0;

  const head = () => h("h1", {}, t(page === "apply" ? "apply.title" : "nav.me"));
  const phase = () => !event.modules.apply ? "closed" : SHK.recruitState(event, Date.now());
  const canWrite = () => phase() === "open" && session?.recruit === "open";
  const active = () => session?.application && session.application.status !== "cancelled";

  function show(next, status) {
    page = next;
    message = status;
    if (ctx.url(next) !== location.href) history.pushState({ participant: next }, "", ctx.url(next));
    if (next === "apply" && canWrite()) {
      renderApplication(ctx, session, { write, show, signOut });
    } else {
      renderMe();
      focusTitle(main);
    }
  }
  window.addEventListener("popstate", () => {
    page = new URL(location.href).pathname.endsWith("/apply/") ? "apply" : "me";
    if (session) {
      if (page === "apply" && canWrite()) renderApplication(ctx, session, { write, show, signOut });
      else renderMe();
    } else login();
  });

  function signOut(clear = true) {
    generation++;
    if (clear) session?.draft.clear();
    session = null;
    reading = false;
    if (clear) pending = null;
    if (!ctx.demo) globalThis.google?.accounts?.id?.disableAutoSelect?.();
    login();
    focusTitle(main);
  }

  async function write(action, payload) {
    const current = session;
    const signature = JSON.stringify([current.claims.sub, action, payload]);
    if (pending?.signature !== signature) pending = { signature, nonce: crypto.randomUUID() };
    const operation = pending;
    const result = await send({ action, id_token: current.token, nonce: operation.nonce, payload });
    if (session !== current) return { ok: false, error: "auth_failed" };
    if (pending === operation && !["network", "auth_failed", "busy"].includes(result.error)) pending = null;
    if (result.ok) current.application = result.application;
    if (result.error === "closed") current.recruit = "closed";
    if (result.error === "not_open") current.recruit = "before";
    return result;
  }

  function renderMe() {
    const { application, email } = session;
    const feedback = h("div", { class: "feedback", role: "alert", tabindex: "-1" });
    const cancel = h("button", { type: "button", class: "danger", onclick: async () => {
      if (!window.confirm(t("apply.cancel_confirm"))) return;
      cancel.disabled = true;
      if (edit) edit.disabled = true;
      const result = await write("cancel", {});
      if (result.ok) {
        session.draft.clear();
        show("me", t("apply.cancelled"));
      } else {
        feedback.textContent = errorText(ctx, result.error);
        cancel.disabled = !canWrite();
        if (edit) edit.disabled = !canWrite();
        if (result.error === "auth_failed") feedback.append(h("button", { onclick: () => signOut(false) }, t("login.button")));
        feedback.focus();
      }
    } }, t("apply.cancel"));
    const edit = canWrite() ? h("button", { class: "primary", type: "button", onclick: () => show("apply") },
      t(active() ? "cta.edit_before_close" : "cta.apply")) : null;
    const track = event.tracks[application?.track]?.name;
    const rows = application ? [track && [t("apply.track"), track],
      ...(event.intake.fields ?? []).filter(field => Object.hasOwn(application.answers, field.key))
        .map(field => [field.label || field.key, application.answers[field.key]])].filter(Boolean) : [];
    main.replaceChildren(head(),
      h("div", { class: "account" }, h("p", {}, t("login.signed_in_as", { email })),
        h("button", { type: "button", onclick: () => signOut() }, t("login.sign_out"))),
      message && h("p", { class: "message", role: "status" }, message) || "",
      h("p", { class: "now" }, recruitText(ctx)), feedback,
      h("section", { class: "card" }, h("h2", {}, application ? t("me.status." + application.status) : t("me.none")),
        rows.length ? h("dl", { class: "facts" }, rows.map(([label, value]) =>
          [h("dt", {}, label), h("dd", { class: "prose" }, Array.isArray(value) ? value.join(", ") : value)])) : null),
      h("div", { class: "actions" }, edit, active() && canWrite() && cancel));
  }

  function login(error) {
    const mount = h("div", { class: "login-control" });
    const card = h("div", { class: "message login" }, h("p", {}, t("login.why")), mount);
    main.replaceChildren(head(), h("p", { class: "dim" }, recruitText(ctx)),
      ...(error ? [h("p", { class: "feedback", role: "alert" }, errorText(ctx, error))] : []), card);
    if (page === "apply" && phase() !== "open") {
      card.replaceChildren(h("a", { href: ctx.url("me") }, t("cta.view_application")));
      return;
    }
    if (!ctx.demo && /KAKAOTALK|NAVER\(|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent)) {
      card.replaceChildren(h("h2", {}, t("inapp.title")), h("p", {}, t("inapp.body")));
      return;
    }
    const loginWith = async (token, claims) => {
      if (!token) {
        mount.replaceChildren(h("button", { onclick: () => login() }, t("error.retry")));
        mount.before(h("p", { class: "feedback", role: "alert" }, t("error.sign_in_again")));
        return;
      }
      if (reading || session) return;
      reading = true;
      const attempt = generation;
      mount.replaceChildren(h("p", { role: "status" }, t("login.loading")));
      const result = await send({ action: "me", id_token: token, nonce: null, payload: {} });
      if (attempt !== generation) return;
      reading = false;
      if (!result.ok) {
        login(result.error);
        main.querySelector("[role=alert]")?.setAttribute("tabindex", "-1");
        main.querySelector("[role=alert]")?.focus();
        return;
      }
      session = { ...result, token, claims, draft: draftStore(ctx, claims.sub) };
      show(page === "apply" && active() ? "me" : page);
    };
    if (ctx.demo) {
      import("./demo-backend.js").then(({ demoToken, demoIdentity }) =>
        mount.append(h("button", { class: "primary", onclick: () => loginWith(demoToken, demoIdentity) }, t("login.demo"))));
    } else if (event.site.google_client_id && (ctx.endpoint || ctx.signIn)) {
      mount.textContent = t("login.loading");
      (ctx.signIn || googleButton)(event.site.google_client_id, mount, loginWith);
    } else mount.textContent = t("error.not_ready");
  }
  login();
}
