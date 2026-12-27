import { publicBookingAvailable } from "@/lib/booking-gate";
import { redirectStaffTo } from "@/lib/auth";
import { SiteHeader, SiteFooter } from "@/components/chrome";
import BookingForm from "./BookingForm";
import { getMenu, getRooms, getSettings } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function BookPage({
  searchParams,
}: { searchParams: Promise<{ room?: string }> }) {
  const { room } = await searchParams;
  await redirectStaffTo(room ? `/desk/new?room=${encodeURIComponent(room)}` : "/desk/new", "reservations");
  const [rooms, menu, s] = await Promise.all([getRooms(true), getMenu(true), getSettings()]);
  if(!await publicBookingAvailable())return <>
    <SiteHeader />
    <main className="wrap section"><div className="panel pad"><h2>Online bookings temporarily unavailable</h2>
    <p>Reception is currently disconnected. Please call the hotel to reserve your room.</p>
    <a className="btn" href={"tel:"+s.phone.replace(/[^+0-9]/g,"")}>Call {s.phone}</a></div></main>
    <SiteFooter />
  </>;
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
