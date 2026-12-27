import { supabaseAdmin } from "./supabase/admin";
/** Feature-gated while the new reception server is being commissioned. */
export async function websiteBookingAllowed(): Promise<boolean> {
  if (process.env.KANTON_RECEPTION_REQUIRED !== "1") return true;
  try {
    const { data, error } = await supabaseAdmin().rpc("kanton_booking_available");
    return !error && data === true;
  } catch { return false; }
}
