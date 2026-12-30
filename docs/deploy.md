# Deploying

Host the web app on Vercel or another static host. Convex stores your data
and runs the backend. Keep a checkout on the computer where your
[agent CLIs](/docs/agent-clis/) are signed in.

## Deploy with Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fseonglae%2Fopenworks&project-name=openworks&repository-name=openworks&demo-title=Openworks&demo-description=A%20self-hosted%20workspace%20where%20personal%20content%20moves%20from%20input%20to%20output%20and%20humans%20and%20AI%20agents%20work%20it%20while%20it%20is%20still%20moving.&demo-url=https%3A%2F%2Fopenworksai.app&products=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22convex%22%2C%22productSlug%22%3A%22convex%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=VITE_CLERK_PUBLISHABLE_KEY&envDescription=Clerk%20publishable%20key.%20The%20deployment%20is%20owner-only%2C%20so%20it%20needs%20an%20identity%20provider%20to%20know%20who%20you%20are.&envLink=https%3A%2F%2Fopenworksai.app%2Fdocs%2Fdeploy%2F)

1. Import the repository with the button. Select the Convex integration
   and supply your Clerk application's `VITE_CLERK_PUBLISHABLE_KEY`.
2. Check that the Vercel project has a `CONVEX_DEPLOY_KEY` for your
   intended deployment. With a key, `vercel.json` runs the following command
   from the repository root.

```bash
npx convex deploy --cmd-url-env-var-name VITE_CONVEX_URL --cmd 'pnpm build:app'
```

The Convex CLI supplies the deployment URL to the web build and then
pushes the backend. Without a deploy key, Vercel runs only `pnpm build:app`.
In that case, supply `VITE_CONVEX_URL` yourself and deploy the backend
separately.

## Use another host

From a checkout linked to your Convex project, install dependencies with
`pnpm install --frozen-lockfile` and deploy the backend with
`npx convex deploy`. Check the target deployment before confirming.
Use these settings for the web app.

| Setting           | Value                                                                       |
| ----------------- | --------------------------------------------------------------------------- |
| Root              | Repository root                                                             |
| Install           | `pnpm install --frozen-lockfile`                                            |
| Build             | `pnpm build:app`                                                            |
| Publish directory | `browser/dist`                                                              |
| Build variables   | `VITE_CONVEX_URL` for the deployed backend and `VITE_CLERK_PUBLISHABLE_KEY` |

## Connect the app and workers

1. On the same Convex deployment, [configure Clerk and the owner](/docs/auth/#sign-in-as-the-owner)
   and [set the service key](/docs/auth/#the-service-key).
2. Open the published URL and sign in. If the screen is blank, check the
   browser console for `VITE_CONVEX_URL not set`. If you see no sign-in,
   check the Clerk publishable key. Rebuild after changing either variable.
3. Install dependencies in your local checkout. In its `.env.local`, set
   `CONVEX_DEPLOYMENT` to the same deployment, including the `prod:` or
   `dev:` prefix. If you set `CONVEX_URL`, make sure it points there too.
   The workers prefer that URL. Commands they give agents also use the
   deployment name. Check that the local Convex CLI has access to it.
4. [Start both workers](/docs/workers/). Follow the
   [first job check](/docs/getting-started/#check-it-works) in the hosted app.
   If the job stays pending, check the workers' deployment and service key.

## Count existing items

If your deployment already has reading lists or insights, run this once
as soon as you update the backend. Check that the CLI points to the
deployment you want to update.

```bash
npx convex run flow:initializeCounts '{}'
```

The command counts older items in small batches and returns the number
it counted. New items count automatically. If the command stops, run it
again. It skips items already counted. Zero means there is nothing left
to count.

Active lists and archives count separately. Until the command finishes,
opening a large list can leave the web app blank. A large active
newsletter list can also make the iPhone connection test fail. Once the
command finishes, reload the page or choose **Save and test connection**
again on your phone.
