"use client";

import { useActionState } from "react";
import { resetPassword, resetTabletPin, type FormState } from "@/app/actions/admin";

type Account = { id: string; full_name: string; username: string; active: boolean };

function Feedback({ state }: { state: FormState }) {
  return <>
    {state.error && <div role="alert" className="notice bad form-msg">{state.error}</div>}
    {state.ok && <div role="status" className="notice ok form-msg">{state.ok}</div>}
  </>;
}

export function StaffResetForm({ accounts, selected }: { accounts: Account[]; selected?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(resetPassword, {});
  return (
    <form action={action}>
      <label className="field"><span>Staff account</span>
        <select name="id" defaultValue={accounts.some((a) => a.id === selected) ? selected : ""} required>
          <option value="">Select staff member</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.full_name} ({a.username}){a.active ? "" : " · inactive"}</option>)}
        </select>
      </label>
      <label className="field"><span>New password</span>
        <input type="password" name="password" autoComplete="new-password" minLength={8} required />
      </label>
      <label className="field"><span>Confirm new password</span>
        <input type="password" name="password2" autoComplete="new-password" minLength={8} required />
      </label>
      <button className="btn" disabled={pending}>{pending ? "Resetting…" : "Reset staff password"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function TabletPinForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(resetTabletPin, {});
  return (
    <form action={action}>
      <label className="field"><span>New tablet PIN</span>
        <input type="password" name="pin" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" minLength={6} maxLength={12} required />
      </label>
      <label className="field"><span>Confirm new tablet PIN</span>
        <input type="password" name="pin2" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" minLength={6} maxLength={12} required />
      </label>
      <button className="btn" disabled={pending}>{pending ? "Resetting…" : "Reset tablet PIN"}</button>
      <Feedback state={state} />
    </form>
  );
}
