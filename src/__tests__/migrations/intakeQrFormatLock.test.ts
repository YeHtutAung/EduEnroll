import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Static assertions on the migration text, so they run without a database.
// Codex review of PR #533: the order check must be part of the UPDATE, not a
// separate count, so an order committed between the two can't slip through.

const read = (...parts: string[]) => fs.readFileSync(path.join(process.cwd(), "supabase", ...parts), "utf8");
const SQL = read("migrations", "20261223130000_intake_qr_format_lock.sql");
const DOWN = read("rollbacks", "20261223130000_intake_qr_format_lock.down.sql");

describe("intake QR format lock migration", () => {
  it("fires before an update of ticket_qr_format, per row", () => {
    expect(SQL).toMatch(
      /CREATE TRIGGER intakes_lock_ticket_qr_format\s+BEFORE UPDATE OF ticket_qr_format ON public\.intakes\s+FOR EACH ROW EXECUTE FUNCTION public\.intakes_lock_ticket_qr_format\(\);/,
    );
  });

  it("acts only on a real change", () => {
    expect(SQL).toContain("NEW.ticket_qr_format IS DISTINCT FROM OLD.ticket_qr_format");
  });

  it("counts single and cart orders on the event's classes", () => {
    expect(SQL).toMatch(/FROM public\.enrollments e\s+JOIN public\.classes c ON c\.id = e\.class_id\s+WHERE c\.intake_id = NEW\.id/);
    expect(SQL).toMatch(/FROM public\.enrollment_items ei\s+JOIN public\.classes c ON c\.id = ei\.class_id\s+WHERE c\.intake_id = NEW\.id/);
  });

  it("raises the code the API maps to 409", () => {
    expect(SQL).toContain("RAISE EXCEPTION 'ticket_qr_format_locked' USING ERRCODE = 'P0001'");
  });

  it("runs as definer with an empty search_path, not callable by clients", () => {
    expect(SQL).toMatch(/SECURITY DEFINER\s+SET search_path = ''/);
    expect(SQL).toContain(
      "REVOKE ALL ON FUNCTION public.intakes_lock_ticket_qr_format() FROM PUBLIC, anon, authenticated;",
    );
  });

  it("has a rollback that drops the trigger and function", () => {
    expect(DOWN).toContain("DROP TRIGGER intakes_lock_ticket_qr_format ON public.intakes;");
    expect(DOWN).toContain("DROP FUNCTION public.intakes_lock_ticket_qr_format();");
  });
});
