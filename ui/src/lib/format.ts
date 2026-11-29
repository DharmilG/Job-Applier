export const date = (value?: string) => (value ? value.slice(0, 10) : "never");
export const time = (value?: string) => (value ? value.slice(11, 16) : "");
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
export const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
export const fit = (value: string | number | null | undefined) => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : "—";
};
export const title = (value: string) => value.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
/** Country codes may already include '+'; never prepend a second one. */
export const phone = (countryCode?: string, national?: string) => {
  const code = (countryCode ?? "").trim();
  const rest = (national ?? "").trim();
  if (!code && !rest) return "—";
  return `${code && !code.startsWith("+") ? `+${code}` : code}${code && rest ? " " : ""}${rest}`.trim();
};
