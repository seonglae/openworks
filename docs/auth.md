# Auth and sharing

Use Clerk to sign in to the hosted web app. Workers, the capture command,
the iPhone app and the MCP server use a shared service key.

## Sign in as the owner

1. In Clerk, set up the `convex` JWT template. Use its issuer URL for
   `CLERK_ISSUER_URL` on the Convex deployment.
2. On that deployment, set `OPENWORKS_OWNER_EMAIL` to the exact `email` claim
   in your token, or set `OPENWORKS_OWNER_USER_ID` to your Clerk subject.
   If you set both, **either match grants access**. Remove any value that
   should no longer grant access.
3. Build the [web app](/docs/deploy/) with the same Clerk application's
   `VITE_CLERK_PUBLISHABLE_KEY`. Sign in to open the workspace.

If you see **Signed in, but this account does not have access**, check the
email and subject on that screen. The `settings:whoami` query shows the
caller's own identity even without owner access. If the email is missing,
add the claim to the template or use the subject. If the screen says
`(not signed in)`, check the issuer and template. Sign out and back in.

## The service key

Run `openssl rand -hex 32` once. Set `OPENWORKS_SERVICE_KEY` to the result
on Convex and in the checkout's `.env.local`. Keep it out of source control
and hosted browser builds. See [Getting started](/docs/getting-started/#start-the-ui)
for local development.

In a development build on `localhost`, `127.0.0.1` or `[::1]`, the browser
uses `VITE_OPENWORKS_SERVICE_KEY` even if `VITE_CLERK_PUBLISHABLE_KEY` is
also set. The workspace opens without a sign-in screen or account menu.
You can read comments but cannot post or reply.

To test sign-in locally, remove `VITE_OPENWORKS_SERVICE_KEY` from
`browser/.env.local`. Set `VITE_CLERK_PUBLISHABLE_KEY` to your Clerk
development key and restart the web app.

Anyone with the key can read and change workspace data. If it leaks,
replace it on Convex, update each client and restart the workers and MCP
server. Posting a comment as a user also needs that user's signed-in
identity. Keep the key private even when sharing a project link.

## Access errors

| Message         | What to check                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `unconfigured`  | The owner check has neither an owner setting nor a service key. Configure the deployment you are calling.                    |
| `auth required` | With no owner configured, only the matching service key works. Otherwise sign in or check that the key and deployment match. |
| `forbidden`     | Check the signed-in account against the owner settings.                                                                      |

## Sharing a project

Expand a project in **Research** to change **visibility**. The choices are
`private`, `workspace`, `unlisted` and `public`. The last two show an
owner-only link such as `/?research=my-project`. Use it to reopen the project.
Neither the label nor project membership grants access past the owner check.
If changing visibility is forbidden, sign in as the project's owner or an
editor who also has deployment access.
