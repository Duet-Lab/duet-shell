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
