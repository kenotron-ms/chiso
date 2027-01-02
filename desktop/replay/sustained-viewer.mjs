// Exercise the retained app-owned WKWebView through the ordinary chat utility.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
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
    await helper('type','d');
    report.composerDuringCapture=JSON.parse((await helper('state')).stdout);
  }
  startMotion();
  report.source=await until(getJournal,'warmed 30-second source journal',55000);
  await delay(750);
  report.draws=await desktop.evaluate(()=>window.finishDraws());
  report.presented=null;
  report.closedAfter=await nativeProbe({action:'tabs'});
  assert.equal(report.closedAfter.visible,false);
  if(windowOutput) report.composerAfterMotion=JSON.parse((await helper('state')).stdout);
  await desktop.close();
  const log=()=>readFile(path.join(out,'dev-local.log'),'utf8');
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
