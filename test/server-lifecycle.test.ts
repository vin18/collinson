import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'collinson-lifecycle-'));
  t.after(() => rm(path, {recursive:true,force:true})); return path;
}
function launch(t: TestContext, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/server.js', import.meta.url))], { env: {...process.env,...env}, stdio:['ignore','pipe','pipe'] });
  let output=''; child.stdout.on('data',chunk=>output+=chunk); child.stderr.on('data',chunk=>output+=chunk);
  const exited=once(child,'exit');
  const deadline=setTimeout(()=>child.kill('SIGKILL'),5000);
  exited.finally(()=>clearTimeout(deadline));
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await exited;});
  return {child,exited,output:()=>output};
}

test('server rejects invalid port and invalid SQLite file with controlled startup errors',async t=>{
  const path=await directory(t);
  const invalidPort=launch(t,{PORT:'invalid',DB_PATH:join(path,'unused.sqlite')});
  assert.equal((await invalidPort.exited)[0],1); assert.match(invalidPort.output(),/Startup failed:/);
  const invalidDbPath=join(path,'bad.sqlite'); await writeFile(invalidDbPath,'not a sqlite file');
  const invalidDb=launch(t,{PORT:'0',DB_PATH:invalidDbPath});
  assert.equal((await invalidDb.exited)[0],1); assert.match(invalidDb.output(),/STORAGE_ERROR/);
});

test('occupied port exits cleanly instead of leaving a partially started server',async t=>{
  const path=await directory(t);
  const occupied=createServer();occupied.listen(0,'127.0.0.1');await once(occupied,'listening');
  t.after(()=>new Promise(resolve=>occupied.close(resolve)));
  const process=launch(t,{PORT:String((occupied.address() as AddressInfo).port),DB_PATH:join(path,'occupied.sqlite')});
  assert.equal((await process.exited)[0],1); assert.match(process.output(),/EADDRINUSE/);
});

test('actual server entry point handles a local query and SIGTERM without external API calls',async t=>{
  const path=await directory(t);
  const process=launch(t,{PORT:'0',DB_PATH:join(path,'test.sqlite')});
  const url=await new Promise<string>((resolve,reject)=>{
    process.child.stdout.on('data',()=>{const match=process.output().match(/http:\/\/127\.0\.0\.1:\d+\/graphql/);if(match)resolve(match[0]);});
    process.child.once('exit',()=>reject(new Error('Server exited before listening')));
  });
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'{__typename}'})});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{data:{__typename:'Query'}});
  process.child.kill('SIGTERM');assert.equal((await process.exited)[0],0);
  assert.match(process.output(),/"event":"graphql_request"/);assert.match(process.output(),/"event":"shutdown","forced":false/);
});
