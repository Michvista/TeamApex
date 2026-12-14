// Unseal config.enc (AES-256-GCM, key derived from CONFIG_KEY with scrypt) and print the settings
// as shell assignments. Settings already present in the environment (App Service app settings) win.
import { readFileSync } from 'node:fs';
import { createDecipheriv, scryptSync } from 'node:crypto';

const box = JSON.parse(readFileSync(new URL('../config.enc', import.meta.url), 'utf8'));
const key = scryptSync(process.env.CONFIG_KEY ?? '', Buffer.from(box.salt, 'base64'), 32);
const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
const settings = JSON.parse(Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8'));
for (const [k, v] of Object.entries(settings)) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(k) || process.env[k] !== undefined) continue;
  process.stdout.write(`${k}='${String(v).replace(/'/g, `'\\''`)}'\n`);
}
