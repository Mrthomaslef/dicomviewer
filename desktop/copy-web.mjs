import fs from 'node:fs';
fs.rmSync(new URL('web', import.meta.url), { recursive: true, force: true });
fs.cpSync(new URL('../dist', import.meta.url), new URL('web', import.meta.url), { recursive: true });
