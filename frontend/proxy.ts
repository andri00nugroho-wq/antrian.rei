import { NextRequest, NextResponse } from "next/server";

export default function proxy(request: NextRequest) {
  if (!request.nextUrl.pathname.startsWith("/api/") && !request.nextUrl.pathname.startsWith("/ws/")) {
    return NextResponse.next();
  }

  const headers = new Headers(request.headers);
  headers.delete("origin");
  return NextResponse.next({ request: { headers } });
}
