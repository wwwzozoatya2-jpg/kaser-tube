# Kaser Tube

Android YouTube app, Rust core (Tauri 2) + webview UI. Package: `com.kaser.tube`.

## v0.1
- Trending (per region) + search with paging, via the official YouTube Data API v3.
- Player is the official YouTube iframe embed. No downloading, no ads touched.
- Swipe gestures on the player: right edge = volume, left edge = brightness, tap edge = play/pause.
- Watch history saved on the device only.
- API key: enter your own YouTube Data API v3 key in Settings. Nothing is baked into the APK.

## Build
`.github/workflows/release.yml` (workflow_dispatch, input `tag` like `v0.1.0`).
Secrets: `TUBE_KEYSTORE_B64`, `TUBE_KEYSTORE_PASSWORD`. Asset: `KaserTube-Android-arm64.apk`.

## Later
- v0.2: Google sign-in (subscriptions, playlists, likes).
- v0.3: channels, comments, Linux AppImage.
