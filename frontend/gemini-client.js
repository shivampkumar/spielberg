class GeminiClient {
    constructor(config) { this.ws=null; this.onOpen=config.onOpen; this.onMessage=config.onMessage; this.onClose=config.onClose; this.onError=config.onError; }
    connect() {
        const proto=location.protocol==="https:"?"wss:":"ws:";
        this.ws=new WebSocket(`${proto}//${location.host}/ws`);
        this.ws.binaryType="arraybuffer";
        this.ws.onopen=()=>{if(this.onOpen)this.onOpen()};
        this.ws.onmessage=(e)=>{if(this.onMessage)this.onMessage(e)};
        this.ws.onclose=(e)=>{if(this.onClose)this.onClose(e)};
        this.ws.onerror=(e)=>{if(this.onError)this.onError(e)};
    }
    send(data){if(this.ws&&this.ws.readyState===WebSocket.OPEN)this.ws.send(data)}
    sendText(t){this.send(t)}
    sendChoice(c){this.send(JSON.stringify({type:"choice",choice:c}))}
    disconnect(){if(this.ws){this.ws.close();this.ws=null}}
    isConnected(){return this.ws&&this.ws.readyState===WebSocket.OPEN}
}
