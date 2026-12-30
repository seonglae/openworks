# iPhone app

A native app for the same workspace. It is not in the App Store. Build it
on a Mac with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen).
It runs on iOS 18 or later and connects directly to your Convex deployment.

## Build it

From the checkout root, create the local settings file.

```bash
cd ios/Openworks
cp -n Secrets.xcconfig.example Secrets.xcconfig
```

For a device build, set `OPENWORKS_TEAM_ID` in `Secrets.xcconfig` to your
Apple development team. You can leave `OPENWORKS_SERVICE_KEY` blank and
enter it on the phone. If you set `OPENWORKS_CONVEX_URL` in this file,
keep the template's `https:/$()/` prefix. A literal `//` starts a comment.

```bash
xcodegen generate
```

Open `Openworks.xcodeproj` in Xcode and let it resolve the SwiftMath
package. Select the **Openworks** scheme and your iPhone, then press
**Run**. If signing fails, check the team, bundle ID and Push Notifications
capability. The app target includes a push entitlement.

To try sample data, add `-OpenworksDemo` to the scheme's launch arguments.
Demo mode answers backend calls locally and skips push registration.
Remove the argument and relaunch to use your deployment.

You can also see the demo screens on GitHub. In your repository, open
**Actions**, choose **iphone** and select **Run workflow**. Under
**Optional demo screens**, choose a tour such as `testReadingListsAndDetails`.
Download **screens** from the run's artifacts within seven days. If a
tour fails, check the run log. Screens captured before the failure may
still be available.

## Connect your phone

At first, the app uses Korean if your iPhone's first language is Korean.
Otherwise it uses English.

Open **More**, **Settings**, then **Server connection**. Enter the
deployment URL in **Server URL** and the [service key](/docs/auth/#the-service-key)
in **Service key**. Use a normal `https://` prefix here. For Convex Cloud,
the URL ends in `.convex.cloud`. Choose **Save and test connection**.
**Connected** and a count of unarchived newsletters confirm access.
Zero is a valid count.

Go back to **Settings**. When your settings load, the app switches to
your deployment's display language. The default is English. The app
remembers that language the next time you open it.

The app saves both fields on the device before testing them. If the app
asks you to check your internet connection, get back online and tap
**Retry**. If the test still fails, check both values and save again.
Nonempty saved values override the build settings. Git ignores
`Secrets.xcconfig`, but a key supplied at build time goes into the app
bundle. Keep that build private.

## Find your work

[Feed](/docs/feed/#on-the-phone) is the default when enabled. The first four
visible lists in the phone's order have their own tabs. **More** lists all
visible tabs plus **Dashboard**, **Mailbox**, **Drawings**, **Search** and
**Settings**.

Closing a window or cancelling a request shows no error. If switching
tabs interrupts the first load of **PRs**, **Research** or **Vocab**, the
app tries again when you return. If a request fails, the app suggests
what to do in your display language.

- Add a link or text from a reading list. The total includes items you
  have not scrolled to yet. Open the **Papers** menu for **Authors**.
- If you leave a reading list before its total loads, the app checks
  the count again when you return. If the count fails to load, pull
  down to try again.
- To [queue unread newsletters automatically](/docs/intake/#newsletters-from-gmail),
  open **Settings**, then **Where content comes in and goes**. Under
  **Input**, tap **Gmail** to add or remove senders. The web app and
  iPhone share this list. To choose messages yourself, open **Mailbox**
  under **More**. You can do this without adding a sender.
- In **Statistics**, tap a score range to filter papers or articles.
  Tap **Clear** to see the full list again. A search shows up to 60
  results. Clear the search to return to your score range.
- In **Insights**, choose one or more agents and a status. **Active**
  counts your own notes and Notion imports except those you dismissed.
  Choose **Dismissed** to see the ones you set aside.
- Open a summary to read formulas in the text. Equations on a line of
  their own have more room. Headings scroll away as you read. Under
  **Prior work**, each citation has its explanation below it.
- Tap a site name or paper number to open the original. Tap a picture
  to see it full screen and pinch to zoom.
- In **PRs**, read the conversation, ask for work, close a pull request
  or squash merge a mergeable, non-draft pull request. If a merge fails,
  open the pull request on GitHub to check for conflicts or required reviews.
- Before saving a Notion database ID in **Vocab**, connect Notion in
  **Settings** under **Where content comes in and goes**. If Notion
  refuses the token, check that you copied the full integration token.
- Use **Drawings** to view thumbnails, rename or delete drawings. Create
  drawings and manage [workflows](/docs/workflows/) on the web.
- In **Settings**, choose English or Korean under **Display language**.
  Set **Agents write in** separately. Under **Tabs**, switch any tab on or
  off for the iPhone. You can choose different tabs on the web and drag
  them into your preferred order there. If you hide every tab on the
  phone, open **More**, then **Settings** to bring them back.
  If a switch flips back, check **Server connection**. Make sure the
  iPhone app and your [Convex deployment](/docs/deploy/) are up to date.

## Notifications

1. Join the Apple Developer Program. A free account cannot send push
   notifications. Use an App ID and signing profile with Push Notifications
   enabled.
2. Make a push key in Apple's developer portal under **Keys**. Set it on
   Convex from the checkout root.

   ```bash
   npx convex env set APNS_KEY_ID <key id>
   npx convex env set APNS_TEAM_ID <team id>
   npx convex env set APNS_AUTH_KEY "$(cat AuthKey_XXXXXXXXXX.p8)"
   ```

3. In the app's **Settings**, choose **Turn on notifications** and grant
   permission. **On** means the phone registered. If you denied permission,
   enable notifications for Openworks in iOS Settings. If registration
   fails, follow the message under **Notifications** and tap **Retry**.
4. Send yourself one.

   ```bash
   npx convex run push:sendTest '{"serviceKey":"<your service key>"}'
   ```

   `sent` counts the devices it reached. If the phone gets nothing, `apns`
   holds what Apple answered. Check the key and the signing profile.

You get a notification when an agent gives a new paper or article an
overall score of 8 or more. Browsers need [their own keys](/docs/configuration/#optional).

## Screenshots from a shortcut

Run `openssl rand -hex 32` and keep the result for your shortcut. Set it as
`SCREENSHOT_INGEST_SECRET` on Convex. The deployment also needs its
`OPENWORKS_SERVICE_KEY` to create jobs. Give the shortcut only the ingest
secret.

Send an HTTPS POST to `/screenshot` on the deployment's `.convex.site`
address. Send the raw image bytes with the image's `Content-Type` and
`Authorization: Bearer <ingest secret>`. Use a different `X-Screenshot-Id`
for each image. If the upload times out, retry with the same ID. Openworks
returns the original job ID and keeps only the first image. The screenshot
counts once in **Articles**.

The response contains `jobId`. Look for the new item in **Articles**.
For HTTP 503 check the ingest secret on Convex. For 401 check the bearer
header. For 400 check that the body contains image data.
