# Руководство по подключению новых сайтов и обновлению UMP + VOT Direct

Документ описывает универсальную архитектуру **Universal Media Proxy (v2.0)** + **VOT Direct** + **Helpers**, порядок подключения новых видеоплатформ без изменения ядра транспорта и пошаговую инструкцию обновления сервера и клиента.

---

## 1. Обзор архитектуры и общего контракта

Система разделена на независимый транспортно-защитный слой и изолированные модули конкретных сайтов:

1. **Единая конфигурация адреса UMP (`src/config/umpConfig.ts` + `helpers/ump.js`)**:
   - В коде нет зашитых доменов (`media-proxy.mooo.com` и др.).
   - Пользователь один раз указывает HTTPS-адрес своего UMP в настройках VOT (`umpBaseUrl` / `proxyWorkerHost`).
   - VOT автоматически вычисляет:
     - `origin`: `https://<ump-host>`
     - шлюз VOT API: `https://<ump-host>/vot`
     - автообнаружение возможностей: `GET https://<ump-host>/api/capabilities`
     - универсальную регистрацию медиа: `POST https://<ump-host>/api/media/register`
     - канонические медиассылки: `https://<ump-host>/media/<siteId>/...`

2. **Сохранение подписей Protobuf и совместимость с API Яндекса**:
   - Helper регистрирует поток на UMP и возвращает канонический URL `https://<ump-host>/media/<siteId>/...`.
   - Универсальный `VOTProtobufEnvelopeClient` (`src/videoHandler/modules/protobufEnvelopeProvider.ts`) и `VOTClient` (`src/client.ts`) проверяют принадлежность URL настроенному `origin` UMP и префикс `/media/<siteId>/`. Для любого существующего или нового адаптера `isCustomLink(url)` возвращает `false`.
   - Клиент формирует стандартный бинарный Protobuf-запрос Яндекса и вычисляет `Vtrans-Signature` / `Sec-Vtrans-*` по точным байтам запроса, уже содержащим канонический URL UMP.
   - Сервер UMP пересылает подписанное тело в `api.browser.yandex.ru` **байт-в-байт без модификации**, поэтому криптографическая подпись никогда не нарушается.

3. **Автообнаружение возможностей (`GET /api/capabilities`)**:
   - Возвращает версию протокола (`"2.0"`), доступные маршруты, поддерживаемые контейнеры (`mp4`, `m4a`, `hls`, `dash`), поддержку `Range` и список всех загруженных адаптеров с их `domains`, `mediaHosts`, `formats`, `registration` и `fallbacks`.
   - На клиенте ответы кешируются с TTL 5 минут и дедуплицируются (`discoverUmpServerCapabilities` в `src/ump/umpClient.ts` и `discoverUmpCapabilities` в `helpers/ump.js`).

4. **Поддержка форматов и резервные цепочки (`src/core/media-pipeline.js` + `src/core/network.js`)**:
   - **MP4 / M4A**: параллельная загрузка чанками по HTTP `Range` (`parallelAudio`), кеш в памяти и на диске, автоматическое переключение на потоковое проксирование (`proxyAudio`) и перебор резервных CDN (`fallbacks`), ответы `200`, `206 Partial Content`, `416 Range Not Satisfiable`.
   - **HLS (`.m3u8`)**: выбор выделенной аудиодорожки `#EXT-X-MEDIA:TYPE=AUDIO` или оптимального варианта `#EXT-X-STREAM-INF`, поддержка `#EXT-X-MAP` (fMP4) и `AES-128`, загрузка сегментов через SSRF-защищённый транспорт и сборка в `+faststart` `.m4a` через `ffmpeg` (`-c:a copy` -> резервный `-c:a aac -b:a 128k`).
   - **DASH (`.mpd`)**: разбор VOD MPD (`BaseURL`, `SegmentList`, `SegmentTemplate` с `SegmentTimeline` или `duration`/`timescale`), выбор аудио `AdaptationSet`, валидация каждого сегмента через `assertPublicUrl`, сборка `.m4a` и раздача с поддержкой HTTP `Range`.

---

## 2. Подключение нового сайта (без изменения ядра UMP и VOT)

Допустим, требуется подключить платформу `skillcast.example` (видео раздаётся с `cdn.skillcast.example` в HLS `.m3u8`, DASH `.mpd` или `.mp4`).

### Шаг 1. Создайте серверный адаптер в UMP

Создайте файл `src/adapters/skillcast.js` на сервере UMP:

```js
import { fail } from '../core/errors.js';

export default {
  id: 'skillcast',
  domains: ['skillcast.example', 'www.skillcast.example'],
  mediaHosts: ['cdn.skillcast.example'],
  capabilities: {
    formats: ['hls', 'dash', 'mp4', 'm4a'],
    range: true,
    universalRegistration: true,
  },
  matches(url) {
    return (
      url.protocol === 'https:' &&
      this.domains.includes(url.hostname.toLowerCase())
    );
  },
  async resolve() {
    fail(422, 'Register stream via POST /api/media/register');
  },
};
```

Никакие другие файлы UMP менять не нужно: `adapter-loader.js` автоматически подхватит адаптер при старте, добавит `cdn.skillcast.example` в белый список `assertPublicUrl`, опубликует `skillcast` в `GET /api/capabilities`, активирует `POST /api/media/register`, отдачу `/media/skillcast/u/<videoId>/...` с HTTP Range и валидацию подписей VOT.

### Шаг 2. Создайте клиентский Helper на базе `UmpHelper`

Создайте `SkillcastHelper.js` в каталоге Helpers (`node_modules/@vot.js/ext/dist/helpers/SkillcastHelper.js` и добавьте путь в `scripts/repair-vot-node-modules.mjs`):

```js
import { UmpHelper } from './ump.js';

export default class SkillcastHelper extends UmpHelper {
  siteId = 'skillcast';

  async getVideoId(url = new URL(location.href)) {
    const match = /^\/lessons\/([A-Za-z0-9_-]{2,64})/.exec(url.pathname);
    return match?.[1];
  }

  findStreamUrl() {
    const video = document.querySelector('video');
    const candidates = [
      video?.currentSrc,
      video?.src,
      ...performance.getEntriesByType('resource').map((e) => e.name),
    ].filter(Boolean);

    for (const raw of candidates.reverse()) {
      try {
        const u = new URL(raw, location.href);
        if (
          u.protocol === 'https:' &&
          u.hostname === 'cdn.skillcast.example' &&
          /\.(?:m3u8|mpd|m4a|mp4)$/i.test(u.pathname)
        ) {
          return u.href;
        }
      } catch {}
    }
    return undefined;
  }

  async resolveUmpSource(videoId) {
    const streamUrl = this.findStreamUrl();
    if (!streamUrl) return undefined;
    const video = document.querySelector('video');
    const isManifest = /\.(?:m3u8|mpd)(?:$|[?#])/i.test(streamUrl);

    return {
      videoId,
      pageUrl: location.origin + location.pathname,
      ...(isManifest ? { manifestUrl: streamUrl } : { mediaUrl: streamUrl }),
      title: document.title,
      duration: Number.isFinite(video?.duration) ? video.duration : undefined,
    };
  }
}
```

### Шаг 3. Зарегистрируйте Helper в списке сервисов

1. Добавьте идентификатор `skillcast` в `ExtVideoService` (`types/service.js`), `availableHelpers` (`helpers/index.js`) и описание селектора плеера в `src/config/extraSites.ts` (или `data/sites.js`).
2. Сохраните оверлей `node_modules/@vot.js/ext` командой:
   ```bash
   node ./scripts/repair-vot-node-modules.mjs --snapshot
   ```
3. Соберите VOT Direct (`bun run build`). `VOTProtobufEnvelopeClient`, `VOTClient`, `videoManager` и `manifestSniffer` подхватят новый сайт автоматически.

---

## 3. Инструкция по обновлению сервера UMP и клиента VOT

### Обновление сервера Universal Media Proxy (Linux / systemd)

1. Убедитесь, что на сервере установлены **Node.js >= 22** и **FFmpeg** (используется для сборки аудио `.m4a` из сегментированных HLS/DASH потоков):
   ```bash
   node -v
   ffmpeg -version
   ```
2. Скопируйте обновлённые файлы `src/` и `package.json` в рабочий каталог сервиса (например, `/opt/universal-media-proxy/`):
   ```bash
   cp -r src/ /opt/universal-media-proxy/
   cp package.json /opt/universal-media-proxy/
   ```
3. Проверьте переменные окружения в unit-файле `/etc/systemd/system/universal-media-proxy.service` (или `.env`):
   - `PUBLIC_BASE_URL=https://<ваш-домен-ump>` (обязательный единый канонический адрес без завершающего `/`)
   - `ENABLE_VOT_PROXY=true`
   - `DISK_CACHE_DIR=/var/cache/universal-media-proxy/media` (при необходимости)
4. Прогоните встроенные тесты на сервере перед перезапуском:
   ```bash
   cd /opt/universal-media-proxy && npm test
   ```
5. Перезапустите сервис и проверьте `/health` и `/api/capabilities`:
   ```bash
   systemctl restart universal-media-proxy
   systemctl status universal-media-proxy --no-pager
   curl -sS https://<ваш-домен-ump>/api/capabilities | head -c 600
   ```

> **Исправление ошибки `ConnectTimeoutError: UND_ERR_CONNECT_TIMEOUT (cloud.mail.ru:443)` из `journalctl`:**
> - Все исходящие запросы адаптеров переведены с глобального `fetch` (Undici) на `safeFetch` / `pinnedFetch` (`src/core/network.js` и `src/core/transport.js`) с DNS-pinning, приоритетом IPv4 и автоматическим перебором всех публичных IP-адресов хоста при таймауте соединения, а также экспоненциальными повторными попытками.
> - `CloudMailRuHelper` теперь всегда передаёт на сервер **одновременно** `publicUrl` и перехваченный в браузере `manifestUrl` (`cloclo*.cloud.mail.ru`), а серверный адаптер `cloudmailru.js` использует клиентский `manifestUrl` напрямую / как автоматический fallback, не блокируясь при недоступности веб-фронтенда `cloud.mail.ru:443` с IP дата-центра.

### Обновление клиента VOT Direct

1. Восстановите (или зафиксируйте) патченные Helpers в `node_modules/@vot.js/ext`:
   ```bash
   bun run repair:vot-node-modules
   ```
2. Запустите тесты, проверку типов и сборку:
   ```bash
   bun test
   bun run typecheck
   bun run build
   bun run build:firefox
   bun run build:safari
   ```
3. Установите обновлённый userscript (`dist/vot.user.js`) или расширение (`dist-ext/`).
4. Откройте настройки VOT -> выберите пресет **Universal Media Proxy — VOT API (Protobuf)** (или **Universal Media Proxy — Media Proxy**) -> укажите HTTPS-адрес вашего UMP-сервера (например, `https://ump.your-domain.tld`).
