// ─── Complimentary ticket list ──────────────────────────────────────────────
//
// Pure checks for scripts/issue-complimentary-tickets.ts: reads the organiser's
// list (CSV) and turns each line into one free ticket to create. Nothing is
// guessed: a size that is not exactly one of the event's choices, a tier that
// is not mapped, or a repeated email stops the whole run, so the operator fixes
// the list rather than the script deciding for them.

export interface ComplimentaryRow {
  /** 1-based line number in the CSV, header included, for error messages. */
  line: number;
  name: string;
  phone: string;
  email: string;
  /** The distance as written in the list, e.g. "10KM". */
  distance: string;
  /** classes.level the ticket is issued on. */
  tierLevel: string;
  /** One of the event's size choices, in its own spelling; "" when the event asks none. */
  size: string;
  /** Another line has the same email (allowed only with sharedEmail): the order key then adds the name. */
  sharesEmail: boolean;
}

export type RowsResult = { ok: true; rows: ComplimentaryRow[] } | { ok: false; errors: string[] };

const REQUIRED = ["name", "phone", "email", "distance", "size"] as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Myanmar mobile numbers: 09 + 7 to 9 digits, or the same with +95 / 959.
const PHONE_RE = /^(09|\+?959)\d{7,9}$/;

/**
 * Minimal RFC 4180 reader: quoted fields, doubled quotes, CRLF, a BOM.
 * Throws on a quote that is never closed: it would otherwise swallow every
 * later line into one field and silently drop those people from the list.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  let line = 1;
  let quoteLine = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    // One line break is LF, CR or CRLF; count a CRLF once, at its CR.
    if (ch === "\r" || (ch === "\n" && src[i - 1] !== "\r")) line++;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
      quoteLine = line;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (quoted) throw new Error(`The list has an unclosed quote starting on line ${quoteLine}.`);
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  // Blank lines (a trailing newline, a spreadsheet's empty rows) carry nothing.
  return records.filter((r) => r.some((f) => f.trim() !== ""));
}

/** Strips the spaces, dashes and dots people type into phone numbers. */
export function normalisePhone(raw: string): string {
  return raw.replace(/[\s\-.()]/g, "");
}

/**
 * Checks every line and returns either all rows or every problem found.
 *
 * @param tiers distance (any case) → classes.level, from the --tier options
 * @param sizes the event's jersey size choices, or null when the event asks
 *              no size per ticket: then the size column is optional and ignored
 * @param opts.sharedEmail allow different people to share one email (each still
 *              gets their own ticket); the same email AND name twice still stops
 */
export function parseComplimentaryRows(
  records: string[][],
  tiers: Map<string, string>,
  sizes: string[] | null,
  opts: { sharedEmail?: boolean } = {},
): RowsResult {
  if (records.length === 0) return { ok: false, errors: ["The list is empty."] };

  const required = sizes ? REQUIRED : REQUIRED.filter((c) => c !== "size");
  const header = records[0].map((h) => h.trim().toLowerCase());
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length) {
    return { ok: false, errors: [`Missing column(s): ${missing.join(", ")}. Expected: ${required.join(", ")}.`] };
  }
  const col = (r: string[], name: string) => (r[header.indexOf(name)] ?? "").trim();

  const tierByDistance = new Map(Array.from(tiers.entries()).map(([d, level]) => [d.trim().toLowerCase(), level]));
  const sizeByLower = new Map((sizes ?? []).map((s) => [s.toLowerCase(), s]));

  const errors: string[] = [];
  const rows: ComplimentaryRow[] = [];
  const seenEmail = new Map<string, number>();
  const seenPerson = new Map<string, number>();
  const emailCount = new Map<string, number>();

  records.slice(1).forEach((r, i) => {
    const line = i + 2;
    const name = col(r, "name").replace(/\s+/g, " ");
    const phone = normalisePhone(col(r, "phone"));
    const email = col(r, "email").toLowerCase();
    const distance = col(r, "distance");
    const sizeRaw = col(r, "size");

    const problems: string[] = [];
    if (!name) problems.push("name is empty");
    if (name.length > 200) problems.push("name is too long");
    if (!PHONE_RE.test(phone)) problems.push(`phone "${col(r, "phone")}" is not a Myanmar mobile number`);
    if (!EMAIL_RE.test(email)) problems.push(`email "${col(r, "email")}" is not an email address`);
    const tierLevel = tierByDistance.get(distance.toLowerCase());
    if (!tierLevel) problems.push(`distance "${distance}" has no --tier mapping`);
    const size = sizes ? sizeByLower.get(sizeRaw.toLowerCase()) : "";
    if (sizes && !size) problems.push(`size "${sizeRaw}" is not one of: ${sizes.join(", ")}`);

    const person = `${email}\n${name.toLowerCase()}`;
    const firstLine = seenEmail.get(email);
    const firstPerson = seenPerson.get(person);
    if (email && opts.sharedEmail && firstPerson !== undefined) {
      problems.push(`email and name repeat line ${firstPerson}`);
    } else if (email && !opts.sharedEmail && firstLine !== undefined) {
      problems.push(`email repeats line ${firstLine} (if two people share it, pass --shared-email)`);
    }
    if (email) {
      if (firstLine === undefined) seenEmail.set(email, line);
      if (firstPerson === undefined) seenPerson.set(person, line);
      emailCount.set(email, (emailCount.get(email) ?? 0) + 1);
    }

    if (problems.length) {
      errors.push(`Line ${line}: ${problems.join("; ")}`);
      return;
    }
    rows.push({ line, name, phone, email, distance, tierLevel: tierLevel!, size: size ?? "", sharesEmail: false });
  });
  for (const row of rows) row.sharesEmail = (emailCount.get(row.email) ?? 0) > 1;

  if (errors.length) return { ok: false, errors };
  if (rows.length === 0) return { ok: false, errors: ["The list has a header but no people."] };
  return { ok: true, rows };
}

/**
 * The order's idempotency key: one complimentary ticket per email per event,
 * so a re-run finds the order it made instead of making a second one. The
 * "comp:" prefix also tells these orders apart from bought ones.
 *
 * When people share an email (--shared-email), pass the name: the key becomes
 * one per email and name. Their names must then be spelt the same on every
 * re-run, or a re-run makes a second order.
 */
export function complimentaryKey(intakeId: string, email: string, sharedName?: string): string {
  const base = `comp:${intakeId}:${email.toLowerCase()}`;
  return sharedName === undefined ? base : `${base}:${sharedName.trim().replace(/\s+/g, " ").toLowerCase()}`;
}
