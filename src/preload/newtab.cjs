const { contextBridge, ipcRenderer } = require('electron')

// Every browser tab loads this preload, because a tab can navigate to the new tab page at any
// time, but only that page may see the bridge. On a website it would be a global no real Chrome
// has, which the fraud and bot checks on checkout and login pages can read. Main passes the exact
// page address (browser-pane.ts, load) and still validates the document and frame for every request.
const flag = '--rocket-newtab-url='
const newTabUrl = process.argv.find(arg => arg.startsWith(flag))?.slice(flag.length)
const page = location.href.split(/[?#]/)[0]

if (newTabUrl && page === newTabUrl && window === window.top) {
  const api = {
    get: () => ipcRenderer.invoke('rocket:appearance', 'get'),
    save: value => ipcRenderer.invoke('rocket:appearance', 'save', value),
    favicon: url => ipcRenderer.invoke('rocket:appearance', 'favicon', url),
    onChange: listener => {
      const handler = (_event, value) => listener(value)
      ipcRenderer.on('rocket:appearance-changed', handler)
      return () => ipcRenderer.removeListener('rocket:appearance-changed', handler)
    }
  }
  contextBridge.exposeInMainWorld('rocketNewTab', api)
}
