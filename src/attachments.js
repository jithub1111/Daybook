'use strict';
// Pictures and voice recordings on this computer: one file each in <userData>/attachments.
// Notes only list them (see notes-core); Google sync copies them to Drive as daybook-att-<id>.

const fs = require('fs');
const path = require('path');

const ID = /^[a-z0-9-]{6,48}$/;
const MAX_BYTES = 40 * 1024 * 1024;

class Attachments {
  constructor(dir) {
    this.dir = dir;
    this.indexFile = path.join(dir, 'uploaded.json');
    this.uploaded = {}; // id -> Drive file id, for the ones already in Drive
    try { this.uploaded = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) || {}; } catch (_) { this.uploaded = {}; }
  }
  file(id) {
    if (!ID.test(String(id))) throw new Error('Bad attachment id');
    return path.join(this.dir, id);
  }
  has(id) { try { return fs.statSync(this.file(id)).size > 0; } catch (_) { return false; } }
  read(id) { try { return fs.readFileSync(this.file(id)); } catch (_) { return null; } }
  write(id, bytes) {
    const buf = Buffer.from(bytes);
    if (!buf.length || buf.length > MAX_BYTES) throw new Error('That file is too big (40 MB at most).');
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file(id) + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, this.file(id));
    return buf.length;
  }
  isUploaded(id) { return !!this.uploaded[id]; }
  markUploaded(id, driveId) {
    this.uploaded[id] = driveId || true;
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.indexFile, JSON.stringify(this.uploaded)); } catch (_) {}
  }
  forgetUploads() { this.uploaded = {}; try { fs.unlinkSync(this.indexFile); } catch (_) {} }
}

module.exports = { Attachments, ATT_ID: ID };
