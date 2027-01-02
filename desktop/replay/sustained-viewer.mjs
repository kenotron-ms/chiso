// Exercise the retained app-owned WKWebView through the ordinary chat utility.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { withSharedContext } from '../../web/scripts/browser/client.mjs';
import { decodeBand } from './sustained-page.mjs';

async function until(check, label, timeout=12000) {
  const end = Date.now()+timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (Date.now()<end);
  throw Error('Timed out waiting for '+label);
}

export async function observeSustained({desktop, report, openPane, native, nativeProbe,
  foregroundState, state, requests, run, out, getJournal, startMotion}) {
  const helper=(...args)=>native(process.env.REPLAY_FOCUS_HELPER,args);
  await desktop.evaluate(chat=>localStorage.setItem('chiso.sdk.utility.width.'+chat,'1285'),report.chat);
  await openPane(desktop,2300,881);
  const view=desktop.locator('chiso-browser-view'), canvas=view.locator('canvas');
  await canvas.waitFor({state:'visible'});
  await view.getByRole('button',{name:'Take control',exact:true}).click();
  await view.getByRole('button',{name:'Release',exact:true}).waitFor();

  report.focusDuring=await foregroundState();
  await helper('type','b');
  // A native text service can revise the existing prefix independently. Track
  // the posted key and its destination, and retain the actual text for review.
  let lastFocus=report.focusDuring;
  try {
    report.focusAfterKey=await until(async()=>{
      lastFocus=await foregroundState();
      const typed=lastFocus.events.slice(report.focusDuring.events.length)
        .some(e=>e.key==='b' && e.type==='keydown' && e.trusted);
      return typed && lastFocus.value.endsWith('b') && lastFocus;
    },'trusted local b');
    assert.equal(report.focusAfterKey.active,report.foreground);
    assert.ok(report.focusAfterKey.focused && report.focusAfterKey.field==='local');
  } catch(error) {
    report.focusAfterKey=lastFocus;
    report.focusGap=String(error);
    if (!process.env.REPLAY_WINDOW_OUTPUT) throw error;
  }
  await helper('press','Close utility pane');
  report.closedBefore=await until(async()=>{
    const listing=await nativeProbe({action:'tabs'});
    return !listing.visible && listing;
  },'closed Browser pane');
  await helper('composer');
  await helper('type','c');
  report.chatComposer=JSON.parse((await helper('state')).stdout);
  await delay(500);
  const pane=await view.locator('.viewport').boundingBox();
  if(pane.width!==1280) {
    await desktop.locator('aside[aria-label="Right drawer"]').evaluate((el,delta)=>{
      el.style.setProperty('--utility-width',(el.getBoundingClientRect().width+delta)+'px');
    },1280-pane.width);
  }
  if(pane.height!==800) await desktop.setViewportSize({width:2300,height:Math.round(881+800-pane.height)});
  function geometry(canvas) {
    const rect=canvas.getBoundingClientRect();
    return {pixels:[canvas.width,canvas.height],css:[rect.width,rect.height],origin:[rect.x,rect.y],
      window:[innerWidth,innerHeight],dpr:devicePixelRatio,ua:navigator.userAgent};
  }
  // Record any unsupported geometry and finish the motion measurement even then.
  await until(async()=>{
    report.geometry=await canvas.evaluate(geometry);
    return report.geometry.pixels.join(',')==='1280,800' && report.geometry.css.join(',')==='1280,800';
  },'1280 × 800 canvas',3500).catch(error=>{report.geometryGap=String(error)});
  report.geometry=await canvas.evaluate(geometry);
  await desktop.screenshot({path:path.join(out,'motion-viewer.png')});
  await desktop.addScriptTag({content:'window.readMotionBand='+decodeBand.toString()});
  await canvas.evaluate(c=>{
    const ctx=c.getContext('2d'), draw=ctx.drawImage, rows=[];
    ctx.drawImage=function(...args) {
      draw.apply(this,args);
      const stamp=performance.now(),id=window.readMotionBand(c);
      rows.push({id,t:performance.timeOrigin+stamp,readMs:performance.now()-stamp});
    };
    window.finishDraws=()=>{delete ctx.drawImage;return rows};
  });
  const windowOutput=process.env.REPLAY_WINDOW_OUTPUT;
  let observerExit;
  if (windowOutput) {
    const window=JSON.parse(await readFile(path.join(windowOutput,'window.json'),'utf8'));
    assert.equal(window.display,window.wanted);
    assert.equal(window.key,false);
    assert.equal(window.scale,1);
    report.captureWindow=window;
    await native('screencapture',['-x','-o','-l',String(window.local),path.join(out,'local-marker.png')]);
    const observer=spawn(process.env.REPLAY_WINDOW_OBSERVER,[windowOutput],{stdio:'inherit'});
    let finished=false;
    observerExit=new Promise(resolve=>{
      observer.once('exit',(code,signal)=>{finished=true;resolve({code,signal})});
      observer.once('error',error=>{finished=true;resolve({error:String(error)})});
    });
    await until(async()=>{
      if(finished) throw Error('Window observer exited before capture');
      return readFile(path.join(windowOutput,'observer-ready.json'),'utf8').catch(()=>false);
    },'single-window capture');
    report.observerFilter=JSON.parse(await readFile(path.join(windowOutput,'filter.json'),'utf8'));
    assert.equal(report.observerFilter.pid,window.pid,'observer must capture the retained app');
    assert.equal(report.observerFilter.id,window.window,'observer must capture the retained source window');
    await helper('type','b');
    report.composerDuringCapture=JSON.parse((await helper('state')).stdout);
  }
  const pauseJPEG=windowOutput && process.env.REPLAY_PAUSE_JPEG==='true';
  const pauseFile=path.join(out,'pause-jpeg');
  const log=()=>readFile(path.join(out,'dev-local.log'),'utf8');
  try {
    if (pauseJPEG) {
      await writeFile(pauseFile,report.target,{flag:'wx'});
      const prefix='replay JPEG paused '+report.target+' completed=';
      const completed=await until(async()=>{
        const ack=(await log()).split(prefix)[1];
        return ack && Number.parseInt(ack,10);
      },'JPEG producer pause acknowledgement');
      report.pause={completed,counts:[]};
      assert.equal(await requests(),completed,'every requested JPEG completed before pause');
      // Control state uses a separate path from frame credit.
      await view.getByRole('button',{name:'Release',exact:true}).click();
      await view.getByRole('button',{name:'Take control',exact:true}).click();
      await view.getByRole('button',{name:'Release',exact:true}).waitFor();
      report.pause.controlRoundTrip=true;
    }
    const checkCount=async()=>{
      const n=await requests();
      report.pause.counts.push({t:Date.now(),n});
      assert.equal(n,report.pause.completed,'JPEG requested while paused');
    };
    if (pauseJPEG) await checkCount();
    startMotion();
    if (pauseJPEG) {
      const deadline=Date.now()+55000;
      while (!(report.source=getJournal())) {
        if (Date.now()>=deadline) throw Error('Timed out waiting for source journal');
        await delay(1000);
        await checkCount();
      }
    } else {
      report.source=await until(getJournal,'warmed 30-second source journal',55000);
    }
    await delay(750);
    if (pauseJPEG) await checkCount();
  } finally {
    if (pauseJPEG) await rm(pauseFile,{force:true});
  }
  if (pauseJPEG) {
    const lastID=report.source.rows.at(-1).id;
    report.resumed=await until(async()=>{
      const id=await canvas.evaluate(c=>window.readMotionBand(c));
      if (id===null || id<lastID) return false;
      return {id,lastJournalID:lastID,t:Date.now(),requests:await requests(),
        target:await view.getByRole('combobox').inputValue()};
    },'current JPEG after polling resumed');
    assert.equal(report.resumed.target,report.target);
    assert.ok(report.resumed.requests>report.pause.completed);
  }
  report.draws=await desktop.evaluate(()=>window.finishDraws());
  report.presented=null;
  report.closedAfter=await nativeProbe({action:'tabs'});
  assert.equal(report.closedAfter.visible,false);
  if(windowOutput) report.composerAfterMotion=JSON.parse((await helper('state')).stdout);
  await desktop.close();
  const stops=async()=>(await log()).split('chat browser capture stopped: '+report.target).length-1;
  await until(async()=>await stops()===1,'last viewer stop');
  await delay(500);
  report.idleStart=await requests();
  await delay(1800);
  report.idleEnd=await requests();
  if(windowOutput) {
    report.observerExit=await observerExit;
    assert.deepEqual(report.observerExit,{code:0,signal:null});
    report.composerAfterDetach=JSON.parse((await helper('state')).stdout);
  }
  assert.equal(report.idleStart,report.idleEnd);
  await withSharedContext({owner:run+'-reconnect'},async({context})=>{
    const replacement=await context.newPage();
    await openPane(replacement,1360,860);
    const view=replacement.locator('chiso-browser-view');
    await view.locator('canvas').waitFor({state:'visible'});
    report.reattached=await view.getByRole('combobox').inputValue();
    report.after=await state();
    assert.equal(report.reattached,report.target);
    assert.deepEqual(report.after,{marker:report.before.marker,draft:'Mac motion draft'});
  });
  await until(async()=>await stops()===2,'replacement viewer stop');
  report.stops=await stops();
  report.starts=(await log()).split('chat browser capture started: '+report.target).length-1;
  assert.equal(report.starts,2);
}
