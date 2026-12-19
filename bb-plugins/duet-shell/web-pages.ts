import { createIntentPages, SAVED_SITE, webAddress, type Page } from "./intent-pages.ts";

export interface WebSiteBookmark {
  id: string;
  label: string;
  url: string;
}

export const WEB_SITES: readonly WebSiteBookmark[] = [
  {
    id: "google",
    label: "google.com",
    url: "https://www.google.com",
  },
];

/** The bookmark whose site an address belongs to. */
export function siteOfUrl(url: string): string | undefined {
  const address = webAddress(url);
  if (!address) return;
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
export function savedWebPlace(page: unknown, siteId: string): WebPlace | undefined {
  if (typeof page !== "object" || page === null || !("url" in page) || typeof page.url !== "string") return;
  if ((siteOfUrl(page.url) ?? SAVED_SITE) !== siteId || !webAddress(page.url)) return;
  return { url: page.url, scroll: "scroll" in page && typeof page.scroll === "number" ? page.scroll : undefined };
}
