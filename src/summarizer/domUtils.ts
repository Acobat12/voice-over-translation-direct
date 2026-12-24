/**
 * DOM & Trusted Types Utility Helpers.
 * YouTube strictly enforces Trusted Types (`require-trusted-types-for 'script'`).
 * Direct `.innerHTML` assignment throws unless routed through a TrustedTypePolicy
 * or parsed via `DOMParser` + `importNode`.
 */

type TrustedHTMLPolicyLike = {
  createHTML: (input: string) => unknown;
};

type TrustedTypesFactoryLike = {
  createPolicy?: (
    name: string,
    rules: { createHTML: (input: string) => string },
  ) => TrustedHTMLPolicyLike;
  defaultPolicy?: TrustedHTMLPolicyLike | null;
};

let trustedPolicy: TrustedHTMLPolicyLike | null = null;
let policyAttempted = false;

export function getTrustedPolicy(): TrustedHTMLPolicyLike | null {
  if (policyAttempted) return trustedPolicy;
  policyAttempted = true;

  const tt = (
    globalThis as typeof globalThis & {
      trustedTypes?: TrustedTypesFactoryLike;
    }
  ).trustedTypes;
  if (!tt || typeof tt.createPolicy !== "function") {
    return null;
  }

  try {
    trustedPolicy = tt.createPolicy("vot-youtube-summarizer", {
      createHTML: (s) => s,
    });
    return trustedPolicy;
  } catch {
    // Policy name may be restricted by CSP; try fallbacks.
  }

  try {
    trustedPolicy = tt.createPolicy("youtube-summarizer", {
      createHTML: (s) => s,
    });
    return trustedPolicy;
  } catch {
    // Fall through to default policy check.
  }

  try {
    if (tt.defaultPolicy) {
      trustedPolicy = tt.defaultPolicy;
      return trustedPolicy;
    }
  } catch {
    // Ignore restricted access.
  }

  return null;
}

export function clearElement(element: Element | null | undefined): void {
  if (!element) return;
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

export function setSafeHTML(
  element: Element | null | undefined,
  htmlString: string,
  doc: Document | null = typeof document !== "undefined" ? document : null,
): void {
  if (!element) return;

  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const parsedDoc = parser.parseFromString(htmlString, "text/html");
      clearElement(element);
      const targetDoc = doc ?? element.ownerDocument ?? document;
      for (const node of Array.from(parsedDoc.body.childNodes)) {
        element.appendChild(targetDoc.importNode(node, true));
      }
      return;
    } catch {
      // Fall back to Trusted Types / direct assignment.
    }
  }

  const policy = getTrustedPolicy();
  if (policy) {
    try {
      (element as HTMLElement).innerHTML = policy.createHTML(
        htmlString,
      ) as string;
      return;
    } catch {
      // Fall back below.
    }
  }

  try {
    (element as HTMLElement).innerHTML = htmlString;
  } catch {
    element.textContent = htmlString;
  }
}

export function appendSafeHTML(
  element: Element | null | undefined,
  htmlString: string,
  doc: Document | null = typeof document !== "undefined" ? document : null,
): void {
  if (!element) return;

  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const parsedDoc = parser.parseFromString(htmlString, "text/html");
      const targetDoc = doc ?? element.ownerDocument ?? document;
      const nodes = Array.from(parsedDoc.body.childNodes);
      for (const node of nodes) {
        element.appendChild(targetDoc.importNode(node, true));
      }
      return;
    } catch {
      // Fall back to temporary element.
    }
  }

  const targetDoc = doc ?? element.ownerDocument ?? document;
  const temp = targetDoc.createElement("div");
  setSafeHTML(temp, htmlString, targetDoc);
  while (temp.firstChild) {
    element.appendChild(temp.firstChild);
  }
}
