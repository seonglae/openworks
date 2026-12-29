# Run the workers on macOS

These launchd templates start both workers when you sign in. They restart
each process after it exits, including after a source edit.

## Install

Stop any manually launched copies with Control-C in their terminals.
Use one copy of each worker on this computer. Check that your shell can
find Node and at least one of `codex`, `agy` or `claude`. Sign in to that
CLI as the user who will run the workers.

Run these commands from the repository root in that shell. The templates
save its PATH because launchd supplies a minimal one.

```bash
mkdir -p "$HOME/Library/LaunchAgents"
ROOT=$(pwd)
for job in worker agent-worker; do
  sed -e "s|__ROOT__|$ROOT|g" \
      -e "s|__HOME__|$HOME|g" \
      -e "s|__PATH__|$PATH|g" \
      "deploy/launchd/com.openworks.$job.plist.template" \
      > "$HOME/Library/LaunchAgents/com.openworks.$job.plist"
  launchctl unload "$HOME/Library/LaunchAgents/com.openworks.$job.plist" 2>/dev/null
  launchctl load  "$HOME/Library/LaunchAgents/com.openworks.$job.plist"
done
```

Repeat the installation if you move the repository or change PATH.

## Check

```bash
launchctl list | grep openworks
tail -f /tmp/openworks-worker.log /tmp/openworks-agent-worker.log
```

A job marked **Waiting** can mean the worker is running but cannot find a
signed-in CLI. Check the reason in the web app and the PATH in the installed
plist. If two computers use the same hostname, set a unique
`OPENWORKS_MACHINE_ID` in each one's `.env.local`.

## Restart and stop

The workers check source files every minute. After an edit they stop
taking work and wait up to 25 minutes for active work before exiting.
launchd can delay the restart by up to its 30-second throttle interval.
Restart manually after editing `.env.local`.

To keep the workers stopped, unload both agents. A simple stop lets
`KeepAlive` start them again.

```bash
launchctl unload ~/Library/LaunchAgents/com.openworks.worker.plist
launchctl unload ~/Library/LaunchAgents/com.openworks.agent-worker.plist
```

Run the install commands again to start both agents. The logs in `/tmp`
can disappear on reboot. Change both output paths in the templates if
you want to keep them longer.
