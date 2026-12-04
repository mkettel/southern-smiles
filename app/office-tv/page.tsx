import { getProfile } from "@/actions/auth";
import { requireWorkspaceModulePage } from "@/actions/workspace-access";
import { redirect } from "next/navigation";
import { CastLauncher } from "./sender";

export default async function OfficeTV() {
  await requireWorkspaceModulePage("operations");
  const profile = await getProfile();
  if (!profile?.is_active) redirect("/login");
  const appId = process.env.OFFICE_TV_CAST_APP_ID;
  const enabled = profile.role === "admin" && profile.practice_id === process.env.OFFICE_TV_PRACTICE_ID;
  return <main className="fixed inset-0">
    <iframe title="OIC division wall" className="h-full w-full border-0" src="/office-display?preview=1" />
    {enabled && appId && process.env.OFFICE_TV_TOKEN && <CastLauncher appId={appId} />}
  </main>;
}
