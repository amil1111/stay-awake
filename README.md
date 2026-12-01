# stay-awake

A Claude Code mod that keeps your Mac awake while Claude's jobs are running, then lets it sleep again.

Jobs means Claude working on a reply, its helper agents, and background jobs. A line under the prompt says when the Mac is being kept awake, and why. macOS only.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install stay-awake --marketplace amil1111/stay-awake
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install stay-awake --marketplace amil1111/stay-awake
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `amil1111/stay-awake`, then Add plugin.

## Commands

| Command | What it does |
| --- | --- |
| `/awake` | Shows what the Mac is doing now, and the current choices |
| `/awake snooze 30m` | Lets the Mac sleep for a while (`15m`, `1h`, `2h` ...) |
| `/awake off` / `/awake on` | Switches the mod off and back on |
| `/awake for 2h` | Keeps the Mac awake that long, jobs or no jobs |
| `/awake lid on` | Keeps going with the lid closed (`off`, or `plugged` for only when plugged in) |
| `/awake battery off` | Keeps awake only when plugged in (`on` for on battery too) |
| `/awake battery 30` | On battery, lets the Mac sleep below 30% |
| `/awake lid-setup` | Shows the one-time setup for lid-closed mode |

What you set with `/awake` is remembered across sessions and wins over `/config`.

## Options in /config

Under stay-awake: power source, battery floor, lid closed, minutes to stay awake after jobs finish (5 by default), keep the screen on, and how long a background job alone may hold the Mac awake (4 hours by default).

## Lid-closed mode

Keeping a Mac running with the lid closed needs an admin right. The setup is one Terminal line, pasted once with your Mac password; `/awake lid-setup` prints it. It allows exactly two commands without a password: `pmset -a disablesleep 1` and `pmset -a disablesleep 0`.

- A closed Mac that keeps working gets warm. Do not put it in a bag.
- If Claude Code is force-quit while the lid hold is on, the hold is undone the next time a Claude Code session starts. To undo it by hand: `sudo pmset -a disablesleep 0`.
- To remove the setup: `sudo rm /etc/sudoers.d/stay-awake`.

## How it works

While a job runs, the mod runs `scripts/hold.sh`, which starts the built-in `caffeinate` tool and ends it when the jobs finish or Claude Code exits.

Built on Claude Code's function-hooks plugin API, which is early access and may change between releases.
