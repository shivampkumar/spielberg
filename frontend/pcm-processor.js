class PCMProcessor extends AudioWorkletProcessor {
    constructor(){super();this.bufferSize=4096;this.buffer=new Float32Array(this.bufferSize);this.idx=0}
    process(inputs){const input=inputs[0];if(!input||!input.length)return true;const d=input[0];for(let i=0;i<d.length;i++){this.buffer[this.idx++]=d[i];if(this.idx>=this.bufferSize){this.port.postMessage(this.buffer);this.idx=0}}return true}
}
registerProcessor("pcm-processor",PCMProcessor);
