/** `[[Id]]` references between requirements: parsing, insertion and rendering of requirement text. */

const REFERENCE = /\[\[([^[\]\n]*)\]\]/g;

/** Requirement Ids referenced in `text` as `[[Id]]` (trimmed, unique, in order of first appearance). */
export function parseRequirementReferences(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(REFERENCE)) {
    const id = m[1].trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Inserts `[[requirementId]]` at `at` (default: end), separated from preceding text by a space. */
export function insertRequirementReference(text: string, requirementId: string, at?: number): { text: string; cursor: number } {
  const pos = Math.min(Math.max(at ?? text.length, 0), text.length);
  const before = text.slice(0, pos);
  const prefix = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const inserted = `${prefix}[[${requirementId}]]`;
  return { text: before + inserted + text.slice(pos), cursor: pos + inserted.length };
}

export interface ResolvedRequirementReference {
  /** Link target, e.g. `#req-abc`. */
  href: string;
  /** Link text (Id and name). */
  label: string;
  /** The reference points to the requirement the text belongs to. */
  self?: boolean;
}

/** Escaped HTML of a requirement text with every `[[Id]]` replaced by a link, a self marker or a missing marker. */
export function renderRequirementText(
  text: string,
  resolve: (requirementId: string) => ResolvedRequirementReference | undefined,
  escape: (s: string) => string,
): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(REFERENCE)) {
    const id = m[1].trim();
    out += escape(text.slice(last, m.index));
    last = m.index! + m[0].length;
    if (!id) { out += escape(m[0]); continue; }
    const r = resolve(id);
    if (!r) out += `<span class="req-ref-missing" title="${escape(`No requirement with Id ${id}`)}">[[${escape(id)}]]</span>`;
    else if (r.self) out += `<span class="req-ref-self" title="This requirement">${escape(id)}</span>`;
    else out += `<a class="req-ref" href="${escape(r.href)}" title="${escape(`Open requirement ${r.label}`)}">${escape(r.label)}</a>`;
  }
  return out + escape(text.slice(last));
}
