<!-- Independent fork of https://github.com/ilyhalight/voice-over-translation -->

<!-- loaders links (website > github > store) -->

[tampermonkey-link]: https://www.tampermonkey.net/index.php
[violentmonkey-opera]: https://chrome.google.com/webstore/detail/violent-monkey/jinjaccalgkegednnccohejagnlnfdag
[userscripts-safari]: https://github.com/quoid/userscripts
[violetmonkey-link]: https://violentmonkey.github.io
[adguard-userscripts]: https://kb.adguard.com/en/general/userscripts#supported-apps
[firemonkey-link]: https://erosman.github.io/firemonkey/
[greasemonkey-link]: https://github.com/greasemonkey/greasemonkey
[user-js-and-css-link]: https://tenrabbits.github.io/user-js-css-docs/

<!-- FAQs / Wiki -->

[firemonkey-how-to]: ./docs/FAQ-EN.md#installation-in-firemonkey
[user-js-and-css-how-to]: ./docs/FAQ-EN.md#installation-in-user-javascript-and-css
[devmode-enable]: https://www.tampermonkey.net/faq.php#Q209
[opera-search-results-access]: https://help.opera.com/en/extensions/content-scripts/
[vot-faq]: ./docs/FAQ-EN.md
[vot-supported-sites]: ./docs/SUPPORTED-SITES-EN.md
[vot-wiki]: ./docs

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

[![ru][badge-ru]][vot-readme-ru]
[![en][badge-en]][vot-readme-en]

> [!CAUTION]
> Before creating Issues, we strongly recommend that you read the [FAQ][vot-faq] section and with existing [Issues][vot-issues].

> All rights to the original software belong to their respective owners. This extension is not affiliated with the original rights holders.

This fork extends voice-over video translation in the browser. It is based on the [original Voice Over Translation project](https://github.com/ilyhalight/voice-over-translation) and uses the **[Yandex.Translate][yatranslate-link]** translation service.

---

## AI Video Summarization (YandexGPT)

The extension allows you to get a concise summary of a YouTube video without having to watch it in full.

### Key Features

- AI-powered video summarization using YandexGPT.
- Key moments with clickable timestamps.
- Support for over 60 summary languages.
- Independent language selection for summaries and voice-over translation.
- Export of summaries with key moments and timestamps.
- Dedicated panel for viewing video summaries.

The list of languages supported by **YandexGPT AI video summarization** can be expanded based on user requests. If your preferred summary language is missing, please submit a request in the [Issues](https://github.com/Acobat12/voice-over-translation-direct/issues) section.

**Note:** Adding new AI summary languages does not expand the list of supported voice-over translation languages.

---

## VOT on Android without a browser extension

**[VOTandTube](https://github.com/Acobat12/VOTandTube)** is a separate Android app based on NewPipe with built-in voice-over translation. Videos can be played and translated directly in the app, without installing a browser extension, Tampermonkey, or userscripts.

The app offers ad-free YouTube playback, standard and natural voices, and support for selected additional video services. Translation requires an internet connection and access to external Yandex services. Some operations, such as account sign-in, may open the system browser.

**[Download the APK and read the instructions](https://github.com/Acobat12/VOTandTube).**

## Run your own Universal Media Proxy

**[Universal Media Proxy (UMP)](https://github.com/Acobat12/universal-media-proxy)** is a separate server project you can deploy on your own VPS when needed and use with a compatible VOT configuration.

UMP helps retrieve and stream media from supported websites, including HTTP Range requests and caching. An optional VOT API Proxy can also be enabled.

**UMP does not perform speech recognition, translation, or voice synthesis:** translation still relies on the external Yandex service. Running your own proxy does not guarantee that every site or video will work. Integration with VOT may require configuration or source-code changes; not all VOT versions work with it out of the box.

[UMP repository](https://github.com/Acobat12/universal-media-proxy) · [VOT setup guide (Russian)](https://github.com/Acobat12/universal-media-proxy/blob/main/docs/VOT_QUICKSTART_RU.md)

## Known extension conflicts

> [!WARNING]
> A conflict was observed with the **YouTube Dubbing / YouTube中文配音** Firefox add-on: when used together, it could cause delays and short freezes on YouTube, VK Video, and other sites.

## Publishing local videos

To expose a local video through a temporary public link, use **`PublicVideoLauncher`**, a cross-platform desktop app for Windows, macOS, and Linux.

> [!IMPORTANT]
> **`vot.user.js` is required** for local video translation.  
> Without it, `PublicVideoLauncher` can expose a local video through a temporary public link, but translation itself will not work.

### PublicVideoLauncher

`PublicVideoLauncher` is a cross-platform desktop app that:

- finds videos in the selected folder
- prepares `.mp4` files when the source video uses another format
- starts a local server
- creates a temporary public link
- opens a local player with the video queue

Supported platforms: **Windows, macOS, and Linux**.

### What to install first

- `vot.user.js` — the required userscript for translation
- `PublicVideoLauncher` — the desktop app for exposing a local video through a temporary public link

### What to download

#### Windows
- **Standard installer:** `PublicVideoLauncher-<version>-win-x64-setup.exe`
- **Windows ARM64:** `PublicVideoLauncher-<version>-win-arm64-setup.exe`

#### macOS
- **Apple Silicon (M1 / M2 / M3 / M4):** `PublicVideoLauncher-<version>-osx-arm64.app.zip`
- **Intel Mac:** `PublicVideoLauncher-<version>-osx-x64.app.zip`

#### Linux
- **Ubuntu / Debian:** `public-video-launcher_<version>_amd64.deb`
- **Ubuntu / Debian ARM64:** `public-video-launcher_<version>_arm64.deb`
- **Fedora / RHEL / openSUSE:** `public-video-launcher-<version>-1.x86_64.rpm`
- **Fedora / RHEL / openSUSE ARM64:** `public-video-launcher-<version>-1.aarch64.rpm`
- **Portable build:** `PublicVideoLauncher-<version>-linux-x64.AppImage`

### How to use the app

1. Download the build for your operating system from [Releases][vot-releases]
2. Install the app or extract the archive
3. Launch `PublicVideoLauncher`
4. Select your video folder
5. Choose a publishing method in **Tunnel provider**
6. If needed, install missing helper tools directly from the app window
7. Fill in extra fields if the selected tunnel requires them
8. Start the app and get a temporary public link

### Tunnel selection guide

`PublicVideoLauncher` can expose the local video server through several tunnel providers. For most users, **Cloudflare Tunnel** is the easiest choice. The other options are useful when Cloudflare is unavailable in your network, when you need your own domain, or when you prefer another provider.

#### Cloudflare Tunnel

The easiest option for most users.

Requirements:

- installed or automatically downloaded `cloudflared`
- no Cloudflare account required
- no token required

How to start:

1. Select **Cloudflare Tunnel**
2. Leave **Tunnel auth** empty
3. If the app offers to install `cloudflared`, install it
4. Click start
5. Wait for a link like `https://...trycloudflare.com`

Notes:

- the link is temporary
- the link works only while the app is running
- the link usually changes on every new start
- if Cloudflare is blocked or unstable on your network, try another tunnel

#### Cloudflare Name

Use this option if you have your own domain in Cloudflare and want a stable hostname.

Requirements:

- Cloudflare account
- a domain added to Cloudflare
- installed `cloudflared`
- `cloudflared` access configured for your Cloudflare account

Setup:

1. Install `cloudflared` if the app has not installed it automatically
2. Log in to Cloudflare for `cloudflared` manually if needed:

```bash
cloudflared tunnel login
```

3. In the app, select **Cloudflare Name**
4. Enter the tunnel name in **Tunnel name**
5. Enter a domain or subdomain in **Hostname**, for example:

```text
video.example.com
```

6. Click start

Notes:

- uses your own domain or subdomain
- the address can stay stable
- DNS and tunnel configuration are handled through Cloudflare
- this mode is not suitable if your domain is not connected to Cloudflare

#### localhost.run

A simple SSH-based tunnel without a separate account.

Requirements:

- installed `ssh`
- network access to `localhost.run`
- no token required

How to start:

1. Select **localhost.run**
2. Leave **Tunnel auth** empty
3. Make sure the `ssh` command is available on your system
4. Click start
5. Wait for the public link in the logs

Notes:

- useful as a backup option
- usually does not require an account
- stability depends on the availability of the `localhost.run` service
- on Windows, `ssh` is usually included in modern Windows 10/11 installations

#### Tailscale Funnel

Use this option if you already use Tailscale and want to expose the local server through Funnel.

Requirements:

- installed Tailscale
- signed-in Tailscale account
- Funnel enabled in Tailscale settings
- available `tailscale` command

Setup:

1. Install Tailscale
2. Sign in to your Tailscale account
3. Enable Funnel in Tailscale settings if it is not enabled yet
4. In the app, select **Tailscale Funnel**
5. Leave **Tunnel auth** empty
6. Click start

Notes:

- the public link depends on your device name and Tailscale domain
- you may need to allow Funnel in the Tailscale admin panel
- if Tailscale is not authenticated, the tunnel will not start

#### zrok

A tunnel through zrok. It requires an account and token for the first environment enable step.

Requirements:

- installed `zrok`
- zrok account
- zrok token for first-time activation

First start:

1. Select **zrok**
2. Paste your zrok token into **Tunnel auth**
3. If the app offers to install `zrok`, install it
4. Click start
5. After activation, the app creates a public link

If zrok is already enabled on this machine:

1. Select **zrok**
2. You can leave **Tunnel auth** empty
3. Click start

Notes:

- the token is usually needed only once per machine
- if the zrok environment is not enabled, the app will ask you to fill in **Tunnel auth**
- the link is temporary and works only while the app is running

#### xTunnel

An option for xTunnel users on Windows. It usually requires a license key.

Requirements:

- `xtunnel.exe` or `xTunnel.exe`
- xTunnel license key
- Windows

Setup:

1. Download the official xTunnel archive
2. Extract `xtunnel.exe` or `xTunnel.exe`
3. Put it into `.tools/xtunnel/` or specify the path in **CLI path**
4. Paste your license key into **Tunnel auth**
5. Click start

What the app does automatically:

- registers the key if it is provided
- starts an HTTP tunnel to the local port
- if the license is busy, it can retry with a forced mode

Manual commands for testing:

```powershell
xtunnel.exe register <KEY>
xtunnel.exe http 8000
```

If the service says the license is busy:

```powershell
xtunnel.exe http 8000 --force
```

### Tunnel settings fields

- **Tunnel provider** — which tunnel to use
- **Tunnel auth** — token or key if required by the provider
- **CLI path** — manual path to the tunnel executable if the app cannot find it automatically
- **Tunnel name** — named Cloudflare tunnel name for **Cloudflare Name** mode
- **Hostname** — domain or subdomain for **Cloudflare Name** mode

If you are not sure what to choose, use **Cloudflare Tunnel**. It is the shortest path from “I have a video” to “here is the link”. Almost teleportation, minus the blue smoke.

### Platform notes

- `osx-arm64` is for Apple Silicon Macs
- `osx-x64` is for Intel Macs
- if macOS blocks the app on first launch, open it via **right click → Open**
- on Linux, use `.deb`, `.rpm`, or `AppImage` depending on your distribution
- Windows SmartScreen may warn about an unsigned app; if needed, click **More info → Run anyway**

### If the link does not open in Firefox

For some users, the temporary public link may not load correctly because of Firefox DNS settings.

What to try:

1. Open **Settings** → **Privacy & Security**
2. Find the **DNS over HTTPS** / **Secure DNS** section
3. Try either:
   - **Max Protection**
   - or temporarily **Off**
4. Choose **Cloudflare** as the provider

> This changes DNS settings only inside Firefox and does not affect the whole system.

### Important about the `.tools` folder

If the app or local publishing flow has already downloaded the portable helper tools (`caddy`, `cloudflared`, `ffmpeg`) into a `.tools` folder, you can **copy or move that folder** into another video folder. In that case, the tools do not need to be downloaded again.

## Installing the extension:

> [!WARNING]
> **Important for Tampermonkey 5.2+ (MV3) users:**
> In **Chromium**-based browsers (Chrome, Edge, Brave, Vivaldi, etc.) you must:
> 1. Open the extensions page (`chrome://extensions`) and enable **"Developer mode"** (details in [Tampermonkey documentation][devmode-enable]).
> 2. If you use **Chromium 138+**, open extension details and enable **"Allow User Scripts"**.
>
> **For Opera users:**
> 1. Use **[Violentmonkey][violentmonkey-opera]** instead of Tampermonkey.
> 2. In the extension settings, enable **"Allow access to search page results"** (Opera guide: [where to find this setting][opera-search-results-access]), otherwise the script will not work.

1. Install a userscript manager: **[Tampermonkey][tampermonkey-link]** (or [Violentmonkey][violentmonkey-opera] for Opera)
2. **[Install the script][vot-dist]**

### Install Native Extension for Chrome / Chromium

1. Open [Releases][vot-releases] and download `vot-extension-chrome-<version>.zip`
2. Open your extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Opera: `opera://extensions`
3. Enable **Developer mode**
4. Drag and drop the downloaded `.zip` file onto the extensions page

### Install Native Extension for Firefox

**Recommended:** install the extension from [Mozilla Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/vot-%D0%B7%D0%B0%D0%BA%D0%B0%D0%B4%D1%80%D0%BE%D0%B2%D1%8B%D0%B9-%D0%BF%D0%B5%D1%80%D0%B5%D0%B2%D0%BE%D0%B4-%D0%B2%D0%B8%D0%B4%D0%B5%D0%BE/).

**Alternative:** download `vot-extension-firefox-<version>.xpi` from [GitHub Releases][vot-releases] and install it through Firefox if the browser accepts the package. Updates may reach Mozilla's add-on store later than GitHub releases due to the review process.

### Safari installation

Download `vot-safari.user.zip` from [Releases][vot-releases], extract it and install both included userscripts in a compatible manager such as [Userscripts][userscripts-safari]. Do not install the regular userscript alongside the Safari variant.

**Safari limitations:** translated audio amplification above 100% and Smart Ducking are not supported. Allow audio/video autoplay if playback is blocked.

## List of features:

- Translate videos into Russian, English, or Kazakh from [supported source languages][vot-langs]
- Auto-translate videos on open
- Auto-enable subtitles on open
- Smart subtitle layout that adapts line width and text size to player dimensions
- Display AI-generated subtitles
- Display site-provided subtitles (for example, auto-translated YouTube subtitles)
- Save subtitles in `.srt`, `.vtt`, `.ass`, and `.json` formats
- Save translated audio as `.mp3`
- Separate volume sliders for original and translated audio
- Adaptive volume (Smart Ducking): duck original audio while translated speech is playing (not supported in Safari)
- Translated audio amplification up to 200% with a limiter (except Safari)
- Dedicated audio engine with playback-rate synchronization and recovery
- Persistent browser audio cache (IndexedDB) and subtitle caching
- Fork update notifications via GitHub Releases
- Interface localization in 62 languages (distinct from translation languages)
- Limit translation for videos in your native language (language can be selected in the menu)
- Link translation volume with video volume
- Limit translation from selected languages
- Hotkeys for translation and subtitles (including key combinations)
- Easy subtitle appearance customization
- Word-by-word translation directly in subtitles

### Useful links:

1. JavaScript library (vot.js): **[Link][votjs-link]**
2. Terminal version (vot-cli): **[Link][vot-cli-link]**
3. Wiki: **[Link][vot-wiki]**

## Note:

1. It is recommended to allow autoplay for audio/video to avoid runtime playback errors
2. The extension cannot translate videos longer than 4 hours (translator API limitation)
3. For stable audio-download flow, use up-to-date and supported userscript managers (for example, Tampermonkey or Violentmonkey)


### Yandex Disk and Google Drive

- **Yandex Disk:** if a video is stored inside a public folder, it is more reliable to open the **file itself** and click **Share** for that file specifically. Public links to an individual file usually work better than links to a file inside a shared public folder.
- **Translation persistence:** after a successful translation, the result is usually kept in the service cache, so repeated runs for the same video may finish faster.
- **Google Drive:** on Google Drive, translation may open through a **popup window** with the player. If your browser blocks popups, allow them for Google Drive.

### Cloud Mail.ru

Open the video and click **Share** so the media proxy can access it. Only `.mp4` videos are supported. See [release 1.11.8.30](https://github.com/Acobat12/voice-over-translation-direct/releases/tag/1.11.8.30) for details.

### Local audio cache

The optional IndexedDB cache can reuse previously translated audio without requesting a new translation. Settings include maximum size, retention period, viewing and deleting entries, clearing the cache and download progress. Cache settings are saved automatically and synchronized across sites; cached media itself remains subject to browser storage boundaries and eviction. This is separate from the translation service cache. Subtitle requests can run independently of audio translation and results can be cached.

### YouTube and additional sites

WebABR/SABR audio downloading supports chunked uploads and does not require YouTube login for downloading. If automatic source-language detection fails, select the language manually. The fork also provides a generic HTML5 fallback and optional Universal Media Proxy (UMP) for compatible sources; not every website or protected stream is supported. See [release 1.11.8.6](https://github.com/Acobat12/voice-over-translation-direct/releases/tag/1.11.8.6) and [technical overview](./HOW_IT_WORKS_RU.md) (Russian). The upstream wiki below is not an exhaustive list of fork-specific sites.

## List of supported sites:

You can find the full list of supported websites and their specific limitations in the **[wiki][vot-supported-sites]**.

### Our domains:

These domains can be set in the extension settings (only those domains that can be changed without rebuilding are listed here):

#### Proxy-server

Required for proxying requests when direct access to Yandex servers is unavailable.

- [vot-worker.toil.cc][vot-balancer] (Load balancer between proxy servers)
- [vot-worker-s1.toil.cc][vot-worker]
- [vot-worker-s2.toil.cc][vot-worker]
- [vot.deno.dev][vot-worker]
- [vot-new.toil-dump.workers.dev][vot-worker] (⚠️ doesn't work in Russia)

#### Media Proxy-server

It's necessary for proxying `.m3u8` files and correcting the translation for indirect links to `.mp4` or `.webm`(for more information in the repository)

- [media-proxy.toil.cc][media-proxy]

#### VOT-Backend

It's necessary to translate additional sites that use the `.m3u8` or `.mpd` video format.

- [vot.toil.cc][vot-backend]

#### VOT Status and Stats

Check current status and uptime of all servers here:

- [votstatus.toil.cc][vot-status]

Check proxy server usage statistics (updated every 5 minutes):

- [votstats.toil.cc][vot-stats]

## How to build an extension?

1. Install [Node.js 22+][nodejs-link] / [Bun.sh][bun-link]
2. Install dependencies:

NPM:

```bash
npm install
```

Bun:

```bash
bun install
```

3. Build targets:

   3.0. Userscript (regular build):

   ```bash
   npm run build
   ```

   3.1. Userscript (minified build):

   ```bash
   npm run build:min
   ```

   3.2. Userscript (both variants):

   ```bash
   npm run build:all
   ```

   3.3. Native Chrome/Firefox extension packages:

   ```bash
   npm run build:ext
   ```

   3.4. Development userscript build with sourcemaps:

   ```bash
   npm run build:dev
   ```

Userscript artifacts are generated in `dist/`, native extension artifacts in `dist-ext/`.

Additional Bun build commands (from the repository root):

```bash
bun run typecheck
bun run build
bun run build:chrome
bun run build:firefox
bun run build:safari
```

Safari userscripts are generated in `dist/`; Chrome ZIP and Firefox XPI packages are generated in `dist-ext/`.

## Customization of appearance:

The extension supports appearance customization via Stylus, Stylish, and similar tools.

Example style override:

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

## Tested browsers and loaders

This list is updated infrequently but is usually still relevant.

The extension has been tested in the following browsers:

| Status | Browser                   | Min. Browser Version | Platform                | Extension                                                                                   |
| ------ | ------------------------- | -------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| ✅     | Firefox Developer Edition | v106                 | Windows                 | Tampermonkey (MV2), FireMonkey, Violentmonkey, Greasemonkey                                  |
| ✅     | Firefox                   | v116.0.2             | Windows, Linux, Android | Tampermonkey (MV2), Violentmonkey                                                            |
| ✅     | Firefox Nightly           | v118.0a1             | Windows, Android        | Tampermonkey (MV2)                                                                          |
| ✅     | LibreWolf                 | v100.0.2-1           | Windows                 | Tampermonkey (MV2)                                                                          |
| ✅     | Brave                     | v1.46                | Windows                 | Tampermonkey (MV2)                                                                          |
| ✅     | MS Edge                   | v106.0.1370.34       | Windows, Linux          | Tampermonkey (MV2)                                                                          |
| ✅     | Cent Browser              | v4.3.9.248           | Windows                 | Tampermonkey (MV2)                                                                          |
| ✅     | Cent Browser Beta         | v5.0.1002.182        | Windows                 | Tampermonkey (MV2)                                                                          |
| ✅     | Google Chrome             | v106                 | Windows, MacOS, Linux   | Tampermonkey (MV2), Tampermonkey (MV3), Violentmonkey, User Javascript and CSS |
| ✅     | Opera GX (LVL4)           | core91               | Windows                 | Violentmonkey                                                                               |
| ✅     | Opera GX (LVL5)           | core109              | Windows                 | Violentmonkey                                                                               |
| ✅     | Opera                     | v92.0.4561.43        | Windows                 | Violentmonkey                                                                               |
| ✅     | Vivaldi                   | 5.7.2921.63          | Windows, Linux          | Tampermonkey (MV2)                                                                          |
| ✅     | Safari                    | v15.6.1              | MacOS, iOS              | Userscripts, Tampermonkey                                                                   |
| ✅     | Kiwi Browser              | v116.0.5845.61       | Android                 | Tampermonkey (MV2)                                                                          |
| ✅     | Yandex Browser            | v24.4                | Windows                 | Tampermonkey (MV2), Tampermonkey (MV3)                                                     |
| ✅     | Arc                       | v1.6.1               | Windows                 | Tampermonkey (MV3)                                                                          |
| ✅     | Incognition               | v4.1.1.0 (v125)      | Windows                 | Tampermonkey (MV3), Tampermonkey (MV2)                                                     |

Min. browser version is the lowest version where the extension was tested. This does not guarantee behavior on older versions. Please note that we **do not** support or fix issues in outdated browsers.

To activate the script in Tampermonkey (MV3), you must [enable "Developer Mode"][devmode-enable].

Tested in the following userscript manager extensions:

| Status                    | Browser | Extension                                       |
| ------------------------- | ------- | ----------------------------------------------- |
| ✅                        | Any     | [Tampermonkey Legacy (MV2)][tampermonkey-link]  |
| ✅                        | Opera   | [Violentmonkey][violentmonkey-opera]           |
| ✅                        | Chrome  | [Tampermonkey (MV3)][tampermonkey-link]        |
| ⚠️¹                       | Safari  | [Userscripts][userscripts-safari]              |
| ✅                        | Any     | [Violentmonkey][violetmonkey-link]             |
| ❔                        | Any     | [AdGuard Userscripts][adguard-userscripts]     |
| [Install guide][firemonkey-how-to] | Firefox | [Firemonkey][firemonkey-link]                  |
| ✅                        | Firefox | [Greasemonkey][greasemonkey-link]              |
| [Install guide][user-js-and-css-how-to]¹ | Any     | [User Javascript and CSS][user-js-and-css-link] |

¹ - Works in proxy mode, disabling the "Use audio download" feature may cause issues with newly requested translations.

## Contributing

Please refer to the [contributing guide](./CONTRIBUTING.md).

![example btn](./img/example_en.png "btn")
![popup](images/popup.png)
>
 Based on [sodapng/voice-over-translation](https://github.com/sodapng/voice-over-translation) project (license MIT)

This is an independent fork of [ilyhalight/voice-over-translation](https://github.com/ilyhalight/voice-over-translation). See the [release history](./changelog.md). The separate Android application is maintained at [VOTandTube](https://github.com/Acobat12/VOTandTube).
