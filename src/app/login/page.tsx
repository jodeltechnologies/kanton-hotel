import { desktopEnabled, stagingEnabled } from "../../../desktop/runtime.mjs";
import Link from "next/link";
import { StaffHeader } from "@/components/chrome";
import { redirectStaffTo } from "@/lib/auth";
import LoginForm from "./LoginForm";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: { searchParams: Promise<{ next?: string; created?: string }> }) {
  await redirectStaffTo();
  const { next = "/desk", created } = await searchParams;
  const { count } = await supabaseAdmin().from("staff").select("id", { count: "exact", head: true });

  return (
    <>
      <StaffHeader signedIn={false} />
      <main className="wrap section narrow">
        <div className="panel pad" style={{ maxWidth: 430, margin: "0 auto" }}>
          <h2>Staff sign in</h2>
          <p className="small muted">Staff only. The owner creates these accounts.</p>
          {created && <div className="notice ok" style={{ marginBottom: 12 }}>Owner account created. Sign in with it.</div>}
          <LoginForm next={next} />
          <p className="small muted" style={{ marginTop: 12 }}>Forgot your password? Ask the hotel owner to reset your staff account.</p>
          {(count ?? 0) === 0 && (
            <div className="notice" style={{ marginTop: 14 }}>
              {desktopEnabled() ? (stagingEnabled() ? "Sign in with an existing staging hotel staff account while connected to download the hotel records. No device registration is required." : "The local hotel account has not been provisioned. Contact the administrator.") : <>No staff accounts exist yet. <Link href="/setup">Create the owner account</Link>.</>}
            </div>
          )}
        </div>
      </main>
    </>
  );
}
