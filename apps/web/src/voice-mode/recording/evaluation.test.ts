import { describe, expect, it } from "vite-plus/test";

import { observeTranscript, quietly } from "./evaluation";

describe("recorder transcript observer", () => {
  it("keeps a recorder error away from the caller", () => {
    const seen: string[] = [];
    const observe = quietly((kind: "partial" | "final", text: string) => {
      seen.push(kind + ":" + text);
      throw new Error("recorder failed");
    });
    expect(() => observe("partial", "hello")).not.toThrow();
    expect(observe("final", "hello there")).toBeUndefined();
    expect(seen).toEqual(["partial:hello", "final:hello there"]);
  });

  it("passes a result through when nothing fails", () => {
    expect(quietly((value: number) => value * 2)(21)).toBe(42);
  });

  it("observes nothing when no recording session is open", () => {
    expect(observeTranscript("environment:thread", [])).toBeUndefined();
  });
});
