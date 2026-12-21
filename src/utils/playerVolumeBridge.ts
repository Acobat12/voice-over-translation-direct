const REQUEST_EVENT = "vot:player-volume:request";
const RESPONSE_EVENT = "vot:player-volume:response";
const BRIDGE_MARKER_ATTR = "data-vot-player-volume-bridge";
const BRIDGE_GLOBAL_FLAG = "__VOT_PLAYER_VOLUME_BRIDGE_INSTALLED__";

type PlayerVolumeBridgeAction = "getState" | "setVolume";

type PlayerVolumeBridgeRequest = {
  id: string;
  action: PlayerVolumeBridgeAction;
  volumePercent?: number;
};

export type ExternalPlayerVolumeState = {
  handled: boolean;
  volumePercent?: number;
  muted?: boolean;
};

type ExternalPlayerElement = Element & {
  getVolume?: () => number;
  setVolume?: (volumePercent: number) => unknown;
  isMuted?: () => boolean;
  wrappedJSObject?: ExternalPlayerElement;
};

let inlineBridgeAttempted = false;
let requestCounter = 0;

function nextRequestId(): string {
  requestCounter = (requestCounter + 1) % 1_000_000;
  return `${Date.now()}_${requestCounter}`;
}

function parseJsonDetail<T>(detail: unknown): T | undefined {
  if (typeof detail === "string") {
    try {
      return JSON.parse(detail) as T;
    } catch {
      return undefined;
    }
  }
  return detail && typeof detail === "object" ? (detail as T) : undefined;
}

function findDirectExternalPlayer(): ExternalPlayerElement | null {
  const selectors = ["#movie_player", ".html5-video-player"] as const;

  for (const selector of selectors) {
    const candidate = document.querySelector(
      selector,
    ) as ExternalPlayerElement | null;
    if (!candidate) continue;

    if (
      typeof candidate.getVolume === "function" ||
      typeof candidate.setVolume === "function"
    ) {
      return candidate;
    }

    try {
      const unwrapped = candidate.wrappedJSObject;
      if (
        unwrapped &&
        (typeof unwrapped.getVolume === "function" ||
          typeof unwrapped.setVolume === "function")
      ) {
        return unwrapped;
      }
    } catch {
      // Ignore cross-compartment access errors.
    }
  }

  try {
    const unsafeWin =
      typeof unsafeWindow !== "undefined" && unsafeWindow
        ? (unsafeWindow as unknown as Window & typeof globalThis)
        : undefined;
    if (unsafeWin && unsafeWin !== globalThis && unsafeWin.document) {
      for (const selector of selectors) {
        const candidate = unsafeWin.document.querySelector(
          selector,
        ) as ExternalPlayerElement | null;
        if (
          candidate &&
          (typeof candidate.getVolume === "function" ||
            typeof candidate.setVolume === "function")
        ) {
          return candidate;
        }
      }
    }
  } catch {
    // Ignore unsafeWindow lookup errors.
  }

  return null;
}

/**
 * Installs the synchronous page-world player volume responder.
 * Safe to call from `vot-safari-page.user.js` (`@inject-into page`) or MAIN world.
 */
export function installPlayerVolumePageBridgeListener(): void {
  const win = globalThis as Record<string, unknown>;
  if (win[BRIDGE_GLOBAL_FLAG]) {
    try {
      document.documentElement?.setAttribute(BRIDGE_MARKER_ATTR, "1");
    } catch {
      // ignore
    }
    return;
  }
  win[BRIDGE_GLOBAL_FLAG] = true;

  try {
    document.documentElement?.setAttribute(BRIDGE_MARKER_ATTR, "1");
  } catch {
    // ignore
  }

  document.addEventListener(REQUEST_EVENT, (event: Event) => {
    try {
      document.documentElement?.setAttribute(BRIDGE_MARKER_ATTR, "1");
    } catch {
      // ignore
    }

    const req = parseJsonDetail<PlayerVolumeBridgeRequest>(
      (event as CustomEvent).detail,
    );
    if (!req?.id || !req.action) return;

    const player =
      (document.querySelector(
        "#movie_player",
      ) as ExternalPlayerElement | null) ??
      (document.querySelector(
        ".html5-video-player",
      ) as ExternalPlayerElement | null);

    let handled = false;
    let volumePercent: number | undefined;
    let muted: boolean | undefined;

    if (player) {
      if (
        req.action === "setVolume" &&
        typeof player.setVolume === "function" &&
        typeof req.volumePercent === "number" &&
        Number.isFinite(req.volumePercent)
      ) {
        const clamped = Math.max(
          0,
          Math.min(100, Math.round(req.volumePercent)),
        );
        try {
          player.setVolume(clamped);
          handled = true;
        } catch {
          handled = false;
        }
      }

      try {
        if (typeof player.getVolume === "function") {
          const rawVol = player.getVolume();
          if (typeof rawVol === "number" && Number.isFinite(rawVol)) {
            volumePercent = rawVol;
          }
        }
      } catch {
        // ignore
      }

      try {
        if (typeof player.isMuted === "function") {
          muted = Boolean(player.isMuted());
        }
      } catch {
        // ignore
      }

      if (req.action === "getState") {
        handled =
          typeof volumePercent === "number" || typeof muted === "boolean";
      }
    }

    const response: ExternalPlayerVolumeState & { id: string } = {
      id: req.id,
      handled,
      volumePercent,
      muted,
    };

    document.dispatchEvent(
      new CustomEvent(RESPONSE_EVENT, {
        detail: JSON.stringify(response),
      }),
    );
  });
}

function findPageScriptNonce(): string | undefined {
  const scripts = document.querySelectorAll("script");
  for (const s of scripts) {
    const idlNonce = (s as HTMLScriptElement).nonce;
    if (typeof idlNonce === "string" && idlNonce.length > 0) {
      return idlNonce;
    }
    const attrNonce = s.getAttribute("nonce");
    if (typeof attrNonce === "string" && attrNonce.length > 0) {
      return attrNonce;
    }
  }
  return undefined;
}

function ensurePageBridgeInjected(): void {
  try {
    if (document.documentElement?.getAttribute(BRIDGE_MARKER_ATTR) === "1") {
      return;
    }
  } catch {
    // ignore
  }

  if (inlineBridgeAttempted) {
    return;
  }

  const parent = document.documentElement || document.head;
  if (!parent) {
    return;
  }

  inlineBridgeAttempted = true;

  try {
    const script = document.createElement("script");
    const nonce = findPageScriptNonce();
    if (nonce) {
      script.nonce = nonce;
    }

    script.textContent = `(() => {
      const FLAG = ${JSON.stringify(BRIDGE_GLOBAL_FLAG)};
      const MARKER = ${JSON.stringify(BRIDGE_MARKER_ATTR)};
      const REQ = ${JSON.stringify(REQUEST_EVENT)};
      const RES = ${JSON.stringify(RESPONSE_EVENT)};
      if (window[FLAG]) {
        try { document.documentElement?.setAttribute(MARKER, "1"); } catch {}
        return;
      }
      window[FLAG] = true;
      try { document.documentElement?.setAttribute(MARKER, "1"); } catch {}
      document.addEventListener(REQ, (ev) => {
        let req;
        try {
          req = typeof ev.detail === "string" ? JSON.parse(ev.detail) : ev.detail;
        } catch { return; }
        if (!req || !req.id || !req.action) return;
        const player = document.querySelector("#movie_player") || document.querySelector(".html5-video-player");
        let handled = false;
        let volumePercent;
        let muted;
        if (player) {
          if (req.action === "setVolume" && typeof player.setVolume === "function" && typeof req.volumePercent === "number") {
            try {
              player.setVolume(Math.max(0, Math.min(100, Math.round(req.volumePercent))));
              handled = true;
            } catch {}
          }
          try {
            if (typeof player.getVolume === "function") {
              const v = player.getVolume();
              if (typeof v === "number" && Number.isFinite(v)) volumePercent = v;
            }
          } catch {}
          try {
            if (typeof player.isMuted === "function") {
              muted = Boolean(player.isMuted());
            }
          } catch {}
          if (req.action === "getState") {
            handled = typeof volumePercent === "number" || typeof muted === "boolean";
          }
        }
        document.dispatchEvent(new CustomEvent(RES, {
          detail: JSON.stringify({ id: req.id, handled, volumePercent, muted })
        }));
      });
    })();`;

    parent.appendChild(script);
    script.remove();
  } catch {
    // Ignore inline script injection failures under strict CSP;
    // vot-safari-page.user.js still handles the event when installed.
  }
}

function sendSyncBridgeRequest(
  action: PlayerVolumeBridgeAction,
  volumePercent?: number,
): ExternalPlayerVolumeState {
  ensurePageBridgeInjected();

  const id = nextRequestId();
  let captured: ExternalPlayerVolumeState = { handled: false };

  const onResponse = (event: Event) => {
    const parsed = parseJsonDetail<ExternalPlayerVolumeState & { id?: string }>(
      (event as CustomEvent).detail,
    );
    if (!parsed || parsed.id !== id) return;
    captured = {
      handled: Boolean(parsed.handled),
      volumePercent: parsed.volumePercent,
      muted: parsed.muted,
    };
  };

  document.addEventListener(RESPONSE_EVENT, onResponse);
  try {
    const payload: PlayerVolumeBridgeRequest = {
      id,
      action,
      volumePercent,
    };
    document.dispatchEvent(
      new CustomEvent(REQUEST_EVENT, {
        detail: JSON.stringify(payload),
      }),
    );
  } catch {
    // ignore
  } finally {
    document.removeEventListener(RESPONSE_EVENT, onResponse);
  }

  return captured;
}

export function getExternalPlayerVolumeState(): ExternalPlayerVolumeState {
  const direct = findDirectExternalPlayer();
  if (direct) {
    let volumePercent: number | undefined;
    let muted: boolean | undefined;
    try {
      const v = direct.getVolume?.();
      if (typeof v === "number" && Number.isFinite(v)) {
        volumePercent = v;
      }
    } catch {
      // ignore
    }
    try {
      if (typeof direct.isMuted === "function") {
        muted = Boolean(direct.isMuted());
      }
    } catch {
      // ignore
    }
    return {
      handled: typeof volumePercent === "number" || typeof muted === "boolean",
      volumePercent,
      muted,
    };
  }

  return sendSyncBridgeRequest("getState");
}

export function setExternalPlayerVolumePercent(
  volumePercent: number,
): ExternalPlayerVolumeState {
  const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
  const direct = findDirectExternalPlayer();
  if (direct && typeof direct.setVolume === "function") {
    try {
      direct.setVolume(clamped);
      const nextVol = direct.getVolume?.();
      const nextMuted =
        typeof direct.isMuted === "function"
          ? Boolean(direct.isMuted())
          : undefined;
      return {
        handled: true,
        volumePercent:
          typeof nextVol === "number" && Number.isFinite(nextVol)
            ? nextVol
            : clamped,
        muted: nextMuted,
      };
    } catch {
      // fall through to page bridge
    }
  }

  return sendSyncBridgeRequest("setVolume", clamped);
}
