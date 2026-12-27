import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/**
 * Refreshes the Supabase session cookie on every request and keeps
 * signed-out visitors out of the desk and admin areas.
 */
export async function middleware(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_KANTON_DESKTOP === "1") {
    const path = request.nextUrl.pathname;
    // Local desktop trial is staff-only. Server pages/actions verify the session.
    if (path === "/login" || path === "/desktop-status" || /^\/(desk|admin|receipt)(\/|$)/.test(path)) return NextResponse.next({ request });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list: { name: string; value: string; options?: any }[]) => {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  const staffArea = path.startsWith("/desk") || path.startsWith("/admin");

  if (staffArea && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|photos|favicon.ico|manifest\\.webmanifest|sw\\.js|pwa/|icon\\.png|apple-icon\\.png|logo[^/]*\\.png).*)"],
};
