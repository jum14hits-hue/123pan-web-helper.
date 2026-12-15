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
| 123Pan | Experimental list API and download URL request | The upstream API may change or return HTML/404; password, quota, permissions and Etag requirements still apply. |
| Google Drive | Public single-file download URL | Does not list folders or bypass access/confirmation restrictions. |
| Dropbox | Converts public share URL to download mode | Requires a valid public share. |
| OneDrive | Uses the public share content endpoint | Requires a valid public share; tenant restrictions may block it. |
| Box | Adds the public download parameter | Requires a valid public share. |
| HTTPS direct URL | Opens the supplied HTTPS URL | The URL must itself be a valid downloadable resource. |
| MEGA, Quark, Aliyun, Baidu, Lanzou, UC, Tianyi, Weiyun, PikPak, 115, Xunlei, MediaFire, pCloud, TeraBox, Yandex | Provider detection only | No automatic resolver is implemented yet. |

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
