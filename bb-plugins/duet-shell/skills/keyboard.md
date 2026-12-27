# Workspace Tab shortcuts

In BB's keyboard settings, **Select Workspace Tab 1** through **Select Workspace Tab 9**
select by position from the left. They use the same action as clicking a tab.
Missing or hidden tabs are unavailable. The plugin reads bindings from BB for
its shortcut hints; it doesn't change the user's shortcuts on startup.
Desktop defaults are Command+1 through Command+9 on macOS and Alt+1 through
Alt+9 on Windows and Linux. The plugin leaves Control shortcuts alone and
sets no defaults in the browser. BB skips conflicting defaults and keeps
explicit overrides. Hints appear immediately on Command or Alt and disappear
on release or window blur.

In Duet Shell's desktop Web Pages viewer, BB routes input to the site rather
than plugin commands. An isolated page listener handles the same bound
Command or Alt digits and modifier hints in the top-level document, and hiding
a focused web page reclaims native keyboard focus for the BB host window so
subsequent shortcuts and typing work without a mouse click. It does not receive
events from nested frames. This requires the desktop browser's isolated
evaluation and page message APIs.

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

## New thread

**New thread in this Workspace Tab** opens the launch page of the tab on screen.
BB's own New thread command has the same default, Command+N on macOS and
Control+N elsewhere, so the shortcut has to be handed over once:

```sh
bb settings keyboard set thread.new disabled --platform mac
bb settings keyboard set plugin:duet-shell/new-thread Meta+n --platform mac
```

This also clears BB's second shortcut for its own page, Command+Shift+O. When
no tab is on screen, for example while Duet is offline, the command opens
BB's page. In a focused Web Pages site the shortcut does nothing.
