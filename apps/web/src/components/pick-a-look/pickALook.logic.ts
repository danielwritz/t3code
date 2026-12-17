import {
  classifyMarkdownImageSource,
  type MarkdownImageSource,
} from "@t3tools/shared/markdownLinks";

export interface Look {
  /** What answering with this look sends, as the option list would. */
  readonly value: string;
  readonly name: string;
  readonly suggested: boolean;
  readonly alt: string;
  readonly source: Exclude<MarkdownImageSource, { readonly _tag: "Blocked" }>;
  /** A picture shown beside the options that is not one of them, so it cannot be chosen. */
  readonly loose?: true;
}

/** A pinned note: a point on one look, in percent across and down. */
export interface LookNote {
  readonly id: string;
  /** The look's option value. */
  readonly look: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

interface LookQuestion {
  readonly multiSelect?: boolean | undefined;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value?: string | undefined;
    readonly preview?: string | undefined;
  }>;
}

const IMAGE = /^!\[([^\]]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)$/;
// Claude marks its pick with "(Recommended)" at the end of the label.
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** The one picture a preview is made of, or null when it holds anything else. */
function lookPicture(preview: string | undefined) {
  const match = preview === undefined ? null : IMAGE.exec(preview.trim());
  if (!match) return null;
  // The card has no workspace, so only an absolute path or a web address can load.
  const source = classifyMarkdownImageSource(match[2]);
  return source._tag === "Blocked" ? null : { alt: match[1]!.trim(), source };
}

/** A single-choice question whose every option is one picture; otherwise null, for today's card. */
export function questionLooks(question: LookQuestion | null | undefined): Look[] | null {
  if (!question || question.multiSelect === true || question.options.length < 2) return null;
  const looks: Look[] = [];
  for (const option of question.options) {
    const picture = lookPicture(option.preview);
    if (!picture) return null;
    const name = option.label.replace(RECOMMENDED, "") || option.label;
    looks.push({
      value: option.value ?? option.label,
      name,
      suggested: RECOMMENDED.test(option.label),
      alt: picture.alt || name,
      source: picture.source,
    });
  }
  return looks;
}

// Read by the asking agent, so it stays in English whatever the window's language.
const NOTES_ONLY = "Notes only. This is not a choice. Make another round and ask again.";

/** The typed answer that sends notes, one line per note; null while no note has words. */
export function notesAnswer(
  looks: ReadonlyArray<Pick<Look, "value" | "name">>,
  notes: ReadonlyArray<Omit<LookNote, "id">>,
): string | null {
  const lines = notes.flatMap((note) => {
    const text = note.text.trim().replace(/\s+/g, " ");
    if (!text) return [];
    const name = looks.find((look) => look.value === note.look)?.name ?? note.look;
    return [`${name}, ${Math.round(note.x)}% across, ${Math.round(note.y)}% down: ${text}`];
  });
  return lines.length === 0 ? null : [NOTES_ONLY, ...lines].join("\n");
}
