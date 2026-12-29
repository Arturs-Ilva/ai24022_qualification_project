import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function middleware(request: NextRequest) {
    let response = NextResponse.next({ request });
    const pending = new Map<string, { name: string; value: string; options: CookieOptions }>();
    const db = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        cookies: {
            getAll() { return request.cookies.getAll(); },
            setAll(items) {
                items.forEach(item => {
                    request.cookies.set(item.name, item.value);
                    pending.set(item.name, item);
                });
                response = NextResponse.next({ request });
                pending.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
            },
        },
    });
    await db.auth.getUser();
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    return response;
}

export const config = {
    matcher: ["/", "/dashboard/:path*"],
};
