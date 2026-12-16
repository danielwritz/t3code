import { describe, expect, it } from "vite-plus/test";

import { questionLooks } from "./pickALook.logic";

const option = (label: string, preview?: string) => ({
  label,
  description: label,
  ...(preview === undefined ? {} : { preview }),
});

const lampB = option("Lamp B", "![B](/tmp/b.png)");
function pictureOf(preview: string | undefined) {
  return questionLooks({ options: [option("Lamp A", preview), lampB] })?.[0]?.source ?? null;
}

describe("one picture per option", () => {
  it.each([
    ["![Lamp A](D:/garden/lamp-a.png)", "D:/garden/lamp-a.png"],
    ["![Lamp A](/home/user/garden/lamp-a.png)", "/home/user/garden/lamp-a.png"],
    ["  ![Lamp A](<D:/my garden/lamp a.png>)\n", "D:/my garden/lamp a.png"],
  ])("reads the local picture in %j", (preview, path) => {
    expect(pictureOf(preview)).toEqual({ _tag: "WorkspaceFile", path });
  });

  it.each([
    undefined,
    "A warm light for the path.",
    "![Lamp A](D:/garden/lamp-a.png)\nWarm light.",
    "![Lamp A](garden/lamp-a.png)",
  ])("finds no picture in %j", (preview) => {
    expect(pictureOf(preview)).toBeNull();
  });
});

describe("questionLooks", () => {
  it("names each look and marks the suggested one", () => {
    const looks = questionLooks({
      options: [
        option("Lamp A (Recommended)", "![Brass lamp](/tmp/a.png)"),
        option("Lamp B", "![](/tmp/b.png)"),
      ],
    });
    expect(looks?.map(({ source: _source, ...look }) => look)).toEqual([
      { value: "Lamp A (Recommended)", name: "Lamp A", suggested: true, alt: "Brass lamp" },
      { value: "Lamp B", name: "Lamp B", suggested: false, alt: "Lamp B" },
    ]);
  });

  const a = option("Lamp A", "![A](/tmp/a.png)");
  // No looks means the question card shows today's option list.
  it.each([
    ["no previews", [option("Lamp A"), option("Lamp B")], false],
    ["one option without a picture", [a, option("Lamp B")], false],
    ["a text preview", [a, option("Lamp B", "Warm")], false],
    ["more than one answer", [a, option("Lamp B", "![B](/tmp/b.png)")], true],
  ])("keeps today's card for %s", (_name, options, multiSelect) => {
    expect(questionLooks({ options, multiSelect })).toBeNull();
  });
});
