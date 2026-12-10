# Codex adapter

`ork adapter install codex` installs the catalog at
`.agents/skills/orkastery/` and prepares session guidance at
`.codex/hooks.json` and `.codex/hooks/ork-sessao.js`.

The installer does not create or change `.codex/config.toml`. The hook only carries
to `SessionStart` the guidance decided by the core; it grants no permissions,
does not change the sandbox and does not approve gates.

## Hook module boundary

The adapter installs `.codex/hooks/package.json` with `type: commonjs`. `ork doctor`
checks the boundary and the receipt without executing the hook. An earlier install without that
boundary asks for reinstallation even when the project does not declare `type: module`:

```bash
ork adapter install codex
ork doctor
```

The diagnosis points to the relative catalog `.agents/skills/orkastery`, and the same
reinstallation repairs the catalog and the boundary in `.codex/hooks`.
