import { GM_fetch } from "../utils/gm";
import type { BriefProvider } from "./aiPipeline";
import { withAliceSession } from "./aliceClient";
import {
  fetchGeminiWebSession,
  type SetupObserver,
  setupGemini,
} from "./geminiSession";
import {
  detectProviderHtml,
  type ProviderReadiness,
  savedProviderReadiness,
  saveProviderReadiness,
} from "./providerReadiness";

export async function checkProviderReadiness(
  provider: BriefProvider,
  signal?: AbortSignal,
): Promise<ProviderReadiness> {
  try {
    if (provider === "gemini") {
      const { readiness } = await fetchGeminiWebSession(signal, true);
      return (
        readiness ??
        (await savedProviderReadiness(provider)) ??
        "connection-error"
      );
    }
    const response = await GM_fetch("https://alice.yandex.ru/", {
      forceGmXhr: true,
      timeout: 8000,
      signal,
    });
    if (response.status === 401) return "sign-in";
    if (!response.ok) return "connection-error";
    return (
      detectProviderHtml("alice", response.url, await response.text()) ??
      (await savedProviderReadiness(provider)) ??
      "connection-error"
    );
  } catch {
    return "connection-error";
  }
}

export async function configureProvider(
  provider: BriefProvider,
  onSetup: SetupObserver,
  signal?: AbortSignal,
): Promise<void> {
  const readiness = await checkProviderReadiness(provider, signal);
  if (readiness !== "ready") {
    if (provider === "gemini") {
      await setupGemini(
        readiness === "connection-error" ? "activation" : readiness,
        signal,
        onSetup,
      );
    } else
      await withAliceSession(async () => {}, signal, { active: true, onSetup });
  }
  await saveProviderReadiness(provider, "ready");
}
