# Configuration

Slipstream has two layers of configuration:

- **Environment variables** for what the server needs before it starts: where data lives, which
  port it listens on, how people reach it, which proxies to trust. They are read once at startup
  (`apps/server/src/config.ts`).
- **Everything else in the web app** (sources, channels, recording defaults, users, quality,
  storage), stored in the database.

## Docker

The image is published as `ghcr.io/zernico/slipstream` for `linux/amd64` and `linux/arm64`:
`latest` is the newest release, `X.Y.Z` an exact release, `X.Y` the newest patch of a minor
version, `edge` the main branch and `sha-<commit>` one commit of it. The system page shows the
version the image was built as (an `edge` build reads like `0.1.0-edge+1a2b3c4`).

The image (`Dockerfile`) is `node:26-slim` with jellyfin-ffmpeg 8 (Jellyfin's ffmpeg build, with
GPU drivers; see [Hardware acceleration](#hardware-acceleration)) pinned by version and
checksum, and `tini` as PID 1 so ffmpeg processes are reaped. It runs as the non-root `node`
user (uid 1000) and has a healthcheck on `GET /api/health`. Upgrading ffmpeg is a deliberate
change to the image; the server's startup self-check tests the ffmpeg it finds and reports
problems on the system page.

`docker-compose.yml` at the repository root is the reference setup:

```sh
docker compose up -d                  # server and web app on http://localhost:8080
docker compose --profile demo up -d   # plus a fake IPTV source at http://fake-source:8090
```

It runs the published image; the fake source is part of it. To run a checkout instead, swap the
`image:` line for the commented `build:` lines in the file and add `--build`.

The first start opens the setup wizard, which creates the admin account. There are no default
credentials.

### Volumes

| Path          | What                                                                                          | Where to put it                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/config`     | The SQLite database, automatic backups taken before each migration (`backups/`), `secret.key` | A real local disk. **Never a FUSE or network share** (on Unraid: `/mnt/cache/appdata/...`, not `/mnt/user/...`); SQLite corrupts there |
| `/cache`      | Live TV buffers (pause and rewind), recordings while they run, picture conversions, frames    | Fast local storage, e.g. an SSD (on Unraid: `/mnt/cache/appdata/slipstream/cache`)                                                     |
| `/recordings` | Finished recordings, one `.ts` file each, in the library's folders                            | Anywhere with space; a slower array is fine. A Plex or Jellyfin library can point here                                                 |

As a rough guide, a 6–8 Mbit/s channel takes 3–4 GB per hour of recording.

**How much the cache holds** follows the time limits, not a size: each channel being watched
keeps up to its rewind window (4 hours by default), and a channel nobody watches any more keeps
its kept buffer (1 hour by default, Settings › Recording › Live TV). A running recording stays in
the cache until it ends; within a minute after that its file is written to `/recordings` and the
cache lets it go. Below the free-space floor (`SLIPSTREAM_FREE_SPACE_FLOOR_GB`, measured on the
cache), kept buffers go first, then rewind windows shrink. Running recordings are never cut.

**Recording files** are named like the recording's place in the library ("Collections &
shows"), e.g. `Formel 1/2026/Qualifying - GP Katar.ts`; a second recording with the same name
gets ` (2)`. They are plain MPEG-TS, the stream as broadcast, nothing converted. Deleting a
recording in Slipstream deletes its file.

**Upgrading from a single `/data` volume:** keep `/data` mounted where it was and add `/cache`
and `/recordings`. Recordings made before get their files on the first start (this takes a
while for a large library, the server keeps working meanwhile); new captures go to `/cache`.
Once `/data` holds no more `.ts` files (old buffers and the copies of filed recordings are
deleted by the usual cleanup, within a day), remove that volume.

### Hardware acceleration

Slipstream detects hardware encoders (NVIDIA NVENC, Intel Quick Sync, VAAPI) at startup with a
short test encode each and shows the result in Settings. The image ships
[jellyfin-ffmpeg](https://github.com/jellyfin/jellyfin-ffmpeg), which loads the GPU drivers
(it bundles the Intel media driver); the container only needs to see the GPU. Without it,
Slipstream falls back to software and says so.

**Intel and AMD (VAAPI, Quick Sync).** Pass `/dev/dri` through and add the group that owns the
render node, so the container's user may open it. Find the group id on the host:

```sh
stat -c %g /dev/dri/renderD128
```

```yaml
services:
  slipstream:
    devices:
      - /dev/dri:/dev/dri
    group_add:
      - "18" # the number printed above
```

With `docker run`: `--device /dev/dri --group-add 18`. Use the number, not a group name: names
inside the container need not match the host's.

**NVIDIA (NVENC).** Install the NVIDIA Container Toolkit on the host, then:

```yaml
services:
  slipstream:
    runtime: nvidia
    environment:
      NVIDIA_VISIBLE_DEVICES: all
      NVIDIA_DRIVER_CAPABILITIES: compute,video,utility
```

With `docker run`: `--runtime nvidia -e NVIDIA_VISIBLE_DEVICES=all` and
`-e NVIDIA_DRIVER_CAPABILITIES=compute,video,utility` (or `--gpus all` with the same
capabilities).

To check by hand, `docker exec <container> vainfo` lists what the Intel or AMD driver offers.

## Environment variables

The image sets the paths and ffmpeg locations for you; the defaults in brackets are the image's
where they differ from running the server directly.

| Variable                         | Default                                                | What it does                                                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SLIPSTREAM_TIME_ZONE`           | the host's zone [`UTC`]                                | The server's IANA time zone, e.g. `Europe/Berlin`. Weekdays in series recordings and dates in library folders are read in it. **Set it in Docker.**                                                               |
| `SLIPSTREAM_PUBLIC_URL`          | unset                                                  | How people reach Slipstream, e.g. `https://tv.example.com` (an optional path prefix is allowed, no trailing slash). Used for links (invites, TV sign-in, mDNS). `https://` makes cookies `Secure`                 |
| `SLIPSTREAM_TRUSTED_PROXIES`     | empty (trust nobody)                                   | Comma-separated addresses or CIDR ranges whose `X-Forwarded-*` headers are believed, e.g. `172.16.0.0/12`. See [Reverse proxy](#reverse-proxy)                                                                    |
| `SLIPSTREAM_HOST`                | `0.0.0.0`                                              | Address the HTTP server binds to                                                                                                                                                                                  |
| `SLIPSTREAM_PORT`                | `8080`                                                 | Port for the web app, API and HLS                                                                                                                                                                                 |
| `SLIPSTREAM_CONFIG_DIR`          | `.data/config` [`/config`]                             | Database, its backups and `secret.key`                                                                                                                                                                            |
| `SLIPSTREAM_CACHE_DIR`           | `.data/cache` [`/cache`]                               | Live TV buffers, recordings while they run, picture conversions and frames. Older setups' `SLIPSTREAM_DATA_DIR` counts as this when it is unset                                                                   |
| `SLIPSTREAM_RECORDINGS_DIR`      | `.data/recordings` [`/recordings`]                     | Finished recordings, one `.ts` file each                                                                                                                                                                          |
| `SLIPSTREAM_WEB_DIR`             | unset: API only [`/app/apps/web/dist`]                 | A built web app to serve, with fallback to `index.html` for client-side routes                                                                                                                                    |
| `SLIPSTREAM_FFMPEG`              | `ffmpeg` on `PATH` [`/usr/lib/jellyfin-ffmpeg/ffmpeg`] | ffmpeg for captures, the self-check and hardware detection                                                                                                                                                        |
| `SLIPSTREAM_FFPROBE`             | next to `SLIPSTREAM_FFMPEG`, else `ffprobe`            | ffprobe for stream information                                                                                                                                                                                    |
| `SLIPSTREAM_FREE_SPACE_FLOOR_GB` | `20`                                                   | Free space to keep on the cache. Below it, live TV buffers shrink first, then retention runs early. Running recordings are never cut                                                                              |
| `SLIPSTREAM_MDNS`                | `true` [`false`]                                       | Announce `_slipstream._tcp` on the local network so the Android app finds the server. In Docker this only works with host networking; see [Finding the server on the network](#finding-the-server-on-the-network) |
| `SLIPSTREAM_STARTUP_CHECKS`      | `true`                                                 | Run the ffmpeg self-check and hardware encoder detection in the background at startup                                                                                                                             |

## Finding the server on the network

The Android app's sign-in screen lists Slipstream servers it finds over mDNS / DNS-SD
(`_slipstream._tcp`). When the announcement carries a `url` TXT record, the app connects to that
address (your `SLIPSTREAM_PUBLIC_URL`) instead of the LAN address it was found at.

A container on Docker's default bridge network cannot send multicast onto your LAN, so the image
keeps the announcement off. Either run the container with host networking and
`SLIPSTREAM_MDNS=true`, or let the host announce it. Most NAS systems (Unraid, Synology,
TrueNAS) already run avahi; put this in `/etc/avahi/services/slipstream.service` with your
published port and public URL:

```xml
<?xml version="1.0" standalone="no"?>
<!DOCTYPE service-group SYSTEM "avahi-service.dtd">
<service-group>
  <name replace-wildcards="yes">Slipstream (%h)</name>
  <service>
    <type>_slipstream._tcp</type>
    <port>8080</port>
    <txt-record>url=https://tv.example.com</txt-record>
  </service>
</service-group>
```

Without a `url` record the app connects to the announcing host at that port over plain http.
On Unraid `/etc` lives in memory: write the file from a script that `/boot/config/go` runs.

## Reverse proxy

Slipstream can sit behind any reverse proxy (Caddy, Traefik, nginx, ...). Set two variables:

- `SLIPSTREAM_PUBLIC_URL` to the address people use, e.g. `https://tv.example.com`. Links the
  server hands out (guest invites, TV sign-in) point there; without it they point at
  `http://localhost:<port>`, and the server warns at startup.
- `SLIPSTREAM_TRUSTED_PROXIES` to the proxy's address or network, e.g. `172.16.0.0/12` for a proxy
  on a Docker network. Slipstream then reads the client address from `X-Forwarded-For`, so
  sign-in rate limits and "home or away" see real clients. Without it every request seems to come
  from the proxy, and one person guessing passwords slows down sign-in for everyone. The server
  logs a warning when `SLIPSTREAM_PUBLIC_URL` is `https` and no proxy is trusted.

The proxy must not buffer responses on `/api/events` (server-sent events) and should allow long
requests for HLS playback.

## Backups

Back up `/config`. It holds:

- the SQLite database (WAL mode; the server also takes a `VACUUM INTO` copy into
  `/config/backups` before every migration), and
- `secret.key`, which seals source credentials and secret headers (AES-256-GCM) and signs playlist
  links and CSRF tokens.

Keep the two together: a restored database without its `secret.key` cannot read stored source
credentials. `secret.key` is as sensitive as the credentials it protects; the server creates both
readable by its own user only.

`/data` holds the recordings themselves. Back it up if you want to keep them; losing it loses
recordings but nothing else.

## Development

`pnpm dev` uses the same variables, set per checkout by `scripts/dev-state.ts`: loopback only, a
port derived from the checkout's path, data in `.data/dev`, and mDNS off unless you pass `--lan`.
