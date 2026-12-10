import type { ProviderInstanceId } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import {
  modelPickerUsage,
  modelPickerUsageFor,
  type ModelPickerUsage,
  type ModelPickerUsageWindow,
} from "./modelPickerUsageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT } from "gt-react";
import { Fragment, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  formatSpare,
  type ModelPickerUsageDisplay,
  type RailRing,
  type RailUsageReading,
  shownPercent,
  spareTone,
  usageSpare,
  usedTone,
} from "./ModelPickerUsage.logic";

export type { ModelPickerUsageDisplay } from "./ModelPickerUsage.logic";

const selectDisplay = (settings: ClientSettings): ModelPickerUsageDisplay => ({
  weekly: settings.modelPickerUsageWeekly,
  session: settings.modelPickerUsageSession,
  spare: settings.modelPickerUsageSpare,
  showUsed: settings.usageLimitsShowUsed,
});

export function useModelPickerUsageDisplay(): ModelPickerUsageDisplay {
  return useClientSettings(selectDisplay);
}

/**
 * The usage props for each row of the model list, by provider instance. ModelPickerContent.tsx
 * spreads them into `ModelListRow`, so T3's file only holds one-line hook points.
 */
export function useModelListUsage(entries: ReadonlyArray<ProviderInstanceEntry>) {
  // Read once per opening: the picker is short-lived, and a ticking clock would repaint every row.
  const [openedAt] = useState(() => Date.now());
  const usageDisplay = useModelPickerUsageDisplay();
  const usageByInstance =
    usageDisplay.weekly || usageDisplay.spare
      ? new Map(
          entries.map((entry) => [
            entry.instanceId,
            modelPickerUsage(entry.snapshot.usageLimits, openedAt),
          ]),
        )
      : null;
  return (instanceId: ProviderInstanceId) => ({
    usage: usageByInstance?.get(instanceId) ?? null,
    usageDisplay,
    now: openedAt,
  });
}

// The same theme tokens as the thread usage rows, so every theme and light/dark mode applies.
const TONE_TEXT = {
  error: "text-error-foreground",
  warning: "text-warning-foreground",
  success: "text-success-foreground",
} as const;
const TONE_FILL = { error: "bg-error", warning: "bg-warning", success: "bg-success" } as const;
const TONE_STROKE = {
  error: "stroke-error",
  warning: "stroke-warning",
  success: "stroke-success",
} as const;

function spareTextClass(spare: number): string {
  return TONE_TEXT[spareTone(spare)];
}

function formatResets(window: ModelPickerUsageWindow, now: number): string | null {
  if (!window.resetsAt) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? formatDuration(at - now) : null;
}

function UsageBar(props: {
  readonly usedPercent: number;
  readonly display: ModelPickerUsageDisplay;
  readonly className?: string;
}) {
  const tone = usedTone(props.usedPercent);
  return (
    <span
      aria-hidden
      className={cn(
        "relative block h-1 overflow-hidden rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20",
        props.className,
      )}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          tone ? TONE_FILL[tone] : "bg-foreground/80",
        )}
        style={{ width: `${shownPercent(props.usedPercent, props.display)}%` }}
      />
    </span>
  );
}

/** A model row's own weekly allowance (Claude's Fable); the account's numbers stay on the rail. */
export function ModelOwnUsage(props: {
  readonly usage: ModelPickerUsage;
  readonly model: string;
  readonly display: ModelPickerUsageDisplay;
  readonly now: number;
}) {
  const gt = useGT();
  const { usage, display } = props;
  const own = modelPickerUsageFor(usage, props.model);
  if (!own) return null;
  const showSpare = display.spare && own.spare !== null;
  if (!display.weekly && !showSpare) return null;
  const ownTone = usedTone(own.usedPercent);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-model-picker-usage="model"
            className="flex items-center gap-1 text-2xs tabular-nums text-muted-foreground"
          />
        }
      >
        {display.weekly ? (
          <span className="flex items-center gap-1.5">
            <UsageBar usedPercent={own.usedPercent} display={display} className="w-8" />
            <span
              className={cn(
                "min-w-[3ch] text-right",
                ownTone ? TONE_TEXT[ownTone] : "text-foreground/80",
              )}
            >
              {shownPercent(own.usedPercent, display)}%
            </span>
          </span>
        ) : null}
        {showSpare && own.spare !== null ? (
          <span className={spareTextClass(own.spare)}>{formatSpare(own.spare)}</span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top" align="end">
        <span className="mb-0.5 block text-xs text-muted-foreground">
          {gt`${{ model: own.name }} has its own weekly limit`}
        </span>
        <UsageDetailLines usage={usage} display={display} now={props.now} />
      </TooltipPopup>
    </Tooltip>
  );
}

export function railLabelClass(reading: RailUsageReading, selected: boolean): string {
  if (reading.labelTone) return TONE_TEXT[reading.labelTone];
  return selected ? "text-foreground" : "text-muted-foreground";
}

const OUTER_RADIUS = 15;
const INNER_RADIUS = 12;

function RingArc(props: {
  readonly ring: RailRing | null;
  readonly radius: number;
  readonly width: number;
  /** The colour when the ring has no status tone. */
  readonly neutral: string;
}) {
  const length = 2 * Math.PI * props.radius;
  return (
    <>
      <circle
        cx="17"
        cy="17"
        r={props.radius}
        fill="none"
        strokeWidth={props.width}
        className="stroke-muted-foreground/30 dark:stroke-muted-foreground/20"
      />
      {props.ring && props.ring.percent > 0 ? (
        <circle
          cx="17"
          cy="17"
          r={props.radius}
          fill="none"
          strokeWidth={props.width}
          strokeLinecap="round"
          className={props.ring.tone ? TONE_STROKE[props.ring.tone] : props.neutral}
          strokeDasharray={`${(props.ring.percent / 100) * length} ${length}`}
        />
      ) : null}
    </>
  );
}

/** Rings around the provider icon, filled clockwise from the top: the account outside, Fable inside. */
export function UsageRing(props: { readonly reading: RailUsageReading }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 34 34"
      className="pointer-events-none absolute inset-0 size-full -rotate-90"
    >
      <RingArc
        ring={props.reading.outer}
        radius={OUTER_RADIUS}
        width={2}
        neutral="stroke-foreground/80"
      />
      {props.reading.inner ? (
        <RingArc
          ring={props.reading.inner}
          radius={INNER_RADIUS}
          width={1.5}
          neutral="stroke-muted-foreground"
        />
      ) : null}
    </svg>
  );
}

/** The full reading for one account: what a hover or detail view shows. */
export function UsageDetailLines(props: {
  readonly usage: ModelPickerUsage;
  readonly display: ModelPickerUsageDisplay;
  readonly now: number;
}) {
  const gt = useGT();
  const { usage, display, now } = props;
  const used = [
    ...(display.weekly && usage.weekly ? [{ label: gt`Weekly`, window: usage.weekly }] : []),
    ...(display.session && usage.session ? [{ label: gt`5-hour`, window: usage.session }] : []),
    ...(display.weekly
      ? usage.models.map((model) => ({ label: gt`${{ model: model.name }} weekly`, window: model }))
      : []),
  ];
  const spares = display.spare
    ? [
        { label: gt`Spare`, spare: usageSpare(usage) },
        ...usage.models.map((model) => ({
          label: gt`${{ model: model.name }} spare`,
          spare: model.spare,
        })),
      ]
    : [];
  return (
    <span className="mt-0.5 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
      {used.map(({ label, window }) => {
        const resets = formatResets(window, now);
        return (
          <Fragment key={label}>
            <span>
              {display.showUsed
                ? gt`${{ label }} ${{ percent: window.usedPercent }}% used`
                : gt`${{ label }} ${{ percent: shownPercent(window.usedPercent, display) }}% left`}
            </span>
            <span className="text-muted-foreground">
              {resets ? gt`resets in ${{ resets }}` : null}
            </span>
          </Fragment>
        );
      })}
      {spares.map(({ label, spare }) =>
        spare === null ? null : (
          <Fragment key={label}>
            <span>
              {label} <span className={spareTextClass(spare)}>{formatSpare(spare)}%</span>
            </span>
            <span className="text-muted-foreground">
              {spare >= 0 ? gt`room left at this pace` : gt`runs out before reset`}
            </span>
          </Fragment>
        ),
      )}
    </span>
  );
}
