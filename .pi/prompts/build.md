---
description: "Build one hardened issue unattended, in a worktree of its own (scripts/pi-runs.ts starts it; not for interactive use)"
argument-hint: <issue number>
---
Build GitHub issue #$1, **unattended**. You're in a git worktree of your own. If this build fails its checks, at most one retry follows. Nobody is watching this session, and nobody can answer a question until it ends.

Verify the assigned isolated worktree and branch before writing. Stay inside this build. Never deploy or synchronize with another checkout. Leave GitHub handoff and PR integration to the runner.

Read `.pi/prompts/issue.md` now, in full, and follow it exactly, with these changes, which win over it:

1. **Step 1:** skip the queue check and the status change: the runner did both. The brief is the issue body at the end of `$BRIEF_FILE` (from `## Agent brief` on); read it there. Use `gh issue view $1 --comments` only if the brief points to a comment.
2. **Never wait for anyone.** Where `issue.md` says to STOP for a problem (something unclear in the brief, a SPEC QUESTION, the same check failing 3 times, a file the brief doesn't list), **end the session** with that explanation or block as your final message. Don't work around it, and don't guess.
3. **The guard refuses instead of asking.** In an unattended session a protected edit is let through only when its text is exactly the brief's fenced text, copied byte for byte. Any other protected edit is refused: treat a refusal as a STOP (change 2), and say which item of the brief the edit was for.
4. **Steps 4.1 and 6:** you're already on branch `$BRANCH`, at `origin/main`: don't switch branches or `git pull`. Commit with the message `issue.md` describes, staging only the paths you changed, by name. **Never push, open a PR, or watch CI:** the runner takes your commit from here.
5. **Your final message** starts with exactly one of these lines, then the self-review summary from step 5:
   - `RESULT: committed <short sha>`
   - `RESULT: stopped at step <n>: <one line>`
