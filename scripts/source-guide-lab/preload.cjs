const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('lab',{call:(op,args)=>ipcRenderer.invoke('lab',op,args),onState:fn=>ipcRenderer.on('state',(_,s)=>fn(s))})
