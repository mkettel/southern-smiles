"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, Pause } from "lucide-react";
import { secondary } from "@/lib/finance-display";
import { preserveBatch } from "./actions";

export function Preserve({ count }: { count: number }) {
  const router = useRouter();
  const active = useRef(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState("");
  async function start() {
    if (active.current) return;
    active.current = true;
    setRunning(true);
    let cursor = "",
      saved = 0,
      missing = 0;
    setProgress("Checking originals...");
    try {
      while (active.current && saved + missing < count) {
        const batch = await preserveBatch(cursor);
        if (!batch) break;
        saved += batch.saved;
        missing += batch.missing;
        cursor = batch.cursor;
        setProgress(saved + " verified, " + missing + " unavailable.");
      }
    } catch {
      setProgress("Preservation interrupted. Saved files will be skipped on retry.");
    } finally {
      active.current = false;
      setRunning(false);
      router.refresh();
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      {running ? (
        <button
          type="button"
          className={secondary}
          onClick={() => {
            active.current = false;
            setProgress("Finishing current batch...");
          }}
        >
          <Pause size={15} />
          Pause
        </button>
      ) : count > 0 ? (
        <button type="button" className={secondary} onClick={start}>
          <Archive size={15} />
          Preserve missing files
        </button>
      ) : null}
      <p role="status">{progress}</p>
    </div>
  );
}
