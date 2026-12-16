// Parse the instructor-approved guided questions (docs/content/guided-questions-draft.md) into id → student-facing
// text, so tests can check that src/content/questions.json says exactly what the markdown says.
//
// A question is a list item whose text starts with (or, after a bold label and " — ", continues with) `ID` — text.
// Its text runs on over continuation lines and nested sub-bullets (kept as "\n- …" lines) until a blank line or the
// next item at the same or a lesser indent. Student-facing text drops: the bold "**Optional.**" label (the app shows
// a badge), italic instructor notes in the form *(…)*, emphasis stars and backticks.

export interface DraftQuestion {
  id: string;
  text: string;
  /** The item carries the draft's bold "**Optional.**" label. */
  optional: boolean;
}

const ITEM = /^(\s*)- (.*)$/;
const DEF = /^(?:\*\*[^*]+\*\*\s+—\s+)?`([A-Z][A-Za-z0-9]*-[A-Za-z0-9-]+)`\s+—\s+(.*)$/;

export function studentText(md: string): string {
  return md
    .replace(/\*\*Optional\.\*\*\s*/g, "")
    .replace(/\*\([^)]*\)\*\s*/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .trim();
}

export function parseDraftQuestions(markdown: string): DraftQuestion[] {
  const lines = markdown.split("\n");
  const out: DraftQuestion[] = [];
  for (let i = 0; i < lines.length; i++) {
    const item = ITEM.exec(lines[i]!);
    if (!item) continue;
    const def = DEF.exec(item[2]!);
    if (!def) continue;
    const indent = item[1]!.length;
    const parts = [def[2]!];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() === "") break;
      const sub = ITEM.exec(l);
      if (sub && sub[1]!.length <= indent) break;
      if (sub) parts.push(`\n- ${sub[2]}`);
      else parts.push(` ${l.trim()}`);
    }
    const md = parts.join("");
    out.push({ id: def[1]!, text: studentText(md), optional: /\*\*Optional\.\*\*/.test(md) });
  }
  return out;
}

export interface DraftTool {
  step: string;
  name: string;
  does: string;
}

/** The "Tools named at each step" table: | Step | Tool | What the app does |. */
export function parseDraftTools(markdown: string): DraftTool[] {
  const start = markdown.indexOf("| Step | Tool or method the app uses |");
  if (start < 0) return [];
  const rows = markdown.slice(start).split("\n").slice(2);
  const out: DraftTool[] = [];
  for (const r of rows) {
    if (!r.startsWith("|")) break;
    const cells = r.split("|").slice(1, -1).map((c) => c.trim());
    out.push({ step: /^(\d+[ab]?)\./.exec(cells[0]!)?.[1] ?? cells[0]!, name: cells[1]!, does: cells[2]! });
  }
  return out;
}
