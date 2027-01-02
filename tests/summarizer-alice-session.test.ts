import { expect, test } from "bun:test";
import { withAliceSession } from "../src/summarizer/aliceClient";
import { startAliceWorker } from "../src/summarizer/aliceWorker";

test("the Alice worker sends sequential fragments, suppresses duplicate frames and returns their JSON replies", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, value: unknown) => {
    if (!saved.has(key))
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
    });
  };
  const storage = new Map<string, unknown>();
  const transmitted: string[] = [];
  const openedActive: boolean[] = [];
  let closed = false;
  let socket: FakeSocket;

  class FakeSocket extends EventTarget {
    readyState = 1;
    constructor(readonly url: string) {
      super();
    }
    send(raw: string) {
      const event = JSON.parse(raw).event;
      transmitted.push(event.payload.request.event.text);
      const next = JSON.stringify({ part: transmitted.length });
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              directive: {
                header: {
                  name: "DeferredAliceResponse",
                  refMessageId: event.header.messageId,
                },
                payload: {
                  json_response: {
                    response_partial_num: 1,
                    is_last: true,
                    base_response: { text: next },
                  },
                },
              },
            }),
          }),
        ),
      );
    }
  }
  class FakeInputEvent extends Event {}
  class FakeEditor extends EventTarget {
    private text = "";
    disabled = false;
    readOnly = false;
    get value() {
      return this.text;
    }
    set value(value: string) {
      this.text = value;
    }
    getClientRects() {
      return [1];
    }
    focus() {}
    closest() {
      return { querySelectorAll: () => [button] };
    }
    ownerDocument: unknown;
  }
  const editor = new FakeEditor();
  const button = {
    disabled: false,
    getClientRects: () => [1],
    title: "Отправить",
    getAttribute: () => null,
    matches: (selector: string) => selector.includes("StandaloneOknyx_arrow"),
    click: () => {
      const value = editor.value;
      editor.value = "";
      const frame = JSON.stringify({
        event: {
          header: {
            name: "TextInput",
            messageId: `frame-${transmitted.length + 1}`,
          },
          payload: { request: { event: { text: value } } },
        },
      });
      socket.send(frame);
      socket.send(frame);
    },
  };
  const page = Object.assign(new EventTarget(), {
    WebSocket: FakeSocket,
    HTMLTextAreaElement: FakeEditor,
    InputEvent: FakeInputEvent,
    Event,
    top: undefined as unknown,
  });
  page.top = page;
  const doc = Object.assign(new EventTarget(), {
    URL: "https://alice.yandex.ru/",
    visibilityState: "visible",
    defaultView: page,
    querySelector: () => null,
    querySelectorAll: (selector: string) =>
      selector.startsWith("textarea") ? [editor] : [],
  });
  editor.ownerDocument = doc;
  setGlobal("window", page);
  setGlobal("document", doc);
  setGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (Android 13; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0",
    language: "ru",
  });
  setGlobal("GM", {
    getValue: (key: string) => Promise.resolve(storage.get(key)),
    setValue: (key: string, value: unknown) =>
      Promise.resolve(storage.set(key, value)),
    deleteValue: (key: string) => Promise.resolve(storage.delete(key)),
  });
  setGlobal(
    "__votProviderTabs",
    async (_provider: string, id: string, action: string, active: boolean) => {
      if (action === "open") {
        openedActive.push(active);
        setGlobal("location", new URL(`https://alice.yandex.ru/#votjob=${id}`));
        expect(startAliceWorker()).toBe(true);
        socket = new page.WebSocket("wss://alice.yandex.ru/speechkit");
      } else if (action === "close") {
        closed = true;
      }
      return { status: "service", hasJob: true };
    },
  );

  try {
    const results = await withAliceSession(async (send) => {
      const values = [];
      for (const fragment of [
        "Фрагмент один",
        "Фрагмент два",
        "Итоговый JSON",
      ]) {
        values.push(JSON.parse(await send(fragment)));
      }
      return values;
    });
    expect(results).toEqual([{ part: 1 }, { part: 2 }, { part: 3 }]);
    expect(transmitted).toEqual([
      "Фрагмент один",
      "Фрагмент два",
      "Итоговый JSON",
    ]);
    expect(openedActive).toEqual([true]);
    expect(closed).toBe(true);
  } finally {
    // Let the worker observe removal of the shared job before restoring its globals.
    await Bun.sleep(310);
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 10_000);
