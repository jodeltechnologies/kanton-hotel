"use client";
import { useActionState } from "react";
import { removeTestBooking, type CleanupState } from "@/app/actions/cleanup";
import { fcfa } from "@/lib/util";
export default function TestRecordCleanup(props:{id:string;code:string;updatedAt:string;paid:number;paymentCount:number}){
 const [state,action,pending]=useActionState<CleanupState,FormData>(removeTestBooking,{});
 return <details className="panel pad" style={{marginTop:24}}>
  <summary><b>Remove fictitious test booking</b></summary>
  <p className="small muted" style={{marginTop:12}}>Staging only. The booking and its {props.paymentCount} payment record(s), totalling {fcfa(props.paid)}, will be removed from the working records and kept in a restricted archive. Never use this for a real guest.</p>
  <form action={action}>
   {Object.entries(props).map(([key,value])=><input key={key} type="hidden" name={key} value={value} />)}
   <label className="field"><span>Type the booking code: {props.code}</span><input name="confirmation" required autoComplete="off"/></label>
   <label className="field"><span>Reason for test cleanup</span><input name="reason" minLength={5} maxLength={240} required /></label>
   <button className="btn" disabled={pending}>{pending?"Archiving…":"Archive and remove test record"}</button>
   {state.error&&<div className="notice bad" role="alert">{state.error}</div>}
  </form>
 </details>;
}
