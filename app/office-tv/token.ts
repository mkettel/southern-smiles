"use server";
import { getProfile } from "@/actions/auth";
import { requireWorkspaceModulePage } from "@/actions/workspace-access";
export async function getOfficeTVToken() {
  await requireWorkspaceModulePage("operations");
  const profile = await getProfile();
  if (!profile?.is_active || profile.role !== "admin" || profile.practice_id !== process.env.OFFICE_TV_PRACTICE_ID)
    throw new Error("Unauthorized");
  const token = process.env.OFFICE_TV_TOKEN;
  if (!token || token.length < 32) throw new Error("TV access is not configured.");
  return token;
}
