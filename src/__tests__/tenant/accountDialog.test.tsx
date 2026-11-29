import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDialogProvider, useAccountDialog } from "@/components/tenant/AccountDialog";

function Probe({ seen }: { seen: { value: unknown } }) {
  seen.value = useAccountDialog();
  return <span>probe</span>;
}

describe("AccountDialogProvider", () => {
  it("gives children an opener and renders them, with no dialog until opened", () => {
    const seen = { value: undefined as unknown };
    const html = renderToStaticMarkup(
      <AccountDialogProvider>
        <Probe seen={seen} />
      </AccountDialogProvider>,
    );
    expect(html).toContain("probe");
    expect(html).not.toContain('role="dialog"');
    expect(typeof (seen.value as { open?: unknown })?.open).toBe("function");
  });

  it("open takes an optional destination, resolved by dialogDestination (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/AccountDialog.tsx"), "utf8");
    expect(src).toContain("open: (options");
    expect(src).toContain("dialogDestination(");
  });

  it("useAccountDialog is null outside the provider", () => {
    const seen = { value: "unset" as unknown };
    renderToStaticMarkup(<Probe seen={seen} />);
    expect(seen.value).toBeNull();
  });

  it("each open mounts a fresh sign-in flow (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/AccountDialog.tsx"), "utf8");
    // The dialog (and the AccountSignIn inside it) exists only while open,
    // so closing unmounts it and the next open boots fresh.
    expect(src).toMatch(/\{after && <AccountDialog/);
    const provider = src.slice(src.indexOf("export function AccountDialogProvider"), src.indexOf("function AccountDialog("));
    expect(provider).not.toContain("<AccountSignIn");
    expect(src.slice(src.indexOf("function AccountDialog("))).toContain("<AccountSignIn");
  });

  it("review fixes: lazy sign-in, scroll lock, drag-safe backdrop, focus trap, stable onClose (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/AccountDialog.tsx"), "utf8");
    expect(src).toContain('from "next/dynamic"');
    expect(src).not.toMatch(/import AccountSignIn from/);
    expect(src).toContain("ssr: false");
    expect(src).toContain('document.body.style.overflow = "hidden"');
    expect(src).toContain("downOnBackdrop");
    expect(src).toContain('e.key === "Tab"');
    expect(src).toContain("onCloseRef");
  });
});
