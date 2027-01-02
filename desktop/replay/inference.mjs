// Only the inference adapter is substituted. Chiso creates and validates the
// actual chat IDs, origin capabilities and local bearer in the dev-local runtime.
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
const socket = process.argv[2], dir = path.join(path.dirname(socket),'fixture-origin');
if (!process.env.REPLAY_NAME || !socket.startsWith('/tmp/chiso-'+process.env.REPLAY_NAME+'/')) throw Error('wrong runtime');
mkdirSync(dir,{recursive:true,mode:0o700});
createServer(conn=>{
  conn.on('error',()=>{});
  createInterface({input:conn}).on('line',line=>{
    const c=JSON.parse(line);
    let result={};
    if(c.op==='start' && /^[a-f0-9]{32}$/.test(c.sessionId)){
      writeFileSync(path.join(dir,c.sessionId),c.originToken,{mode:0o600});
      result={status:'ready'};
    }else if(c.op==='send'){result={status:'accepted',inputId:c.input.id}}
    conn.write(JSON.stringify({v:1,requestId:c.requestId,result})+'\n');
  });
}).listen(socket);
