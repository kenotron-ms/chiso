// Create the owning chat through the ordinary same-origin browser API before
// the native app starts. Both isolated fixtures then use this server-issued ID.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withSharedContext } from '../../web/scripts/browser/client.mjs';

await withSharedContext({owner:process.env.REPLAY_NAME+'-owner'}, async ({context})=>{
  const page=await context.newPage();
  await page.goto('http://127.0.0.1:8341');
  const chat=await page.evaluate(async projectPath=>{
    const res=await fetch('/api/sdk-chats',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({harness:'claude',projectPath,prompt:'Shared view fixture',memoryExcluded:true,useHarnessDefault:true})});
    if(res.status!==201) throw Error(await res.text());
    return (await res.json()).id;
  },process.cwd());
  assert.match(chat,/^[a-f0-9]{32}$/);
  await writeFile(path.join(process.env.REPLAY_OUTPUT,'owner.txt'),chat+'\n');
});
