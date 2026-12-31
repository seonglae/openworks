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

The app and its share extension need an App Group on your own team.
If you already have a `Secrets.xcconfig`, add the two settings below.

1. Set `OPENWORKS_BUNDLE_ID` to a unique bundle ID such as `com.example.reader`.
   Register App IDs for that bundle ID and the same ID with `.share` at
   the end.
2. In your Apple Developer account, open **Certificates, Identifiers &
   Profiles**, then **Identifiers**. Register an **App Group** such as
   `group.com.example.reader`. Set `OPENWORKS_APP_GROUP` to that exact ID.
3. Enable **App Groups** for both App IDs and assign the same group to
   each. Keep **Push Notifications** enabled for the main app.

Generate the project again after changing these settings.

```bash
xcodegen generate
```

Open `Openworks.xcodeproj` in Xcode and let it resolve the SwiftMath
package. Select the **Openworks** scheme and your iPhone, then press
**Run**. If signing fails, open **Signing & Capabilities** for **Openworks**
and **OpenworksShare**. Check the team, bundle IDs and selected App Group.
If you sign manually, update both provisioning profiles.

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

## Share from another app

1. Use the same `SCREENSHOT_INGEST_SECRET` as your [shortcut](#screenshots-from-a-shortcut).
   If you have none, run `openssl rand -hex 32` and set the result as
   `SCREENSHOT_INGEST_SECRET` on Convex. The deployment also needs
   `OPENWORKS_SERVICE_KEY`. Keep the service key out of the share sheet.
2. In **Server connection**, find **Share sheet**. Check **Site URL**.
   For Convex Cloud use `https://<your deployment>.convex.site`. For a
   custom server enter the HTTPS address of its HTTP actions, including
   any path prefix. Leave off `/share` and `/screenshot`.
3. Paste the ingest secret in **Ingest secret** and tap **Save sharing**.
   This saves the address and secret in the App Group on this phone.
   To turn off sharing, clear the secret and save again.

In another app, select a link, text or pictures. Tap **Share**, then
**Openworks**. If you do not see it, look under **More**. The share sheet
uses the app's display language. You can share up to ten links and ten
images at a time.

Review the type below each item. Openworks suggests **Paper** for links
to research sites such as arXiv, **Article** for other links, **Insight**
for plain text and **Screenshot** for images. Tap a type to change it.
You can also choose **Newsletter**. Images sent as **Screenshot** appear
in **Articles** and wait for [your approval](#review-a-screenshot).
Choose **Article**, **Paper** or **Newsletter** to queue an image right away.
For an image sent as an insight, the worker reads the text into **Insights**.
Blank lines in a text insight start new entries.

In selected text, a link must start with `http://` or `https://`.
A name like `example.com` stays part of the text. If you choose
**Article** for that selection, the agent summarizes the selection.

When you share one link with a caption, check that the text appears
above the link in the same row. Choose **Article**, **Paper** or
**Newsletter** to have the agent read the link and use the caption for
context. Open the item on your phone or the web to see the caption under
**Shared text**. Choose **Insight** to save the text and link together
without a summary.

Sharing the same link with the same type and caption reuses the item in
your reading list. If you archived it or processing failed, Openworks
queues a new item and leaves the old one alone.

Tap **Send** and wait for the checkmark. **Cancel** before sending leaves
your workspace unchanged. If a send stops partway, **Retry** resumes at
the first unconfirmed item. If the sheet asks you to check the connection,
check the site address and both settings on Convex. Open **Server connection**
again to correct the saved address or secret.

## Find your work

[Feed](/docs/feed/#on-the-phone) is the default when enabled. The first four
visible lists in the phone's order have their own tabs. **More** lists all
visible tabs plus **Dashboard**, **Mailbox**, **Uploads**, **Drawings**, **Search** and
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
- In **Papers** or **Articles**, tap the three dots and choose **Topics**.
  Tap a heading to preview up to 20 items. Tap a title to open it or
  **Read** to show the whole topic in the list. **Clear** removes the
  topic and any score filter. If no topics appear, check
  [how items are grouped](/docs/intake/#read-by-topic).
- Swipe left on an item to archive it. Choose **Archive** in the list
  menu to see archived items in the same topic. **Search** in that menu
  searches the whole list. Turn on **This topic only** to limit the
  results. **Close search** returns to the topic.
- To [queue unread newsletters automatically](/docs/intake/#newsletters-from-gmail),
  open **Settings**, then **Where content comes in and goes**. Under
  **Input**, tap **Gmail** to add or remove senders. The web app and
  iPhone share this list. To choose messages yourself, open **Mailbox**
  under **More**. You can do this without adding a sender.
- In **Statistics**, tap a score range to filter papers or articles.
  If you chose a topic, the total counts items in that topic and score
  range. Tap **Clear** to see the full list again. A search ignores the
  score range and shows up to 60 results when you search the whole list.
  Clear the search to return to your score range.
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
- **Search** under **More** covers your reading lists, plans, research
  projects and your own insights. A reading item opens directly. The
  others open their tab.
- To connect Notion, open **Settings**, then **Where content comes in and
  goes**. Under **Output**, tap **Notion** and choose **Sign in with
  Notion** or paste an integration token. Sign-in needs
  [a public integration](/docs/configuration/#connectors) on your
  deployment. If Notion refuses the token, check that you copied all of it.
- Before saving a Notion database ID in **Vocab**, connect Notion.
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

You get a notification when a paper or article first scores 8 or more
out of 10, or when an item has [suggested Notion edits](/docs/intake/#suggested-notion-edits)
to review. Tap a single notice to open the item. Pending edits appear
at the top.

You also get one **Screenshot waiting** alert for each new screenshot that
needs review, as soon as it arrives. Tap it to see that picture first.

Openworks holds these notices while agents write summaries, suggest edits
or work on [pull request fixes](/docs/pull-requests/#run-a-fix). You get
one notification when the last of these jobs ends or when 20 notices
are waiting, whichever comes first.

A group shows the counts and up to three titles.
Tapping a group opens the app without switching tabs. To find an item,
tap **More**, then **Search** and enter its title.

If you archive an item or choose **Re-process** on the web, Openworks
cancels any notices still waiting for that item. If the new run suggests
edits, you get another notice even if you received one for the previous
edits. Openworks sends a recommendation only once per item.

Browsers need [their own keys](/docs/configuration/#notifications).

## Screenshots from a shortcut

If you already use the share sheet, use its ingest secret. Otherwise run
`openssl rand -hex 32` and keep the result for your shortcut. Set it as
`SCREENSHOT_INGEST_SECRET` on Convex. The deployment also needs its
`OPENWORKS_SERVICE_KEY` to create jobs. Give the shortcut only the ingest
secret.

Send an HTTPS POST to `/screenshot` on the deployment's `.convex.site`
address. Send the raw image bytes with the image's `Content-Type` and
`Authorization: Bearer <ingest secret>`. Use a different `X-Screenshot-Id`
for each image. If the upload times out, retry with the same ID. Openworks
returns the original job ID and keeps only the first image. A retry with
the same ID does not add another item or send another alert.

The response contains `jobId`. Leave out `X-Openworks-Kind` or set it
to `screenshot` to review the picture before an agent reads it.
To queue it right away, set `X-Openworks-Kind` to `article`, `paper` or
`newsletter`. Use `insight` to get an `insightId` instead.

For HTTP 503 check both the ingest secret and service key on Convex.
For 401 check the bearer header. For 400 check the type and image data.

## Review a screenshot

Open **More**, then **Uploads** to see
screenshots waiting for you, newest first. Pull down to refresh. Tap the
picture for a closer look. The agent waits until you approve it.

Choose **Article** or **Paper**, then tap **Approve** or swipe right on
the picture. Follow the job in **Articles** or **Papers**. To skip a
picture, tap **Decline** or swipe left. Tap **Undo** to bring it back.
Later, open the **Articles** menu, choose **Archive** and swipe left on
the row to **Unarchive** it. It returns to **Uploads** for review.

To remove a waiting screenshot permanently, tap **Delete** and confirm.
This deletes the Openworks copy only. Sending the same ID again after
deletion creates a new job. Retrying a declined upload leaves it archived.
You can also [review screenshots on the web](/docs/intake/#review-phone-screenshots).

If **Uploads** is missing or an alert opens **Item not found**, update
[Convex](/docs/deploy/) first. Run `xcodegen generate` in `ios/Openworks`,
then [rebuild and reinstall the app](#build-it). Until then, the phone
leaves waiting and declined screenshots out of the lists and totals.
Use **Article** on the web to review screenshots.
