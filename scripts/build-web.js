'use strict';
// Builds the phone version (a web app) into site/ from the desktop app's screen code plus web/.
// Run: node scripts/build-web.js [outDir]
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'site'));
const pkg = require(path.join(root, 'package.json'));
let sha = 'local';
try { sha = execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim(); } catch (_) {}
const version = process.env.DAYBOOK_WEB_VERSION || pkg.version + '+' + sha;
// The Google "Web application" client ID for phone sign-in (not a secret).
const clientId = process.env.DAYBOOK_WEB_CLIENT_ID || (fs.existsSync(path.join(root, 'web', 'google-client-id.txt')) ? fs.readFileSync(path.join(root, 'web', 'google-client-id.txt'), 'utf8').trim() : '');

// The exact address Google sends you back to. It must match the client's "Authorized redirect URI"
// letter for letter, so it's fixed here (GitHub Pages: https://<owner>.github.io/<Repo>/) instead of
// taken from however the link was typed.
let redirectUri = process.env.DAYBOOK_WEB_REDIRECT || '';
if (!redirectUri && process.env.GITHUB_REPOSITORY) {
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
  redirectUri = `https://${owner.toLowerCase()}.github.io/${repo}/`;
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => { fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true }); fs.copyFileSync(from, path.join(out, to)); };

const R = path.join(root, 'src', 'renderer');
copy(path.join(R, 'app.js'), 'app.js');
copy(path.join(R, 'media.js'), 'media.js');
copy(path.join(R, 'styles.css'), 'styles.css');
for (const f of fs.readdirSync(path.join(R, 'fonts'))) copy(path.join(R, 'fonts', f), 'fonts/' + f);
copy(path.join(root, 'src', 'shared', 'notes-core.js'), 'notes-core.js');
copy(path.join(root, 'src', 'shared', 'export.js'), 'export.js');
const W = path.join(root, 'web');
for (const f of ['daybook-web.js', 'viewport.js', 'web.css', 'manifest.webmanifest']) copy(path.join(W, f), f);
for (const f of fs.readdirSync(path.join(W, 'icons'))) copy(path.join(W, 'icons', f), 'icons/' + f);
fs.writeFileSync(path.join(out, 'config.js'), 'window.DAYBOOK_WEB = ' + JSON.stringify({ version, clientId, redirectUri }) + ';\n');
fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify({ version }) + '\n');
fs.writeFileSync(path.join(out, '.nojekyll'), '');

// index.html: the desktop page with phone additions.
let html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; connect-src 'self' https://www.googleapis.com https://openidconnect.googleapis.com https://oauth2.googleapis.com";
html = html.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
html = html.replace(/<meta name="viewport" content="[^"]*">/, '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">\n<script src="viewport.js"></script>');
const head = [
  '<link rel="manifest" href="manifest.webmanifest">',
  '<meta name="theme-color" content="#eef1f4" media="(prefers-color-scheme: light)">',
  '<meta name="theme-color" content="#11151b" media="(prefers-color-scheme: dark)">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="Daybook">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
  '<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">',
  '<link rel="icon" type="image/png" sizes="192x192" href="icons/icon-192.png">',
  '<link rel="stylesheet" href="web.css">',
].join('\n');
html = html.replace('<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css">\n' + head);
html = html.replace('<script src="app.js"></script>', '<script src="config.js"></script>\n<script src="notes-core.js"></script>\n<script src="export.js"></script>\n<script src="daybook-web.js"></script>\n<script src="app.js"></script>');
if (!html.includes('daybook-web.js') || !html.includes('manifest.webmanifest') || !html.includes('viewport.js')) throw new Error('index.html changed shape; update build-web.js');
fs.writeFileSync(path.join(out, 'index.html'), html);

// Service worker with the list of files to keep on the phone.
const files = [];
(function walk(dir, rel) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f), r = rel ? rel + '/' + f : f;
    if (fs.statSync(p).isDirectory()) walk(p, r);
    else if (!['version.json', '.nojekyll', 'sw.js'].includes(r)) files.push('./' + r);
  }
})(out, '');
files.unshift('./');
const sw = fs.readFileSync(path.join(W, 'sw.js'), 'utf8').replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files.sort()));
fs.writeFileSync(path.join(out, 'sw.js'), sw);
console.log('Built Daybook for phones', version, 'into', out, '(' + files.length + ' files' + (clientId ? '' : ', no Google client ID yet') + ')');
