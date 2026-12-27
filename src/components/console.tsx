import { desktopEnabled, getStore } from "../../desktop/runtime.mjs";
import Link from "next/link";
import { StaffHeader } from "./chrome";
import { ROLES, can } from "@/lib/roles";
import type { Staff } from "@/lib/types";

export function ConsoleShell({
  staff, pending = 0, children,
}: { staff: Staff; pending?: number; children: React.ReactNode }) {
  const item = (href: string, label: string, perm?: string) =>
    !perm || can(staff.role, perm) ? <Link key={href} href={href}>{label}</Link> : null;

  return (
    <>
      <StaffHeader />
      <div className="console">
        <aside className="side">
          <div className="who">
            <b>{staff.full_name}</b>
            <span className="small">{ROLES[staff.role].label}</span>
          </div>
          <nav>
            <h4>FRONT DESK</h4>
            {item("/desk", "Today", "desk")}
            {item("/desk/reservations", "Bookings" + (pending ? ` (${pending})` : ""), "reservations")}
            {item("/desk/new", "New guest reservation", "reservations")}
            {item("/desk/rooms", "Room board", "rooms")}
            {item("/desk/reports", "Takings", "reports")}
            {item("/kiosk?tablet=1", "Guest self-service tablet", "reservations")}
            <h4>MANAGEMENT</h4>
            {item("/admin", "Hotel settings", "*")}
            {item("/admin/staff", "Staff accounts", "*")}
            {item("/admin/rooms", "Rooms & prices", "rooms")}
            {item("/admin/menu", "Food menu", "menu")}
            {item("/admin/blacklist", "No-show list", "blacklist")}
            {item("/admin/profile", "My profile", "desk")}
            {item("/admin/passwords", "Passwords & tablet PIN", "desk")}
          </nav>
        </aside>
        <section className="main">
          {desktopEnabled() && <div className="notice" style={{ marginBottom: 14 }}>
            Local test database · Cloud connection not configured · {getStore().pending().length} pending sync
          </div>}
          {children}
        </section>
      </div>
    </>
  );
}

export const Denied = () => (
  <div className="notice bad">Your role cannot open this page. Ask the owner.</div>
);
