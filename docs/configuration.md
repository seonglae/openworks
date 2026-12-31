# Configuration

The workers, the MCP server and the `openworks` command read `.env.local` in
the checkout. Start with `.env.example`. The browser reads `browser/.env.local`.
Restart both workers after a change. A value in the worker's own environment
wins over the file.

Set values marked **Deployment** on Convex itself. Convex does not read your
local files.

```bash
npx convex env set <KEY> <VALUE>
```

## Required

Set the service key and choose a deployment.

| Variable                | What it does                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `CONVEX_DEPLOYMENT`     | Identifies your deployment. The Convex CLI writes it during setup.                               |
| `CONVEX_URL`            | Points workers and the capture command directly at a [hosted deployment](/docs/deploy/).         |
| `OPENWORKS_SERVICE_KEY` | Authenticates the workers, capture command and MCP server. Set the same value on the deployment. |

If you leave `CONVEX_DEPLOYMENT` blank, `pnpm worker` can read the name
from a `CONVEX_URL` of the form `https://<name>.convex.cloud`. It uses
that name in the commands it gives agents. For other URLs, set
`CONVEX_DEPLOYMENT` too. Make sure both settings point to the same deployment.

For [terminal capture](/docs/intake/#capture-from-a-terminal), the command
checks `CONVEX_URL` in the shell and then in the checkout's `.env.local`.
If neither sets it, the command looks for `CONVEX_DEPLOYMENT` in the same
order. The file in the folder where you run `openworks` has no effect
unless that folder is the checkout itself.

## Locking it down

| Variable                  | What it does                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `CLERK_ISSUER_URL`        | Clerk JWT issuer. Deployment.                                                                   |
| `OPENWORKS_OWNER_EMAIL`   | Lets in the account with this email in its Clerk token. Deployment.                             |
| `OPENWORKS_OWNER_USER_ID` | Lets in the account with this Clerk user ID. If you set both, either one is enough. Deployment. |

See [Auth and sharing](/docs/auth/).

## Optional

| Variable                                                 | Unset means                                                                                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `OPENWORKS_APP_URL`                                      | The capture command and digest link to `http://localhost:6001/`. Set this to the address where you open the web app.              |
| `OPENWORKS_DIGEST_TO`                                    | The worker skips digest mail.                                                                                                     |
| `OPENWORKS_DIGEST_HOUR`                                  | The worker checks for mail due from 8 a.m. local time. Set an hour from 0 to 23.                                                  |
| `GITHUB_TOKEN`                                           | Convex cannot fetch pull requests from GitHub. Deployment.                                                                        |
| `NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET`   | Settings accepts a Notion integration token but hides the sign-in button. Deployment.                                             |
| `NOTION_TOKEN`                                           | Connect Notion in Settings to enable edits. Deployment.                                                                           |
| `NOTION_INSIGHTS_ROOT`                                   | The agent uses the root in Settings or searches the connected workspace for a place to file an insight.                           |
| `SCREENSHOT_INGEST_SECRET`                               | The [iPhone share sheet](/docs/iphone/#share-from-another-app) and screenshot shortcut get HTTP 503. Deployment.                  |
| `OPENALEX_MAILTO`                                        | OpenAlex uses the common pool. Set a contact email locally for paper links and on the deployment for author lookups.              |
| `OPENALEX_API_KEY`                                       | The main worker searches OpenAlex for paper links without a key.                                                                  |
| `OPENWORKS_EMBED_MODEL`                                  | Related reading uses the default local model. If you change it, use the same model on the worker and deployment.                  |
| `AI_PROVIDER`                                            | No CLI is preferred. Set `codex`, `antigravity` or `claude` to put it first in every [order](/docs/agent-clis/) that includes it. |
| `OUTLOOK_CALENDAR_ID`, `OUTLOOK_EXTRA_CALENDAR_IDS`      | The sync reads the account's default calendar.                                                                                    |
| `OPENWORKS_USAGE_RETENTION_DAYS`                         | Usage data is kept for 180 days.                                                                                                  |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push is off. Set all three values to enable it. Deployment.                                                                   |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_AUTH_KEY`           | The [iPhone app](/docs/iphone/) gets no notifications. Deployment.                                                                |

## Notifications

For web push, set all three `VAPID` values above. In the web app, open
**Settings**, choose **Enable** under **Notifications** and allow
notifications in your browser. Choose **Test** to check delivery. If
nothing arrives, check the browser's permission for this site.
The [iPhone app](/docs/iphone/#notifications) uses separate keys.

You get a notice the first time a paper or article scores at least
8 out of 10. You also get one when an item has
[suggested Notion edits](/docs/intake/#suggested-notion-edits) to review.
Click a notification for one item to open it. For edits, the item opens
on **Suggestion**.

Openworks holds these notices while agents write summaries, suggest edits
or work on [pull request fixes](/docs/pull-requests/#run-a-fix). You get
one notification when the last of these jobs ends or when 20 notices
are waiting, whichever comes first.

A group shows how many items have edits, how many are recommended and
up to three titles. Click a group to open
[Feed](/docs/feed/) or the first visible tab if you hid Feed. Each group
stays separate in your browser, even if you choose **Test** in Settings.

Archiving an item or choosing **Re-process** cancels any notices still
waiting for that item. If the new run suggests edits, you get another
notice even if you received one for the previous edits. Openworks sends
a recommendation only once per item.

If you finish reviewing the edits while a notice waits, Openworks skips
the edit notice. It drops a recommendation if all scores fall below 8
or you remove the last qualifying summary.

## Connectors

Open Settings to connect Gmail, GitHub, Notion or Obsidian. The worker
checks Gmail and GitHub sign-in through the `gws` and `gh` commands.
To [queue unread newsletters automatically](/docs/intake/#newsletters-from-gmail),
add each sender's address under **Gmail** in **Input**.
For Obsidian, choose a vault folder on the worker's machine. The worker
checks for `.obsidian/` before a [workflow](/docs/workflows/) can read or write
notes there.

For Notion, paste an internal integration token in Settings or create a
public integration for sign-in on the web and in the iPhone app. Set its
redirect URI to
`https://<your deployment>.convex.site/oauth/notion/callback`. Set
`NOTION_OAUTH_CLIENT_ID` and `NOTION_OAUTH_CLIENT_SECRET` on the deployment.
Convex can use `NOTION_TOKEN` for individual requests such as imports.
[Suggested edits](/docs/intake/#suggested-notion-edits) and quote
placements need a connected Notion output. If you use a deployment
token, open **Settings** on the web. Under **Connections**, expand
**Notion** and choose **Use NOTION_TOKEN**. This makes any waiting
edits for that token available for review. You can also connect the
token from the checkout root.

```bash
npx convex run connectors:adoptEnvNotion '{"serviceKey":"<your service key>"}'
```

Open **Settings**, **Connections**, **Output**, then **Notion**.
**Suggestion language** starts at English. It controls new edits
independently of the language you use for summaries. Set **Root page ID**
to keep proposed inserts under one page. Give the connection access to
that page and its contents. Choose **Clear root** to use the whole
workspace again.

If Notion hides a parent page, Openworks cannot check whether the
page is under your root. It skips that match and keeps looking.
If no page matches, give the connection access to the parent pages
and choose **Retry** under **Suggestion** to check again.

To protect a page, expand **Notion** in **Settings** after connecting.
Under **Excluded pages**, search by name and choose **Exclude** beside
a page. On the web, you can also paste the full `https://` URL or page
ID and choose **Exclude**. Openworks can still read the page. It skips
new edit suggestions and blocks writes from saved edits, Insights and
workflows. Exclude each subpage separately. Choose **Allow writes** on
the web or **Allow** on iPhone to remove an exclusion.

Excluding a database stops Vocab, suggested edits and workflows from
creating pages in it. Openworks can still edit the pages inside. Exclude
each one you want to protect. If you copy the address while a page is open in a
database preview, the exclusion applies to that page. Close the preview
to copy the database URL.

To replace a **Deployment token**, leave `NOTION_TOKEN` in place. Choose
**Connect another way** and paste the new token or sign in on the web.
Openworks checks the old token if it still needs to identify the workspace.
If Settings shows **Check failed**, check whether `NOTION_TOKEN` changed
or is missing. Restore the original value and try again. If Notion
refuses the old token, choose **Disconnect** before connecting again.
Use **Disconnect** first for a token you pasted in Settings too.

Choose **Disconnect** on the web or iPhone to stop automatic Notion
drafts and remove any credentials saved in Settings. It leaves
`NOTION_TOKEN` on the deployment. If you disconnected a deployment
token, choose **Use NOTION_TOKEN** again to resume with it. Your
exclusions still apply to exports that use the deployment token.

While disconnected or showing **Check failed**, Openworks hides waiting
edits and proposed quote placements. You can still read summaries and
quotes. **Apply** and **Place** cannot write to Notion in this state.

When Openworks recognizes the same workspace, it keeps your settings
and waiting edits and resumes unfinished work. A different workspace
gets separate settings and edits, even if it has the same name. If
Notion gives no workspace ID, use the same integration. If Openworks
could not identify either one, reconnect with the original token.

## Machine-local

You can leave these settings at their defaults.

| Variable                  | Default                 |
| ------------------------- | ----------------------- |
| `OPENWORKS_MACHINE_ID`    | the hostname            |
| `OPENWORKS_PROJECTS_ROOT` | the parent of this repo |
| `OPENWORKS_PR_ROOT`       | `../PR`                 |

Project discovery looks for Git checkouts under the projects root. To save
the list in `~/.config/openworks/config.json`, export `CONVEX_DEPLOYMENT`
and run `node scripts/configure-machine.mjs`. The script keeps an existing
file. Edit its `projects` list when you add or move a checkout.

## The browser

Copy `browser/.env.local.example` to `browser/.env.local` and set the
values for your app.

| Variable                     | What it does                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `VITE_CONVEX_URL`            | the deployment the UI talks to                                                             |
| `VITE_CLERK_PUBLISHABLE_KEY` | Enables Clerk sign-in unless the local development key is in use.                          |
| `VITE_OPENWORKS_SERVICE_KEY` | local dev only, honoured on localhost and stripped from production bundles at compile time |
