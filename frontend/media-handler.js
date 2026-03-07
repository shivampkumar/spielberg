class MediaHandler {
    constructor(){this.audioContext=null;this.mediaStream=null;this.audioWorkletNode=null;this.nextStartTime=0;this.scheduledSources=[];this.isRecording=false}
    async initializeAudio(){
        if(!window.isSecureContext){throw new Error("Mic requires a secure context. Open http://localhost:8000 instead of http://0.0.0.0:8000")}
        if(!this.audioContext){this.audioContext=new(window.AudioContext||window.webkitAudioContext)();await this.audioContext.audioWorklet.addModule("/static/pcm-processor.js")}
        if(this.audioContext.state==="suspended")await this.audioContext.resume()
    }
    async startAudio(onData){
        await this.initializeAudio();
        if(!navigator.mediaDevices){throw new Error("Mic requires a secure context. Open http://localhost:8000 instead of http://0.0.0.0:8000")}
        this.mediaStream=await navigator.mediaDevices.getUserMedia({audio:true});
        const src=this.audioContext.createMediaStreamSource(this.mediaStream);
        this.audioWorkletNode=new AudioWorkletNode(this.audioContext,"pcm-processor");
        this.audioWorkletNode.port.onmessage=(e)=>{if(this.isRecording){const d=this._downsample(e.data,this.audioContext.sampleRate,16000);onData(this._f32toI16(d))}};
        src.connect(this.audioWorkletNode);
        const g=this.audioContext.createGain();g.gain.value=0;this.audioWorkletNode.connect(g);g.connect(this.audioContext.destination);
        this.isRecording=true
    }
    stopAudio(){this.isRecording=false;if(this.mediaStream){this.mediaStream.getTracks().forEach(t=>t.stop());this.mediaStream=null}if(this.audioWorkletNode){this.audioWorkletNode.disconnect();this.audioWorkletNode=null}}
    playAudio(buf){
        if(!this.audioContext)return;if(this.audioContext.state==="suspended")this.audioContext.resume();
        const pcm=new Int16Array(buf),f=new Float32Array(pcm.length);for(let i=0;i<pcm.length;i++)f[i]=pcm[i]/32768;
        const b=this.audioContext.createBuffer(1,f.length,24000);b.getChannelData(0).set(f);
        const s=this.audioContext.createBufferSource();s.buffer=b;s.connect(this.audioContext.destination);
        const now=this.audioContext.currentTime;this.nextStartTime=Math.max(now,this.nextStartTime);s.start(this.nextStartTime);this.nextStartTime+=b.duration;
        this.scheduledSources.push(s);s.onended=()=>{const i=this.scheduledSources.indexOf(s);if(i>-1)this.scheduledSources.splice(i,1)}
    }
    stopAudioPlayback(){this.scheduledSources.forEach(s=>{try{s.stop()}catch(e){}});this.scheduledSources=[];if(this.audioContext)this.nextStartTime=this.audioContext.currentTime}
    _downsample(buf,sr,out){if(out===sr)return buf;const r=sr/out,n=Math.round(buf.length/r),res=new Float32Array(n);for(let i=0;i<n;i++){const s=Math.round(i*r),e=Math.round((i+1)*r);let a=0,c=0;for(let j=s;j<e&&j<buf.length;j++){a+=buf[j];c++}res[i]=a/c}return res}
    _f32toI16(buf){const b=new Int16Array(buf.length);for(let i=0;i<buf.length;i++)b[i]=Math.min(1,Math.max(-1,buf[i]))*0x7FFF;return b.buffer}
}
