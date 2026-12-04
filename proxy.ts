import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export default async function proxy(request: NextRequest) {
  if (process.env.NODE_ENV === "development" && ["/individual-game-preview", "/office-reward-preview", "/stat-range-preview"].includes(request.nextUrl.pathname)) {
    return NextResponse.next();
  }
  if (
    request.nextUrl.pathname === "/api/office-tv" ||
    request.nextUrl.pathname === "/office-display" ||
    request.nextUrl.pathname.startsWith("/api/webhooks/") ||
    request.nextUrl.pathname.startsWith("/api/cron/")
  ) {
    return NextResponse.next();
  }

  return await updateSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
