# Working with git

Nothing should happen to the repository through git that the human did not expect. The repository is public: what has been pushed can't be taken back. And uncommitted work exists in a single copy: what's erased can't be recovered.

## What needs no permission

- **Looking is free.** Everything that changes nothing: state, differences, history (`status`, `diff`, `log`, `show`).
- **Everything else — only on the human's explicit word.** Commit, push, the index (`add`), branches, tags, git settings, fetching from the server, any change of history. An assignment to make a change, green tests, and finished work are not permission. If in doubt whether a command changes anything — it does.
- **Permission is given for one action.** It does not extend to the next commit or push: ask again every time.

## Uncommitted work

- **Do not erase or hide what is uncommitted.** Commands that roll files back or remove them from the working tree (`restore`, `checkout` of a file, `reset --hard`, `clean`, `stash`) — only on an explicit word, and before asking for it, name exactly what will be lost.
- **Leave finished work in the working tree** and show what is ready to commit: the files, the substance of the change, what was verified.

## Commit

- **Only the files of the assigned work, named one by one, go into a commit.** Never "add everything" (`add -A`, `add .`, `commit -a`): someone else's unfinished work may lie next to yours.
- **No trailers and no marks of an agent.** No `Co-Authored-By`, no `Generated with`, no mention of a model in a commit message or a PR. There is one author — the one set in the repository's git config; a plain `git commit` uses it automatically.
- **The commit message is in English** and describes one meaningful step: what changed and why. The style of messages will be agreed on separately; until then — a short, clear sentence.
