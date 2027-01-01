let stream;
const peers=new Map();
window.stopPeer=id=>{peers.get(id)?.close();peers.delete(id);if(!peers.size){stream?.getTracks().forEach(t=>t.stop());stream=null;}return true;};
window.configureCapture=async({width,height,scale})=>{
 if(!stream)return true;
 await stream.getVideoTracks()[0].applyConstraints({width:{ideal:width*scale},height:{ideal:height*scale},resizeMode:'crop-and-scale'});
 for(const peer of peers.values())for(const sender of peer.getSenders()){const p=sender.getParameters();p.degradationPreference='maintain-resolution';p.encodings[0].scaleResolutionDownBy=1;p.encodings[0].maxBitrate=4_000_000*scale*scale;p.encodings[0].maxFramerate=30;await sender.setParameters(p);}
 return true;
};
window.makeOffer=async({id,width,height,scale})=>{
 if(!stream){stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30,width:{ideal:width*scale},height:{ideal:height*scale},displaySurface:'browser'},audio:false,selfBrowserSurface:'exclude'});stream.getVideoTracks()[0].contentHint='detail';}
 const peer=new RTCPeerConnection({iceServers:[]});peers.set(id,peer);
 peer.addTrack(stream.getVideoTracks()[0],stream);const t=peer.getTransceivers()[0],codecs=RTCRtpSender.getCapabilities('video').codecs;
 t.setCodecPreferences([...codecs.filter(c=>c.mimeType.toLowerCase()==='video/h264'),...codecs.filter(c=>c.mimeType.toLowerCase()!=='video/h264')]);
 const p=peer.getSenders()[0].getParameters();p.degradationPreference='maintain-resolution';p.encodings[0].scaleResolutionDownBy=1;p.encodings[0].maxBitrate=4_000_000*scale*scale;p.encodings[0].maxFramerate=30;await peer.getSenders()[0].setParameters(p);await peer.setLocalDescription(await peer.createOffer());
 if(peer.iceGatheringState!=='complete')await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('ICE gathering timed out')),5000);peer.addEventListener('icegatheringstatechange',()=>{if(peer.iceGatheringState==='complete'){clearTimeout(timer);resolve();}});});
 return{type:'offer',sdp:peer.localDescription.sdp,settings:stream.getVideoTracks()[0].getSettings()};
};
window.acceptAnswer=async({id,sdp})=>{await peers.get(id).setRemoteDescription({type:'answer',sdp});return true;};
