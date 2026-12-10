# Adaptador Codex

`ork adapter install codex` instala o catálogo em
`.agents/skills/orkastery/` e prepara a orientação de sessão em
`.codex/hooks.json` e `.codex/hooks/ork-sessao.js`.

O instalador não cria nem altera `.codex/config.toml`. O hook apenas transporta
ao `SessionStart` a orientação decidida pelo núcleo; ele não concede permissões,
não muda o sandbox e não aprova gates.

## Fronteira de módulo do hook

O adaptador instala `.codex/hooks/package.json` com `type: commonjs`. O `ork doctor`
confere a fronteira e o recibo sem executar o hook. Uma instalação anterior sem essa
fronteira pede reinstalação mesmo quando o projeto não declara `type: module`:

```bash
ork adapter install codex
ork doctor
```

O diagnóstico aponta o catálogo relativo `.agents/skills/orkastery`, e a mesma
reinstalação repara o catálogo e a fronteira em `.codex/hooks`.
