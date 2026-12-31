# senvmanager

Host `.env` files and pull them from any website that has the access token.

No dependencies. It uses Node.js (22.5 or newer) and its built-in SQLite.

## Run

```bash
npm start
```

Open http://127.0.0.1:3000.

Environment variables:

- `PORT` — port to listen on (default `3000`).
- `HOST` — address to bind (default `127.0.0.1`).
- `DATA_DIR` — folder for the database file (default `./data`).

## Use the web page

1. Drop a `.env` file, choose one, or paste `KEY=VALUE` lines.
2. Optionally add a name and allowed website origins.
3. Click **Upload & host**.
4. Copy the **Env ID** and **Access token**. The token is shown one time only.
5. Open **Manage an existing env** later with the ID and token to update or delete the env.

## Pull an env from a website

JSON response (`vars` is an object):

```js
const res = await fetch("http://127.0.0.1:3000/api/envs/<id>/pull", {
  headers: { Authorization: "Bearer <token>" }
});
const { vars } = await res.json();
console.log(vars.MY_KEY);
```

Raw `.env` text:

```js
const res = await fetch("http://127.0.0.1:3000/api/envs/<id>/pull?format=env", {
  headers: { Authorization: "Bearer <token>" }
});
const envText = await res.text();
```

The token can also go in the `X-API-Key` header, or in `?token=<token>` / `?key=<token>`.
Cross-origin requests are allowed, so other websites can fetch the env.
If you set allowed origins, the server only allows those origins.

## API

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| POST | `/api/envs` | none | Create an env. Body: `{ name?, content, allowedOrigins? }`. Returns the token one time. |
| GET | `/api/envs/:id/pull` | token | Pull values. `?format=env` returns raw text. |
| GET | `/api/envs/:id` | token | Env details (key names, origins, dates). |
| PUT | `/api/envs/:id` | token | Update `content`, `name`, or `allowedOrigins`. |
| DELETE | `/api/envs/:id` | token | Delete the env. |
| GET | `/api/health` | none | Health check. |

The server stores only a SHA-256 hash of each token, not the token itself.
Env values are stored as plain text in `data/senvmanager.db`.
