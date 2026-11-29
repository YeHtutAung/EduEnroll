import { describe, expect, it, vi } from "vitest";
import { resolveAccountMenu } from "@/lib/account/accountMenu";

const res = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("resolveAccountMenu", () => {
  it("asks the profile route, uncached", async () => {
    const fetcher = vi.fn().mockResolvedValue(res(401));
    await resolveAccountMenu(fetcher);
    expect(fetcher).toHaveBeenCalledWith("/api/account/profile", { cache: "no-store" });
  });

  it("200 with an email is a signed-in buyer", async () => {
    await expect(resolveAccountMenu(vi.fn().mockResolvedValue(res(200, { email: " a@b.co " })))).resolves.toEqual({
      kind: "signedIn",
      email: "a@b.co",
    });
  });

  it("403 is a staff session: show nothing", async () => {
    await expect(resolveAccountMenu(vi.fn().mockResolvedValue(res(403)))).resolves.toEqual({ kind: "staff" });
  });

  it("401, 503, a 200 without an email, or a network error all offer Log in", async () => {
    for (const f of [
      vi.fn().mockResolvedValue(res(401)),
      vi.fn().mockResolvedValue(res(503)),
      vi.fn().mockResolvedValue(res(200, {})),
      vi.fn().mockRejectedValue(new Error("offline")),
    ]) {
      await expect(resolveAccountMenu(f)).resolves.toEqual({ kind: "signedOut" });
    }
  });
});
