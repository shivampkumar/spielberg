import { useEffect, useMemo } from "react";
import { useEngine } from "./hooks/useEngine";
import { useVoice } from "./hooks/useVoice";
import { CinematicPlayer } from "./components/CinematicPlayer";
import { SceneOverlay } from "./components/SceneOverlay";
import { ActionInput } from "./components/ActionInput";
import { HUD } from "./components/HUD";

export default function App() {
  const {
    connectionState,
    currentScene,
    worldState,
    isProcessing,
    statusText,
    sceneHistory,
    connect,
    sendAction,
    sendVoiceInput,
    setVoiceHandler,
    timerMs,
    timerLabel,
    ambientEvents,
    reaction,
  } = useEngine();

  const { playAudio } = useVoice();

  useEffect(() => {
    setVoiceHandler((audio, mime) => {
      playAudio(audio, mime);
    });
    return () => setVoiceHandler(null);
  }, [setVoiceHandler, playAudio]);

  // Don't auto-connect — wait for user click on "Start the Clock"
  // so the browser allows AudioContext + audio playback (requires user gesture).

  const previousScene = useMemo(() => {
    if (sceneHistory.length < 2) return null;
    return sceneHistory[sceneHistory.length - 2];
  }, [sceneHistory]);

  const isTerminal = useMemo(() => {
    if (!currentScene) return false;
    return currentScene.sceneId.startsWith("ending_");
  }, [currentScene?.sceneId]);

  if (connectionState === "disconnected") {
    return (
      <div className="app app--splash">
        <div className="splash">
          <div className="splash-badge">A REALTIME BRANCHING EXPERIENCE</div>
          <h1 className="splash-title">SERIES A-CCIDENT</h1>
          <p className="splash-subtitle">3 minutes. 1 Waymo. 0 runway.</p>
          <div className="splash-tagline">
            A startup founder gets hit by a self-driving car mid-pitch. You have 3 minutes before the ambulance arrives. What do you do?
          </div>
          <button className="splash-button" onClick={connect}>
            <span>Start the Clock</span>
          </button>
          <div className="splash-credits">
            Powered by Gemini &middot; Dark Tech Comedy
          </div>
        </div>
        <div className="splash-bg" />
      </div>
    );
  }

  if (connectionState === "connecting" && !currentScene) {
    return (
      <div className="app app--loading">
        <div className="loading">
          <div className="loading-film">
            <div className="loading-frame" />
            <div className="loading-frame" />
            <div className="loading-frame" />
          </div>
          <p>The projector warms up...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="cinema-container">
        <CinematicPlayer scene={currentScene} previousScene={previousScene} />
        <SceneOverlay scene={currentScene} />
      </div>

      <div className="controls-container">
        <ActionInput
          onSubmit={sendAction}
          onVoiceSubmit={sendVoiceInput}
          disabled={isProcessing || connectionState !== "connected"}
          isTerminal={isTerminal}
        />
      </div>

      <HUD
        worldState={worldState}
        statusText={statusText}
        isProcessing={isProcessing}
        connectionState={connectionState}
        timerMs={timerMs}
        timerLabel={timerLabel}
        ambientEvents={ambientEvents}
        reaction={reaction}
      />
    </div>
  );
}
