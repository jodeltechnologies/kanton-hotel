import { notFound } from "next/navigation";
import ThermalReceipt from "@/components/ThermalReceipt";
import EditBookingForm from "@/app/desk/booking/[code]/EditBookingForm";
import { can } from "@/lib/roles";
import { desktopEnabled } from "../../../../desktop/runtime.mjs";
import { currentStaff } from "@/lib/auth";
import { availableRooms, getReservationByCode, getRooms, getSettings } from "@/lib/db";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { fcfa, normPhone, prettyDate, SOURCE_LABEL } from "@/lib/util";
import type { Payment } from "@/lib/types";

export const dynamic = "force-dynamic";

/** A numbered payment receipt, full invoice, or clearly labelled unpaid booking slip. */
export default async function ReceiptPage({ params, searchParams }: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ r?: string; p?: string; invoice?: string; edited?: string; editError?: string }>;
}) {
  const { code } = await params;
  const { r: receiptNo, p, invoice, edited, editError } = await searchParams;
  const res = await getReservationByCode(code);
  if (!res) notFound();
  const staff = await currentStaff();
  if (!staff && desktopEnabled()) notFound();
  if (!staff && normPhone(p ?? "") !== normPhone(res.guest_phone)) notFound();

  const [s, { data, error }] = await Promise.all([
    getSettings(),
    supabaseAdmin().from("payments").select("*").eq("reservation_id", res.id).order("created_at"),
  ]);
  if (error) throw new Error("The payment records could not be loaded. Please try again.");
  const payments = (data ?? []) as Payment[];
  const payment = invoice ? null : (receiptNo ? payments.find((item) => item.receipt_no === receiptNo) : payments.at(-1)) ?? null;
  if (receiptNo && !payment && !invoice) notFound();
  const balance = Math.max(0, res.total - res.paid);
  const title = invoice ? "INVOICE" : payment ? "PAYMENT RECEIPT" : "RESERVATION SLIP";
  const invoiceQuery = new URLSearchParams({ invoice: "1", ...(p ? { p } : {}) });

  const mayEdit = !!staff && can(staff.role, "reservations") && ["held", "confirmed", "checked_in"].includes(res.status);
  const currentRoom = mayEdit ? (await getRooms()).find((room) => room.id === res.room_id) : undefined;
  const alternatives = mayEdit ? (await availableRooms(res.check_in, res.check_out)).filter((room) =>
    room.id !== res.room_id && room.capacity >= res.guests && !["cleaning", "maintenance"].includes(room.status)) : [];
  const editRooms = currentRoom ? [currentRoom, ...alternatives] : alternatives;
  const errors: Record<string, string> = {
    room: "That room is unavailable. Choose another room.",
    rate: "Enter a valid rate in whole FCFA.",
    paid: "The new total cannot be less than the payments already received.",
    closed: "Closed or cancelled reservations cannot be edited.",
    save: "Changes could not be saved. Refresh and try again.",
  };

  return (
    <ThermalReceipt backHref={staff ? `/desk/booking/${res.code}` : "/find"}
      invoiceHref={!invoice ? `/receipt/${res.code}?${invoiceQuery}` : undefined}
      label={invoice ? "Print invoice" : payment ? "Print receipt" : "Print reservation slip"}
      editPanel={mayEdit && editRooms.length > 0 ? <>
        {edited && <div className="notice ok">Booking saved. The document below reflects the updated room and rate.</div>}
        {editError && <div className="notice bad">{errors[editError] ?? errors.save}</div>}
        <EditBookingForm key={res.updated_at} code={res.code} rooms={editRooms}
          roomId={res.room_id ?? ""} rate={res.room_price} nights={res.nights} meals={res.food_total}
          paid={res.paid} advancePercent={res.advance_percent}
          printView={{ invoice: !!invoice, receiptNo: payment?.receipt_no }} />
      </> : undefined}>
      <header className="receipt-header">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="receipt-logo" src="/logo.png" alt={s.hotel_name} width={150} />
        <h1>{s.hotel_name}</h1>
        <div>{s.address}{s.po_box && <><br />{s.po_box}</>}</div>
        <div>{s.phone}{s.email && <><br />{s.email}</>}</div>
        <h2>{title}</h2>
        <div>{payment ? `No. ${payment.receipt_no}` : `Booking ${res.code}`}</div>
        <div>{new Date(payment?.created_at ?? res.created_at).toLocaleString("en-GB", { timeZone: "Africa/Douala" })}</div>
      </header>

      <section className="receipt-details">
        <div><b>Guest:</b> {res.guest_name}</div>
        <div><b>Phone:</b> {res.guest_phone}</div>
        {res.guest_email && <div><b>Email:</b> {res.guest_email}</div>}
        <div><b>Booking:</b> {res.code}</div>
        <div><b>Room:</b> {res.room_label} ({res.room_name})</div>
        <div><b>Arrival:</b> {prettyDate(res.check_in)}</div>
        <div><b>Departure:</b> {prettyDate(res.check_out)}</div>
        <div><b>Stay:</b> {res.nights} night{res.nights > 1 ? "s" : ""}. Checkout {s.checkout_time}</div>
        <div><b>Booked:</b> {SOURCE_LABEL[res.source]}</div>
      </section>

      <section className="receipt-items" aria-label="Charges">
        <h3>Charges</h3>
        <div className="receipt-item">
          <b>Room {res.room_label}</b>
          <div>{res.nights} night{res.nights > 1 ? "s" : ""} × {fcfa(res.room_price)}</div>
          <b className="receipt-value">{fcfa(res.room_total)}</b>
        </div>
        {res.food.map((f) => <div key={f.id} className="receipt-item">
          <b>{f.name}</b>
          <div>{f.qty} × {fcfa(f.price)}</div>
          <b className="receipt-value">{fcfa(f.price * f.qty)}</b>
        </div>)}
      </section>

      <section className="receipt-totals">
        <div className="receipt-line strong"><span>Total stay</span><b className="receipt-value">{fcfa(res.total)}</b></div>
        {payment && <>
          <div className="receipt-line strong"><span>Received now</span><b className="receipt-value">{fcfa(payment.amount)}</b></div>
          <div>Method: {payment.method}</div>
          {payment.reference && <div>Reference: {payment.reference}</div>}
        </>}
        {invoice && payments.length > 0 && <div className="receipt-payment-log">
          <b>Payments received</b>
          {payments.map((item) => <div key={item.id} className="receipt-payment-entry">
            <div className="receipt-line"><span>{new Date(item.created_at).toLocaleDateString("en-GB", { timeZone: "Africa/Douala" })}</span><b className="receipt-value">{fcfa(item.amount)}</b></div>
            <div>{item.method} · {item.receipt_no}</div>
            {item.reference && <div>Reference: {item.reference}</div>}
          </div>)}
        </div>}
        <div className="receipt-line"><span>Total received</span><span className="receipt-value">{fcfa(res.paid)}</span></div>
        <div className="receipt-line strong"><span>Balance due</span><b className="receipt-value">{fcfa(balance)}</b></div>
      </section>

      <footer className="receipt-footer">
        {!payment && !invoice && res.paid === 0 && <p><b>Awaiting payment. This slip is not proof of payment.</b>
          <br />Advance to secure the room: {fcfa(res.advance_due)}. You may also pay in full.</p>}
        {payment && <p>Served by {payment.taken_by_name}.</p>}
        <p>{balance > 0 ? "Balance payable before or on arrival." : "Paid in full. Thank you."}</p>
        <p>{s.policy_text}</p>
        {(s.owner_name || s.owner_phone) && <p>{s.owner_name}{s.owner_phone && <><br />{s.owner_phone}</>}</p>}
        <p>Thank you for choosing {s.hotel_name}.</p>
      </footer>
    </ThermalReceipt>
  );
}
