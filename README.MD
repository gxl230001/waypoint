# Waypoint

A navigation app for blind and low-vision users, built with Expo and FastAPI.

- **User view:** navigation, voice commands, and SOS with a countdown when a fall is detected
- **Demo view:** system status, map, saved routes, test tools and settings
- **Voice commands:** start navigation, stop, repeat, status, settings, user view, help, help me
- **Cancel SOS:** say "I am okay" or tap **I'm OK** (SOS shows a demo call screen)

## Setup

You need Node.js, Python 3.11 to 3.13, and **Expo Go** on your iPhone. Use the same Wi-Fi for the iPhone and computer.

**Terminal 1: backend**

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m fastapi dev main.py --host 0.0.0.0 --port 8000
```

**Terminal 2: app**

```bash
cd apps/mobile
npm install
echo "EXPO_PUBLIC_API_URL=http://$(ipconfig getifaddr en0):8000" > .env
npx expo start --go --lan
```

Scan the QR code with your iPhone camera.

**Next time,** skip the `venv`, `pip install`, `npm install` and `echo` lines. Run `echo` again if your IP address changes.

Voice input does not work in Expo Go. To test commands there, tap **Demo view → Show Voice Test Box**.

## Voice input with Xcode

1. Install Xcode from the App Store, open it once, and add your Apple ID in **Settings → Accounts**. Then run:
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   sudo xcodebuild -license accept
   xcodebuild -downloadPlatform iOS
   ```
2. Connect your iPhone, tap **Trust**, and turn on **Settings → Privacy & Security → Developer Mode**.
3. Build and install the app:
   ```bash
   cd apps/mobile
   npm install
   npx expo run:ios --device
   ```
4. After that, start the backend and run this from `apps/mobile`, then open the installed app:
   ```bash
   npx expo start --dev-client --lan
   ```
   This step does not need Xcode, so you can build on a teammate's Mac and develop on yours.

Build again after adding native packages or changing `app.json`, and about every 7 days with a free Apple ID.

**Build problems**

- **Signing error:** open the `.xcworkspace` file in `apps/mobile/ios`, choose your Team under **Signing & Capabilities**, and build again. Use a unique app ID such as `com.yourname.waypoint`.
- **Untrusted Developer:** trust your account in **Settings → General → VPN & Device Management**.

## Routes

In **Demo view**, record a route or tap **Save Fake Route (Demo)**, then tap **Use For Navigation**. Start navigation from the user view. **Simulate 5 Steps** moves along the route without walking.

## Tests

```bash
# in apps/mobile
npm run typecheck && npm test

# in backend, with .venv active
pip install -r requirements-dev.txt && pytest -q
```

## Troubleshooting

- **Backend not connected:** check that it's running and the IP address in `apps/mobile/.env` is correct, then restart Expo.
- **App won't load:** run `npx expo start --go --clear --lan`.
- **Microphone is off:** allow microphone and speech recognition in iPhone Settings.
