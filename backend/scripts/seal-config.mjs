// Seal a JSON object of settings into config.enc for the Azure package.
// usage: CONFIG_KEY=... node scripts/seal-config.mjs settings.json > config.enc
import { readFileSync } from 'node:fs';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';

const salt = randomBytes(16), iv = randomBytes(12);
const key = scryptSync(process.env.CONFIG_KEY ?? '', salt, 32);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const data = Buffer.concat([cipher.update(readFileSync(process.argv[2])), cipher.final()]);
process.stdout.write(JSON.stringify({ salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
