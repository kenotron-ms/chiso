let peer,stream;
window.stopSession=()=>{peer?.close();stream?.getTracks().forEach(t=>t.stop());peer=stream=null;};
window.makeOffer=async()=>{
 stopSession();
 stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30,width:{ideal:1280},height:{ideal:720},displaySurface:'browser'},audio:false,selfBrowserSurface:'exclude'});
 peer=new RTCPeerConnection({iceServers:[]});
 const track=stream.getVideoTracks()[0];track.contentHint='detail';
 const sender=peer.addTrack(track,stream),transceiver=peer.getTransceivers()[0];
 const codecs=RTCRtpSender.getCapabilities('video').codecs;
 transceiver.setCodecPreferences([...codecs.filter(c=>c.mimeType.toLowerCase()==='video/vp8'),...codecs.filter(c=>c.mimeType.toLowerCase()!=='video/vp8')]);
 const parameters=sender.getParameters();parameters.degradationPreference='maintain-resolution';parameters.encodings[0].scaleResolutionDownBy=1;parameters.encodings[0].maxBitrate=4_000_000;parameters.encodings[0].maxFramerate=30;await sender.setParameters(parameters);
 await peer.setLocalDescription(await peer.createOffer());
 if(peer.iceGatheringState!=='complete')await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('ICE gathering timed out')),5000);peer.addEventListener('icegatheringstatechange',()=>{if(peer.iceGatheringState==='complete'){clearTimeout(timeout);resolve();}});});
 return {type:'offer',sdp:peer.localDescription.sdp,settings:track.getSettings()};
};
window.acceptAnswer=async sdp=>{await peer.setRemoteDescription({type:'answer',sdp});return true;};
