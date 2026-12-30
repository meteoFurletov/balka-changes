# Balka changes

A panel for the Claude desktop app that shows every change you are carrying through [Balka](https://github.com/meteoFurletov/balka), across all your Claude Code chats.

Balka is a development process for AI agents: a change moves through Plan, Design, Build, Test, Deploy, and Maintain, usually with a new chat for each stage. This panel shows which stage each change has reached and takes you to the chat that handles it.

## What it shows

- **A folder for each project**, which you can open and close, in order of name. It says how many of its changes wait for you.
- **The changes in a folder** from old to new, by number. The finished ones are together at the end, under a line that opens and closes them.
- **A line of six diamonds for each change**, one for each stage: solid when the stage is done, nested for the stage under way, hollow for a stage ahead. A stage's name turns saffron when its chat waits for you.
- **The chat behind each stage.** Click a diamond or its name to open the chat.

The panel stays open as you move between chats. Closing it in one chat closes it in the others, and `/balka` opens it again.

## Install

From a shell:

```bash
claude plugin marketplace add meteoFurletov/skills
claude plugin install balka-changes@meteof-skills
```

Or at the prompt of a Claude Code session in a terminal:

```
/plugin install balka-changes --marketplace meteoFurletov/skills
```

Then restart the Claude desktop app. Chats that were already open don't have the panel until then.

It needs macOS, the Claude desktop app, Git, and Python 3.9 or newer.

## How it works

The panel keeps no status of its own. Every 20 seconds it reads:

- **the stage** from Git: the `Accept <step>: <title>`, `Deliver: <title>`, and `Observe: <title>` commits that Balka makes, in the repositories your open chats run in and that have a `balka/` folder;
- **the chat for a stage** from the chats: the one that made the stage's commit, or whose title names the stage.

It reads the app's chat records and the chats' transcripts on your Mac, and sends nothing anywhere. It writes only a cache and which folders you left open, in Claude Code's own plugin folders.

To keep it out of a folder, put the folder's name on a line of its own in `~/.config/balka-changes/skip.txt`.

## Limits

- The chat records are the desktop app's own files, with no documented format. An update of the app may break the panel.
- Only changes with a chat that is not archived are shown.
- Git doesn't record that a change was set aside, so such a change stays at its last stage.

## Development

```bash
claude plugin validate .
claude plugin test .
```

`scripts/collect.py` finds the changes and prints them as JSON; `hooks/register.tsx` draws the panel.

[MIT](LICENSE)
