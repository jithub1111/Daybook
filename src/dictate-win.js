'use strict';
// Talk to type on Windows: the microphone button presses Win+H, which opens Windows voice typing
// (Windows 11; "dictation" on Windows 10). Your words then go straight into the box you're writing
// in, as you talk, and Windows' own little panel shows when it's listening. Pressing Win+H again
// (or clicking the button again) stops it.
//
// The key press comes from one small hidden PowerShell that's started the first time and kept,
// so after the first click (about a second) it's instant.

const { spawn } = require('child_process');

const INIT = "Add-Type -Namespace DaybookKeys -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'";
const K = '[DaybookKeys.K]::keybd_event';
// Win down, H down, H up, Win up (0x5B = left Windows key, 0x48 = H, 2 = key up)
const PRESS = `${K}(0x5B,0,0,[UIntPtr]::Zero); ${K}(0x48,0,0,[UIntPtr]::Zero); ${K}(0x48,0,2,[UIntPtr]::Zero); ${K}(0x5B,0,2,[UIntPtr]::Zero)`;

let ps = null;
function shell() {
  if (ps) return ps;
  const p = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const gone = () => { if (ps === p) ps = null; };
  p.on('error', gone); p.on('exit', gone);
  p.stdin.on('error', gone);
  p.stdin.write(INIT + '\n');
  ps = p;
  return p;
}

const available = () => process.platform === 'win32';

function press() {
  if (!available()) return false;
  try { shell().stdin.write(PRESS + '\n'); return true; } catch (_) { ps = null; return false; }
}

function close() {
  if (!ps) return;
  try { ps.stdin.end('exit\n'); } catch (_) {}
  const p = ps; ps = null;
  setTimeout(() => { try { p.kill(); } catch (_) {} }, 1000).unref();
}

module.exports = { available, press, close, PRESS, INIT };
