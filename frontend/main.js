const $=id=>document.getElementById(id);
const titleScreen=$("title-screen"),gameScreen=$("game-screen"),gameoverScreen=$("gameover-screen");
const startBtn=$("startBtn"),restartBtn=$("restartBtn"),micBtn=$("micBtn"),sendBtn=$("sendBtn"),disconnectBtn=$("disconnectBtn");
const textInput=$("textInput"),transcript=$("transcript"),sceneImg=$("scene-img"),scenePlaceholder=$("scene-placeholder");
const checkpointTitle=$("checkpoint-title"),statusDot=$("status-dot"),statusText=$("status-text");
const moneyEl=$("money"),repEl=$("reputation"),stressEl=$("stress");
let curNarrator=null,curUser=null;

const media=new MediaHandler();
const gemini=new GeminiClient({
    onOpen:()=>{
        statusDot.className="dot connected";statusText.textContent="Live";
        gemini.sendText("Start the game. The player just landed at SFO with $500, a laptop, and a dream. Narrate the opening scene dramatically and present the first choice. Call advance_scene with the opening scene description.");
    },
    onMessage:(ev)=>{
        if(typeof ev.data==="string"){try{handleMsg(JSON.parse(ev.data))}catch(e){console.error(e)}}
        else media.playAudio(ev.data)
    },
    onClose:()=>{statusDot.className="dot disconnected";statusText.textContent="Offline"},
    onError:()=>{statusText.textContent="Error"}
});

function handleMsg(m){
    if(m.type==="game_init"){updateHUD(m.game_state);if(m.checkpoint){checkpointTitle.textContent=m.checkpoint.title;addSys(m.checkpoint.description)}}
    else if(m.type==="scene_update"){updateHUD(m.game_state);if(m.image_base64){sceneImg.src=`data:image/png;base64,${m.image_base64}`;sceneImg.classList.remove("hidden");scenePlaceholder.classList.add("hidden")}if(m.game_state&&!m.game_state.alive)setTimeout(()=>showGameOver(m.game_state),2000)}
    else if(m.type==="gemini"){if(curNarrator)curNarrator.textContent+=m.text;else curNarrator=addMsg("narrator",m.text);scroll()}
    else if(m.type==="user"){if(curUser)curUser.textContent+=m.text;else curUser=addMsg("player",m.text);scroll()}
    else if(m.type==="turn_complete"){curNarrator=null;curUser=null}
    else if(m.type==="interrupted"){media.stopAudioPlayback();curNarrator=null;curUser=null}
    else if(m.type==="tool_call"&&m.name==="advance_scene"){try{const r=JSON.parse(m.result);if(r.checkpoint){checkpointTitle.textContent=r.checkpoint.title;addSys("📍 "+r.checkpoint.title)}}catch(e){}}
}

function updateHUD(s){if(!s)return;moneyEl.textContent=s.money;repEl.textContent=s.reputation;stressEl.textContent=s.stress}
function addMsg(type,text){const d=document.createElement("div");d.className=`msg ${type}`;d.textContent=text;transcript.appendChild(d);scroll();return d}
function addSys(text){const d=document.createElement("div");d.className="msg system";d.textContent=text;transcript.appendChild(d);scroll()}
function scroll(){transcript.scrollTop=transcript.scrollHeight}

function showGameOver(s){
    gameScreen.classList.add("hidden");gameoverScreen.classList.remove("hidden");
    const t=$("gameover-title"),msg=$("gameover-message");
    if(s.stress>=100){t.textContent="BURNOUT";msg.textContent="The stress of SF got you. You're a cautionary tale at YC office hours."}
    else if(s.money<=0){t.textContent="BROKE";msg.textContent="Out of money. Time to move back to the Midwest."}
    else{t.textContent="THE END";msg.textContent=`Survived SF with $${s.money} and ${s.reputation} rep. Not bad.`}
}

startBtn.onclick=async()=>{titleScreen.classList.add("hidden");gameScreen.classList.remove("hidden");await media.initializeAudio();gemini.connect()};
restartBtn.onclick=()=>{gameoverScreen.classList.add("hidden");titleScreen.classList.remove("hidden");transcript.innerHTML="";sceneImg.classList.add("hidden");scenePlaceholder.classList.remove("hidden");gemini.disconnect()};
micBtn.onclick=async()=>{
    if(media.isRecording){media.stopAudio();micBtn.textContent="🎤 Talk";micBtn.classList.remove("recording")}
    else{await media.startAudio(d=>{if(gemini.isConnected())gemini.send(d)});micBtn.textContent="⏹ Stop";micBtn.classList.add("recording")}
};
sendBtn.onclick=sendText;textInput.onkeypress=e=>{if(e.key==="Enter")sendText()};
function sendText(){const t=textInput.value.trim();if(t&&gemini.isConnected()){gemini.sendText(t);addMsg("player",t);textInput.value=""}}
disconnectBtn.onclick=()=>{gemini.disconnect();media.stopAudio();micBtn.textContent="🎤 Talk";micBtn.classList.remove("recording")};
