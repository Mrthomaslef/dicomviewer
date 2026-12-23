import { execFileSync } from 'node:child_process';
/** Numéro croissant : nombre de versions enregistrées sur la branche. */
export const build = () => Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: import.meta.dirname }).toString());
