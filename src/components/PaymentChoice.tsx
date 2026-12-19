"use client";

import type { PaymentMode } from "@/lib/payment";
import { fcfa } from "@/lib/util";

export default function PaymentChoice({ mode, onChange, advance, total, advancePercent, atDesk = false }: {
  mode: PaymentMode; onChange: (mode: PaymentMode) => void;
  advance: number; total: number; advancePercent: number; atDesk?: boolean;
}) {
  return (
    <fieldset className="payment-choice">
      <legend>{atDesk ? "Payment collection plan" : "Reserve or pay in full"}</legend>
      <label className={"payment-option" + (mode === "reserve" ? " selected" : "")}>
        <input type="radio" name="paymentMode" value="reserve" checked={mode === "reserve"}
          onChange={() => onChange("reserve")} />
        <span><b>{atDesk ? "Collect advance from guest" : "Reserve with an advance"}</b><small>{advancePercent}%: {fcfa(advance)}. Balance on arrival.</small></span>
      </label>
      <label className={"payment-option" + (mode === "full" ? " selected" : "")}>
        <input type="radio" name="paymentMode" value="full" checked={mode === "full"}
          onChange={() => onChange("full")} />
        <span><b>{atDesk ? "Collect full amount from guest" : "Pay in full"}</b><small>{fcfa(total)}. {atDesk ? "Record actual payment after saving." : "No balance after reception confirms payment."}</small></span>
      </label>
    </fieldset>
  );
}
