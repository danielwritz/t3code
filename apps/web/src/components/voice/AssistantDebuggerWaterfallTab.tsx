// Fork-only: Latency Waterfall tab: one stacked bar per recent turn, Wait #1 → #5 of dead air.
// Bars share one scale (the slowest shown turn) so a faster turn reads as a shorter bar.
import { useGT } from "gt-react";

import {
  type AssistantDebugTurn,
  type AssistantTurnLatency,
  useAssistantDebugStore,
} from "../../voice-mode/assistant/assistantDebugStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { formatDebugMs } from "./AssistantDebuggerActivationsTab";

const WATERFALL_TURN_LIMIT = 10;

type WaitKey = keyof Omit<AssistantTurnLatency, "deadAirMs">;

// Categorical slots 1–5 of the validated data-viz palette, light / dark steps.
const WAITS: ReadonlyArray<{ readonly key: WaitKey; readonly n: number; readonly color: string }> =
  [
    { key: "wait1SilenceMs", n: 1, color: "bg-[#257de0] dark:bg-[#338ced]" },
    { key: "wait2SttMs", n: 2, color: "bg-[#f47230] dark:bg-[#e76624]" },
    { key: "wait3ScreenSightMs", n: 3, color: "bg-[#00b894] dark:bg-[#00a888]" },
    { key: "wait4HelperMs", n: 4, color: "bg-[#f2a600] dark:bg-[#d28e05]" },
    { key: "wait5TtsMs", n: 5, color: "bg-[#ee7fac] dark:bg-[#e24d8b]" },
  ];

export function AssistantDebuggerWaterfallTab() {
  const gt = useGT();
  const turns = useAssistantDebugStore((s) => s.turns);
  const latencyWired = useAssistantDebugStore((s) => s.wiredKinds.has("latency"));
  const timed = turns
    .filter((turn): turn is AssistantDebugTurn & { latency: AssistantTurnLatency } =>
      Boolean(turn.latency && turn.latency.deadAirMs > 0),
    )
    .slice(-WATERFALL_TURN_LIMIT)
    .reverse();
  const scaleMs = Math.max(1, ...timed.map((turn) => turn.latency.deadAirMs));
  const waitName = (key: WaitKey): string => {
    if (key === "wait1SilenceMs") return gt`Silence / hold`;
    if (key === "wait2SttMs") return gt`Speech to text`;
    if (key === "wait3ScreenSightMs") return gt`Screen Sight`;
    if (key === "wait4HelperMs") return gt`Call Helper`;
    return gt`Voice queue`;
  };

  return (
    <div className="grid gap-2" data-assistant-waterfall>
      <ul className="flex flex-wrap gap-x-2.5 gap-y-0.5" data-assistant-waterfall-legend>
        {WAITS.map((wait) => (
          <li key={wait.key} className="flex items-center gap-1 text-muted-foreground">
            <span aria-hidden className={`size-2 shrink-0 rounded-xs ${wait.color}`} />
            <span>
              #{wait.n} {waitName(wait.key)}
            </span>
          </li>
        ))}
      </ul>

      {timed.length === 0 ? (
        <p data-assistant-waterfall-empty className="text-muted-foreground">
          {gt`No timed turns yet. Each call turn adds one bar here, from Wait #1 to Wait #5.`}
        </p>
      ) : (
        timed.map((turn) => {
          const parts = WAITS.flatMap((wait) => {
            const ms = turn.latency[wait.key];
            return ms !== null && ms > 0 ? [{ ...wait, ms }] : [];
          });
          const breakdown = parts.map((part) => `#${part.n} ${formatDebugMs(part.ms)}`).join(" · ");
          return (
            <div
              key={turn.id}
              data-assistant-waterfall-turn={turn.id}
              className="grid gap-0.5 border-t border-border/60 pt-1.5"
            >
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {turn.words ? `“${turn.words}”` : gt`Turn ${{ seq: turn.seq }}`}
                </span>
                <span className="shrink-0 text-3xs text-muted-foreground">
                  {turn.mode === "hold-release" ? gt`Hold to talk` : gt`Hands-free`}
                </span>
                <span
                  className="shrink-0 font-semibold tabular-nums text-foreground"
                  data-assistant-waterfall-total
                >
                  {gt`Dead air ${{ total: formatDebugMs(turn.latency.deadAirMs) }}`}
                </span>
              </div>
              <div
                role="img"
                aria-label={`${gt`Dead air ${{ total: formatDebugMs(turn.latency.deadAirMs) }}`}: ${breakdown}`}
                className="flex h-2.5 gap-0.5 overflow-hidden rounded-sm"
                style={{ width: `${(turn.latency.deadAirMs / scaleMs) * 100}%` }}
              >
                {parts.map((part) => (
                  <SharedTooltipTrigger
                    key={part.key}
                    label={`#${part.n} ${waitName(part.key)} · ${formatDebugMs(part.ms)}`}
                    render={
                      <span
                        data-waterfall-wait={part.n}
                        className={`h-full min-w-0.5 ${part.color}`}
                        style={{ flexGrow: part.ms, flexBasis: 0 }}
                      />
                    }
                  />
                ))}
              </div>
              <p className="font-mono text-3xs tabular-nums text-muted-foreground">{breakdown}</p>
            </div>
          );
        })
      )}

      {!latencyWired && timed.length > 0 ? (
        <p className="text-3xs text-muted-foreground">
          {gt`Read from the voice state for now: Wait #4 also holds voice synth time, and Wait #1 shows the pause setting on hands-free turns.`}
        </p>
      ) : null}
    </div>
  );
}
