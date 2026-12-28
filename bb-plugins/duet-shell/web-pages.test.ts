import assert from "node:assert/strict";
import { test } from "node:test";
import { holdPlace, placeReached, reportWebScroll, restoreWebPage, waitingPlace, webPosition, webTabId } from "./web-pages.ts";

const page = { kind: "web" as const, intentId: "GRDX01", id: "page", url: "https://example.com/one", scroll: 900 };
const key = webTabId("GRDX01", "page");

test("a place survives a viewer that React rendered and threw away", () => {
  restoreWebPage("GRDX01", page);
  assert.deepEqual(waitingPlace(key), { url: page.url, scroll: 900 });
  assert.deepEqual(waitingPlace(key), { url: page.url, scroll: 900 });
});

test("it waits until the site is there, also when the person leaves before that", () => {
  holdPlace(key, { url: page.url, scroll: 900 });
  assert.equal(waitingPlace(key)?.scroll, 900);
  placeReached(key);
  assert.equal(waitingPlace(key), undefined);
});

test("a restored page is where it was put until it reports otherwise", () => {
  reportWebScroll("GRDX01", "page", { url: page.url, scroll: 400 });
  assert.deepEqual(webPosition("GRDX01", page), { scroll: 400 });
  restoreWebPage("GRDX01", page);
  assert.deepEqual(webPosition("GRDX01", page), { scroll: 900 });
  restoreWebPage("GRDX01", { ...page, scroll: undefined });
  assert.deepEqual(webPosition("GRDX01", page), {});
});

test("a kept web page has an ID that fits in a route and gives its address back", async () => {
  const { openSiteId, openSiteUrl } = await import("./web-pages.ts");
  // Addresses are kept as the URL parser writes them.
  const url = new URL("https://ru.wikipedia.org/wiki/Кибернетика?x=1&y=/2#часть").href;
  const id = openSiteId(url);
  assert.match(id, /^url-[A-Za-z0-9_-]+$/);
  assert.equal(openSiteUrl(id), url);
  assert.equal(openSiteUrl("google"), undefined);
  assert.equal(openSiteUrl("url-!!"), undefined);
});

test("the sidebar lists the built-in pages, then the web pages the tab keeps open, each once", async () => {
  const { openSiteId, webSites, WEB_SITES } = await import("./web-pages.ts");
  const rows = webSites([
    { file: "@ABC001/a.md" }, { url: "https://www.example.com/docs/" }, { url: "https://www.example.com/docs/", scroll: 5 },
  ]);
  assert.deepEqual(rows.map(({ label, kept }) => [label, kept]), [
    ...WEB_SITES.map(({ label }) => [label, undefined]),
    ["example.com/docs", { url: "https://www.example.com/docs/" }],
  ]);
  assert.equal(rows.at(-1)?.id, openSiteId("https://www.example.com/docs/"));
  assert.equal(webSites([{ url: new URL("https://ru.wikipedia.org/wiki/Кибернетика").href }]).at(-1)?.label,
    "ru.wikipedia.org/wiki/Кибернетика");
});

test("a saved address returns to the kept page at exactly that address, else to a built-in one, else on its own", async () => {
  const { openSiteId, siteOfUrl, keptWebPage } = await import("./web-pages.ts");
  const open = [{ url: "https://example.com/a" }, { url: "https://example.org" }];
  assert.equal(siteOfUrl("https://example.com/a", open), openSiteId("https://example.com/a"));
  assert.equal(siteOfUrl("https://example.org/", open), openSiteId("https://example.org"));
  // Where the person browsed on from a kept page is not that page: it may be another one's work.
  assert.equal(siteOfUrl("https://example.com/c", open), undefined);
  assert.equal(siteOfUrl("https://example.com/c", open.slice(0, 1)), undefined);
  assert.equal(siteOfUrl("https://www.google.com/search?q=1", open), "google");
  assert.deepEqual(keptWebPage(open, "https://example.org/"), { url: "https://example.org" });
});
