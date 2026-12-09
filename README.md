# Kaser Tube

Android YouTube app, Rust core (Tauri 2) + webview UI. Package: `com.kaser.tube`.

## v0.1
- Trending (per region) + search with paging, via the official YouTube Data API v3.
- Player is the official YouTube iframe embed. No downloading, no ads touched.
- Swipe gestures on the player: right edge = volume, left edge = brightness, tap edge = play/pause.
- Watch history saved on the device only.
- API key: enter your own YouTube Data API v3 key in Settings. Nothing is baked into the APK.

## v0.2 (local, on device)
- Watch history with a timestamp and a resume position. The player reports its position through the
  iframe API every few seconds; reopening a video continues where it stopped.
- "كمّل مشاهدة" row on the home tab, and a progress bar on every history row.
- Search history: recent searches as chips, tap to run again, remove one or clear all.
- "لك" tab: suggestions ranked from this device's own history. The taste profile is channel and
  keyword weights with recency, computed in the app. Candidates come from the newest uploads of the
  channels you watch most (uploads playlist, a couple of quota units), never from a 100-unit search.
  Nothing leaves the device.
- Google Takeout import: pick `watch-history.json` and/or `search-history.json` from your own
  Takeout (YouTube and YouTube Music, format JSON). Ads are dropped (`details: From Google Ads`),
  the video id comes from `titleUrl`, the channel from `subtitles`, the time from `time`. Imported
  views merge into the local history, keeping any resume position already recorded.
- Account section: stores an Android OAuth client id for the official sign-in that comes in v0.3.
  No secret is involved or stored.

## v0.3
- One-tap Google sign-in on Android through Google Play Services (Credential Manager + AuthorizationClient).
  No browser redirect, no paste, no client secret stored in the app.
- Needs two OAuth clients in the same Google Cloud project: an Android client (package `com.kaser.tube`
  plus the signing SHA-1, used by Google to verify the app) and a Web application client, whose ID is the
  one typed into Settings. Only the Web client ID goes to the SDK; passing the Android one fails with a
  cancelled sign-in.
- Access tokens only. The app asks the SDK for a fresh token when one is close to expiring instead of
  keeping a refresh token on the device.
- With sign-in: the "Kaser Tube History" private playlist sync, likes and subscribe act on the signed-in
  account through the official YouTube Data API.

## Build
`.github/workflows/release.yml` (workflow_dispatch, input `tag` like `v0.2.0`).
Secrets: `TUBE_KEYSTORE_B64`, `TUBE_KEYSTORE_PASSWORD`. Asset: `KaserTube-Android-arm64.apk`.

## Later
- v0.3: Google sign-in (subscriptions, playlists, likes, comments) through the official API.
- v0.4: channels, Linux AppImage.
