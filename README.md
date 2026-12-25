# Закадровый перевод видео

<!-- loaders links (website > github > store) -->

[tampermonkey-link]: https://www.tampermonkey.net/index.php
[violentmonkey-opera]: https://chrome.google.com/webstore/detail/violent-monkey/jinjaccalgkegednnccohejagnlnfdag
[userscripts-safari]: https://github.com/quoid/userscripts
[violetmonkey-link]: https://violentmonkey.github.io
[adguard-userscripts]: https://kb.adguard.com/en/general/userscripts#supported-apps
[firemonkey-link]: https://erosman.github.io/firemonkey/
[greasemonkey-link]: https://github.com/greasemonkey/greasemonkey
[user-js-and-css-link]: https://tenrabbits.github.io/user-js-css-docs/ru/

<!-- FAQs / Wiki -->

[firemonkey-how-to]: https://github.com/ilyhalight/voice-over-translation/wiki/%5BRU%5D-FAQ#%D0%BA%D0%B0%D0%BA-%D0%B8%D1%81%D0%BF%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D1%8C-%D1%80%D0%B0%D1%81%D1%88%D0%B8%D1%80%D0%B5%D0%BD%D0%B8%D0%B5-%D1%81-firemonkey
[user-js-and-css-how-to]: https://github.com/ilyhalight/voice-over-translation/wiki/%5BRU%5D-FAQ#%D0%BA%D0%B0%D0%BA-%D0%B8%D1%81%D0%BF%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D1%8C-%D1%80%D0%B0%D1%81%D1%88%D0%B8%D1%80%D0%B5%D0%BD%D0%B8%D0%B5-%D1%81-user-js-and-css
[devmode-enable]: https://www.tampermonkey.net/faq.php#Q209
[opera-search-results-access]: https://help.opera.com/en/extensions/content-scripts/
[vot-faq]: https://github.com/ilyhalight/voice-over-translation/wiki/%5BRU%5D-FAQ
[vot-supported-sites]: https://github.com/ilyhalight/voice-over-translation/wiki/%5BRU%5D-Supported-sites
[vot-wiki]: https://github.com/ilyhalight/voice-over-translation/wiki

<!-- Our servers -->

[vot-balancer]: https://vot-worker.toil.cc/health
[vot-worker]: https://github.com/FOSWLY/vot-worker
[media-proxy]: https://github.com/FOSWLY/media-proxy
[vot-backend]: https://github.com/FOSWLY/vot-backend
[vot-status]: https://votstatus.toil.cc
[vot-stats]: https://votstats.toil.cc

<!-- Install / Build -->

[vot-dist]: https://raw.githubusercontent.com/Acobat12/voice-over-translation-direct/my-code/dist/vot.user.js
[vot-releases]: https://github.com/Acobat12/voice-over-translation-direct/releases
[nodejs-link]: https://nodejs.org
[bun-link]: https://bun.sh/

<!-- Badges -->

[badge-en]: https://img.shields.io/badge/lang-English%20%F0%9F%87%AC%F0%9F%87%A7-white
[badge-ru]: https://img.shields.io/badge/%D1%8F%D0%B7%D1%8B%D0%BA-%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B8%D0%B9%20%F0%9F%87%B7%F0%9F%87%BA-white

<!-- Other -->

[vot-readme-ru]: README.md
[vot-readme-en]: README-EN.md
[vot-langs]: LANG_SUPPORT.md
[vot-issues]: https://github.com/Acobat12/voice-over-translation-direct/issues
[votjs-link]: https://github.com/FOSWLY/vot.js
[vot-cli-link]: https://github.com/FOSWLY/vot-cli
[yabrowser-link]: https://browser.yandex.com
[yatranslate-link]: https://translate.yandex.ru/

<!-- Content -->

[![en][badge-en]][vot-readme-en]
[![ru][badge-ru]][vot-readme-ru]

> [!CAUTION]
> Перед созданием Issues настоятельно рекомендуем ознакомиться с разделом [FAQ][vot-faq] и уже существующими [Issues][vot-issues].

> Все права на оригинальное программное обеспечение принадлежат их правообладателям. Расширение не связано с оригинальными правообладателями.

Этот форк расширяет возможности закадрового перевода видео в браузере. Он основан на [оригинальном проекте Voice Over Translation](https://github.com/ilyhalight/voice-over-translation) и использует сервис перевода **[Yandex.Translate][yatranslate-link]**.

---

## AI-пересказ видео (YandexGPT)

Расширение позволяет получить краткое содержание YouTube-видео без необходимости просмотра целиком.

### Основные возможности

- AI-пересказ видео с помощью YandexGPT.
- Отображение ключевых моментов с кликабельными таймкодами.
- Поддержка более 60 языков пересказа.
- Независимый выбор языка пересказа и закадрового перевода.
- Экспорт пересказа с ключевыми моментами и таймкодами.
- Отдельная панель для просмотра пересказа.

Список языков **AI-пересказа видео через YandexGPT** может быть расширен по запросам пользователей. Если нужный язык пересказа отсутствует, создайте запрос в разделе [Issues](https://github.com/Acobat12/voice-over-translation-direct/issues).

**Примечание:** расширение списка языков AI-пересказа не означает добавление новых языков закадрового перевода.

---

## VOT на Android без браузерного расширения

**[VOTandTube](https://github.com/Acobat12/VOTandTube)** — отдельное приложение для Android на базе NewPipe со встроенным закадровым переводом. Позволяет смотреть видео и запускать перевод непосредственно в приложении: устанавливать браузерное расширение, Tampermonkey или пользовательские скрипты не требуется.

Приложение поддерживает воспроизведение YouTube без рекламы, обычные и живые голоса, а также некоторые дополнительные видеосервисы. Для получения перевода требуется подключение к интернету и доступ к внешним сервисам Яндекса. Для отдельных действий, например входа в аккаунт, может использоваться системный браузер.

**[Скачать APK и ознакомиться с инструкцией](https://github.com/Acobat12/VOTandTube)**.

## Собственный универсальный медиапрокси

**[Universal Media Proxy (UMP)](https://github.com/Acobat12/universal-media-proxy)** — отдельный серверный проект, который при необходимости можно самостоятельно установить на VPS и использовать с совместимой конфигурацией VOT.

UMP помогает получать и передавать медиа с поддерживаемых сайтов, включая потоковую загрузку, HTTP Range и кеширование. По желанию можно включить дополнительный VOT API Proxy.

**UMP не выполняет распознавание речи, перевод или озвучивание самостоятельно:** перевод по-прежнему зависит от внешнего сервиса Яндекса. Собственный сервер также не гарантирует работу всех сайтов и видео. Для подключения к VOT могут потребоваться изменения настроек или исходного кода; готовой универсальной совместимости со всеми версиями нет.

[Репозиторий UMP](https://github.com/Acobat12/universal-media-proxy) · [Инструкция по установке и подключению к VOT](https://github.com/Acobat12/universal-media-proxy/blob/main/docs/VOT_QUICKSTART_RU.md)

## Известные конфликты расширений

> [!WARNING]
> Наблюдался конфликт с расширением **YouTube Dubbing / YouTube中文配音** из Firefox Add-ons: при совместной работе могли появляться задержки и подвисания на YouTube, VK Видео и других сайтах.

## Публикация локальных видео

Для публикации локального видео по временной публичной ссылке используется **`PublicVideoLauncher`** — кроссплатформенное настольное приложение для Windows, macOS и Linux.

> [!IMPORTANT]
> Для перевода локальных видео необходим **`vot.user.js`**.  
> Без него `PublicVideoLauncher` сможет открыть локальное видео по публичной ссылке, но сам перевод работать не будет.

### PublicVideoLauncher

`PublicVideoLauncher` — это кроссплатформенное приложение, которое:

- находит видео в выбранной папке
- подготавливает `.mp4`, если исходный файл был в другом формате
- поднимает локальный сервер
- создаёт временную публичную ссылку
- открывает локальный плеер со списком видео

Поддерживаются **Windows, macOS и Linux**.

### Что установить сначала

- `vot.user.js` — обязательный пользовательский скрипт для перевода
- `PublicVideoLauncher` — приложение для публикации локального видео по временной публичной ссылке

### Что скачать

#### Windows
- **Обычная установка:** `PublicVideoLauncher-<version>-win-x64-setup.exe`
- **Windows ARM64:** `PublicVideoLauncher-<version>-win-arm64-setup.exe`

#### macOS
- **Apple Silicon (M1 / M2 / M3 / M4):** `PublicVideoLauncher-<version>-osx-arm64.app.zip`
- **Intel Mac:** `PublicVideoLauncher-<version>-osx-x64.app.zip`

#### Linux
- **Ubuntu / Debian:** `public-video-launcher_<version>_amd64.deb`
- **Ubuntu / Debian ARM64:** `public-video-launcher_<version>_arm64.deb`
- **Fedora / RHEL / openSUSE:** `public-video-launcher-<version>-1.x86_64.rpm`
- **Fedora / RHEL / openSUSE ARM64:** `public-video-launcher-<version>-1.aarch64.rpm`
- **Портативная версия:** `PublicVideoLauncher-<version>-linux-x64.AppImage`

### Как использовать приложение

1. Скачайте версию для своей системы из [Releases][vot-releases]
2. Установите приложение или распакуйте архив
3. Запустите `PublicVideoLauncher`
4. Выберите папку с видео
5. Выберите способ публикации в поле **Tunnel provider**
6. При необходимости установите недостающие инструменты прямо из окна программы
7. Заполните дополнительные поля, если выбранный туннель их требует
8. Нажмите запуск и получите временную публичную ссылку

### Выбор туннеля

`PublicVideoLauncher` может публиковать локальный сервер через несколько туннельных провайдеров. Для обычного запуска чаще всего достаточно выбрать **Cloudflare Tunnel**. Остальные варианты нужны, если Cloudflare недоступен в вашей сети, нужен собственный домен или требуется другой провайдер.

#### Cloudflare Tunnel

Самый простой вариант для большинства пользователей.

Что нужно:

- установленный или автоматически скачанный `cloudflared`
- отдельный аккаунт Cloudflare не требуется
- токен не требуется

Как запустить:

1. Выберите **Cloudflare Tunnel**
2. Оставьте поле **Tunnel auth** пустым
3. Если программа предлагает установить `cloudflared`, нажмите установку
4. Нажмите запуск
5. Дождитесь ссылки вида `https://...trycloudflare.com`

Особенности:

- ссылка временная
- ссылка работает только пока запущена программа
- при следующем запуске ссылка обычно будет другой
- если Cloudflare недоступен у провайдера или в вашей сети, используйте другой туннель

#### Cloudflare Name

Вариант для пользователей, у которых есть свой домен в Cloudflare и нужен постоянный адрес.

Что нужно:

- аккаунт Cloudflare
- домен, добавленный в Cloudflare
- установленный `cloudflared`
- настроенный доступ `cloudflared` к аккаунту Cloudflare

Как подготовить:

1. Установите `cloudflared`, если программа не установила его автоматически
2. Выполните вход в Cloudflare для `cloudflared` вручную, если это ещё не сделано:

```bash
cloudflared tunnel login
```

3. В программе выберите **Cloudflare Name**
4. Укажите имя туннеля в поле **Tunnel name**
5. Укажите домен или поддомен в поле **Hostname**, например:

```text
video.example.com
```

6. Нажмите запуск

Особенности:

- используется ваш собственный домен или поддомен
- адрес может оставаться постоянным
- DNS-запись и туннель настраиваются через Cloudflare
- если домен не подключён к Cloudflare, этот режим не подойдёт

#### localhost.run

Простой SSH-туннель без отдельного аккаунта.

Что нужно:

- установленный `ssh`
- интернет-доступ к `localhost.run`
- токен не требуется

Как запустить:

1. Выберите **localhost.run**
2. Оставьте **Tunnel auth** пустым
3. Убедитесь, что в системе доступна команда `ssh`
4. Нажмите запуск
5. Дождитесь публичной ссылки из логов

Особенности:

- удобно как запасной вариант
- аккаунт обычно не нужен
- стабильность зависит от доступности сервиса `localhost.run`
- на Windows `ssh` обычно уже входит в современные версии Windows 10/11

#### Tailscale Funnel

Вариант для пользователей Tailscale. Подходит, если вы уже используете Tailscale и хотите публиковать локальный сервер через Funnel.

Что нужно:

- установленный Tailscale
- вход в аккаунт Tailscale
- включённая возможность Funnel в настройках Tailscale
- доступная команда `tailscale`

Как подготовить:

1. Установите Tailscale
2. Войдите в аккаунт Tailscale
3. Включите Funnel в настройках Tailscale, если он ещё не включён
4. В программе выберите **Tailscale Funnel**
5. Оставьте **Tunnel auth** пустым
6. Нажмите запуск

Особенности:

- ссылка зависит от имени вашего устройства и домена Tailscale
- может потребоваться разрешить Funnel в панели Tailscale
- если Tailscale не авторизован, туннель не запустится

#### zrok

Вариант через сервис zrok. Нужен аккаунт и токен для первого включения окружения.

Что нужно:

- установленный `zrok`
- аккаунт zrok
- токен zrok для первичной активации

Как запустить первый раз:

1. Выберите **zrok**
2. Вставьте токен zrok в поле **Tunnel auth**
3. Если программа предлагает установить `zrok`, установите его
4. Нажмите запуск
5. После активации программа создаст публичную ссылку

Если zrok уже активирован на компьютере:

1. Выберите **zrok**
2. Поле **Tunnel auth** можно оставить пустым
3. Нажмите запуск

Особенности:

- токен обычно нужен только для первого запуска на конкретном компьютере
- если окружение zrok не активировано, программа попросит заполнить **Tunnel auth**
- ссылка временная и работает только пока запущена программа

#### xTunnel

Вариант для Windows-пользователей xTunnel. Обычно требует лицензионный ключ.

Что нужно:

- `xtunnel.exe` или `xTunnel.exe`
- лицензионный ключ xTunnel
- Windows

Как подготовить:

1. Скачайте официальный архив xTunnel
2. Распакуйте `xtunnel.exe` или `xTunnel.exe`
3. Положите файл в `.tools/xtunnel/` или укажите путь к нему в поле **CLI path**
4. Вставьте лицензионный ключ в **Tunnel auth**
5. Нажмите запуск

Что программа делает автоматически:

- регистрирует ключ, если он указан
- запускает HTTP-туннель на локальный порт
- при занятой лицензии может попробовать повторный запуск с принудительным режимом

Ручные команды для проверки:

```powershell
xtunnel.exe register <КЛЮЧ>
xtunnel.exe http 8000
```

Если сервис сообщает, что лицензия занята:

```powershell
xtunnel.exe http 8000 --force
```

### Поля в настройках туннеля

- **Tunnel provider** — какой туннель использовать
- **Tunnel auth** — токен или ключ, если он нужен провайдеру
- **CLI path** — ручной путь к исполняемому файлу туннеля, если программа не нашла его автоматически
- **Tunnel name** — имя именованного Cloudflare-туннеля для режима **Cloudflare Name**
- **Hostname** — домен или поддомен для режима **Cloudflare Name**

Если не знаете, что выбрать, используйте **Cloudflare Tunnel**. Это самый короткий путь от «у меня есть видео» до «вот ссылка». Почти как телепорт, только без синего дыма.

### Примечания по платформам

- `osx-arm64` — для Mac на Apple Silicon
- `osx-x64` — для Intel Mac
- если macOS предупреждает при первом запуске, откройте приложение через **правый клик → Открыть**
- на Linux используйте `.deb`, `.rpm` или `AppImage` в зависимости от дистрибутива
- Windows SmartScreen может предупреждать о запуске неподписанного приложения; при необходимости нажмите **«Подробнее» → «Выполнить в любом случае»**

### Если ссылка не открывается в Firefox

У некоторых пользователей временная публичная ссылка может открываться некорректно из-за настроек DNS внутри Firefox.

Что можно попробовать:

1. Откройте **Настройки** → **Приватность и защита**
2. Найдите раздел **DNS через HTTPS** / **Безопасный DNS**
3. Попробуйте:
   - выбрать **Максимальную защиту**
   - или временно выбрать **Отключить**
4. В качестве провайдера выберите **Cloudflare**

> Это изменяет DNS только внутри Firefox и не меняет системные настройки DNS.

### Важно про папку `.tools`

Если приложение или локальная публикация уже скачали вспомогательные portable-утилиты (`caddy`, `cloudflared`, `ffmpeg`) в папку `.tools`, эту папку можно **целиком скопировать или перенести** в другую папку с видео. В таком случае инструменты не придётся скачивать заново.

## Установка расширения:

> [!WARNING]
> **Важно для пользователей Tampermonkey 5.2+ (MV3):**
> В браузерах на движке **Chromium** (Chrome, Edge, Brave, Vivaldi и др.) необходимо:
> 1. Открыть страницу расширений (`chrome://extensions`) и включить **«Режим разработчика»** (подробности в [документации Tampermonkey][devmode-enable]).
> 2. Если движок **Chromium версии 138+**, в «Сведениях» расширения включить **«Разрешить пользовательские скрипты»**.
>
> **Пользователям Opera:**
> 1. Используйте **[Violentmonkey][violentmonkey-opera]** вместо Tampermonkey.
> 2. В настройках расширения обязательно включите **«Разрешить доступ к результатам на странице поиска»** (гайд от Opera: [как найти эту настройку][opera-search-results-access]), иначе скрипт не будет работать.

1. Установите загрузчик юзерскриптов: **[Tampermonkey][tampermonkey-link]** (или [Violentmonkey][violentmonkey-opera] для Opera)
2. **[«Установить скрипт»][vot-dist]**

### Установка нативного расширения для Chrome / Chromium

1. Откройте [Releases][vot-releases] и скачайте файл `vot-extension-chrome-<версия>.zip`
2. Откройте страницу расширений:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Opera: `opera://extensions`
3. Включите **«Режим разработчика»**
4. Перетащите скачанный `.zip`-файл на страницу расширений

### Установка нативного расширения для Firefox

**Рекомендуемый способ:** установите расширение из [каталога Mozilla Firefox Add-ons](https://addons.mozilla.org/ru/firefox/addon/vot-%D0%B7%D0%B0%D0%BA%D0%B0%D0%B4%D1%80%D0%BE%D0%B2%D1%8B%D0%B9-%D0%BF%D0%B5%D1%80%D0%B5%D0%B2%D0%BE%D0%B4-%D0%B2%D0%B8%D0%B4%D0%B5%D0%BE/).

**Альтернативный способ:** скачайте `vot-extension-firefox-<версия>.xpi` из [GitHub Releases][vot-releases] и установите его через Firefox, если браузер принимает этот пакет. Версия в каталоге Mozilla может появиться позже GitHub-релиза из-за проверки обновления.

### Установка для Safari

Скачайте `vot-safari.user.zip` из [Releases][vot-releases], распакуйте архив и установите оба входящих в него пользовательских скрипта в совместимый менеджер, например [Userscripts][userscripts-safari]. Не устанавливайте обычный userscript одновременно с Safari-версией.

**Ограничения Safari:** усиление громкости перевода выше 100% и адаптивная громкость (Smart Ducking) не поддерживаются. Если воспроизведение блокируется, разрешите автовоспроизведение аудио и видео.

## Список функционала:

- Перевод видео на русский, английский или казахский с [поддерживаемых языков][vot-langs]
- Автоматический перевод видео при открытии
- Автоматическое включение субтитров при открытии
- Умное расположение субтитров: адаптация длины строк и размера текста под размер плеера
- Отображение субтитров, сгенерированных нейросетью
- Отображение субтитров с сайта (например, автопереведенные субтитры YouTube)
- Сохранение субтитров в форматах `.srt`, `.vtt`, `.ass`, `.json`
- Сохранение аудиодорожки перевода в формате `.mp3`
- Отдельные ползунки громкости для оригинального и переведённого звука
- Адаптивная громкость (Smart Ducking): приглушение оригинала, когда звучит перевод (не поддерживается в Safari)
- Усиление громкости перевода до 200% с лимитером (кроме Safari)
- Собственный аудиодвижок с синхронизацией скорости и восстановлением воспроизведения
- Постоянный аудиокеш в браузере (IndexedDB) и кеширование субтитров
- Уведомления об обновлениях форка через GitHub Releases
- Локализация интерфейса на 62 языка (не путать с языками перевода)
- Ограничение перевода видео на родном языке (язык можно выбрать в меню)
- Синхронизация громкости перевода с громкостью видео
- Ограничение перевода с выбранных языков
- Горячие клавиши для перевода и управления субтитрами (включая комбинации клавиш)
- Простая настройка внешнего вида субтитров
- Отображение перевода отдельных слов в субтитрах

### Полезные ссылки:

1. Библиотека для JS (vot.js): **[Ссылка][votjs-link]**
2. Версия для терминала (vot-cli): **[Ссылка][vot-cli-link]**
3. Вики: **[Ссылка][vot-wiki]**

## Примечание:

1. Рекомендуется разрешить автовоспроизведение «аудио и видео», чтобы избежать ошибок при работе расширения
2. Расширение не может переводить видео длиной более 4 часов (ограничение API переводчика)
3. Для стабильной работы загрузки аудио используйте актуальные и поддерживаемые загрузчики пользовательских скриптов (например, Tampermonkey или Violentmonkey)


### Яндекс Диск и Google Drive

- **Yandex Disk:** если видео находится внутри публичной папки, для более стабильного перевода лучше открыть **сам файл** и нажать **«Поделиться»** именно для него. Публичные ссылки на отдельный файл обычно работают надёжнее, чем ссылки на файл внутри общей публичной папки.
- **Сохранение перевода:** после успешного перевода результат обычно сохраняется в кэше сервиса, поэтому повторный запуск того же видео может быть быстрее.
- **Google Drive:** на Google Drive перевод может открываться через **всплывающее окно** с плеером. Если браузер блокирует popup-окна, разрешите их для Google Drive.

### Cloud Mail.ru

Откройте видео и нажмите **«Поделиться»**, чтобы медиапрокси смог получить доступ к файлу. Поддерживаются только видео `.mp4`. Подробнее в [релизе 1.11.8.30](https://github.com/Acobat12/voice-over-translation-direct/releases/tag/1.11.8.30).

### Локальный аудиокеш

Опциональный кеш IndexedDB позволяет повторно использовать сохранённые аудиопереводы без нового запроса перевода. Доступны настройка максимального размера и срока хранения, просмотр и удаление записей, полная очистка и отображение загрузки. Настройки сохраняются автоматически и синхронизируются между сайтами; сами аудиофайлы зависят от границ хранилища браузера и могут удаляться браузером. Это отдельный механизм от серверного кеша перевода. Субтитры могут запрашиваться независимо от аудиоперевода и сохраняться в кеше.

### YouTube и дополнительные сайты

Загрузка аудио через WebABR/SABR поддерживает отправку частями и не требует авторизации YouTube для скачивания. Если исходный язык определён неверно, выберите его вручную. Форк также поддерживает универсальный режим HTML5 и опциональный Universal Media Proxy (UMP) для совместимых источников. Не все сайты и защищённые потоки доступны для перевода. См. [релиз 1.11.8.6](https://github.com/Acobat12/voice-over-translation-direct/releases/tag/1.11.8.6) и [описание архитектуры](./HOW_IT_WORKS_RU.md). Вики оригинального проекта ниже не является исчерпывающим списком сайтов форка.

## Список поддерживаемых сайтов:

Полный список поддерживаемых веб-сайтов и ограничения, связанные с их поддержкой, доступны в **[вики][vot-supported-sites]**.

### Наши домены:

Эти домены можно менять в настройках расширения без пересборки:

#### Proxy-сервер

Нужен для проксирования запросов, если прямой доступ к серверам Яндекса недоступен.

- [vot-worker.toil.cc][vot-balancer] (Балансировщик между прокси серверами)
- [vot-worker-s1.toil.cc][vot-worker]
- [vot-worker-s2.toil.cc][vot-worker]
- [vot.deno.dev][vot-worker]
- [vot-new.toil-dump.workers.dev][vot-worker] (⚠️ не работает в РФ)

#### Media Proxy-сервер

Нужен для проксирования `.m3u8`-файлов и корректной обработки непрямых ссылок на `.mp4` и `.webm`.

- [media-proxy.toil.cc][media-proxy]

#### VOT-Backend

Нужен для перевода дополнительных сайтов с форматами видео, которые не поддерживаются серверами Яндекса напрямую.

- [vot.toil.cc][vot-backend]

#### VOT Status and Stats

Проверить текущий статус и аптайм всех серверов можно здесь:

- [votstatus.toil.cc][vot-status]

Проверить статистику работы прокси-серверов (обновляется раз в 5 минут):

- [votstats.toil.cc][vot-stats]

## Как собрать расширение?

1. Установите [Node.js 22+][nodejs-link] / [Bun.sh][bun-link]
2. Установите зависимости:

NPM:

```bash
npm install
```

Bun:

```bash
bun install
```

3. Сборка расширения:

   3.0. Userscript (обычная сборка):

   ```bash
   npm run build
   ```

   3.1. Userscript (минифицированная сборка):

   ```bash
   npm run build:min
   ```

   3.2. Userscript (обе версии подряд):

   ```bash
   npm run build:all
   ```

   3.3. Нативные расширения Chrome/Firefox:

   ```bash
   npm run build:ext
   ```

   3.4. Dev-сборка userscript с sourcemap:

   ```bash
   npm run build:dev
   ```

Артефакты userscript попадают в `dist/`, сборка нативных расширений — в `dist-ext/`.

Дополнительные команды сборки через Bun (из корня репозитория):

```bash
bun run typecheck
bun run build
bun run build:chrome
bun run build:firefox
bun run build:safari
```

Скрипты Safari создаются в `dist/`, пакеты Chrome ZIP и Firefox XPI — в `dist-ext/`.

## Кастомизация внешнего вида:

Расширение поддерживает кастомизацию внешнего вида с помощью Stylus, Stylish и других похожих расширений.

Пример изменения стилей:

```css
/* ==UserStyle==
@name         VOT-styles
@version      16.09.2023
@namespace    vot-styles
@description  LLL
@author       Toil
@license      No License
==/UserStyle== */

:root {
  --vot-font-family: "Roboto", "Segoe UI", BlinkMacSystemFont, system-ui,
    -apple-system;

  --vot-primary-rgb: 139, 180, 245;
  --vot-onprimary-rgb: 32, 33, 36;
  --vot-surface-rgb: 32, 33, 36;
  --vot-onsurface-rgb: 227, 227, 227;

  --vot-subtitles-color: rgb(var(--vot-onsurface-rgb, 227, 227, 227));
  --vot-subtitles-passed-color: rgb(var(--vot-primary-rgb, 33, 150, 243));
}
```

## Протестированные браузеры и загрузчики

Этот список обновляется нечасто, но в большинстве случаев остаётся актуальным.

Расширение протестировано в следующих браузерах:

| Статус | Браузер                   | Мин. версия браузера | Платформа               | Расширение                                                                                   |
| ------ | ------------------------- | -------------------- | ----------------------- | -------------------------------------------------------------------------------------------- |
| ✅     | Firefox Developer Edition | v106                 | Windows                 | Tampermonkey (MV2), FireMonkey, Violentmonkey, Greasemonkey                                  |
| ✅     | Firefox                   | v116.0.2             | Windows, Linux, Android | Tampermonkey (MV2), Violentmonkey                                                            |
| ✅     | Firefox Nightly           | v118.0a1             | Windows, Android        | Tampermonkey (MV2)                                                                           |
| ✅     | LibreWolf                 | v100.0.2-1           | Windows                 | Tampermonkey (MV2)                                                                           |
| ✅     | Brave                     | v1.46                | Windows                 | Tampermonkey (MV2)                                                                           |
| ✅     | MS Edge                   | v106.0.1370.34       | Windows, Linux          | Tampermonkey (MV2)                                                                           |
| ✅     | Cent Browser              | v4.3.9.248           | Windows                 | Tampermonkey (MV2)                                                                           |
| ✅     | Cent Browser Beta         | v5.0.1002.182        | Windows                 | Tampermonkey (MV2)                                                                           |
| ✅     | Google Chrome             | v106                 | Windows, MacOS, Linux   | Tampermonkey (MV2), Tampermonkey (MV3), Violentmonkey, User Javascript and CSS |
| ✅     | Opera GX (LVL4)           | core91               | Windows                 | Violentmonkey                                                                                |
| ✅     | Opera GX (LVL5)           | core109              | Windows                 | Violentmonkey                                                                                |
| ✅     | Opera                     | v92.0.4561.43        | Windows                 | Violentmonkey                                                                                |
| ✅     | Vivaldi                   | 5.7.2921.63          | Windows, Linux          | Tampermonkey (MV2)                                                                           |
| ✅     | Safari                    | v15.6.1              | MacOS, iOS              | Userscripts, Tampermonkey                                                                    |
| ✅     | Kiwi Browser              | v116.0.5845.61       | Android                 | Tampermonkey (MV2)                                                                           |
| ✅     | Yandex Browser            | v24.4                | Windows                 | Tampermonkey (MV2), Tampermonkey (MV3)                                                      |
| ✅     | Arc                       | v1.6.1               | Windows                 | Tampermonkey (MV3)                                                                           |
| ✅     | Incognition               | v4.1.1.0 (v125)      | Windows                 | Tampermonkey (MV3), Tampermonkey (MV2)                                                      |

Мин. версия браузера — это минимальная версия, на которой расширение было протестировано. Это не означает, что оно не запустится в более старых версиях. Учтите, что поддержкой и исправлением ошибок в устаревших браузерах мы **не занимаемся**.

Для активации скрипта в Tampermonkey (MV3) необходимо [включить «Режим разработчика»][devmode-enable].

Расширение протестировано в следующих загрузчиках юзерскриптов:

| Статус                    | Браузер | Расширение                                       |
| ------------------------- | ------- | ------------------------------------------------ |
| ✅                        | Любой   | [Tampermonkey Legacy (MV2)][tampermonkey-link]  |
| ✅                        | Opera   | [Violentmonkey][violentmonkey-opera]            |
| ✅                        | Chrome  | [Tampermonkey (MV3)][tampermonkey-link]         |
| ⚠️¹                       | Safari  | [Userscripts][userscripts-safari]               |
| ✅                        | Любой   | [Violentmonkey][violetmonkey-link]              |
| ❔                        | Любой   | [AdGuard Userscripts][adguard-userscripts]      |
| [Гайд по установке][firemonkey-how-to] | Firefox | [Firemonkey][firemonkey-link]                   |
| ✅                        | Firefox | [Greasemonkey][greasemonkey-link]               |
| [Гайд по установке][user-js-and-css-how-to]¹ | Любой   | [User Javascript and CSS][user-js-and-css-link] |

¹ - Работает в режиме проксирования, отключение функции «Использовать загрузку аудио» может приводить к проблемам с переводом новых видео.

## Contributing

Пожалуйста, ознакомьтесь с [гайдом для контрибьюторов](./CONTRIBUTING.md).

![example btn](https://github.com/ilyhalight/voice-over-translation/blob/master/img/example.png "btn")

![popup](images/popup.png)

> Основано на проекте [sodapng/voice-over-translation](https://github.com/sodapng/voice-over-translation) (license MIT)

Независимый форк проекта [ilyhalight/voice-over-translation](https://github.com/ilyhalight/voice-over-translation). См. [историю изменений](./changelog.md). Отдельное Android-приложение развивается в репозитории [VOTandTube](https://github.com/Acobat12/VOTandTube).
