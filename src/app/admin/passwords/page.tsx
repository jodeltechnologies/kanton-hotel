import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { PasswordForm } from "../profile/ProfileForms";
import { StaffResetForm, TabletPinForm } from "./ResetForms";

export const dynamic = "force-dynamic";

export default async function PasswordsPage({ searchParams }: { searchParams: Promise<{ staff?: string }> }) {
  const me = await requireStaff("desk");
  const { staff: selected } = await searchParams;
  const owner = can(me.role, "*");
  const { data, error } = owner
    ? await supabaseAdmin().from("staff").select("id, full_name, username, active").order("full_name")
    : { data: [], error: null };
  const accounts = (data ?? []).filter((account) => account.id !== me.id);
  return (
    <>
      <h2>Passwords &amp; tablet PIN</h2>
      <p className="small muted">Manage sign-in credentials. Existing passwords are never displayed.</p>
      <div className="grid g2" style={{ marginTop: 18, alignItems: "start" }}>
        <section className="panel pad" id="mine">
          <h3>Change my password</h3>
          <p className="small muted">Signed in as {me.full_name}.</p>
          <PasswordForm />
        </section>
        {owner && <>
          <section className="panel pad" id="staff">
            <h3>Reset a staff password</h3>
            <p className="small muted">Select a staff account and set a new sign-in password.</p>
            {error ? <div className="notice bad">Staff accounts could not be loaded. Refresh and try again.</div> :
              accounts.length ? <StaffResetForm accounts={accounts} selected={selected} /> :
                <p className="small muted">No other staff accounts have been created.</p>}
          </section>
          <section className="panel pad" id="tablet">
            <h3>Reset reception tablet PIN</h3>
            <p className="small muted">Set a new 6 to 12 digit PIN. Previously unlocked tablets will need the new PIN.</p>
            <TabletPinForm />
            <p style={{ marginTop: 12, marginBottom: 0 }}><a href="/kiosk?tablet=1">Open reception tablet</a></p>
          </section>
        </>}
      </div>
    </>
  );
}
