# Running Arca in Docker

The app ships with a `Dockerfile` (two stages: `node:26-slim` builds, distroless Node 26
runs) and a `docker-compose.yml` that wires up the one thing that has to survive container
recreation: the `/data` folder, which holds the database, the uploads and the backups.

Most people do not build the image themselves: `damianeickhoff/arca:latest` on Docker
Hub (mirrored to `ghcr.io/damianeickhoff/arca`) is what the user guide installs. This file
is for building from source.

## Prerequisites

- Docker Engine with the Compose plugin (`docker compose version` should work).
  On Unraid/Synology-style NAS setups, any Docker Compose-capable UI works too.

## First run

```bash
git clone https://github.com/damianeickhoff/Arca.git
cd Arca
mkdir -p data && sudo chown 1000:1000 data
docker compose up -d --build
```

The app runs as user 1000, so the `./data` folder next to `docker-compose.yml` has to
belong to it; Docker would create the folder as root, and Arca then stops with a message
that says so. This builds the image and starts the app on <http://localhost:3000>. On first boot (no `finance.db` yet)
Arca creates and seeds a fresh database and shows the onboarding flow.

## How the image is built

- The builder stage installs every dependency and runs `next build` with
  `output: "standalone"` (`next.config.ts`), so Next.js traces the files the server
  really needs into `.next/standalone`.
- The runner stage copies only that: the traced `node_modules` (a few tens of MB, as its
  own layer so an update reuses it when the dependencies did not change), `server.js`,
  the build output, `public/` and `CHANGELOG.md` (Settings › About reads it). No full
  `node_modules`, no `src/`, no build cache.
- The runner's base is `gcr.io/distroless/nodejs26-debian13`, pinned by digest: Node and the
  libraries it needs, without a shell, coreutils or a package manager. To update it, read the
  digest of its `latest` tag and keep the Node major and the Debian version of the builder.
- The app runs as uid and gid 1000 and writes only to `/data` and
  `/app/.next/cache`. The rest can be read-only: `--read-only --tmpfs /tmp
  --tmpfs /app/.next/cache:uid=1000,gid=1000`.
- `docker-entrypoint.mjs` sets `DB_PATH`, checks that its folder exists and can be written
  to, and loads `server.js` in the same process, so `docker stop` reaches the server
  directly. Schema creation, migrations and the pre-update backup happen inside
  the app on start (`src/db/index.ts`, `src/instrumentation.ts`).

## Where your data lives

Everything persistent is bind-mounted from `./data` on the host to `/data` in the
container:

- `./data/finance.db` (+ `-wal`/`-shm`) — the SQLite database.
- `./data/brand-icons/`, `avatars/`, `receipts/`, `debt-documents/` — uploads.
- `./data/backups/` — the copies Arca makes before the first start on a new version
  (the newest five are kept) and the manual backups from Settings › Data health.
- `./data/.arca-version` — the version that last ran, so the next start knows whether to
  back up first.

Nothing else needs to persist. Back up by copying the `./data` folder, or download a
backup from Settings › Data health.

## Updating to a new version

```bash
git pull
docker compose up -d --build
```

Coming from an older image, which ran as root? Give the folder to the new user
once, with the container stopped: `sudo chown -R 1000:1000 data`.

The container recreates on the new image; `./data` is untouched. Arca backs the database
up to `./data/backups/`, then applies any new tables and columns by itself.

## Configuration

Set these via the `environment:` block in `docker-compose.yml`:

| Variable        | Default              | Purpose                                                                 |
| --------------- | --------------------- | ------------------------------------------------------------------------ |
| `DB_PATH`       | `/data/finance.db`    | Where the SQLite file lives. Its folder is the data dir (uploads, backups). |
| `COOKIE_SECURE` | `false`               | Set to `true` only if a reverse proxy in front of the container terminates TLS. Leave `false` for plain-HTTP/LAN access, otherwise login sessions won't work. |
| `PORT`          | `3000`                | The port the server listens on inside the container. |
| `ALLOW_OPEN_SIGNUP` | unset             | `true` reopens the sign-up page after the first user (normally new people join by invite link). |
| `ARCA_EXTRA_CATEGORIES` | unset         | Categories of your own, added once each to a new or an existing database; see below. |

### Sign-in with an OIDC provider (Pocket ID)

Optional. With these variables set, Arca also offers sign-in through any spec-compliant
OpenID Connect provider, Pocket ID in particular (authorization code flow with PKCE
`S256`). The four required variables all have to be set and non-empty; if any of them is
missing or empty, the OIDC sign-in stays disabled and only the local password login works.

Required:

| Variable            | Purpose                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`       | Issuer URL of the provider, e.g. `https://id.konnection.stream`. Must be `https`, except for loopback addresses.      |
| `OIDC_CLIENT_ID`    | Client ID of the client you registered for Arca in the provider.                                                  |
| `OIDC_CLIENT_SECRET`| Client secret of that same client.                                                                                |
| `OIDC_PUBLIC_URL`   | Public URL Arca is reached at. The redirect URI is `${OIDC_PUBLIC_URL}/api/auth/oidc/callback`, so it has to be the URL users actually open. |

Optional:

| Variable            | Default     | Purpose                                                                                                          |
| ------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `OIDC_DISPLAY_NAME` | `Pocket ID` | Name shown on the sign-in button.                                                                                 |
| `OIDC_ALLOWED_GROUP`| unset       | Only accounts in that group may sign in. The group is read from the ID token, or from the userinfo endpoint when the token carries none. |

Register the redirect URI above with the provider before enabling this. The second factor
comes from the provider in that case: Pocket ID asks for its own passkey. Arca's local
TOTP only applies to the password sign-in.

### Your own categories

`ARCA_EXTRA_CATEGORIES` is a JSON array. Each entry has a `name`, the `group` it goes in
(made when there is none by that name) and a `budgetPart`: `needs`, `commitments`, `wants`
or `savings`:

```yaml
- 'ARCA_EXTRA_CATEGORIES=[{"name":"Aunt Example","group":"Family support","budgetPart":"needs"},{"name":"Money for Robin","group":"Personal money","budgetPart":"wants"}]'
```

Every entry is added one time. Rename, move or delete it in the app afterwards and it
stays that way; a category you already have under that name is left alone. With the
variable set, new installs and updates leave out the default **Personal money 1** and
**2**. They stay if they were added before you set it. **Reset to defaults** adds the
whole list again.

Change the published port by editing the `ports:` mapping, e.g. `"8080:3000"` to expose
the app on port 8080 instead.

## Useful commands

```bash
docker compose logs -f arca   # tail app logs
docker compose down             # stop (keeps ./data)
docker compose up -d            # start again without rebuilding
```

## Troubleshooting

The image has no shell, so `docker exec -it arca sh` does not work. Node does, for a look
at the files or the database:

```bash
docker exec arca node -p "fs.readdirSync('/data')"
docker exec arca node -p "new (require('node:sqlite').DatabaseSync)('/data/finance.db', { readOnly: true }).prepare('PRAGMA integrity_check').get()"
```

For a shell, run the `:debug` image of the same base, which adds busybox, inside the
container's process and network namespaces. Arca's own files are under `/proc/1/root`:

```bash
docker run --rm -it --user 1000:1000 --pid container:arca --network container:arca \
  --entrypoint sh gcr.io/distroless/nodejs26-debian13:debug
```

When Arca does not start at all, build a copy with that base instead: add `:debug` to the
runner's `FROM` line in place of the digest, build it under another tag, and start it with
`--entrypoint sh`. Never deploy that copy.
