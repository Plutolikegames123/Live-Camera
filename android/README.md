# MonoCam Android Apps (`:camera` and `:viewer`)

This folder contains two separate native Android modules configured for minimal APK size (`isMinifyEnabled = true`, `isShrinkResources = true`, ABI splits):

- `:camera` (`com.monocam.camera`) — Minimal Camera phone app with QR pairing, Authorize/Deny flow, `CONNECTED` 3-2-1 countdown, Foreground Camera Service (`FOREGROUND_SERVICE_TYPE_CAMERA`), local Wi-Fi NSD registration, and WebRTC streaming.
- `:viewer` (`com.monocam.viewer`) — Minimal Viewer phone app with `ONLINE`, `WI-FI / HOTSPOT`, and `BLUETOOTH` modes, 6-digit ID / QR scanning, live video controls (`Photo`, `Flip`, `Zoom +`, `Zoom -`, `Fullscreen`, `Save`, `Disconnect`), and local/optional Google Drive saving.

## Building the APK Files

### Option A — Automatic Cloud Build via GitHub Actions (No PC / Android Studio Needed)
Push this repository to GitHub (`main` branch). The workflow `.github/workflows/build-apks.yml` automatically compiles, signs, and places both APKs into `public/downloads/camera-release.apk` and `public/downloads/viewer-release.apk` so the main website downloads them directly when clicked.

### Option B — Local Build (Requires Android Studio / Android SDK 34 + JDK 17)

```bash
cd android
gradle :camera:assembleRelease :viewer:assembleRelease
```

Copy and sign the resulting APKs into `public/downloads/` so the main download website serves them automatically with progress:

- `public/downloads/camera-release.apk`
- `public/downloads/viewer-release.apk`

## Online Signaling Server

Online mode connects both APKs to the WebSocket signaling server (`server.ts`) at `wss://<YOUR_APP_HOST>/ws` with Google STUN (`stun.l.google.com:19302`) and optional TURN credentials for strict symmetric NATs.

## Screen-Off Streaming Note (Android)

Android 11+ restricts background camera access unless an active `ForegroundService` with `foregroundServiceType="camera"` and a visible notification is running while the Activity was started in the foreground. Some OEM battery-optimization layers (e.g. aggressive Doze/MIUI/OneUI kills) may still pause background camera capture when the user manually presses the hardware power button; keeping the screen dimmed/black with `FLAG_KEEP_SCREEN_ON` cleared or `WakeLock` + Foreground Service gives the most reliable OS-supported operation without bypassing Android privacy indicators.
