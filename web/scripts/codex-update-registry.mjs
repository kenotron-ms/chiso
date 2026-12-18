// Controlled npm registry used only by the real browser/sessiond update rehearsal.
import http from 'node:http';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
export function startCodexRegistry(root,port=18746) {
mkdirSync(root,{recursive:true});
const versions={};const files={};const requests=[];
function add(version,{os,cpu,bin=true,optionalDependencies,scripts,versionDelayMs=0}={}){
 const dir=root+'/'+version;mkdirSync(dir+'/package',{recursive:true});
 const pkg={name:'@openai/codex',version,...(os?{os}:{}),...(cpu?{cpu}:{}),...(bin?{bin:{codex:'bin/codex.js'}}:{}),...(optionalDependencies?{optionalDependencies}:{}),...(scripts?{scripts}:{})};
 writeFileSync(dir+'/package/package.json',JSON.stringify(pkg));
 if(bin){mkdirSync(dir+'/package/bin',{recursive:true});writeFileSync(dir+'/package/bin/codex.js',`#!/usr/bin/env node\n${optionalDependencies?`require.resolve('@openai/codex-'+process.platform+'-'+process.arch+'/package.json');`:''}if(process.argv.includes('--version')){setTimeout(()=>{console.log('codex-cli ${version}');process.exit(0)},${versionDelayMs});}else{console.error('controlled Codex fixture supports version inspection only');process.exit(1);}\n`,{mode:0o755});}
 execFileSync('tar',['-czf',dir+'/package.tgz','-C',dir,'package']);const data=readFileSync(dir+'/package.tgz');
 files[version]=data;versions[version]={...pkg,dist:{tarball:`http://127.0.0.1:${port}/tar/${version}.tgz`,integrity:'sha512-'+createHash('sha512').update(data).digest('base64'),shasum:createHash('sha1').update(data).digest('hex')}};
}
add('0.174.0');add('0.174.1',{versionDelayMs:6000});add('0.175.0');add('0.175.0-alpha.9');add('0.175.0-alpha.9-win32-x64',{os:['win32'],cpu:['x64'],bin:false});
for(const os of ['linux','darwin','win32'])for(const cpu of ['x64','arm64'])add(`0.176.0-${os}-${cpu}`,{os:[os],cpu:[cpu],bin:false});
add('0.176.0',{optionalDependencies:Object.fromEntries(['linux','darwin','win32'].flatMap(os=>['x64','arm64'].map(cpu=>[`@openai/codex-${os}-${cpu}`,`npm:@openai/codex@0.176.0-${os}-${cpu}`])))});
add('0.176.1',{optionalDependencies:Object.fromEntries(['linux','darwin'].flatMap(os=>['x64','arm64'].map(cpu=>[`@openai/codex-${os}-${cpu}`,'npm:@openai/codex@0.175.0-alpha.9-win32-x64'])))});
add('0.177.0',{scripts:{postinstall:"node -e \"require('fs').writeFileSync('bin/codex.js', 'broken');process.exit(41)\""}});
add('0.178.0-alpha.1');add('0.178.0-alpha.2');add('0.178.0-alpha.10');
add('0.176.2',{optionalDependencies:{'@openai/codex-win32-x64':'npm:@openai/codex@0.176.0-win32-x64'}});
add('0.176.3',{os:['!darwin','!linux']});

let latest='0.174.0',alpha='0.178.0-alpha.2',cacheAge=0,visibleVersions;
const server=http.createServer(async(req,res)=>{
 requests.push({method:req.method,path:req.url});
 if(req.url==='/control'&&req.method==='POST'){let body='';for await(const chunk of req)body+=chunk;latest=JSON.parse(body).latest;res.end(JSON.stringify({latest}));return}
 if(req.url==='/requests'){res.end(JSON.stringify(requests));return}
 if(req.url.startsWith('/tar/')){const version=req.url.slice(5,-4);if(files[version]){res.end(files[version]);return}}
 if(decodeURIComponent(req.url.split('?')[0])==='/@openai/codex'){
  const inventory=visibleVersions?Object.fromEntries(Object.entries(versions).filter(([version])=>visibleVersions.includes(version))):versions;
  res.setHeader('content-type','application/json');res.setHeader('cache-control','max-age='+cacheAge);res.end(JSON.stringify({name:'@openai/codex','dist-tags':{latest,alpha,'alpha-win32-x64':'0.175.0-alpha.9-win32-x64'},versions:inventory}));return
 }
 if(req.url.startsWith('/-/npm/v1/security')){res.end('{}');return}
 res.statusCode=404;res.end('{}');
});
return new Promise(resolve=>server.listen(port,'127.0.0.1',()=>resolve({server,requests,versions,setLatest:value=>{latest=value},setAlpha:value=>{alpha=value},setVisibleVersions:value=>{visibleVersions=value},setCacheAge:value=>{cacheAge=value},url:`http://127.0.0.1:${port}/` })));
}
