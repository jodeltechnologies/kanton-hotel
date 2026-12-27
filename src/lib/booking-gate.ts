// Feature flag is intentionally off in the present live deployment. Once the
// production database and receptionist authority are commissioned, a missing
// or stale heartbeat fails closed. The SQL trigger protects stale browser forms.
import { supabaseAdmin } from "./supabase/admin";
export async function publicBookingAvailable(){
 if(process.env.KANTON_PARITY_GATE!=="1")return true;
 try {const {data,error}=await supabaseAdmin().rpc("kanton_parity_available");return !error&&data===true;}
 catch{return false;}
}
