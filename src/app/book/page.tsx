import { redirectStaffTo } from "@/lib/auth";
import { SiteHeader, SiteFooter } from "@/components/chrome";
import BookingForm from "./BookingForm";
import { getMenu, getRooms, getSettings } from "@/lib/db";
import { websiteBookingAllowed } from "@/lib/reception-availability";

export const dynamic = "force-dynamic";

export default async function BookPage({
  searchParams,
}: { searchParams: Promise<{ room?: string }> }) {
  const { room } = await searchParams;
  await redirectStaffTo(room ? `/desk/new?room=${encodeURIComponent(room)}` : "/desk/new", "reservations");
  const s = await getSettings();
  if (!(await websiteBookingAllowed())) return <><SiteHeader /><main className="wrap section"><div className="notice bad"><h2>Online reservations temporarily unavailable</h2><p>Please call reception to make a booking.</p><a className="btn" href={`tel:${s.phone.replace(/[^+0-9]/g, "")}`}>{s.phone}</a></div></main><SiteFooter /></>;
  const [rooms, menu] = await Promise.all([getRooms(true), getMenu(true)]);
  return (
    <>
      <SiteHeader />
      <main className="wrap section">
        <div className="section-head">
          <h2>Your reservation</h2>
          <p>Nothing is charged here. You pay by Mobile Money on the next screen.</p>
        </div>
        <BookingForm
          rooms={[...rooms].sort((a, b) => a.price - b.price)}
          menu={menu}
          advancePercent={s.advance_percent}
          preselect={room}
        />
      </main>
      <SiteFooter />
    </>
  );
}
