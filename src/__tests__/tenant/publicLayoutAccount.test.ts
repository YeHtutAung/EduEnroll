import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(path.join(process.cwd(), "src/app/(public)/layout.tsx"), "utf8");

describe("(public) layout account wiring", () => {
  it("reads the tenant id and asks whether it uses ticket protection", () => {
    expect(src).toMatch(/\.select\("id, name, logo_url, org_type"\)/);
    expect(src).toContain("tenantUsesTicketProtection(");
  });

  it("wraps the header AND main in the provider", () => {
    const open = src.indexOf("<AccountDialogProvider>");
    const close = src.indexOf("</AccountDialogProvider>");
    expect(open).toBeGreaterThan(-1);
    expect(src.indexOf("<header")).toBeGreaterThan(open);
    expect(src.indexOf("<main")).toBeGreaterThan(open);
    expect(src.indexOf("</main>")).toBeLessThan(close);
  });

  it("renders the control only when showAccount", () => {
    expect(src).toContain("{showAccount && <TenantAccountMenu />}");
  });

  it("lifts the header above BrandHeader (z-40) but below the dialog (z-50)", () => {
    expect(src).toMatch(/<header className="[^"]*relative z-\[45\]/);
  });
});
