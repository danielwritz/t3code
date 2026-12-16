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
