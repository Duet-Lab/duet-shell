import { useEffect, useState } from "react";

/**
 * Keeps a plugin-owned element at a spot in bb's own markup, putting it back
 * whenever bb remounts that part of the page. Render into it with a portal.
 *
 * bb has no slots for these spots, so `place` relies on bb's internal markup:
 * it finds the spot and moves `element` there when it is not there already,
 * and does nothing while the spot is missing. Pass a module-level function;
 * the first one is used for the life of the component.
 */
export function useHostInBbMarkup(
  tagName: "div" | "li",
  marker: string,
  place: (element: HTMLElement) => void,
): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const element = document.createElement(tagName);
    element.setAttribute(marker, "");
    // bb scopes the plugin's styles to these attributes.
    element.setAttribute("data-bb-plugin-root", "");
    element.setAttribute("data-bb-plugin", "duet-shell");

    // The page changes constantly while agents reply: check once per frame at most.
    let frame: number | null = null;
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        place(element);
      });
    });

    place(element);
    observer.observe(document.body, { childList: true, subtree: true });
    setHost(element);

    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      element.remove();
    };
  }, []);

  return host;
}
