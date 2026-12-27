# ChaturaDarshan TV Wrapper (Fire TV Stick & Android TV)

This is a minimal **Android WebView wrapper APK** that launches your self-hosted ChaturaDarshan server in full-screen landscape mode with Leanback TV support.

## Features
- Prompts once for your LAN server URL (e.g. `http://192.168.1.10:8080`) and remembers it.
- Preserves session & trusted-device cookies so **4-digit PIN quick relogin** works cleanly with a TV remote.
- Maps the remote **Back** button to browser history and the **Menu** button to change the server URL anytime.

## Build the APK
1. Open `tv-app/` in **Android Studio** (or install Android SDK Command-Line Tools).
2. Run **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
3. Sideload `app-debug.apk` to your Fire TV Stick or Android TV:
   ```bash
   adb connect <TV_IP>:5555
   adb install -r app/build/outputs/apk/debug/app-debug.apk
   ```
