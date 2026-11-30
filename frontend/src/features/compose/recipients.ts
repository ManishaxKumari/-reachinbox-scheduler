import Papa from "papaparse";

// Same limit as the backend's MAX_BATCH_SIZE default.
export const MAX_RECIPIENTS = 5000;

// Practical email check (letters/digits/._%+- etc. @ domain . tld). The backend validates again with zod.
const EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/i;

export interface ParsedRecipients {
  valid: string[]; // lowercased, de-duplicated, in first-seen order
  invalid: string[]; // things that looked like addresses (contain "@") but aren't valid
  duplicates: number; // how many repeats were dropped
}

export const emptyRecipients: ParsedRecipients = { valid: [], invalid: [], duplicates: 0 };

// Accepts what people actually paste or export: a CSV with headers and name columns, one address per
// line, or a list separated by commas/semicolons/spaces, including "Ada Lovelace <ada@example.com>".
// Cells without "@" (names, headers like "email") are simply ignored.
export function parseRecipients(text: string): ParsedRecipients {
  // papaparse handles quoted fields ("Smith, Jane",jane@x.com) and auto-detects , ; tab | delimiters.
  const { data } = Papa.parse<string[]>(text, { skipEmptyLines: true });

  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  let duplicates = 0;

  for (const row of data) {
    for (const cell of row) {
      // A single cell may still hold several addresses ("a@x.com; b@y.com" or "a@x.com b@y.com").
      for (const token of String(cell).split(/[\s,;]+/)) {
        const candidate = token.replace(/^[<"'(]+|[>"')]+$/g, "").toLowerCase();
        if (!candidate.includes("@")) continue;
        if (!EMAIL_RE.test(candidate)) {
          invalid.push(candidate);
          continue;
        }
        if (seen.has(candidate)) {
          duplicates++;
          continue;
        }
        seen.add(candidate);
        valid.push(candidate);
      }
    }
  }
  return { valid, invalid, duplicates };
}
