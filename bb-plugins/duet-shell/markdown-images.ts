import { relativeAddress } from "./addresses.ts";

/** Where to load the picture of a document from: a relative one comes from the plugin's own route, by its alpha path. */
export function imageUrlFor(documentAddress: string, source: string): string {
  let decoded = source;
  try {
    decoded = decodeURIComponent(source);
  } catch {
    // Keep it as it is when it isn't percent-encoded.
  }
  const address = relativeAddress(documentAddress, decoded);
  return address === null ? source : `/api/v1/plugins/duet-shell/http/asset?${new URLSearchParams({ address })}`;
}

/** Point the relative images of a document at the plugin's own route. */
export function withImageUrls(markdown: string, documentAddress: string): string {
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
    (_full, alt: string, source: string, title: string | undefined) => {
      const url = imageUrlFor(documentAddress, source);
      return title !== undefined ? `![${alt}](${url} "${title}")` : `![${alt}](${url})`;
    },
  );
}
