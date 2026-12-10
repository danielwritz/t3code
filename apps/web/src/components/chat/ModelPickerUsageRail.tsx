// Fork-only usage rings on the model picker's provider rail. ModelPickerSidebar.tsx is T3's file,
// so it imports this module as one namespace and only holds one-line hook points.
import { modelPickerUsage, type ModelPickerUsage } from "@t3tools/shared/usageLimits";
import { type ComponentProps, type ReactNode, useState } from "react";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  railLabelClass,
  UsageDetailLines,
  UsageRing,
  useModelPickerUsageDisplay,
} from "./ModelPickerUsage";
import {
  type ModelPickerUsageDisplay,
  type RailUsageReading,
  railUsageReading,
} from "./ModelPickerUsage.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** What the whole rail needs: the display settings and the time the picker opened. */
export interface RailUsage {
  readonly display: ModelPickerUsageDisplay;
  readonly now: number;
  /** True when any provider on the rail shows a ring. */
  readonly showsUsage: boolean;
}

/** One provider's reading on the rail. */
export interface EntryUsage {
  readonly usage: ModelPickerUsage | null;
  readonly reading: RailUsageReading | null;
  readonly display: ModelPickerUsageDisplay;
  readonly now: number;
}

/**
 * Reads the display settings and the time once per opening: the picker is short-lived, and a
 * ticking clock would repaint the rail. Add `display` to the selected indicator's layout effect,
 * because rings make the items taller, so turning one on or off moves the selected item too.
 */
export function useRail(entries: ReadonlyArray<ProviderInstanceEntry>): RailUsage {
  const display = useModelPickerUsageDisplay();
  const [now] = useState(() => Date.now());
  const showsUsage = entries.some((entry) => {
    const usage = modelPickerUsage(entry.snapshot.usageLimits, now);
    return usage !== null && railUsageReading(usage, display) !== null;
  });
  return { display, now, showsUsage };
}

export function forEntry(entry: ProviderInstanceEntry, rail: RailUsage): EntryUsage {
  const usage = modelPickerUsage(entry.snapshot.usageLimits, rail.now);
  const reading = usage ? railUsageReading(usage, rail.display) : null;
  return { usage, reading, display: rail.display, now: rail.now };
}

/** A ring fills the button, so the button drops its square shape and stacks the label below. */
export function buttonClass(className: string, usage: EntryUsage): string {
  return usage.reading
    ? cn(className.replace(/(^|\s)aspect-square(?=\s|$)/, " "), "flex-col gap-0.5 py-1")
    : className;
}

/** A usage ring fills the button, so the selected indicator moves to the rail's edge. */
export function indicatorClass(className: string, rail: RailUsage): string {
  // tailwind-merge drops the base class's right-1 in favour of right-0.
  return rail.showsUsage ? cn(className, "right-0") : className;
}

/** The provider icon with its usage ring around it. */
export function Icon(
  props: ComponentProps<typeof ProviderInstanceIcon> & { readonly usage: EntryUsage },
) {
  const { usage, ...iconProps } = props;
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center",
        usage.reading && "size-8.5",
      )}
    >
      {usage.reading ? <UsageRing reading={usage.reading} /> : null}
      <ProviderInstanceIcon {...iconProps} />
    </span>
  );
}

/** The percent under the icon. */
export function Label(props: { readonly usage: EntryUsage; readonly selected: boolean }) {
  const { reading } = props.usage;
  if (!reading) return null;
  return (
    <span
      data-model-picker-usage="rail"
      className={cn(
        "text-3xs leading-none font-medium tabular-nums",
        railLabelClass(reading, props.selected),
      )}
    >
      {reading.label}
    </span>
  );
}

/** The rail tooltip: the provider's name, then its usage lines when it has a reading. */
export function Tip(props: {
  readonly usage: EntryUsage;
  readonly unavailable: boolean;
  readonly children: ReactNode;
}) {
  const { usage, display, now } = props.usage;
  if (!usage || props.unavailable) return props.children;
  return (
    <>
      <span className="block font-medium">{props.children}</span>
      <UsageDetailLines usage={usage} display={display} now={now} />
    </>
  );
}
