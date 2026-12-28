import { createIntentPages, SAVED_SITE, webAddress, type Page } from "./intent-pages.ts";
import type { OpenPage } from "./tabs.ts";

export interface WebSiteBookmark {
  id: string;
  label: string;
  url: string;
}

/** Built into the sidebar of every tab, before the web pages the tab keeps open. */
export const WEB_SITES: readonly WebSiteBookmark[] = [
  {
    id: "google",
    label: "google.com",
    url: "https://www.google.com",
  },
];

const OPEN_PREFIX = "url-";

/**
 * The ID of a web page the tab keeps open: its address in base64url, so that it fits in one segment
 * of a route and the viewer gets the address back without asking anyone.
 */
export function openSiteId(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return OPEN_PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The address an ID of `openSiteId` was made from, or undefined for any other ID. */
export function openSiteUrl(id: string): string | undefined {
  if (!id.startsWith(OPEN_PREFIX)) return;
  try {
    const binary = atob(id.slice(OPEN_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/"));
    const url = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
    return webAddress(url) ?? undefined;
  } catch {
    return;
  }
}

/** How a row names a web page: the host and the path, without the scheme. */
export function webLabel(url: string): string {
  const address = webAddress(url);
  if (!address) return url;
  const { host, pathname, search } = new URL(address);
  const label = host.replace(/^www\./, "") + (pathname === "/" ? "" : pathname.replace(/\/$/, "")) + search;
  try {
    // A path in another alphabet reads as words, not as percent codes.
    return decodeURI(label);
  } catch {
    return label;
  }
}

/** A web page kept open as Duet stores it, so it can be closed again, and its normalized address. */
export type KeptWebPage = Extract<OpenPage, { url: string }>;

/**
 * The web page kept open at an address, however it is spelled: a page saved earlier may lack the
 * trailing slash or carry a scroll. Duet compares whole objects, so closing it takes the stored one.
 */
export function keptWebPage(open: readonly OpenPage[], url: string): KeptWebPage | undefined {
  return keptWebPages(open, url)[0];
}

/** Every stored spelling of a web page kept open at an address, in the order they were opened. */
export function keptWebPages(open: readonly OpenPage[], url: string): KeptWebPage[] {
  const address = webAddress(url);
  if (!address) return [];
  return open.filter((page): page is KeptWebPage => "url" in page && webAddress(page.url) === address);
}

/**
 * The web rows of a tab's sidebar: the built-in ones, then the web pages the tab keeps open, in the order
 * they were opened. An address kept twice under two spellings is one row.
 */
export function webSites(open: readonly OpenPage[]): Array<WebSiteBookmark & { kept?: KeptWebPage }> {
  const seen = new Set<string>();
  const kept = open.flatMap((page) => {
    if (!("url" in page)) return [];
    const address = webAddress(page.url);
    if (!address || seen.has(address)) return [];
    seen.add(address);
    return [{ id: openSiteId(page.url), label: webLabel(page.url), url: page.url, kept: page }];
  });
  return [...WEB_SITES, ...kept];
}

/**
 * The row a saved web address returns to: a page kept open at exactly that address, else a built-in one
 * on the same site. The saved address may be where the person browsed on to from some row, but the file
 * doesn't say from which; taking a kept row on the same site could load a stranger into its browser.
 * Without an exact match the address opens on its own. Within one window the row is remembered anyway.
 */
export function siteOfUrl(url: string, open: readonly OpenPage[] = []): string | undefined {
  const address = webAddress(url);
  if (!address) return;
  const exact = keptWebPage(open, address);
  if (exact) return openSiteId(exact.url);
  const { host } = new URL(address);
  return WEB_SITES.find((site) => new URL(site.url).host === host)?.id;
}

export function webTabId(intentId: string, siteId: string) {
  return `duet-shell-web:${encodeURIComponent(intentId)}:${siteId}`;
}

// Each BB window has its own renderer, so all of this is the memory of one window.
export const intentPages = createIntentPages(siteOfUrl);

export interface WebPlace { url: string; scroll?: number }

const places = new Map<string, Required<WebPlace>>();
const listeners = new Set<(intentId: string, place: Required<WebPlace>) => void>();

/** How far a website is scrolled, as it last reported. */
export function reportWebScroll(intentId: string, siteId: string, place: Required<WebPlace>) {
  places.set(webTabId(intentId, siteId), place);
  for (const listener of listeners) listener(intentId, place);
}

export function onWebScroll(listener: (intentId: string, place: Required<WebPlace>) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The position of the address on screen. One of another address says nothing about it. */
export function webPosition(intentId: string, page: Extract<Page, { kind: "web" }>): { scroll?: number } {
  const place = places.get(webTabId(intentId, page.id));
  return place?.url === page.url ? { scroll: place.scroll } : {};
}

const waiting = new Map<string, WebPlace>();

/**
 * Put a website back where the ticket says the next time its viewer opens.
 * BB finds the page by its key and would show it as it was left in this window,
 * so a different address has to be opened explicitly.
 */
export function restoreWebPage(intentId: string, page: Extract<Page, { kind: "web" }>) {
  holdPlace(webTabId(intentId, page.id), { url: page.url, scroll: page.scroll });
}

/** The place a website still has to return to. Reading it changes nothing: React may render a viewer it never shows. */
export function waitingPlace(tabId: string): WebPlace | undefined {
  return waiting.get(tabId);
}

/** Keep the place until the site has loaded, in case the person leaves before that. Till it reports another, it is there. */
export function holdPlace(tabId: string, { url, scroll }: WebPlace) {
  waiting.set(tabId, { url, scroll });
  if (scroll === undefined) places.delete(tabId);
  else places.set(tabId, { url, scroll });
}

/** The site is where it should be, or the person has sent it elsewhere. */
export function placeReached(tabId: string) {
  waiting.delete(tabId);
}

/** The saved page of a ticket, if it is the website this viewer is for. */
export function savedWebPlace(page: unknown, siteId: string, open: readonly OpenPage[] = []): WebPlace | undefined {
  if (typeof page !== "object" || page === null || !("url" in page) || typeof page.url !== "string") return;
  if ((siteOfUrl(page.url, open) ?? SAVED_SITE) !== siteId || !webAddress(page.url)) return;
  return { url: page.url, scroll: "scroll" in page && typeof page.scroll === "number" ? page.scroll : undefined };
}
