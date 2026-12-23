'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const h = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('daybook', {
  platform: process.platform,
  notes: {
    list: () => ipcRenderer.invoke('notes:list'),
    add: (text, col, atts) => ipcRenderer.invoke('notes:add', text, col, atts || []),
    addAtts: (id, atts) => ipcRenderer.invoke('notes:addAtts', id, atts),
    removeAtt: (id, attId) => ipcRenderer.invoke('notes:removeAtt', id, attId),
    move: (id, col) => ipcRenderer.invoke('notes:move', id, col),
    columns: () => ipcRenderer.invoke('notes:columns'),
    setColumns: (list, initial) => ipcRenderer.invoke('notes:setColumns', list, !!initial),
    collapse: (id, on) => ipcRenderer.invoke('notes:collapse', id, on),
    star: (id, on) => ipcRenderer.invoke('notes:star', id, on),
    edit: (id, text) => ipcRenderer.invoke('notes:edit', id, text),
    remove: (id) => ipcRenderer.invoke('notes:remove', id),
    restore: (id, text, atts) => ipcRenderer.invoke('notes:restore', id, text, atts || []),
    remind: (id, when) => ipcRenderer.invoke('notes:remind', id, when),
    today: () => ipcRenderer.invoke('notes:today'),
    onChange: on('notes:changed'),
    onDayChange: on('day:changed'),
  },
  // Pictures and recordings: save one (bytes + { kind, mime, w, h, dur }) and get one back.
  att: {
    save: (bytes, meta) => ipcRenderer.invoke('att:save', bytes, meta),
    get: (id) => ipcRenderer.invoke('att:get', id),
  },
  dictate: {
    available: process.platform === 'win32', // Windows voice typing (Win+H)
    press: () => ipcRenderer.invoke('dictate:press'),
  },
  windows: {
    popout: (spec, at) => ipcRenderer.invoke('win:popout', spec, at),
    newMain: () => ipcRenderer.invoke('win:newMain'),
    close: () => ipcRenderer.invoke('win:close'),
    dock: () => ipcRenderer.invoke('win:dock'),
    pin: (on) => ipcRenderer.invoke('win:pin', on),
    zoom: (step) => ipcRenderer.invoke('win:zoom', step),
    onZoom: on('zoom:changed'),
    opacity: (v) => ipcRenderer.invoke('win:opacity', v),
    setStyle: (style) => ipcRenderer.invoke('win:setStyle', style),
    lock: (on) => ipcRenderer.invoke('win:lock', !!on),
    isPinned: () => ipcRenderer.invoke('win:isPinned'),
    bounds: () => ipcRenderer.invoke('win:bounds'),
  },
  stickies: { // pinned sticky notes as a group: 'separate' | 'connected' | 'combined'
    info: () => ipcRenderer.invoke('sticky:info'),
    menu: () => ipcRenderer.invoke('sticky:menu'),
    arrange: (mode) => ipcRenderer.invoke('sticky:arrange', mode),
    sendTo: (note) => ipcRenderer.invoke('sticky:sendTo', note),
    onNumber: on('sticky:number'),
    takeOut: (note) => ipcRenderer.invoke('sticky:takeOut', note),
    fit: (height) => ipcRenderer.invoke('sticky:fit', height),
    onChange: on('stickies:changed'),
    onNotes: on('sticky:notes'),
  },
  sync: {
    status: () => ipcRenderer.invoke('sync:status'),
    signIn: () => ipcRenderer.invoke('sync:signin'),
    signOut: () => ipcRenderer.invoke('sync:signout'),
    now: () => ipcRenderer.invoke('sync:now'),
    configure: (id, secret) => ipcRenderer.invoke('sync:configure', id, secret),
    onChange: on('sync:changed'),
  },
  updates: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onChange: on('update:changed'),
  },
  backups: {
    list: () => ipcRenderer.invoke('backups:list'),
    diff: (name) => ipcRenderer.invoke('backups:diff', name),
    restore: (name, ids) => ipcRenderer.invoke('backups:restore', name, ids),
  },
  exportNotes: (opts) => ipcRenderer.invoke('export:save', opts),
  quick: { hide: () => ipcRenderer.invoke('quick:hide'), fit: (h) => ipcRenderer.invoke('quick:fit', h), onOpen: on('quick:open') },
  reminders: {
    due: () => ipcRenderer.invoke('remind:due'),
    close: () => ipcRenderer.invoke('remind:close'),
    open: (id) => ipcRenderer.invoke('remind:open', id),
    fit: (h) => ipcRenderer.invoke('remind:fit', h),
    onDue: on('remind:changed'),
    onShowNote: on('ui:showNote'),
  },
  app: {
    version: () => ipcRenderer.invoke('app:version'),
    settings: () => ipcRenderer.invoke('settings:get'),
    setStartAtLogin: (on) => ipcRenderer.invoke('settings:startAtLogin', on),
    onSettings: on('settings:changed'),
    openDataFolder: () => ipcRenderer.invoke('app:openDataFolder'),
    setQuickKey: (key) => ipcRenderer.invoke('settings:quickKey', key),
    openSetupGuide: () => ipcRenderer.invoke('app:openSetupGuide'),
  },
  ui: { onFind: on('ui:find'), onShowUpdate: on('ui:showUpdate') },
});
