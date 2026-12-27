import Link from "next/link";
import { getSettings } from "@/lib/db";
import { InstallAppButton } from "./PwaInstall";
import { signOut } from "@/app/actions/admin";

export async function SiteHeader() {
  const s = await getSettings();
  return (
    <header className="topbar">
      <div className="wrap">
        <Link className="brand" href="/" aria-label={s.hotel_name}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="logo" src="/logo-on-dark.png" alt={`${s.hotel_name} — home out of home`} />
        </Link>
        <nav className="navlinks">
          <Link href="/rooms">Rooms</Link>
          <Link href="/dining">Dining</Link>
          <Link href="/find">My booking</Link>
          <Link href="/kiosk">Booking kiosk</Link>
          <Link href="/policy">Booking rules</Link>
          <Link href="/login">Staff sign in</Link>
          <InstallAppButton dark />
        </nav>
      </div>
    </header>
  );
}

export async function SiteFooter() {
  const s = await getSettings();
  return (
    <footer className="foot">
      <div className="wrap spread">
        <div style={{ maxWidth: "34ch" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="logo" src="/logo-on-dark.png" alt={s.hotel_name} />
          <b>{s.hotel_name}</b>
          <p className="small" style={{ marginTop: 6 }}>
            {s.address} · {s.po_box}
            <br />
            {s.phone}
            {s.email ? " · " + s.email : ""}
          </p>
          <p className="tiny">
            Checkout {s.checkout_time} · Free unlimited internet and a smart TV in every room.
          </p>
        </div>
        <div className="small">
          <b>Book</b>
          <p className="small" style={{ marginTop: 6 }}>
            <Link href="/rooms">See the rooms</Link>
            <br />
            <Link href="/kiosk">Booking kiosk</Link>
            <br />
            <Link href="/find">Find my booking</Link>
            <br />
            <Link href="/policy">Booking rules</Link>
          </p>
        </div>
        <div className="small">
          <b>Staff</b>
          <p className="small" style={{ marginTop: 6 }}>
            <Link href="/login">Front desk sign in</Link>
          </p>
        </div>
      </div>
    </footer>
  );
}

export async function StaffHeader({ signedIn = true }: { signedIn?: boolean }) {
  const s = await getSettings();
  const name = s?.hotel_name ?? "KANTON Hotel V.I.P";
  return (
    <header className="topbar staff-topbar">
      <div className="wrap">
        <Link className="brand" href={signedIn ? "/desk" : "/login"} aria-label={name + " staff portal"}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="logo" src="/logo-on-dark.png" alt={name} />
          <b>Staff portal</b>
        </Link>
        <nav className="navlinks" aria-label="Staff account">
          <InstallAppButton dark />
          {signedIn ? (
            <form action={signOut}><button className="btn ghost sm" style={{ color: "var(--on-ink)", borderColor: "var(--on-ink-dim)" }}>Sign out</button></form>
          ) : <Link href="/">Guest website</Link>}
        </nav>
      </div>
    </header>
  );
}
