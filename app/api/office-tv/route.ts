import { timingSafeEqual, createHash } from "node:crypto";
import { officeDisplay } from "@/lib/office-tv";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/actions/auth";
import { getWorkspaceAccess } from "@/actions/workspace-access";

const digest = (s: string) => createHash("sha256").update(s).digest();
export async function GET(req: Request) {
  const auth = req.headers.get("authorization");
  let practice: string;
  let db;
  if (auth !== null) {
    const key = process.env.OFFICE_TV_TOKEN;
    const id = process.env.OFFICE_TV_PRACTICE_ID;
    if (!key || key.length < 32 || !id || !timingSafeEqual(digest(auth), digest("Bearer " + key)))
      return new Response(null, { status: 403 });
    practice = id;
    db = createAdminClient();
  } else {
    const profile = await getProfile();
    if (!profile?.is_active || !(await getWorkspaceAccess()).modules.operations)
      return new Response(null, { status: 403 });
    practice = profile.practice_id;
    db = await createClient();
  }
  return Response.json(await officeDisplay(db, practice), { headers: { "Cache-Control": "private, no-store" } });
}
