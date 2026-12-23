import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Static assertions on the migration text, so they run without a database.
// Owner decision 2026-12-23: new events get the bare-id QR for third-party
// scanners; existing events must not change.

const read = (...parts: string[]) => fs.readFileSync(path.join(process.cwd(), "supabase", ...parts), "utf8");
const SQL = read("migrations", "20261223120000_intake_qr_default_uuid.sql");
const DOWN = read("rollbacks", "20261223120000_intake_qr_default_uuid.down.sql");

const statements = (sql: string) =>
  sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

describe("intake QR default uuid migration", () => {
  it("sets the column default to 'uuid'", () => {
    expect(SQL).toMatch(/ALTER TABLE public\.intakes\s+ALTER COLUMN ticket_qr_format SET DEFAULT 'uuid';/);
  });

  it("changes no existing row: no UPDATE, DELETE or constraint change", () => {
    const body = statements(SQL);
    expect(body).not.toMatch(/\bUPDATE\b/i);
    expect(body).not.toMatch(/\bDELETE\b/i);
    expect(body).not.toMatch(/\bCONSTRAINT\b/i);
    expect(body).not.toMatch(/\bDROP\b/i);
  });

  it("has a rollback that restores the 'jwt' default", () => {
    expect(DOWN).toMatch(/ALTER TABLE public\.intakes\s+ALTER COLUMN ticket_qr_format SET DEFAULT 'jwt';/);
  });
});
