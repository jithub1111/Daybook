const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const dictate = require('../src/dictate-win');

// Runs on the Windows build machine: the hidden PowerShell that presses Win+H must start, load its
// key-press helper and understand the key-press line (checked without pressing anything).
test('Windows voice typing helper loads in PowerShell', { skip: process.platform !== 'win32' }, async () => {
  const ps = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { windowsHide: true });
  let out = '', err = '';
  ps.stdout.on('data', (d) => { out += d; }); ps.stderr.on('data', (d) => { err += d; });
  const saw = (text) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function look() { if (out.includes(text)) resolve(); else if (Date.now() - t0 > 60000) reject(new Error('no ' + text + '\nstdout: ' + out + '\nstderr: ' + err)); else setTimeout(look, 100); })();
  });
  // Each line runs as soon as it arrives (the app keeps this PowerShell open between clicks).
  ps.stdin.write(dictate.INIT + '\n');
  ps.stdin.write("if ([DaybookKeys.K]) { Write-Output 'helper-ready' }\n");
  await saw('helper-ready');
  ps.stdin.write("[scriptblock]::Create('" + dictate.PRESS + "') | Out-Null; Write-Output 'press-parsed'\n");
  await saw('press-parsed');
  ps.stdin.end('exit\n');
  const code = await new Promise((r) => ps.on('exit', r));
  assert.equal(err.trim(), '', 'no PowerShell errors');
  assert.equal(code, 0);
});

test('talk to type is only offered on Windows', () => {
  assert.equal(dictate.available(), process.platform === 'win32');
  if (process.platform !== 'win32') assert.equal(dictate.press(), false);
});
