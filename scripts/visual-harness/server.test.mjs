import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
test('isolated server authorizes requests, imports source geometry and resets without a model turn',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'visual-harness-'))
  const child=spawn(process.execPath,['scripts/visual-harness/server.mjs'],{env:{...process.env,VISUAL_HARNESS_DIR:dir,VISUAL_HARNESS_PORT:'0'},stdio:['ignore','pipe','pipe']})
  try {
    const info=await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('startup timeout')),10000);child.on('error',reject);child.stdout.on('data',b=>{text+=b;if(text.includes('\n')){clearTimeout(timer);resolve(JSON.parse(text.split('\n')[0]))}})})
    const url=new URL(info.url),headers={Authorization:'Bearer '+url.hash.slice(1),'Content-Type':'application/json'}
    assert.equal((await fetch(url.origin+'/api/state')).status,403)
    assert.equal((await fetch(url.origin+'/api/state',{headers:{...headers,Origin:'https://example.com'}})).status,403)
    const call=(p,data)=>fetch(url.origin+'/api/'+p,{headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined})
    assert.equal((await call('message',{prompt:''})).status,400)
    const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
    assert.equal((await call('source',{name:'one.png',data:png})).status,200)
    const state=await (await call('state')).json();assert.equal(state.source.width,1);assert.equal(state.source.height,1)
    assert.equal((await call('source')).headers.get('content-type'),'image/png')
    assert.equal((await call('stop',{})).status,200)
    assert.equal(JSON.parse(await readFile(join(dir,'session.json'),'utf8')).source.width,1)
    assert.equal((await call('reset',{})).status,200)
    assert.equal((await (await call('state')).json()).source,null)
  }finally{const ended=once(child,'exit');child.kill('SIGTERM');await ended;await rm(dir,{recursive:true,force:true})}
})
