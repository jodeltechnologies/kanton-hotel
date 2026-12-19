import BookingForm from "@/app/book/BookingForm";
import { requireStaff } from "@/lib/auth";
import { getMenu, getRooms, getSettings } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function DeskNew({ searchParams }: { searchParams: Promise<{ room?: string }> }) {
  await requireStaff("reservations");
  const { room } = await searchParams;
  const [rooms, menu, s] = await Promise.all([getRooms(true), getMenu(true), getSettings()]);
  return (
    <>
      <h2>Create a guest reservation</h2>
      <p className="small muted">Enter the guest’s details, assign a room and agree the rate. Record payment after saving.</p>
      <div style={{ marginTop: 16 }}>
        <BookingForm rooms={rooms} menu={menu} advancePercent={s.advance_percent} preselect={room} atDesk />
      </div>
    </>
  );
}
