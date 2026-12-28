/** DOM helpers without HTML parsing or Trusted Types policies. */
export function clearElement(element: Element | null | undefined): void {
  if (!element) return;
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

const ICONS = {
  SPARKLES: {
    size: 18,
    tag: "path",
    fill: "currentColor",
    attribute: "d",
    value:
      "M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z",
  },
  COPY: {
    size: 18,
    tag: "path",
    fill: "currentColor",
    attribute: "d",
    value:
      "M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z",
  },
  CLOSE: {
    size: 18,
    tag: "path",
    fill: "currentColor",
    attribute: "d",
    value:
      "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  },
  PLAY: {
    size: 10,
    tag: "polygon",
    fill: "currentColor",
    attribute: "points",
    value: "6 4 20 12 6 20 6 4",
  },
  CHEVRON: {
    size: 16,
    tag: "path",
    fill: "currentColor",
    attribute: "d",
    value: "M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z",
  },
  ERROR: {
    size: 40,
    tag: "path",
    fill: "#e53935",
    attribute: "d",
    value:
      "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z",
  },
} as const;

export function createSummaryIcon(
  doc: Document,
  name: keyof typeof ICONS,
): SVGSVGElement {
  const icon = ICONS[name];
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(icon.size));
  svg.setAttribute("height", String(icon.size));
  const shape = doc.createElementNS(ns, icon.tag);
  shape.setAttribute("fill", icon.fill);
  shape.setAttribute(icon.attribute, icon.value);
  svg.appendChild(shape);
  return svg;
}

export function createSummaryElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
}
