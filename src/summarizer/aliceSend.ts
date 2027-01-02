export const ALICE_MESSAGE = '[data-testid="message"]';
const BUBBLE = '[data-testid="message-bubble"]';
const COMPOSER = ".AliceInput, .StandaloneRichInput, form";

export const normalizeAliceText = (text: string): string =>
  text.replace(/\s+/gu, " ").trim();

export function alicePromptBubble(message: Element): string | undefined {
  const author = message.querySelector("h1")?.textContent?.trim() ?? "";
  if (!/^(я|вы|you)$/iu.test(author)) return undefined;
  const bubble = message.querySelector<HTMLElement>(BUBBLE);
  return normalizeAliceText(bubble?.innerText ?? bubble?.textContent ?? "");
}

export function aliceEditor(doc: Document): HTMLTextAreaElement | undefined {
  return Array.from(
    doc.querySelectorAll<HTMLTextAreaElement>(
      'textarea[data-testid="inputbase-textarea"], .AliceInput textarea:not([aria-hidden="true"]), textarea[placeholder="Спросите о чём угодно"]',
    ),
  ).find((editor) => editor.getClientRects().length > 0);
}

export function aliceSendButton(
  editor: HTMLTextAreaElement,
): HTMLButtonElement | undefined {
  const composer = editor.closest(COMPOSER) ?? editor.form;
  if (!composer) return undefined;
  const buttons = Array.from(
    composer.querySelectorAll<HTMLButtonElement>("button"),
  ).filter((button) => button.getClientRects().length > 0);
  // Alice uses the same Oknyx control for microphone, send and stop.
  const arrow = buttons.find(
    (button) =>
      button.matches('[data-testid="oknyx"].StandaloneOknyx_arrow') &&
      !button.matches(
        ".StandaloneOknyx_translatorStop, .StandaloneOknyx_translate",
      ),
  );
  if (arrow) return arrow;
  const labeled = buttons.filter((button) =>
    [button.getAttribute("aria-label"), button.title].some((label) =>
      /^(?:отправить|send)(?:\s+(?:сообщение|message))?[.!]?$/iu.test(
        label?.trim() ?? "",
      ),
    ),
  );
  if (labeled.length === 1) return labeled[0];
  const submit = buttons.filter(
    (button) =>
      button.matches('button[type="submit"]') && button.form === editor.form,
  );
  return submit.length === 1 ? submit[0] : undefined;
}

export function aliceCanSend(
  button?: HTMLButtonElement,
): button is HTMLButtonElement {
  return Boolean(
    button &&
      !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" &&
      !button.matches('.StandaloneOknyx_disabled, [aria-busy="true"]'),
  );
}

export function writeAliceDraft(
  editor: HTMLTextAreaElement,
  value: string,
): void {
  editor.focus({ preventScroll: true });
  const win = editor.ownerDocument.defaultView as
    | (Window & typeof globalThis)
    | null;
  const prototype =
    win?.HTMLTextAreaElement.prototype ?? HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(editor, value);
  editor.dispatchEvent(
    new (win?.InputEvent ?? InputEvent)("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: value,
    }),
  );
  editor.dispatchEvent(new (win?.Event ?? Event)("change", { bubbles: true }));
}

export type AliceSendMethod = "button" | "enter" | "form";

export function activateAliceSend(
  editor: HTMLTextAreaElement,
  method: AliceSendMethod,
): boolean {
  const button = aliceSendButton(editor);
  if (method === "button") {
    if (!aliceCanSend(button)) return false;
    button.click();
  } else if (method === "form") {
    if (
      !aliceCanSend(button) ||
      !editor.form ||
      button.form !== editor.form ||
      button.type !== "submit"
    )
      return false;
    editor.form.requestSubmit(button);
  } else {
    if (button && !aliceCanSend(button)) return false;
    const Keyboard =
      (editor.ownerDocument.defaultView as (Window & typeof globalThis) | null)
        ?.KeyboardEvent ?? KeyboardEvent;
    editor.dispatchEvent(
      new Keyboard("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  return true;
}

export type AliceSendEvidence = "confirmed" | "not-sent" | "uncertain";

export async function sendAliceDraft(options: {
  attempt(method: AliceSendMethod): boolean;
  waitForEvidence(): Promise<AliceSendEvidence>;
  evidence(): "confirmed" | "not-sent" | "uncertain";
  log(attempt: number, method: AliceSendMethod, evidence: string): void;
}): Promise<void> {
  let attempts = 0;
  for (const method of ["button", "enter", "form", "button"] as const) {
    const before = options.evidence();
    if (before === "confirmed") return;
    if (attempts && before !== "not-sent") break;
    if (!options.attempt(method)) {
      options.log(attempts, method, "unavailable");
      continue;
    }
    attempts++;
    options.log(attempts, method, "dispatched");
    const result = await options.waitForEvidence();
    options.log(attempts, method, result);
    if (result === "confirmed") return;
    if (result === "uncertain") {
      throw new Error(
        "Алиса не подтвердила отправку. Проверьте чат перед повтором.",
      );
    }
  }
  if (options.evidence() === "confirmed") return;
  throw new Error(
    "Алиса не отправила сообщение. Проверьте, что поле ввода и кнопка отправки доступны.",
  );
}
