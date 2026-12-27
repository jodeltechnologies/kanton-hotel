"use server";
import { runDesktopAction, desktopEnabled } from "@/lib/desktop-action";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/auth";
import { getReservationByCode, getRooms, pushHistory, roomIsTaken, getSettings } from "@/lib/db";
import { advanceFor, normPhone, receiptNumber } from "@/lib/util";
import { paymentEmail, sendMail, siteUrl } from "@/lib/email";
import type { Reservation } from "@/lib/types";

const touch = (code: string) => {
  revalidatePath("/desk");
  revalidatePath("/desk/reservations");
  revalidatePath(`/desk/booking/${code}`);
};

/** Record money received and mint a receipt number. */
async function takePaymentImpl(fd: FormData) {
  const staff = await requireStaff("payments");
  const code = String(fd.get("code") ?? "");
  const amount = Math.round(Number(fd.get("amount") ?? 0));
  const method = String(fd.get("method") ?? "Cash");
  const reference = String(fd.get("reference") ?? "").trim();
  const r = await getReservationByCode(code);
  if (!r) return;
  if (!Number.isFinite(amount) || amount <= 0 || amount > Math.max(0, r.total - r.paid)
    || ["cancelled", "no_show", "checked_out"].includes(r.status))
    redirect(`/desk/booking/${code}?paymentError=1`);
  if (r.status === "held" && r.room_id && await roomIsTaken(r.room_id, r.check_in, r.check_out, r.code))
    redirect(`/desk/booking/${code}?paymentError=1`);

  const receipt_no = receiptNumber();
  const { error } = await supabaseAdmin().from("payments").insert({
    reservation_id: r.id, receipt_no, amount, method, reference,
    taken_by: staff.id, taken_by_name: staff.full_name,
  });
  // A failed insert must never redirect to an empty or nonexistent payment receipt.
  if (error) redirect(`/desk/booking/${code}?paymentError=1`);
  await pushHistory(r.id, `Payment of ${amount} FCFA (${method}) recorded`, staff.full_name);

  // Tell the guest, if we have an address for them.
  const fresh = await getReservationByCode(code);
  if (fresh?.guest_email) {
    const s = await getSettings();
    const mail = paymentEmail(fresh as Reservation, s, amount, receipt_no, siteUrl());
    await sendMail({ to: fresh.guest_email, replyTo: s.email || undefined, ...mail });
  }

  touch(code);
  redirect(`/receipt/${code}?r=${receipt_no}`);
}

/**
 * Check-in. The ID card is recorded here — the law and the police
 * register both want it, and it is the last moment we have the card
 * in our hands.
 */
async function checkInImpl(fd: FormData) {
  const staff = await requireStaff("checkin");
  const code = String(fd.get("code") ?? "");
  const id_card_type = String(fd.get("idType") ?? "").trim();
  const id_card_number = String(fd.get("idNumber") ?? "").trim().toUpperCase();
  const r = await getReservationByCode(code);
  if (!r) return;
  if (!id_card_number) redirect(`/desk/booking/${code}?needid=1`);

  const sb = supabaseAdmin();
  await sb.from("reservations").update({
    status: "checked_in",
    id_card_type: id_card_type || "National ID card",
    id_card_number,
    checked_in_at: new Date().toISOString(),
    checked_in_by: staff.full_name,
    updated_at: new Date().toISOString(),
  }).eq("id", r.id);
  if (r.room_id) await sb.from("rooms").update({ status: "occupied" }).eq("id", r.room_id);
  await pushHistory(r.id, `Checked in · ${id_card_type || "ID"} ${id_card_number}`, staff.full_name);
  touch(code); revalidatePath("/desk/rooms");
}

async function checkOutImpl(fd: FormData) {
  const staff = await requireStaff("checkin");
  const code = String(fd.get("code") ?? "");
  const r = await getReservationByCode(code);
  if (!r) return;
  const sb = supabaseAdmin();
  await sb.from("reservations").update({
    status: "checked_out", checked_out_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq("id", r.id);
  if (r.room_id) await sb.from("rooms").update({ status: "cleaning" }).eq("id", r.room_id);
  await pushHistory(r.id, "Checked out", staff.full_name);
  touch(code); revalidatePath("/desk/rooms");
}

/** Edit the assigned room and agreed nightly rate for an active booking. */
async function moveRoomImpl(fd: FormData) {
  const staff = await requireStaff("reservations");
  const code = String(fd.get("code") ?? "").trim().toUpperCase();
  const roomId = String(fd.get("roomId") ?? "");
  const r = await getReservationByCode(code);
  if (!r) return;
  const fromReceipt = fd.get("fromReceipt") === "1";
  const query = new URLSearchParams();
  if (fromReceipt && fd.get("invoice") === "1") query.set("invoice", "1");
  else if (fromReceipt && /^KH\d{6}-\d{4}$/.test(String(fd.get("receiptNo") ?? ""))) query.set("r", String(fd.get("receiptNo")));
  const path = fromReceipt ? `/receipt/${r.code}` : `/desk/booking/${r.code}`;
  const result = (key: string, value: string) => {
    const params = new URLSearchParams(query);
    params.set(key, value);
    return `${path}?${params}`;
  };
  if (!["held", "confirmed", "checked_in"].includes(r.status))
    redirect(result("editError", "closed"));
  const room = (await getRooms()).find((x) => x.id === roomId);
  const changedRoom = roomId !== r.room_id;
  if (!room || (changedRoom && (!room.active || r.guests > room.capacity || ["cleaning", "maintenance"].includes(room.status))))
    redirect(result("editError", "room"));
  const sb = supabaseAdmin();
  const { data: busy, error: availabilityError } = await sb.from("reservations").select("id")
    .eq("room_id", roomId).in("status", ["confirmed", "checked_in"])
    .lt("check_in", r.check_out).gt("check_out", r.check_in).neq("id", r.id).limit(1);
  if (availabilityError || busy?.length) redirect(result("editError", "room"));

  const rawRate = String(fd.get("roomRate") ?? "").trim();
  const room_price = Number(rawRate);
  const room_total = room_price * r.nights;
  const total = room_total + r.food_total;
  if (!rawRate || !Number.isSafeInteger(room_price) || room_price < 0 ||
      !Number.isSafeInteger(total) || total <= 0 || total > 2147483647)
    redirect(result("editError", "rate"));
  if (total < r.paid) redirect(result("editError", "paid"));

  const advance_due = advanceFor(total, r.advance_percent);
  const status = r.status === "held" && r.paid > 0 && r.paid >= advance_due ? "confirmed" : r.status;
  const payment_status = r.paid >= total ? "settled" :
    r.paid > 0 && r.paid >= advance_due ? "confirmed" :
    r.paid > 0 ? "part" : r.payment_status === "reported" ? "reported" : "unpaid";
  const history = [...(r.history ?? []), {
    at: new Date().toISOString(),
    what: `Booking edited: room ${r.room_label} → ${room.number}; nightly rate ${r.room_price} → ${room_price} FCFA; total ${r.total} → ${total} FCFA`,
    by: staff.full_name,
  }];
  const { data: saved, error } = await sb.from("reservations").update({
    room_id: room.id, room_label: room.number, room_name: room.name, room_price,
    room_total, total, advance_due, status, payment_status, history,
    updated_at: new Date().toISOString(),
  }).eq("id", r.id).eq("updated_at", r.updated_at).eq("paid", r.paid).select("id").maybeSingle();
  if (error || !saved) redirect(result("editError", "save"));

  if (changedRoom && r.status === "checked_in") {
    if (r.room_id) await sb.from("rooms").update({ status: "cleaning" }).eq("id", r.room_id);
    await sb.from("rooms").update({ status: "occupied" }).eq("id", room.id);
  }
  touch(r.code);
  revalidatePath("/desk/rooms");
  revalidatePath("/desk/reports");
  revalidatePath(`/receipt/${r.code}`);
  revalidatePath(`/pay/${r.code}`);
  revalidatePath(`/kiosk/${r.code}`);
  redirect(result("edited", "1"));
}

/** No-show: room back on sale, advance kept, strike on the phone number. */
async function markNoShowImpl(fd: FormData) {
  const staff = await requireStaff("noshow");
  const code = String(fd.get("code") ?? "");
  const r = await getReservationByCode(code);
  if (!r) return;
  const sb = supabaseAdmin();
  const settings = await getSettings();
  await sb.from("reservations").update({ status: "no_show", updated_at: new Date().toISOString() }).eq("id", r.id);

  const phone = normPhone(r.guest_phone);
  const { data: row } = await sb.from("blacklist").select("*").eq("phone", phone).maybeSingle();
  const strikes = (row?.strikes ?? 0) + 1;
  await sb.from("blacklist").upsert({
    phone, name: r.guest_name, strikes,
    banned: row?.banned || strikes >= settings.strike_limit,
    reason: `Did not arrive for ${r.code}`, last_at: new Date().toISOString(),
  }, { onConflict: "phone" });

  await pushHistory(r.id, "Marked as a no-show", staff.full_name);
  touch(code); revalidatePath("/admin/blacklist");
}

async function cancelBookingImpl(fd: FormData) {
  const staff = await requireStaff("cancel");
  const code = String(fd.get("code") ?? "");
  const r = await getReservationByCode(code);
  if (!r) return;
  await supabaseAdmin().from("reservations")
    .update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", r.id);
  await pushHistory(r.id, "Cancelled at the desk", staff.full_name);
  touch(code);
}

async function setRoomStatusImpl(fd: FormData) {
  await requireStaff("rooms");
  const id = String(fd.get("roomId") ?? "");
  const status = String(fd.get("status") ?? "available");
  await supabaseAdmin().from("rooms").update({ status }).eq("id", id);
  revalidatePath("/desk/rooms"); revalidatePath("/rooms");
}

export async function takePayment(fd: FormData) { return runDesktopAction("takePayment", () => takePaymentImpl(fd)); }

export async function checkIn(fd: FormData) { return runDesktopAction("checkIn", () => checkInImpl(fd)); }

export async function checkOut(fd: FormData) { return runDesktopAction("checkOut", () => checkOutImpl(fd)); }

export async function moveRoom(fd: FormData) { return runDesktopAction("moveRoom", () => moveRoomImpl(fd)); }

export async function markNoShow(fd: FormData) { return runDesktopAction("markNoShow", () => markNoShowImpl(fd)); }

export async function cancelBooking(fd: FormData) { return runDesktopAction("cancelBooking", () => cancelBookingImpl(fd)); }

export async function setRoomStatus(fd: FormData) { return runDesktopAction("setRoomStatus", () => setRoomStatusImpl(fd)); }
