# Pull requests

## Set up the queue

Set `GITHUB_TOKEN` on the Convex deployment. The PR tab needs this token
to read GitHub. Give it access to the repositories you want to see.
In Settings, list the GitHub users or organizations to follow, separated
by commas. An empty list gives you an empty queue.

Open the PR tab to see open pull requests grouped by repository, the most
recently updated first. The [digest](/docs/digest/) can include them too, and
puts what people opened above what bots opened. Set `OPENWORKS_APP_URL` to
link back to your app.

For a count of open pull requests, failing checks and conflicts, open
[Dashboard](/docs/feed/#dashboard). Choose **PRs** on the card to see the
queue. Refresh the queue to check GitHub again.

If GitHub cannot return details or checks for one pull request, the
app and the digest still show the results for the others. On iPhone,
the Dashboard counts only the failures and conflicts it could read.

On the web, the card and the PR tab show **Retry** if a request fails.
Expand a repository in **PRs** to see which rows say **Details unavailable**
or **Checks unavailable**.
Check that `GITHUB_TOKEN` is still valid and can read pull requests and
checks for those repositories. If you reached a GitHub rate limit, wait
for it to reset before choosing **Retry**.

## Run a fix

Sign in to the GitHub CLI with `gh auth login` on the worker computer.
Use `gh auth status` to check the saved accounts. The worker uses the
account that owns the repository. For other repositories it needs exactly
one signed-in account with push access. If the owner's login fails, renew
it. If the worker cannot choose an account, the job waits. It will try
again on a later sweep.

Requesting a fix creates a `pr-fix` job. Before starting an agent the
worker checks that the pull request is open. For a closed or merged pull
request it leaves an explanation in the chat and finishes without editing
the repository.

For an open pull request the agent can clone the repository, create a
worktree, run checks, commit changes, push to the branch and comment on
the pull request. Read the result in the chat.

The checkout root defaults to `../PR` relative to the Openworks repository.
Set `OPENWORKS_PR_ROOT` in `.env.local` and restart the worker to change it.
Choose a folder dedicated to this work. Codex gets write access to that
folder with `--add-dir` and keeps its workspace sandbox and network access.
See [Agent CLIs](/docs/agent-clis/) for the provider order.
