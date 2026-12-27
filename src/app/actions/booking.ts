"use server";
import { publicBookingAvailable } from "@/lib/booking-gate";
import { runDesktopAction, desktopEnabled } from "@/lib/desktop-action";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { getMenu, getRooms, getSettings, getReservationByCode, roomIsTaken, pushHistory } from "@/lib/db";
import { advanceFor, makeCode, nightsBetween, normPhone, todayISO } from "@/lib/util";
import { bookingEmail, sendMail, siteUrl } from "@/lib/email";
import { paymentAmounts, paymentMode } from "@/lib/payment";
import { newTabletSession, validTabletSession, verifyTabletPin, TABLET_COOKIE, TABLET_MAX_AGE } from "@/lib/tablet-auth";
import { requireStaff } from "@/lib/auth";
import type { FoodLine, Reservation } from "@/lib/types";

export type FormState = { error?: string };

/**
 * Creates a booking from the guest site, the reception tablet or the desk.
 * Prices, nights and the advance are recomputed here from the database —
 * only authenticated desk staff may override the room rate.
 */
async function createBookingImpl(_prev: FormState, fd: FormData): Promise<FormState> {
  const raw = String(fd.get("source") ?? "online");
  const source = raw === "walk-in" || raw === "kiosk" ? raw : "online";
  const staff = source === "walk-in" ? await requireStaff("reservations") : null;
  const mode = paymentMode(fd.get("paymentMode"));
  const name = String(fd.get("name") ?? "").trim();
  const phone = String(fd.get("phone") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const roomId = String(fd.get("roomId") ?? "");
  const checkIn = String(fd.get("checkIn") ?? "");
  const checkOut = String(fd.get("checkOut") ?? "");
  const guests = Number(fd.get("guests") ?? 1) || 1;
  const arrival = String(fd.get("arrival") ?? "afternoon");
  const note = String(fd.get("note") ?? "").trim();
  const id_card_type = String(fd.get("idType") ?? "");
  const id_card_number = String(fd.get("idNumber") ?? "").trim();
  let wanted: Record<string, number>;
  try {
    wanted = JSON.parse(String(fd.get("food") ?? "{}"));
    if (!wanted || typeof wanted !== "object" || Array.isArray(wanted)) return { error: "Please select your meals again." };
  } catch { return { error: "Please select your meals again." }; }

  if (!name || normPhone(phone).length < 8) return { error: staff ? "Enter the guest’s full name and working phone number." : "Put a full name and a working phone number." };
  if (!roomId) return { error: "Choose a room." };
  const nights = nightsBetween(checkIn, checkOut);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut) || !Number.isFinite(nights) || nights < 1) return { error: "The leaving date has to be after the arrival date." };
  if (source !== "walk-in" && checkIn < todayISO()) return { error: "Choose today or a future arrival date." };
  if (source !== "walk-in" && fd.get("agree") !== "on")
    return { error: "Tick the booking rules before you continue." };

  const sb = supabaseAdmin();
  const settings = await getSettings();
  if(source!=="walk-in" && !await publicBookingAvailable())return {error:"Online bookings are temporarily unavailable. Call "+settings.phone+" to book."};
  if (source === "kiosk" && fd.get("tablet") === "1" && !validTabletSession((await cookies()).get(TABLET_COOKIE)?.value, settings.kiosk_pin))
    redirect("/kiosk?tablet=1");

  const { data: ban } = await sb.from("blacklist").select("*").eq("phone", normPhone(phone)).maybeSingle();
  if (source !== "walk-in" && ban && (ban.banned || ban.strikes >= settings.strike_limit))
    return {
      error: source === "kiosk"
        ? `This number has ${ban.strikes} no-shows on file. Please speak to the receptionist — the stay has to be paid in full at the desk.`
        : `This number cannot book online after ${ban.strikes} no-shows. Call ${settings.phone}.`,
    };

  const room = (await getRooms()).find((r) => r.id === roomId);
  if (!room || !room.active || ["cleaning", "maintenance"].includes(room.status)) return { error: "That room is no longer on sale." };
  if (!Number.isInteger(guests) || guests < 1 || guests > room.capacity) return { error: `This room allows up to ${room.capacity} guests.` };
  if (await roomIsTaken(room.id, checkIn, checkOut))
    return { error: "Somebody has already paid for that room on those dates. Pick another room or shift your dates." };

  const menu = await getMenu(true);
  const food: FoodLine[] = Object.entries(wanted)
    .filter(([, q]) => Number.isInteger(Number(q)) && Number(q) > 0 && Number(q) <= 100)
    .map(([id, qty]) => {
      const m = menu.find((x) => x.id === id);
      return m ? { id, name: m.name, price: m.price, qty: Number(qty) } : null;
    })
    .filter(Boolean) as FoodLine[];

  const food_total = food.reduce((a, f) => a + f.price * f.qty, 0);
  const customRate = staff ? String(fd.get("roomRate") ?? "").trim() : "";
  const room_price = customRate === "" ? room.price : Number(customRate);
  const room_total = room_price * nights;
  const total = room_total + food_total;
  if (!Number.isSafeInteger(room_price) || room_price < 0 || !Number.isSafeInteger(total) || total <= 0 || total > 2147483647)
    return { error: "Enter a valid room rate in whole FCFA, with a positive booking total." };
  const advance_due = advanceFor(total, settings.advance_percent);
  const code = makeCode();

  const { data: created, error } = await sb.from("reservations").insert({
    code, source,
    guest_name: name, guest_phone: phone, guest_email: email,
    room_id: room.id, room_label: room.number, room_name: room.name, room_price,
    check_in: checkIn, check_out: checkOut, nights, guests, arrival, note,
    id_card_type, id_card_number,
    food, food_total, room_total, total,
    advance_percent: settings.advance_percent, advance_due,
    hold_until: new Date(Date.now() + settings.hold_hours * 3600000).toISOString(),
    history: [
      { at: new Date().toISOString(), what: staff ? `Booking created for ${name} (${source})` : `Booking created (${source})`, by: staff?.full_name ?? name },
      { at: new Date().toISOString(), what: `Payment choice: ${mode}`, by: staff?.full_name ?? name },
      ...(staff && room_price !== room.price ? [{ at: new Date().toISOString(), what: `Client rate: ${room.price} → ${room_price} FCFA/night`, by: staff.full_name }] : []),
    ],
  }).select("*").single();
  if (error?.message?.includes("reception-offline-call-hotel")) return {error:"Online bookings are temporarily unavailable. Call "+settings.phone+" to book."};
  if (error || !created) return { error: "The booking could not be saved: " + (error?.message ?? "") };

  // Email confirmation for anyone who left an address.
  if (email) {
    const mail = bookingEmail(created as Reservation, settings, siteUrl());
    const sent = await sendMail({ to: email, replyTo: settings.email || undefined, ...mail });
    if (sent) await sb.from("reservations").update({ confirmation_sent_at: new Date().toISOString() }).eq("id", created.id);
  }

  revalidatePath("/desk");
  revalidatePath("/desk/reservations");
  if (source === "walk-in") redirect(`/desk/booking/${code}`);
  const query = new URLSearchParams({ mode, p: normPhone(phone) });
  if (source === "kiosk") {
    if (fd.get("tablet") === "1" && validTabletSession((await cookies()).get(TABLET_COOKIE)?.value, settings.kiosk_pin)) query.set("tablet", "1");
    redirect(`/kiosk/${code}?${query}`);
  }
  redirect(`/pay/${code}?${query}`);
}

/** The guest tells reception they have paid, with their transaction ID. */
export async function reportPayment(fd: FormData) {
  if (desktopEnabled()) redirect("/desk");
  const code = String(fd.get("code") ?? "");
  const ref = String(fd.get("momoRef") ?? "").trim();
  const r = await getReservationByCode(code);
  if (!r || ["cancelled", "no_show", "checked_out"].includes(r.status) || r.paid >= r.total) return;
  const mode = paymentMode(fd.get("paymentMode"));
  const { balance, advance } = paymentAmounts(r);
  const amount = mode === "full" ? balance : advance;
  if (amount <= 0) return;
  await supabaseAdmin().from("reservations")
    .update({ payment_status: "reported", momo_ref: ref, updated_at: new Date().toISOString() })
    .eq("id", r.id);
  await pushHistory(r.id, `Payment choice: ${mode}`, r.guest_name);
  await pushHistory(r.id, `Guest reported ${amount} FCFA (${mode === "full" ? "full balance" : "advance"})${ref ? ` (${ref})` : ""}`, r.guest_name);
  revalidatePath(`/pay/${code}`);
  revalidatePath(`/kiosk/${code}`);
  revalidatePath("/desk");
}

/** Guest cancels their own booking from the lookup page. */
export async function guestCancel(fd: FormData) {
  if (desktopEnabled()) redirect("/desk");
  const code = String(fd.get("code") ?? "");
  const r = await getReservationByCode(code);
  if (!r || !["held", "confirmed"].includes(r.status)) return;
  await supabaseAdmin().from("reservations")
    .update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", r.id);
  await pushHistory(r.id, "Cancelled by the guest", r.guest_name);
  revalidatePath("/find");
  revalidatePath("/desk");
}

/** Unlocks the reception tablet for 30 days on this device. */
export async function unlockKiosk(_prev: FormState, fd: FormData): Promise<FormState> {
  if (desktopEnabled()) return { error: "Tablet access requires the connected hotel service." };
  const pin = String(fd.get("pin") ?? "").trim();
  const s = await getSettings();
  if (!verifyTabletPin(pin, s.kiosk_pin)) return { error: "Wrong PIN. Ask the receptionist." };
  const store = await cookies();
  store.set(TABLET_COOKIE, newTabletSession(s.kiosk_pin), {
    httpOnly: true, sameSite: "lax", path: "/",
    maxAge: TABLET_MAX_AGE, secure: process.env.NODE_ENV === "production",
  });
  redirect("/kiosk?tablet=1");
}

export async function lockKiosk() {
  const store = await cookies();
  store.delete(TABLET_COOKIE);
  redirect("/kiosk?tablet=1");
}

export async function createBooking(prev: FormState, fd: FormData): Promise<FormState> {
  if (desktopEnabled() && fd.get("source") !== "walk-in") return { error: "Use the reception booking screen." };
  return runDesktopAction("createBooking", () => createBookingImpl(prev, fd));
}
