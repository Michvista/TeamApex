// Print the app's runtime settings as shell assignments, from the SETTINGS_B64 app setting
// (base64 of a JSON object, entered privately in the Azure deploy form). Settings already present
// in the environment (other App Service app settings) win.
const raw = process.env.SETTINGS_B64;
if (!raw) process.exit(0);
const settings = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
for (const [k, v] of Object.entries(settings)) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(k) || process.env[k] !== undefined) continue;
  process.stdout.write(`${k}='${String(v).replace(/'/g, `'\\''`)}'\n`);
}
