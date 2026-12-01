# Waypoint

A prototype navigation app for blind and low-vision users: a React Native (Expo) app plus a FastAPI backend that runs the fall detection model.

> **Prototype only.** It cannot detect obstacles or know your true position. SOS never places a call or sends a message.

## Features

- **User view:** one button to start navigation, voice commands, and an SOS countdown when a fall is detected.
- **Demo view:** system status, map, saved routes, route recording, test tools and settings.
- **Navigation:** follows a saved route using steps and compass. With no route chosen, it reads demo directions.
- **SOS:** cancel by saying "I am okay" or tapping **I'm OK**. If there is no answer, it continues to a demo call screen.

**Voice commands:** start navigation, stop, repeat, status, settings, user view, help, help me.

## What you need

- Node.js (LTS), Python 3.11 to 3.13, and Git
- An iPhone with **Expo Go** from the App Store
- Xcode, only for voice input

The iPhone and computer must be on the same Wi-Fi.

## Run the app

### First time

Terminal 1, the backend:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m fastapi dev main.py --host 0.0.0.0 --port 8000
```

Terminal 2, the app:

```bash
cd apps/mobile
npm install
echo "EXPO_PUBLIC_API_URL=http://$(ipconfig getifaddr en0):8000" > .env
npx expo start --go --lan
```

Scan the QR code with the iPhone camera. In **Demo view**, the backend should show **Connected**.

### Next time

Terminal 1:

```bash
cd backend
source .venv/bin/activate
python -m fastapi dev main.py --host 0.0.0.0 --port 8000
```

Terminal 2:

```bash
cd apps/mobile
npx expo start --go --lan
```

If your IP address changes, run the `echo` command again and restart Expo.

### Testing commands in Expo Go

**Voice input does not work in Expo Go.** To test commands, tap **Demo view → Show Voice Test Box**, return to the user view, and type a phrase. This does not test the microphone.

## Voice input with Xcode

You build the app once on a Mac with Xcode. It can be a teammate's Mac. Xcode needs a lot of free disk space.

### 1. Set up Xcode (once per Mac)

Install Xcode from the Mac App Store and open it once. Then run:

```bash
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
sudo xcodebuild -license accept
xcodebuild -downloadPlatform iOS
```

In Xcode, open **Settings → Accounts** and add your Apple ID.

### 2. Prepare the iPhone

1. Connect it to the Mac with a cable and tap **Trust**.
2. Turn on **Settings → Privacy & Security → Developer Mode**, then restart when asked. If the option is missing, it should appear after connecting to Xcode.

### 3. Build and install

```bash
cd apps/mobile
npm install
npx expo run:ios --device
```

Choose your iPhone. If asked for an app ID, use a unique one such as `com.yourname.waypoint`.

- **Signing error:** open the `.xcworkspace` file in `apps/mobile/ios` with Xcode, select the app target, open **Signing & Capabilities**, choose your Team, and run the command again.
- **"Untrusted Developer" on the iPhone:** go to **Settings → General → VPN & Device Management** and trust your account.

When the app opens, allow the microphone, speech recognition, motion and location prompts.

### 4. Daily development (no Xcode needed)

Start the backend, then:

```bash
cd apps/mobile
npx expo start --dev-client --lan
```

Open the installed app (not Expo Go) and connect to your computer. Create `.env` on that computer first, as shown above.

**Rebuild only** after adding native packages or changing `app.json`. With a free Apple ID, also rebuild about every 7 days. Do not commit the generated `ios/` folder.

## Using routes

1. In **Demo view → Saved routes**, record a walk holding the phone upright, or tap **Save Fake Route (Demo)**.
2. Tap **Use For Navigation**.
3. Go to the user view and start navigation.

**Simulate 5 Steps** advances the route without walking. The map path is an estimate, and step cues can lag.

## Tests

```bash
# in apps/mobile
npm run typecheck
npm test

# in backend, with .venv active
pip install -r requirements-dev.txt
pytest -q
```

**Still to test on a real iPhone:** voice input (especially while the app is speaking), fall detection accuracy, route guidance, the map and VoiceOver. Do not test by falling.

## Troubleshooting

| Problem | Fix |
|---|---|
| Backend not connected | Check the server is running, the IP in `.env`, same Wi-Fi, and the firewall. Restart Expo |
| App will not load | Try `npx expo start --go --clear --lan`, or `--tunnel` instead of `--lan` (the backend must still be reachable) |
| "Voice needs the development build" | You are in Expo Go. Use the Xcode build |
| "Microphone is off" | Allow microphone and speech recognition in the iPhone's Settings |
| Wrong `fastapi` command runs | Use `python -m fastapi` with `.venv` active |

## Project layout

| Folder | Contents |
|---|---|
| `apps/mobile/` | Phone app |
| `backend/` | API and fall detection model |
| `contracts/` | [Motion data format and upload API](contracts/imu_session.md) |
| `ml/data/` | Uploaded recordings (not committed). Never edit `raw/` |
| `docs/` | [Branching rules](docs/branching.md) |

Never commit `.env` files, secrets or recordings.
