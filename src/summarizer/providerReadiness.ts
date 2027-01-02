import { DomUtils, parseDocument } from "htmlparser2";
import type { BriefProvider } from "./aiPipeline";
import { aliceEditor } from "./aliceSend";
import { aliceStorage } from "./aliceStorage";

export type ProviderReadiness =
  | "ready"
  | "sign-in"
  | "activation"
  | "consent"
  | "connection-error";

const KEY = "vot-ai-provider-readiness-v1:";
const GOOGLE_COOKIE_WORDS =
  /cookies?|cookie-einstellungen|файл[ыаов]*\s+cookie|ガイドライン.*cookie|クッキー|쿠키|接受所有|拒绝所有|拒絕所有/iu;
const GOOGLE_COOKIE_CHOICES =
  /accept all|reject all|other options|принять все|отклонить все|другие варианты|alle akzeptieren|alle ablehnen|tout accepter|tout refuser|rechazar todo|aceptar todo|rifiuta tutto|accetta tutto|rejeitar tudo|aceitar tudo|すべて拒否|すべて同意|모두 거부|모두 수락|接受所有|拒绝所有|拒絕所有/iu;
const ACTIVATION_WORDS =
  /^(?:включить|активировать|начать работу|turn on|enable|activate|get started|jetzt aktivieren|activer|activar|ativar|有効にする)$/iu;
const TERMS =
  /условия использования|условиями использования|terms of (?:use|service)|nutzungsbedingungen|conditions d’utilisation|condiciones del servicio/iu;

function isGoogleCookiePrompt(text: string): boolean {
  const label = text.replace(/\s+/gu, " ");
  return GOOGLE_COOKIE_WORDS.test(label) && GOOGLE_COOKIE_CHOICES.test(label);
}

function isGoogleSignInLink(href: string): boolean {
  try {
    const url = new URL(href);
    return (
      url.origin === "https://accounts.google.com" &&
      /^\/ServiceLogin\b/iu.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function providerAddressState(
  provider: BriefProvider,
  address: string,
): ProviderReadiness | undefined {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:") return undefined;
    if (provider === "gemini") {
      if (
        url.hostname === "consent.google.com" ||
        (url.hostname === "gemini.google.com" &&
          /\/(?:consent|privacy-consent)(?:\/|$)/i.test(url.pathname))
      )
        return "consent";
      if (url.hostname === "accounts.google.com") return "sign-in";
    } else if (/(?:^|\.)passport\.yandex\.(?:ru|com)$/iu.test(url.hostname)) {
      return "sign-in";
    }
  } catch {
    /* No final URL from the transport. */
  }
}

export function detectProviderDocument(
  provider: BriefProvider,
  doc: Document,
): ProviderReadiness | undefined {
  const address = providerAddressState(provider, doc.URL);
  if (address) return address;
  const dialogs = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '[role="dialog"], [aria-modal="true"], dialog[open]',
    ),
  ).filter((element) => element.getClientRects().length > 0);
  if (provider === "gemini") {
    const consentForm = Array.from(
      doc.querySelectorAll<HTMLFormElement>("form[action]"),
    ).some(
      (form) =>
        providerAddressState("gemini", form.action) === "consent" &&
        form.getClientRects().length > 0,
    );
    if (
      consentForm ||
      dialogs.some((dialog) => isGoogleCookiePrompt(dialog.textContent ?? ""))
    )
      return "consent";
    if (
      dialogs.some(
        (dialog) =>
          TERMS.test(dialog.textContent ?? "") ||
          Array.from(dialog.querySelectorAll("button, [role=button]")).some(
            (button) => ACTIVATION_WORDS.test(button.textContent?.trim() ?? ""),
          ),
      )
    )
      return "activation";
    const composer = Array.from(
      doc.querySelectorAll<HTMLElement>(
        'rich-textarea [contenteditable="true"], [role="textbox"][contenteditable="true"]',
      ),
    ).some((element) => element.getClientRects().length > 0);
    if (composer) return "ready";
    if (
      Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]")).some(
        (link) =>
          isGoogleSignInLink(link.href) && link.getClientRects().length > 0,
      )
    )
      return "sign-in";
    if (
      Array.from(
        doc.querySelectorAll<HTMLElement>("main button, main [role=button]"),
      ).some(
        (button) =>
          button.getClientRects().length > 0 &&
          ACTIVATION_WORDS.test(button.textContent?.trim() ?? ""),
      )
    )
      return "activation";
    return undefined;
  }
  if (
    Array.from(
      doc.querySelectorAll<HTMLElement>('[data-testid="login-button"]'),
    ).some((button) => button.getClientRects().length > 0)
  )
    return "sign-in";
  if (dialogs.some((dialog) => TERMS.test(dialog.textContent ?? "")))
    return "activation";
  const editor = aliceEditor(doc);
  if (editor && !editor.disabled && !editor.readOnly) return "ready";
}

export function detectProviderHtml(
  provider: BriefProvider,
  url: string,
  html: string,
  hasGeminiToken = false,
): ProviderReadiness | undefined {
  const address = providerAddressState(provider, url);
  if (address) return address;
  const elements = DomUtils.findAll(() => true, parseDocument(html).children);
  if (provider === "gemini") {
    if (
      elements.some((element) => {
        const { name, attribs } = element;
        if (
          name === "form" &&
          providerAddressState("gemini", attribs.action ?? "") === "consent"
        ) {
          return true;
        }
        const isDialog =
          attribs.role === "dialog" ||
          attribs["aria-modal"] === "true" ||
          (name === "dialog" && Object.hasOwn(attribs, "open"));
        return isDialog && isGoogleCookiePrompt(DomUtils.innerText(element));
      })
    )
      return "consent";
    if (
      elements.some(
        (element) =>
          (element.name === "button" || element.attribs.role === "button") &&
          ACTIVATION_WORDS.test(DomUtils.innerText(element).trim()),
      )
    )
      return "activation";
    if (
      hasGeminiToken ||
      elements.some((element) => element.name === "rich-textarea")
    )
      return "ready";
    if (
      elements.some(
        ({ name, attribs }) =>
          name === "a" && isGoogleSignInLink(attribs.href ?? ""),
      )
    )
      return "sign-in";
  } else {
    if (
      elements.some(
        ({ name, attribs }) =>
          name === "button" && attribs["data-testid"] === "login-button",
      )
    )
      return "sign-in";
    if (
      elements.some(
        ({ name, attribs }) =>
          name === "textarea" &&
          attribs["data-testid"] === "inputbase-textarea",
      )
    )
      return "ready";
  }
}

export const isFirefoxAndroid = (
  userAgent = globalThis.navigator?.userAgent ?? "",
): boolean => /Android/iu.test(userAgent) && /Firefox|Fennec/iu.test(userAgent);

export async function savedProviderReadiness(
  provider: BriefProvider,
): Promise<ProviderReadiness | undefined> {
  return await aliceStorage
    .get<ProviderReadiness>(KEY + provider)
    .catch(() => undefined);
}

export async function saveProviderReadiness(
  provider: BriefProvider,
  state: ProviderReadiness,
): Promise<void> {
  await aliceStorage.set(KEY + provider, state).catch(() => undefined);
}

export function providerStatusText(
  state: ProviderReadiness,
  ru: boolean,
): string {
  const labels: Record<ProviderReadiness, readonly [string, string]> = {
    ready: ["Ready", "Готов к работе"],
    "sign-in": ["Sign-in required", "Требуется авторизация"],
    activation: ["Activation required", "Требуется активация"],
    consent: ["Choose cookie preferences", "Выберите настройки cookies"],
    "connection-error": ["Connection error", "Ошибка подключения"],
  };
  return labels[state][ru ? 1 : 0];
}

export function providerActionMessage(
  state: ProviderReadiness,
  ru: boolean,
): string {
  if (state === "consent")
    return ru
      ? "Выберите настройки cookies на странице Google. Можно отклонить необязательные cookies. Пересказ продолжится автоматически."
      : "Choose your cookie preferences on Google. You can reject optional cookies. The summary will resume automatically.";
  if (state === "sign-in")
    return ru
      ? "Войдите на странице провайдера. Пересказ продолжится автоматически."
      : "Sign in on the provider’s page. The summary will resume automatically.";
  if (state === "activation")
    return ru
      ? "Завершите активацию на странице провайдера. Пересказ продолжится автоматически."
      : "Complete activation on the provider’s page. The summary will resume automatically.";
  return providerStatusText(state, ru);
}
