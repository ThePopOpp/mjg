import { NextResponse } from "next/server";
import { requireActiveProfile } from "@/lib/user-management/auth";
import { getHiddenNav, saveHiddenNav } from "@/lib/dashboard/nav-prefs";

// The signed-in person's hidden sidebar pages (Settings → Sidebar).

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : "Unable to save the sidebar.";
  return NextResponse.json({ error: message }, { status: /authentication|required|profile/i.test(message) ? 401 : 500 });
}

export async function GET(request: Request) {
  try {
    const me = await requireActiveProfile(request);
    return NextResponse.json({ hidden: await getHiddenNav(me.id) });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const me = await requireActiveProfile(request, body.actionToken);
    if (!Array.isArray(body.hidden)) return NextResponse.json({ error: "hidden must be a list." }, { status: 400 });
    return NextResponse.json({ ok: true, hidden: await saveHiddenNav(me.id, body.hidden) });
  } catch (error) {
    return fail(error);
  }
}
