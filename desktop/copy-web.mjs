import fs from 'node:fs';
import { build } from './build-number.mjs';
const web = new URL('web/', import.meta.url);
fs.rmSync(web, { recursive: true, force: true });
fs.cpSync(new URL('../dist/', import.meta.url), web, { recursive: true });
fs.rmSync(new URL('desktop', web), { recursive: true, force: true });
fs.writeFileSync(new URL('build.json', web), JSON.stringify({ build: build() }));
