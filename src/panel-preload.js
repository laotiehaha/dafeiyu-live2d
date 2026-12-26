// 面板桥：尺寸读写 + 配置读写，别的什么都不给
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petSize', {
  get: () => ipcRenderer.invoke('size:get'),
  preview: (w, h) => ipcRenderer.send('size:preview', { w, h }),
  commit: (w, h) => ipcRenderer.send('size:commit', { w, h }),
  close: () => ipcRenderer.send('size:close'),
  onChanged: (cb) => ipcRenderer.on('size:changed', (_e, s) => cb(s)),
});

contextBridge.exposeInMainWorld('petCfg', {
  get: () => ipcRenderer.invoke('cfg:get'),
  save: (patch, expected) => ipcRenderer.invoke('cfg:save', patch, expected),
  pick: (kind) => ipcRenderer.invoke('cfg:pick', kind),
  restart: () => ipcRenderer.invoke('cfg:restart'),
});

contextBridge.exposeInMainWorld('petManager', {
  diagnostics: action => ipcRenderer.invoke('manager:diagnostics', action),
  usage: (action, value) => ipcRenderer.invoke('manager:usage', action, value),
  onUsageChanged: callback => ipcRenderer.on('usage:changed', () => callback()),
  dshWatch: () => ipcRenderer.invoke('manager:dsh-watch'),
  onDshWatch: callback => ipcRenderer.on('dsh-watch:state', (_event, state) => callback(state)),
  control: (action, value) => ipcRenderer.invoke('manager:control', action, value),
  previewCursorMargin: value => ipcRenderer.send('manager:cursor-margin-preview', value),
  onNavigate: callback => ipcRenderer.on('manager:navigate', (_event, page, section) => callback(page, section)),
  onPetChanged: callback => ipcRenderer.on('manager:pet-changed', () => callback()),
  onVoiceChanged: callback => ipcRenderer.on('manager:voice-changed', (_event, patch) => callback(patch)),
  onCursorMode: callback => ipcRenderer.on('manager:cursor-mode', (_event, mode) => callback(mode)),
  chat: (action, value) => ipcRenderer.invoke('manager:chat', action, value),
  voiceCall: action => ipcRenderer.invoke('manager:voice-call', action),
  onVoiceCall: callback => ipcRenderer.on('voice-call:state', (_event, state) => callback(state)),
  screenObservation: (action, value) => ipcRenderer.invoke('manager:screen', action, value),
  onScreenObservation: callback => ipcRenderer.on('screen:state', (_event, state) => callback(state)),
  proactive: (action, value) => ipcRenderer.invoke('manager:proactive', action, value),
  proactiveActivity: composing => ipcRenderer.send('manager:proactive-activity', composing),
  onProactiveChanged: callback => ipcRenderer.on('proactive:changed', (_event, state) => callback(state)),
  memory: (action, value) => ipcRenderer.invoke('manager:memory', action, value),
  schedule: (action, value) => ipcRenderer.invoke('manager:schedule', action, value),
  onScheduleChanged: callback => ipcRenderer.on('schedule:changed', () => callback()),
  commissions: (action, value) => ipcRenderer.invoke('manager:commissions', action, value),
  onCommissionsChanged: callback => ipcRenderer.on('commissions:changed', () => callback()),
  performance: (action, value) => ipcRenderer.invoke('manager:performance', action, value),
  onVoiceNotice: callback => ipcRenderer.on('voice:notice', (_event, message) => callback(message)),
  onChatState: callback => ipcRenderer.on('chat:state', (_event, state) => callback(state)),
  onMemoryChanged: callback => ipcRenderer.on('memory:changed', () => callback()),
  onMemoryAssist: callback => ipcRenderer.on('memory:assist', (_event, state) => callback(state)),
});
