"use client";
import Script from "next/script";
import { memo, useEffect, useRef, useState } from "react";
import { MiniStatCard } from "@/components/dashboard/mini-stat-card";
import type { OfficeFeed } from "@/lib/office-tv";

const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 1000;

const namespace = "urn:x-cast:org.survivalboard.oic";
type Receiver = {
  addCustomMessageListener(ns: string, listener: (event: {data?: {token?: string}}) => void): void;
  start(options: object): void;
};
type CastWindow = { cast?: { framework: {
  CastReceiverContext: { getInstance(): Receiver }; system: {MessageType: {JSON: string}};
} } };

const Columns = memo(function Columns({feed}: {feed: OfficeFeed}) {
  return <div className="grid grid-cols-6 gap-3">
    {feed.divisions.map(d => <section key={d.number} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2 px-1">
        <span className="inline-block h-2 w-2 rounded-full" style={{backgroundColor:d.color}} />
        <h2 className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{d.name}</h2>
        <span className="text-[10px] tabular-nums text-muted-foreground/70">{d.number}</span>
      </div>
      {d.cards.map(c => <MiniStatCard key={c.stat.id} data={c} displayOnly />)}
    </section>)}
  </div>;
});

export function OfficeWall({preview}: {preview: boolean}) {
  const [token,setToken] = useState("");
  const [feed,setFeed] = useState<OfficeFeed | null>(null);
  const [notice,setNotice] = useState("");
  const started = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const [scale,setScale] = useState(1);
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    function fit() { setScale(Math.min(innerWidth/1070,innerHeight/(el!.offsetHeight || 1))); }
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("resize",fit);
    return () => { ro.disconnect(); window.removeEventListener("resize",fit); };
  },[]);
  useEffect(() => {
    if (!preview && !token) return;
    let stopped = false;
    let prior = "";
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function refresh() {
      let delay = REFRESH_INTERVAL_MS;
      try {
        const response = await fetch("/api/office-tv",{cache:"no-store",credentials:preview?"same-origin":"omit",
          headers:preview?{}:{Authorization:"Bearer "+token},signal:controller.signal});
        if (!response.ok) {
          if (response.status === 403 && !stopped) {setFeed(null); prior="";}
          throw new Error(response.status === 403 ? "Launch again from the dashboard." : "Reconnecting…");
        }
        const next = await response.text();
        if (!stopped) {
          if(next !== prior) {setFeed(JSON.parse(next));prior=next;}
          setNotice("");
        }
      } catch(e) {
        delay = RETRY_INTERVAL_MS;
        if (!stopped) setNotice(e instanceof Error && e.message.includes("Launch") ? e.message : "Reconnecting…"); }
      finally { if (!stopped) timer=setTimeout(refresh,delay); }
    }
    void refresh();
    return () => {stopped=true; clearTimeout(timer);controller.abort();};
  },[preview,token]);
  function start() {
    const framework = (window as unknown as CastWindow).cast?.framework;
    if(!framework || started.current) return;
    started.current=true;
    const ctx=framework.CastReceiverContext.getInstance();
    ctx.addCustomMessageListener(namespace,e=>{if(typeof e.data?.token==="string") setToken(e.data.token);});
    ctx.start({disableIdleTimeout:true,customNamespaces:{[namespace]:framework.system.MessageType.JSON}});
  }
  return <main className="fixed inset-0 overflow-hidden bg-background text-foreground">
    {!preview && <Script src="https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js" onReady={start} onError={()=>setNotice("Cast could not load.")} />}
    <div ref={surface} className="origin-top-left p-4" style={{width:1070,transform:`scale(${scale})`}}>
      {feed ? <Columns feed={feed}/> : <p>{notice || (preview || token ? "Loading OIC…" : "Waiting for the dashboard…")}</p>}
      {feed && notice && <small role="status">{notice}</small>}
    </div>
  </main>;
}
