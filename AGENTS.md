## Disk rules
- Sessions open in D:\GH-NEW2 (Guess-History) or D:\LIKED (LIKED),
  never D:\.
- Never create files or folders directly in D:\.
- <P> is Guess-History or LIKED, matching the repo you work on.
- Worktrees: D:\Projects\<P>\_worktrees\<TASK-ID>\
- Temp files and logs: D:\Projects\<P>\_scratch\<TASK-ID>\
- Outputs to keep: D:\Projects\<P>\_artifacts\<TASK-ID>\
- Never put another project's worktree or files inside this repo.
- Before reporting done, delete your scratch folder and remove your
  worktree (no --force).
