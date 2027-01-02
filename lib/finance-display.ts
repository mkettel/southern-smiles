const usd = new Intl.NumberFormat("en-US", { currency: "USD", style: "currency" });
export const money = (n: number | null | undefined) => (n == null ? "Not verified" : usd.format(n / 100));
export const stamp = (d: string) =>
  new Date(d).toLocaleString("en-US", {
    timeZone: "America/Phoenix",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export const field = "h-9 max-w-full rounded-md border bg-background px-3 text-sm";
export const action =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
export const secondary =
  "inline-flex h-9 items-center justify-center gap-2 rounded-md border px-3 text-sm font-medium hover:bg-accent disabled:opacity-50";
