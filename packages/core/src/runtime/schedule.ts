// Effective times of a track (design doc 8.3, D88) for the backend's server-time checks (BE-9) and the site's
// "now" band. Times are compared with isoToMs only; the clock is the caller's.
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { RecruitState, ScheduleSource, TrackWindows } from "./types.js";
import { fmt, hasOwn, isoToMs } from "./util.js";

/** The windows of `track` (the track's own submit deadline and vote window over the event's), or of the event for null. */
export function trackWindows(source: ScheduleSource, track: string | null): TrackWindows {
  const s = source.schedule || {};
  if (track !== null && !hasOwn(source.tracks || {}, track)) throw new EngineError("E_CONFIG", ["tracks", fmt(ENGINE_MESSAGES.TRACK_UNKNOWN, { id: track })]);
  const t = track === null ? null : source.tracks[track]!;
  const deadline = (t && t.submit_deadline) || (s.main && s.main.submit_deadline) || null;
  const grace = (s.main && s.main.grace_min) || 0;
  const votes = source.addons && hasOwn(source.addons, "popular_vote") ? (source.addons.popular_vote as { enabled?: boolean }) : null;
  return {
    recruit: { open: (s.recruit && s.recruit.open) || null, close: (s.recruit && s.recruit.close) || null },
    submit_deadline: deadline,
    grace_min: grace,
    accept_until_ms: deadline === null ? null : isoToMs(deadline) + grace * 60000,
    vote: t && t.vote && votes && votes.enabled !== false ? { from: t.vote.from, until: t.vote.until } : null,
    score_until: s.score_until || null,
    results_at: s.results_at || null,
  };
}

/** Whether applications are taken at `nowMs`: from recruit.open, through recruit.close inclusive. */
export function recruitState(source: ScheduleSource, nowMs: number): RecruitState {
  const { open, close } = trackWindows(source, null).recruit;
  if (open !== null && nowMs < isoToMs(open)) return "before";
  if (close !== null && nowMs > isoToMs(close)) return "closed";
  return "open";
}
