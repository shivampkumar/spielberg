const $=id=>document.getElementById(id);
const titleScreen=$("title-screen"),gameScreen=$("game-screen"),gameoverScreen=$("gameover-screen");
const startBtn=$("startBtn"),restartBtn=$("restartBtn"),micBtn=$("micBtn"),sendBtn=$("sendBtn"),disconnectBtn=$("disconnectBtn");
const textInput=$("textInput"),transcript=$("transcript"),sceneImg=$("scene-img"),scenePlaceholder=$("scene-placeholder");
const checkpointTitle=$("checkpoint-title"),statusDot=$("status-dot"),statusText=$("status-text");
const moneyEl=$("money"),repEl=$("reputation"),stressEl=$("stress");
const flashContext=$("flash-context"),flashLine=$("flash-line");
let curNpc=null,curUser=null;

const FLASH_LINES=["Market Street. 2:47 PM.","Demo Day in 45 minutes.","You step off the curb\u2014"];

const media=new MediaHandler();
const gemini=new GeminiClient({
    onOpen:(isFirst)=>{
        media.stopAudioPlayback();
        statusDot.className="dot connected";statusText.textContent="Live";
        if(isFirst){
            localStorage.removeItem("sf_game_state");
            gemini.sendText("The player just got hit by a Waymo on Market Street. They're on the ground, stunned but alive. You are the Waymo's AI system — calmly initiate your incident protocol. A TikToker named Zara is already filming nearby. Begin the scene.");
        }else{
            const saved=localStorage.getItem("sf_game_state");
            if(saved){try{gemini.send(JSON.stringify({type:"restore_state",state:JSON.parse(saved)}))}catch(e){}}
            gemini.sendText("The player reconnected. Continue the current scene naturally.");
        }
    },
    onMessage:(ev)=>{
        if(typeof ev.data==="string"){try{handleMsg(JSON.parse(ev.data))}catch(e){console.error("Failed to parse message:",e)}}
        else media.playAudio(ev.data)
    },
    onClose:()=>{media.stopAudioPlayback();statusDot.className="dot reconnecting";statusText.textContent="Reconnecting..."},
    onError:()=>{statusText.textContent="Error"},
    onReconnectFailed:()=>{statusDot.className="dot disconnected";statusText.textContent="Disconnected"}
});

function handleMsg(m){
    if(m.type==="game_init"){updateHUD(m.game_state);if(m.checkpoint){checkpointTitle.textContent=m.checkpoint.title;addSys(m.checkpoint.description)}}
    else if(m.type==="scene_update"){updateHUD(m.game_state);if(m.image_base64){sceneImg.src=`data:image/png;base64,${m.image_base64}`;sceneImg.classList.remove("hidden");scenePlaceholder.classList.add("hidden")}if(m.game_state&&!m.game_state.alive)setTimeout(()=>showGameOver(m.game_state),2000)}
    else if(m.type==="state_update"){
        updateHUD(m.game_state);
        if(m.npc_name) addSys("\uD83C\uDFAD "+m.npc_name+" appears");
        if(m.game_state&&!m.game_state.alive) setTimeout(()=>showGameOver(m.game_state),2000);
    }
    else if(m.type==="scene_image"){
        if(m.image_base64){sceneImg.src=`data:image/png;base64,${m.image_base64}`;sceneImg.classList.remove("hidden");scenePlaceholder.classList.add("hidden")}
    }
    else if(m.type==="error"){addSys("\u26A0 "+(m.error||"Unknown error"))}
    else if(m.type==="gemini"){
        const parsed=parseNpcLine(m.text);
        if(parsed.name&&!curNpc){curNpc=addNpcMsg(parsed.name,parsed.text)}
        else if(curNpc){curNpc.querySelector(".npc-text").textContent+=m.text;scroll()}
        else{curNpc=addNpcMsg("",m.text)}
    }
    else if(m.type==="user"){if(curUser)curUser.textContent+=m.text;else curUser=addMsg("player",m.text);scroll()}
    else if(m.type==="turn_complete"){curNpc=null;curUser=null}
    else if(m.type==="interrupted"){media.stopAudioPlayback();curNpc=null;curUser=null}
    else if(m.type==="tool_call"&&m.name==="advance_scene"){try{const r=JSON.parse(m.result);if(r.checkpoint){checkpointTitle.textContent=r.checkpoint.title;addSys("\uD83D\uDCCD "+r.checkpoint.title)}}catch(e){console.warn("Tool result parse error:",e)}}
}

function parseNpcLine(text){
    const match=text.match(/^([A-Za-z][A-Za-z0-9 ]{0,20}):\s*/);
    if(match)return{name:match[1],text:text.slice(match[0].length)};
    return{name:"",text:text};
}

function addNpcMsg(name,text){
    const wrapper=document.createElement("div");wrapper.className="msg npc";
    if(name){const label=document.createElement("div");label.className="npc-name";label.textContent=name;wrapper.appendChild(label)}
    const body=document.createElement("span");body.className="npc-text";body.textContent=text;wrapper.appendChild(body);
    transcript.appendChild(wrapper);scroll();return wrapper;
}

function updateHUD(s){
    if(!s)return;
    moneyEl.textContent=s.money;repEl.textContent=s.reputation;stressEl.textContent=s.stress;
    try{localStorage.setItem("sf_game_state",JSON.stringify(s))}catch(e){}
}
function addMsg(type,text){const d=document.createElement("div");d.className=`msg ${type}`;d.textContent=text;transcript.appendChild(d);scroll();return d}
function addSys(text){const d=document.createElement("div");d.className="msg system";d.textContent=text;transcript.appendChild(d);scroll()}
function scroll(){transcript.scrollTop=transcript.scrollHeight}

function playFlashContext(lines){
    return new Promise(resolve=>{
        flashContext.classList.remove("hidden");
        let i=0;
        function showNext(){
            if(i>=lines.length){flashContext.classList.add("hidden");flashLine.textContent="";resolve();return}
            flashLine.textContent=lines[i];
            flashLine.classList.remove("fade-in","fade-out");
            void flashLine.offsetWidth;
            flashLine.classList.add("fade-in");
            setTimeout(()=>{flashLine.classList.add("fade-out");setTimeout(()=>{i++;showNext()},600)},1200);
        }
        showNext();
    });
}

function showGameOver(s){
    gameScreen.classList.add("hidden");gameoverScreen.classList.remove("hidden");
    const t=$("gameover-title"),msg=$("gameover-message");
    if(s.stress>=100){t.textContent="TOTAL MELTDOWN";msg.textContent="The Waymo, the TikToker, the investors, the injuries\u2014it all collapsed. You're a cautionary tale on Hacker News."}
    else if(s.money<=0){t.textContent="BROKE & BRUISED";msg.textContent="Out of money and still limping. The Waymo sent a survey asking you to rate the experience."}
    else if(s.reputation>=50){t.textContent="VIRAL LEGEND";msg.textContent=`${s.reputation} rep and $${s.money} in the bank. Getting hit by that Waymo was the best thing that ever happened to you.`}
    else{t.textContent="THE VERDICT";msg.textContent=`Survived the Waymo incident with $${s.money} and ${s.reputation} rep. The TikTok video still gets views.`}
}

startBtn.onclick=async()=>{
    titleScreen.classList.add("hidden");gameScreen.classList.remove("hidden");
    await media.initializeAudio();
    await playFlashContext(FLASH_LINES);
    gemini.connect();
};

restartBtn.onclick=()=>{localStorage.removeItem("sf_game_state");gameoverScreen.classList.add("hidden");titleScreen.classList.remove("hidden");transcript.innerHTML="";sceneImg.classList.add("hidden");scenePlaceholder.classList.remove("hidden");media.stopAudioPlayback();media.stopAudio();gemini.disconnect()};
micBtn.onclick=async()=>{
    if(media.isRecording){media.stopAudio();gemini.sendAudioStreamEnd();micBtn.textContent="\uD83C\uDFA4 Talk";micBtn.classList.remove("recording")}
    else{await media.startAudio(d=>{if(gemini.isConnected())gemini.send(d)});micBtn.textContent="\u23F9 Stop";micBtn.classList.add("recording")}
};
sendBtn.onclick=sendText;textInput.onkeypress=e=>{if(e.key==="Enter")sendText()};
function sendText(){const t=textInput.value.trim();if(t&&gemini.isConnected()){gemini.sendText(t);addMsg("player",t);textInput.value=""}}
disconnectBtn.onclick=()=>{gemini.disconnect();media.stopAudioPlayback();media.stopAudio();micBtn.textContent="\uD83C\uDFA4 Talk";micBtn.classList.remove("recording")};
