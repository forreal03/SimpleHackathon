import { errorText } from "./api.js";
import { focusTitle, node, recruitText } from "./ui.js";

const h = node;

export function draftStore(ctx, subject) {
  const key = "shk:draft:" + ctx.event.event.id + ":" + subject;
  return {
    get() { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
    set(draft) { try { localStorage.setItem(key, JSON.stringify(draft)); return true; } catch { return false; } },
    clear() { try { localStorage.removeItem(key); } catch {} },
  };
}

function question(field, value, t, index) {
  const name = field.label || field.key;
  const label = [name, field.required && h("small", {}, t("apply.required"))];
  if (field.type === "single" || field.type === "multi") {
    const multi = field.type === "multi";
    const controls = field.options.map(option => h("input", {
      type: multi ? "checkbox" : "radio", name: "answer-" + index, value: option,
      checked: multi ? Array.isArray(value) && value.includes(option) : value === option,
      required: !multi && field.required,
    }));
    if (multi) for (const input of controls) input.addEventListener("change", () => {
      if (!input.checked) return;
      const exclusive = field.solo ?? [];
      for (const other of controls) {
        if (other !== input && (exclusive.includes(input.value) || exclusive.includes(other.value))) other.checked = false;
      }
    });
    return {
      container: h("fieldset", {}, h("legend", {}, label),
        controls.map(input => h("label", { class: "choice" }, input, input.value))),
      controls,
      read: () => {
        const selected = controls.filter(input => input.checked).map(input => input.value);
        return multi ? selected : selected[0];
      },
    };
  }
  const input = h(field.type === "textarea" ? "textarea" : "input", {
    type: field.type === "github" || field.type === "textarea" ? "text" : field.type,
    step: field.type === "number" ? "any" : null,
    placeholder: field.placeholder, required: field.required,
    autocomplete: field.roster === "name" ? "name" : field.type === "tel" ? "tel" : null,
  });
  input.value = value ?? "";
  return { container: h("label", { class: "input-label" }, h("span", {}, label), input), controls: [input],
    read: () => input.value === "" ? undefined : field.type === "number" ? input.valueAsNumber : input.value };
}

export function renderApplication(ctx, session, { write, show, signOut }) {
  const { event, main, t } = ctx;
  const { application, claims, draft } = session;
  const editing = application && application.status !== "cancelled";
  const previous = draft.get() ?? { answers: editing ? application.answers : {}, track: editing ? application.track : null,
    accepted: editing ? application.consents : {} };
  const tracks = Object.entries(event.tracks);
  const fields = event.intake.fields ?? [];
  const consents = SHK.BUILTIN_CONSENTS.concat(event.intake.consents ?? []);
  const form = h("form", { novalidate: true, class: "application" });
  const feedback = h("div", { role: "alert", class: "feedback", tabindex: "-1" });
  const saved = h("p", { class: "dim" });
  const submit = h("button", { type: "submit", class: "primary", disabled: true },
    t(editing ? "apply.save_changes" : "apply.submit"));
  const back = h("button", { type: "button", onclick: () => show("me") }, t("nav.me"));
  const groups = new Map();
  const fieldUis = new Map();
  const consentUis = new Map();
  const touched = new Set();
  let sending = false;

  const trackControls = tracks.map(([id, data]) => {
    const input = h("input", { name: "track", type: "radio", value: id,
      checked: id === previous.track || tracks.length === 1, required: true });
    return { input, label: h("label", { class: "choice" }, input, data.name) };
  });
  if (tracks.length !== 1) form.append(h("fieldset", {}, h("legend", {}, t("apply.track")),
    trackControls.map(({ label }) => label)));

  function attach(container, controls, id) {
    const error = h("p", { class: "field-error", id });
    container.append(error);
    for (const control of controls) control.setAttribute("aria-describedby", id);
    return { controls, error };
  }
  fields.forEach((field, i) => {
    const defaultName = field.roster === "name" && !editing ? claims.name : undefined;
    const q = question(field, Object.hasOwn(previous.answers, field.key) ? previous.answers[field.key] : defaultName, t, i);
    fieldUis.set(field.key, { ...attach(q.container, q.controls, "answer-" + i), read: q.read });
    if (!groups.has(field.section)) groups.set(field.section, []);
    groups.get(field.section).push(q.container);
  });
  for (const [title, inputs] of groups) form.append(h("div", { class: "form-group" }, title && h("h2", {}, title), inputs));
  const consentGroup = h("fieldset", {}, h("legend", {}, t("apply.consents")));
  consents.forEach((consent, i) => {
    const input = h("input", { type: "checkbox", required: true,
      checked: Object.hasOwn(previous.accepted, consent.key) && previous.accepted[consent.key] === consent.version });
    const wrapper = h("div", {}, h("label", { class: "choice" }, input, consent.text || t("apply.age_14_plus")));
    consentUis.set(consent.key, { ...attach(wrapper, [input], "consent-" + i), input, version: consent.version });
    consentGroup.append(wrapper);
  });
  consentGroup.append(h("a", { href: ctx.url("rules") + "#privacy" }, t("policy.privacy")));
  form.append(consentGroup, saved, h("div", { class: "actions" }, submit, back));

  function read() {
    return {
      track: trackControls.find(({ input }) => input.checked)?.input.value,
      answers: Object.fromEntries([...fieldUis].map(([key, ui]) => [key, ui.read()]).filter(([, value]) => value !== undefined)),
      accepted: Object.fromEntries([...consentUis].filter(([, ui]) => ui.input.checked).map(([key, ui]) => [key, ui.version])),
    };
  }
  function display(errors, eligibility, all = false) {
    const general = [];
    for (const ui of [...fieldUis.values(), ...consentUis.values()]) {
      ui.error.textContent = "";
      ui.controls.forEach(control => control.removeAttribute("aria-invalid"));
    }
    for (const { key, code, params } of errors) {
      const message = t("field." + code, params);
      const ui = (code === "CONSENT" ? consentUis : fieldUis).get(key);
      if (!ui || code.startsWith("IDENTITY_")) general.push(message);
      else if (all || touched.has(ui)) {
        ui.error.textContent = message;
        ui.controls.forEach(control => control.setAttribute("aria-invalid", "true"));
      }
    }
    return [...general, ...(eligibility?.messages ?? [])];
  }
  function validate(save = false) {
    const payload = read();
    if (save && draft.set(payload)) saved.textContent = t("apply.draft_saved");
    const check = SHK.validateApplication(event.intake, {
      identity: { email: session.email, hosted_domain: claims.hd }, ...payload,
    });
    const messages = display(check.errors, check.eligibility);
    feedback.replaceChildren(...messages.map(message => h("p", {}, message)));
    submit.disabled = sending || !check.ok || !payload.track ||
      SHK.recruitState(event, Date.now()) !== "open";
    return payload;
  }
  form.addEventListener("focusout", ({ target }) => {
    if (sending) return;
    const ui = [...fieldUis.values(), ...consentUis.values()].find(item => item.controls.includes(target));
    if (ui) touched.add(ui);
    if (!feedback.dataset.server) validate();
  });
  form.addEventListener("input", ({ target }) => {
    delete feedback.dataset.server;
    const ui = [...fieldUis.values(), ...consentUis.values()].find(item => item.controls.includes(target));
    if (ui && target.type !== "radio") touched.add(ui);
    validate(true);
  });
  form.addEventListener("submit", async ev => {
    ev.preventDefault();
    const payload = validate(true);
    if (submit.disabled) return;
    sending = true;
    for (const input of form.elements) input.disabled = true;
    feedback.textContent = t("apply.sending");
    const result = await write(editing ? "update" : "apply", payload);
    if (result.ok) {
      draft.clear();
      show("me", t(editing ? "apply.saved" : "apply.done"));
      return;
    }
    sending = false;
    for (const input of form.elements) input.disabled = false;
    validate();
    feedback.dataset.server = "";
    const messages = [errorText(ctx, result.error), ...display(result.fields ?? [], result.eligibility, true)];
    feedback.replaceChildren(...messages.map(message => h("p", {}, message)));
    const first = form.querySelector("[aria-invalid=true]");
    (first ?? feedback).focus();
    if (result.error === "auth_failed") feedback.append(h("button", { type: "button", onclick: () => signOut(false) }, t("login.button")));
    if (result.error === "network" || result.error === "busy") {
      feedback.append(h("button", { type: "button", onclick: () => form.requestSubmit() }, t("error.retry")));
    }
  });

  main.replaceChildren(h("h1", {}, t("apply.title")), h("p", { class: "dim" }, recruitText(ctx)),
    h("div", { class: "account" }, h("p", {}, claims.name, claims.name && " · ", session.email),
      h("button", { type: "button", onclick: () => signOut() }, t("login.sign_out"))),
    feedback, form);
  validate();
  focusTitle(main);
}
