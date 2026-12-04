"use client";
import Script from "next/script";
import { useState } from "react";
import { getOfficeTVToken } from "./token";

type Session = { sendMessage(ns: string, value: object): Promise<void> };
type Context = { setOptions(options: object): void; requestSession(): Promise<void>; getCurrentSession(): Session | null };
declare global {
  interface Window {
    cast?: { framework: { CastContext: { getInstance(): Context } } };
    __onGCastApiAvailable?: (ready: boolean) => void;
  }
}
export function CastLauncher({ appId }: { appId: string }) {
  const [status, setStatus] = useState("");
  async function launch() {
    const ctx = window.cast?.framework.CastContext.getInstance();
    if (!ctx) { setStatus("Open this view in Cast-enabled Chrome."); return; }
    try {
      ctx.setOptions({ receiverApplicationId: appId, autoJoinPolicy: "origin_scoped" });
      await ctx.requestSession();
      const session = ctx.getCurrentSession();
      if (!session) throw new Error();
      await session.sendMessage("urn:x-cast:org.survivalboard.oic", { token: await getOfficeTVToken() });
      setStatus("Sent to TV");
    } catch { setStatus("Could not start the TV display. Try again."); }
  }
  return <div className="absolute bottom-1 right-2 flex items-center gap-2 bg-background px-2 text-sm">
    <Script src="https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1" />
    <span role="status">{status}</span><button onClick={launch}>Cast to TV</button>
  </div>;
}
