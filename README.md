# MultiCloud Web Helper

A mobile-first Vietnamese web helper for inspecting public cloud share links and preparing downloads where the provider supports a public-link flow.

## Deploy on Render

1. Connect this GitHub repository to Render.
2. Create or update a Node Web Service using the repository root.
3. Build command: `npm install`
4. Start command: `npm start`
5. Health check path: `/health`
6. Use Node.js 20 or newer.

The existing `render.yaml` can be used as a Blueprint.

## Current support

| Provider | Current behavior | Important limits |
| --- | --- | --- |
| 123Pan | Experimental share listing, download URL request and ZIP | The upstream API may change or return HTML/404; share password, quota, permissions and Etag requirements still apply. |\n| Tianyi Cloud (天翼云盘) | Experimental public-share listing, direct URL when included by the share API, and ZIP | Uses public share endpoints only. A login/authentication URL is not a share link. Some shares may require an access code or may not expose a public download URL. |
| Google Drive | Public single-file download URL | Does not list folders or bypass access/confirmation restrictions. |
| Dropbox | Converts public share URL to download mode | Requires a valid public share. |
| OneDrive | Uses the public share content endpoint | Requires a valid public share; tenant restrictions may block it. |
| Box | Adds the public download parameter | Requires a valid public share. |
| HTTPS direct URL | Opens the supplied HTTPS URL | The URL must itself be a valid downloadable resource. |
| MEGA, Quark, Aliyun, Baidu, Lanzou, UC, Weiyun, PikPak, 115, Xunlei, MediaFire, pCloud, TeraBox, Yandex | Provider detection only | No automatic resolver is implemented yet. |

## API

- `GET /health` — service health and version.
- `GET /api/providers` — supported and detected providers.
- `POST /api/inspect` — inspect a URL and determine its provider.
- `POST /api/list` — experimental 123Pan share listing.
- `POST /api/download` — prepare a public download URL where supported.

JSON request body example:

```json
{ "url": "https://example.com/public-share" }
```

## Security and limitations

- Only HTTPS links are accepted.
- The server does not ask for cloud-account passwords, OTPs, cookies or access tokens.
- It does not bypass sign-in, CAPTCHA, quotas, private-share permissions or provider restrictions.
- Provider URL patterns can change. A generated URL is not proof that the provider will authorize the download.
- Folder listing is not implemented for Google Drive, Dropbox, OneDrive or Box.
- A successful health check confirms that the app is running; it does not guarantee that every upstream cloud provider is available.

## Local run

```sh
npm install
npm start
``

Then open `http://localhost:10000`.


## Optional AI diagnostics (FreeLLMAPI)

The app can use a self-hosted FreeLLMAPI OpenAI-compatible endpoint to explain provider errors. It is diagnostic only: it cannot override provider permissions, quotas, CAPTCHA or share limits such as 123Pan error 5112.

Set these environment variables in the Render service (Environment):

- `FREELLMAPI_BASE_URL`: the base URL of your running FreeLLMAPI server, for example `https://your-freellmapi-service.onrender.com` (the app adds `/v1/chat/completions`).
- `FREELLMAPI_API_KEY`: your FreeLLMAPI unified API key. Keep it in Render Environment only; never commit it to GitHub or put it in browser code.
- `FREELLMAPI_MODEL`: optional model/router name; defaults to `auto:fast`.

The UI shows the AI diagnosis control only when both URL and key are configured. Only the provider name, error code, and short error message are sent to the AI service; share URLs, share passwords, cookies and account credentials are not sent.

- `GET /api/ai/status` — reports whether AI is configured (never returns the key).
- `POST /api/ai/diagnose` — returns a Vietnamese diagnosis for a provider error.


### Tianyi Cloud public shares

- Accepted share forms: `https://cloud.189.cn/t/<share-code>` and `https://cloud.189.cn/web/share?code=<share-code>`.
- If the share requires an access code, add it as `?pwd=CODE` (or `&pwd=CODE`) to the share URL.
- The `open.e.189.cn` login URL is not a share URL and its signed query parameters must not be committed or stored.
- Listing and ZIP support depend on the public share API returning usable file metadata and public download URLs. The app does not collect account cookies, OTPs or passwords, and does not bypass access restrictions.
