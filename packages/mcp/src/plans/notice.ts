// notice_plan (SPEC 12.1, 11.2 /notices/, M3 J): post, edit or take down a notice in the site's notices.json, one
// commit per plan. Mail goes out only with the mail add-on, which this kit does not have yet.
import { loadV2Event } from "../event/source.js";
import { readBinding } from "../google/binding.js";
import { sha256, untrusted, UserError } from "../lib/util.js";
import { siteRepo, type SiteDeps } from "../site/publish.js";
import { unknownOp, type PlanCtx, type PlanKind } from "./engine.js";

export interface NoticeInput {
  action: "post" | "edit" | "remove";
  id?: string;
  title?: string;
  body?: string;
}
interface Notice {
  id: string;
  title: string;
  body: string;
  at?: string;
}
type NoticeCtx = PlanCtx & { site?: SiteDeps };

async function current(ctx: NoticeCtx) {
  const site = readBinding(ctx.ev.id)?.site;
  if (!site?.url) throw new UserError("The event has no site yet. event_init_plan makes the site repository and Pages.");
  const { gh, repo } = await siteRepo(site, ctx.site ?? {});
  const text = (await gh.getText(repo, "notices.json")) ?? "[]";
  let list: Notice[];
  try {
    const data = JSON.parse(text) as Notice[] | { notices: Notice[] };
    list = Array.isArray(data) ? data : data.notices;
  } catch {
    throw new UserError("The site's notices.json is not JSON; fix it in the site repository first.");
  }
  return { site, gh, repo, text, list };
}

function next(list: Notice[], input: NoticeInput): { list: Notice[]; summary: string } {
  const find = () => {
    const n = list.find((x) => x.id === input.id);
    if (!n) throw new UserError(`No notice "${input.id ?? ""}". The ids now: ${list.map((x) => x.id).join(", ") || "none"}.`);
    return n;
  };
  if (input.action === "remove") return { list: list.filter((x) => x !== find()), summary: `공지 "${untrusted(find().title, 60)}"를 내립니다.` };
  if (!input.title?.trim() || !input.body?.trim()) throw new UserError("A notice needs a title and a body.");
  if (input.title.length > 120 || input.body.length > 4000) throw new UserError("Keep the title within 120 and the body within 4,000 characters.");
  if (input.action === "edit") {
    const n = find();
    return { list: list.map((x) => (x === n ? { ...x, title: input.title!, body: input.body! } : x)), summary: `공지 "${untrusted(n.title, 60)}"를 고칩니다.` };
  }
  const id = sha256({ t: input.title, b: input.body }).slice(0, 8);
  if (list.some((x) => x.id === id)) throw new UserError("The same notice is already posted.");
  return { list: [{ id, title: input.title, body: input.body }, ...list], summary: `공지 "${untrusted(input.title, 60)}"를 올립니다.` };
}

export const noticePlan: PlanKind<NoticeInput, "notices", NoticeCtx> = {
  kind: "notice",
  codePrefix: "NOTICE",
  async compute(ctx, input) {
    const { text, list } = await current(ctx);
    const out = next(list, input);
    return {
      changes: [{ op: "notices", target: "notices.json", summary: `${out.summary} 사이트의 notices.json에 커밋합니다.`, params: { base_sha: sha256(text), input } }],
      warnings: [],
      info: { notices: out.list.length, mail: "Notices are not mailed: the mail add-on is not in this kit version." },
    };
  },
  async execute(ctx, c) {
    switch (c.op) {
      case "notices": {
        const { site, gh, repo, text, list } = await current(ctx);
        if (sha256(text) !== c.params.base_sha) throw new UserError("notices.json changed since the plan was made. Make a new plan.");
        const out = next(list, c.params.input as NoticeInput);
        // A posted notice gets its time when it goes out, so the plan stays the same between planning and applying.
        const stamped = out.list.map((n) => (n.at ? n : { ...n, at: (ctx.now?.() ?? new Date()).toISOString() }));
        const sha = await gh.commitFiles(repo, site.branch, [{ path: "notices.json", content: `${JSON.stringify(stamped, null, 2)}\n` }], "notices.json (simple-hackathon-ops)");
        return `notices.json commit ${sha.slice(0, 7)}`;
      }
      default:
        return unknownOp(c.op);
    }
  },
};

const DAY = 86_400_000;

/**
 * Drafts for the stage changes still ahead (SPEC 12.1): recruiting opens, 3 days before it closes, the day before each
 * session, the start, 3 days before the submission deadline, the results. Nothing is planned; post one with action post.
 */
export function noticeDrafts(event: string, now = new Date()) {
  const config = loadV2Event(event).config;
  if (!config) throw new UserError(`events/${event}/event.yaml does not load; event_get lists the errors.`);
  const s = config.schedule as { recruit?: { open?: string; close?: string }; sessions?: { at: string; title?: string; place?: string }[]; main?: { start?: string; submit_deadline?: string }; results_at?: string };
  const tz = config.event.timezone;
  const name = config.event.name;
  const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: tz, month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
  const out: { post_at: string; title: string; body: string }[] = [];
  const add = (iso: string | undefined, before: number, title: string, body: (w: string) => string) => {
    if (!iso) return;
    const at = new Date(Date.parse(iso) - before);
    if (at > now) out.push({ post_at: at.toISOString(), title, body: body(when(iso)) });
  };
  add(s.recruit?.open, 0, `${name} 참가 신청을 받습니다`, (w) => `${w}부터 참가 신청을 받습니다. 사이트의 신청 페이지에서 신청해 주세요.`);
  add(s.recruit?.close, 3 * DAY, "참가 신청 마감 3일 전입니다", (w) => `참가 신청은 ${w}에 마감합니다.`);
  for (const x of s.sessions ?? []) add(x.at, DAY, `내일 일정: ${x.title ?? "모임"}`, (w) => `${w}${x.place ? `, ${x.place}` : ""}에서 ${x.title ?? "모임"} 일정이 있습니다.`);
  add(s.main?.start, DAY, `${name} 내일 시작`, (w) => `${w}에 시작합니다.`);
  add(s.main?.submit_deadline, 3 * DAY, "제출 마감 3일 전입니다", (w) => `결과물 제출은 ${w}에 마감합니다.`);
  add(s.results_at, 0, "결과를 발표합니다", (w) => `${w}에 결과를 발표했습니다. 사이트에서 확인해 주세요.`);
  return { drafts: out.sort((a, b) => a.post_at.localeCompare(b.post_at)), next: "Show the drafts to the operator; post the ones they want (edited as they like) with notice_plan action post." };
}
