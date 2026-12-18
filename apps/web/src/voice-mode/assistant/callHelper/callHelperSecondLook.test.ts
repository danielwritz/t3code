import { describe, expect, it } from "vite-plus/test";

import {
  changesWork,
  forgetSecondLookRun,
  isSecondLookRun,
  markSecondLookRun,
  probeSecondLookRun,
} from "./callHelperSecondLook";

const tool = (toolName: string) => ({ type: "dynamic_tool", toolName, input: {} });

describe("second look changesWork", () => {
  it("counts sending, starting and stopping thread work", () => {
    expect(changesWork(tool("t3_thread_send"))).toBe(true);
    expect(changesWork(tool("mcp__t3-code__t3_thread_send"))).toBe(true);
    expect(changesWork(tool("t3_thread_interrupt"))).toBe(true);
    expect(changesWork({ type: "thread_created" })).toBe(true);
  });

  it("never counts a workflow call or a submitted result, whatever the tool's prefix", () => {
    for (const name of [
      "t3_workflow",
      "mcp__t3-code__t3_workflow",
      "t3_submit_output",
      "mcp__t3-code__t3_submit_output",
    ]) {
      expect(changesWork(tool(name))).toBe(false);
    }
  });

  it("never counts reads, lists, waits or other tools", () => {
    for (const name of ["t3_thread_read", "t3_thread_list", "t3_thread_wait", "Bash"]) {
      expect(changesWork(tool(name))).toBe(false);
    }
    expect(changesWork(undefined)).toBe(false);
    expect(changesWork({ type: "assistant_message" })).toBe(false);
  });
});

describe("second look isSecondLookRun", () => {
  it("lets an open watch mark a run that ended before the watch first saw it", () => {
    const stop = probeSecondLookRun(() => markSecondLookRun("run-quick"));
    expect(isSecondLookRun("run-quick")).toBe(true);
    stop();
    forgetSecondLookRun("run-quick");
  });

  it("stays false for the user's own run, even with a watch open", () => {
    let probed = 0;
    const stop = probeSecondLookRun(() => {
      probed += 1;
    });
    expect(isSecondLookRun("run-user")).toBe(false);
    expect(probed).toBe(1);
    expect(isSecondLookRun(null)).toBe(false);
    expect(isSecondLookRun(undefined)).toBe(false);
    expect(probed).toBe(1);
    stop();
  });

  it("asks no watch once the run is known, and none after the watch stops", () => {
    let probed = 0;
    const stop = probeSecondLookRun(() => {
      probed += 1;
    });
    markSecondLookRun("run-known");
    expect(isSecondLookRun("run-known")).toBe(true);
    expect(probed).toBe(0);
    stop();
    expect(isSecondLookRun("run-other")).toBe(false);
    expect(probed).toBe(0);
    forgetSecondLookRun("run-known");
  });

  it("survives a watch that stops itself while it is asked", () => {
    const stops: Array<() => void> = [];
    stops.push(
      probeSecondLookRun(() => {
        markSecondLookRun("run-self");
        for (const s of stops) s();
      }),
    );
    expect(isSecondLookRun("run-self")).toBe(true);
    forgetSecondLookRun("run-self");
  });
});
