import type { PlanKind } from "./engine.js";
import { editSchedule, liftedDeadlines, setSchedule, type ScheduleChange } from "../ops/schedule.js";

/**
 * event_plan action schedule (0.2.0 schedule_set) changes that turn a deadline off, remove it or move it earlier. They re-open going public
 * (SPEC 15.1), so they go through plan -> approval -> apply like a GitHub change (SPEC 12.2).
 */
export const schedulePlan: PlanKind<ScheduleChange> = {
  kind: "schedule",
  codePrefix: "SCHED",

  async compute(ctx, input) {
    const edit = editSchedule(ctx.ev, input);
    const lifted = liftedDeadlines(ctx.ev.cfg, edit.cfg);
    if (edit.text === null) return { changes: [], warnings: [] };
    return {
      changes: [
        {
          op: "schedule_set",
          target: input.track ? `track:${input.track}` : "schedule",
          summary: `event.yaml: ${edit.changed.join("; ")}`,
          // The deadlines before and after make the plan stale when event.yaml changes in between.
          params: { change: input, lifted },
        },
      ],
      warnings: lifted.map(
        (l) =>
          l.after
            ? `Deadline ${l.scope}: ${l.before} -> ${l.after}. Those repos (and the other tracks' repos) can go public from the new time, and the late-push checks change.`
            : `Deadline ${l.scope}: ${l.before} -> none. Without a deadline nothing is judged late, and going public is refused for those repos and for every other track until a deadline is set again (or allow_while_running is passed).`,
      ),
    };
  },

  async execute(ctx, change) {
    const out = setSchedule(ctx.ev, (change.params as { change: ScheduleChange }).change);
    return out.changed.join("; ");
  },
};
