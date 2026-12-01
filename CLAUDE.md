# stay-awake

Claude Code mod (function-hooks plugin): keeps the Mac awake while Claude jobs run. Public repo, so nothing private goes in here.

- `hooks/register.ts`: all logic. Functions that take `$` must be top-level declarations, or `claude plugin validate` refuses the module.
- `scripts/hold.sh`: holds the Mac awake via `caffeinate`; lid-closed mode flips `pmset disablesleep` and always flips it back. It prints a heartbeat so the mod can end it within 5 seconds.
- Lid and battery choices set with `/awake` live in the plugin store and win over `userConfig` values.

Checks before a commit: `claude plugin validate .`, then a type check with `tsc -p .` once the engine has laid `.claude-plugin/types/`.
