/** Only ever send people back to a page of this site. */
export function safeReturn(next: string | null, url: URL): string {
  if (!next || !URL.canParse(next, url.origin)) return "/";
  const to = new URL(next, url.origin);
  return to.origin === url.origin && !to.pathname.startsWith("//") ? to.pathname + to.search : "/";
}
