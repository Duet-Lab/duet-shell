# Intent Tab shortcuts

In BB's keyboard settings, **Select Intent Tab 1** through **Select Intent Tab 9**
select by position from the left. They use the same action as clicking a tab.
Missing or hidden tabs are unavailable. The plugin reads bindings from BB for
its shortcut hints; it doesn't change the user's shortcuts on startup.
Desktop defaults are Command+1 through Command+9 on macOS and Alt+1 through
Alt+9 on Windows and Linux. The plugin leaves Control shortcuts alone and
sets no defaults in the browser. BB skips conflicting defaults and keeps
explicit overrides. Hints appear immediately on Command or Alt and disappear
on release or window blur.

On macOS the default BB thread and pane shortcuts conflict with these
commands. To reserve Command+1 for the first tab, for example:

```sh
bb settings keyboard set thread.jump.1 disabled --platform mac
bb settings keyboard set pane.focus.1 disabled --platform mac
bb settings keyboard set plugin:duet-shell/select-intent-1 Meta+1 --platform mac
```

Check existing overrides with `bb settings keyboard list` before changing them.
Replace 1 with the desired position. Skip the pane command for 9. These are
platform-wide settings, not per-window settings. They persist if the plugin
is disabled. To restore a default, use
`bb settings keyboard reset <command> --platform mac`.
