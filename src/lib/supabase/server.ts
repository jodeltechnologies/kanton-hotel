import { desktopEnabled, authenticateDesktop, sessionUser, revokeSession } from "../../../desktop/runtime.mjs";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

/** Anon-key client that carries the signed-in staff member's cookies. */
export async function supabaseServer() {
  const store = await cookies();
  if (desktopEnabled()) {
    const cookie = "kanton_desktop_session";
    return { auth: {
      getUser: async () => ({ data: { user: sessionUser(store.get(cookie)?.value) }, error: null }),
      signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
        let session;
        try { session = await authenticateDesktop(email, password); }
        catch (e: any) {
          const known = ["rate-limited", "unreachable", "local-signin-failed"];
          return { data: { user: null }, error: { message: known.includes(e?.code) ? e.message : "The local sign-in could not be completed. Please contact support." } };
        }
        if (!session) return { data: { user: null }, error: { message: "Invalid credentials or the hotel account is unavailable" } };
        revokeSession(store.get(cookie)?.value);
        store.set(cookie, session.token, { httpOnly: true, sameSite: "strict", path: "/", maxAge: 28800 });
        return { data: { user: session.user }, error: null };
      },
      signOut: async () => { revokeSession(store.get(cookie)?.value); store.delete(cookie); return { error: null }; },
    }} as unknown as ReturnType<typeof createServerClient>;
  }
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (list: { name: string; value: string; options?: any }[]) => {
          try {
            list.forEach(({ name, value, options }) => store.set(name, value, options));
          } catch {
            /* called from a Server Component — middleware refreshes the session instead */
          }
        },
      },
    }
  );
}
