/**
 * Fix the most common LLM JSON slip: missing or mismatched closing brackets.
 * Walks the text outside of strings, inserting any closer that's owed before a
 * mismatched one, and closing whatever is still open at the end.
 */
export function repairBrackets(src: string): string {
  const stack: string[] = [];
  let out = "";
  let inStr = false, esc = false;
  for (const ch of src) {
    if (inStr) {
      out += ch;
      if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; }
    else if (ch === "{") { stack.push("}"); out += ch; }
    else if (ch === "[") { stack.push("]"); out += ch; }
    else if (ch === "}" || ch === "]") {
      if (!stack.includes(ch)) continue; // stray closer: drop it
      while (stack[stack.length - 1] !== ch) out += stack.pop();
      out += stack.pop();
    } else out += ch;
  }
  if (inStr) out += '"';
  while (stack.length) out += stack.pop();
  return out;
}

/** Strict parse first; fall back to bracket repair. */
export function parseLooseJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Model returned no JSON");
  const body = text.slice(start, end + 1);
  try { return JSON.parse(body); } catch { return JSON.parse(repairBrackets(body)); }
}
