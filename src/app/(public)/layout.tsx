import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { extractSubdomainFromHost } from "@/lib/tenant";
import { gtmAllowedOnHost } from "@/lib/tagManager";
import { tenantHasLiveProtectedEvent } from "@/server/tickets/liveProtectedEvent";
import TenantTagManager from "@/components/tracking/TenantTagManager";
import AdClickCapture from "@/components/tracking/AdClickCapture";
import WalkInNotice from "@/components/tenant/WalkInNotice";
import { tenantUsesTicketProtection } from "@/server/tenants/usesTicketProtection";
import { AccountDialogProvider } from "@/components/tenant/AccountDialog";
import TenantAccountMenu from "@/components/tenant/TenantAccountMenu";

// ─── Server component: resolve tenant name for public pages ─────────────────

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const headersList = headers();
  const slug =
    headersList.get("x-tenant-slug") ||
    extractSubdomainFromHost(headersList.get("host") ?? "");

  let schoolName = "KuuNyi";
  const schoolNameMm: string | null = null;
  let logoUrl: string | null = null;
  let orgType = "language_school";
  let gtmContainerId: string | null = null;
  let tenantId: string | null = null;
  let showAccount = false;

  if (slug) {
    const supabase = createAdminClient();
    const { data: tenant } = (await supabase
      .from("tenants")
      .select("id, name, logo_url, org_type")
      .eq("subdomain", slug)
      .maybeSingle()) as { data: { id: string; name: string; logo_url: string | null; org_type: string } | null; error: unknown };

    if (tenant?.id) tenantId = tenant.id;
    if (tenant?.name) schoolName = tenant.name;
    if (tenant?.logo_url) logoUrl = tenant.logo_url;
    if (tenant?.org_type) orgType = tenant.org_type;

    // Separate query: if the column is missing or the read fails, GTM is
    // simply off and the header above is unaffected.
    const { data: gtm, error: gtmError } = (await supabase
      .from("tenants")
      .select("gtm_container_id")
      .eq("subdomain", slug)
      .maybeSingle()) as { data: { gtm_container_id: string | null } | null; error: unknown };
    gtmContainerId = gtmError ? null : (gtm?.gtm_container_id ?? null);

    // The header's Log in / My tickets control shows only on tenants that use
    // ticket protection. Never throws; a read error answers false.
    if (tenantId) showAccount = await tenantUsesTicketProtection(supabase, tenantId);
  }

  // Org-type specific tagline for header (only shown for language_school)
  const isLanguageSchool = orgType === "language_school";

  // GTM runs in production only on the tenant's own custom domain, and outside
  // production only when the deployment opts in. Computed here because
  // gtmAllowedOnHost reads TENANT_CUSTOM_DOMAINS and the opt-in is server-only.
  const gtmOnHost =
    !!slug &&
    gtmAllowedOnHost({
      host: headersList.get("host") ?? "",
      tenantSlug: slug,
      isProduction: process.env.VERCEL_ENV === "production",
      allowNonProduction: process.env.GTM_ALLOW_NON_PRODUCTION === "true",
    });

  // Decision 8 (account-bound tickets): tags off on the whole host while the
  // tenant has a live protected event, because any script on this origin
  // could bind a phone to a buyer's ticket. Asked only when tags would
  // otherwise run. Never throws; a read error answers "live" (tags off) and
  // the page renders as usual.
  const gtmAllowed =
    gtmOnHost &&
    !!gtmContainerId &&
    !(await tenantHasLiveProtectedEvent(createAdminClient(), slug));

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <TenantTagManager containerId={gtmAllowed ? gtmContainerId : null} />
      <AdClickCapture containerId={gtmAllowed ? gtmContainerId : null} />
      <WalkInNotice tenantSlug={slug || null} />
      <AccountDialogProvider>
        {/* ─── Header ──────────────────────────────────────────────── */}
        <header className="relative z-[45] border-b border-gray-200 bg-white">
          <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-4 sm:px-6">
            {/* Plain <a>: a full page load, so GTM never carries across documents. */}
            <a href="/" className="flex items-center gap-3">
              {logoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoUrl} alt="" className="w-10 h-10 rounded-lg object-contain shrink-0" />
              )}
              <span className="flex flex-col">
                <span className="text-xl font-bold text-[#1a6b3c]">{schoolName}</span>
                {schoolNameMm && (
                  <span className="font-myanmar text-sm text-[#1a6b3c]">{schoolNameMm}</span>
                )}
              </span>
            </a>
            <div className="flex items-center gap-4">
              {isLanguageSchool && (
                <p className="hidden text-right text-xs text-gray-500 sm:block">
                  Japanese Language School
                  <br />
                  <span className="font-myanmar">ဂျပန်ဘာသာ သင်တန်းကျောင်း</span>
                </p>
              )}
              {showAccount && <TenantAccountMenu />}
            </div>
          </div>
        </header>

        {/* ─── Main ────────────────────────────────────────────────── */}
        <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
          {children}
        </main>
      </AccountDialogProvider>

      {/* ─── Footer ──────────────────────────────────────────────── */}
      <footer className="border-t border-gray-200 bg-gray-50">
        <div className="mx-auto max-w-4xl px-4 py-6 text-center text-sm text-gray-500 sm:px-6">
          <p className="font-semibold text-gray-700">{schoolName}</p>
          <p className="mt-1">
            Powered by{" "}
            <a
              href="https://www.kuunyi.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-gray-700"
            >
              KuuNyi
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}
