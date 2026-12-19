"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { moveRoom } from "@/app/actions/desk";
import { fcfa } from "@/lib/util";
import type { Room } from "@/lib/types";

function SaveButton({ valid, receipt }: { valid: boolean; receipt: boolean }) {
  const { pending } = useFormStatus();
  return <button className="btn" disabled={!valid || pending}>{pending ? "Saving changes…" : receipt ? "Save changes to receipt" : "Save booking changes"}</button>;
}

export default function EditBookingForm({ code, rooms, roomId, rate, nights, meals, paid, advancePercent, printView }: {
  code: string; rooms: Room[]; roomId: string; rate: number; nights: number;
  meals: number; paid: number; advancePercent: number; printView?: { invoice?: boolean; receiptNo?: string };
}) {
  const [selected, setSelected] = useState(roomId);
  const [amount, setAmount] = useState(String(rate));
  const room = rooms.find((x) => x.id === selected);
  const nightly = Number(amount);
  const total = nightly * nights + meals;
  const valid = amount.trim() !== "" && Number.isSafeInteger(nightly) && nightly >= 0 &&
    Number.isSafeInteger(total) && total > 0 && total <= 2147483647 && total >= paid;
  return (
    <div className="panel pad" style={{ marginTop: 20 }}>
      <h3>{printView ? "Edit room and price before printing" : "Edit room and client rate"}</h3>
      <p className="small muted">Select the room number or enter the agreed rate for this booking. The standard room price and existing payments stay unchanged.{printView && " Save changes to refresh the printable document."}</p>
      <form action={moveRoom}>
        <input type="hidden" name="code" value={code} />
        {printView && <><input type="hidden" name="fromReceipt" value="1" /><input type="hidden" name="invoice" value={printView.invoice ? "1" : "0"} />{printView.receiptNo && <input type="hidden" name="receiptNo" value={printView.receiptNo} />}</>}
        <div className="grid g2" style={{ gap: "0 14px" }}>
          <label className="field"><span>Room number</span>
            <select name="roomId" required value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Choose a room</option>
              {rooms.map((x) => <option key={x.id} value={x.id}>{x.number} · {x.name} ({fcfa(x.price)}/night)</option>)}
            </select>
          </label>
          <label className="field"><span>Agreed nightly rate (FCFA)</span>
            <input type="number" name="roomRate" min={0} max={2147483647} step={1} required
              value={amount} onChange={(e) => setAmount(e.target.value)} />
            {room && <span className="small muted">Standard rate: {fcfa(room.price)}. <button type="button" className="btn sm ghost" onClick={() => setAmount(String(room.price))}>Use standard rate</button></span>}
          </label>
        </div>
        {valid ? (
          <div className="summary" style={{ marginBottom: 12 }}>
            <div className="sumline"><span>Total for {nights} night{nights !== 1 ? "s" : ""} including meals</span><b>{fcfa(total)}</b></div>
            <div className="sumline"><span>Revised advance</span><b>{fcfa(Math.round(total * advancePercent / 100))}</b></div>
            <div className="sumline"><span>Already received</span><b>{fcfa(paid)}</b></div>
            <div className="sumline due"><span>Outstanding balance</span><b>{fcfa(total - paid)}</b></div>
          </div>
        ) : <p className="small muted">Enter a valid rate. The total must cover payments already received.</p>}
        <SaveButton valid={!!room && valid} receipt={!!printView} />
      </form>
    </div>
  );
}
