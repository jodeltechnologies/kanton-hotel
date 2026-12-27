"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { stagingEnabled,archiveTestBooking } from "../../../desktop/runtime.mjs";
export type CleanupState={error?:string};
export async function removeTestBooking(_prev:CleanupState,form:FormData):Promise<CleanupState>{
 if(!stagingEnabled())return {error:"Test cleanup is available only in the isolated staging app."};
 const actor=await requireStaff("*");
 const code=String(form.get("code")??""),reason=String(form.get("reason")??"").trim();
 const id=String(form.get("id")??""),updatedAt=String(form.get("updatedAt")??""),
  paid=Number(form.get("paid")),paymentCount=Number(form.get("paymentCount"));
 if(String(form.get("confirmation")??"").trim()!==code||reason.length<5||reason.length>240||!Number.isInteger(paid)||!Number.isInteger(paymentCount)||!Number.isFinite(Date.parse(updatedAt)))
  return {error:"Enter the exact booking code and a reason for removing the test record."};
 const result=await archiveTestBooking(actor,{id,code,updatedAt,paid,paymentCount,reason});
 if(result.error)return {error:result.error};
 revalidatePath("/desk");revalidatePath("/desk/reservations");redirect("/desk/reservations");
}
