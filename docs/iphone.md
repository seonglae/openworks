# iPhone app

A native app for the same workspace, for iOS 18 and later. It reads and changes the same data as the web app, straight from your own deployment.

It is not in the App Store. You build it in Xcode from [`ios/Openworks`](https://github.com/seonglae/openworks/tree/main/ios/Openworks) with your own Apple account.

## Build it

You need a Mac with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```bash
cd ios/Openworks
cp Secrets.xcconfig.example Secrets.xcconfig
xcodegen generate
open Openworks.xcodeproj
```

Fill in three values in `Secrets.xcconfig`: your deployment's URL, its service key and your Apple team. The file is ignored by git. Then choose your phone in Xcode and press Run.

The URL and the key can also be changed later in the app, under **Settings**, **Server connection**. The key stays on the phone and is sent only to the server you name. Anyone who has it can read and change everything in the deployment, so do not hand out a build that contains it.

To look around first, add `-OpenworksDemo` to the scheme's launch arguments. The app then runs on invented data and contacts nothing.

## What it does

The first four tabs you have switched on are at the bottom, and **More** has the rest. The app opens on the [Feed](/docs/feed/).

- Read newsletters, papers and articles, decide on suggested Notion edits, search, and add a link or text.
- Check pull requests, merge or close them, and talk to the agent about one.
- See plans, research projects, insights, vocabulary, meals, authors and usage.

Drawings can be looked at, renamed and deleted there. Making one takes the web app, and so do [workflows](/docs/workflows/).

The app speaks English or Korean. That is separate from the language your agents write in; both are in Settings.

## Notifications

Turn them on in the app's Settings. The deployment needs an Apple push key: make one in Apple's developer portal under **Keys**, then set it.

```bash
npx convex env set APNS_KEY_ID <key id>
npx convex env set APNS_TEAM_ID <team id>
npx convex env set APNS_AUTH_KEY "$(cat AuthKey_XXXXXXXXXX.p8)"
```

Without these the web app still gets its own notifications and the phone gets none. A free Apple account cannot send push notifications.

## Screenshots from a shortcut

Anything that can send a picture over HTTPS can add one to your queue, for example an iOS Shortcut on the share sheet. Set a secret:

```bash
npx convex env set SCREENSHOT_INGEST_SECRET "$(openssl rand -hex 32)"
```

Then POST the image to `https://<your deployment>.convex.site/screenshot` with the header `Authorization: Bearer <the secret>`. It arrives as an article, and the agent works out what it shows. A header `X-Screenshot-Id` with your own id stops the same picture from being added twice.
