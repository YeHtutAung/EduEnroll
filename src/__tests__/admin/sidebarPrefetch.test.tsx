import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const links: { href: string; prefetch?: boolean }[] = [];

vi.mock("next/link", () => ({
  default: ({ href, prefetch }: { href: string; prefetch?: boolean }) => {
    links.push({ href, prefetch });
    return <a href={href} />;
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/dashboard", useRouter: () => ({}) }));

const { default: Sidebar } = await import("@/components/admin/Sidebar");

describe("Sidebar", () => {
  it("does not load the menu's pages before they are clicked", () => {
    renderToStaticMarkup(<Sidebar displayName="A" displayEmail="a@example.test" displayRole="owner" schoolName="S" />);

    expect(links.map((link) => link.href)).toContain("/admin/settings");
    expect(links.filter((link) => link.prefetch !== false)).toEqual([]);
  });
});
