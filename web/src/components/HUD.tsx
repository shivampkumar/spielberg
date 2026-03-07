import type { WorldState, AmbientEvent } from "../hooks/useEngine";

interface Props {
  worldState: WorldState | null;
  statusText: string;
  isProcessing: boolean;
  connectionState: string;
  timerMs: number | null;
  timerLabel: string;
  ambientEvents: AmbientEvent[];
  reaction: { expression: string; emotion: string } | null;
}

const FUTURE_LABELS: Record<string, string> = {
  pivot: "Pivot",
  viral: "Viral",
  lawsuit: "Lawsuit",
  spin: "Spin",
  honest: "Truth",
  failure: "Failure",
};

const FUTURE_COLORS: Record<string, string> = {
  pivot: "#69F0AE",
  viral: "#FF4081",
  lawsuit: "#448AFF",
  spin: "#FFAB40",
  honest: "#B2FF59",
  failure: "#FF1744",
};

const CHAR_LABELS: Record<string, string> = {
  waymo_ai: "WAYMO",
  tiktoker: "ZARA",
  investor: "MARCUS",
  founder: "YOU",
  narrator: "NARRATOR",
};

function formatTimer(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function HUD({ worldState, statusText, isProcessing, connectionState, timerMs, timerLabel, ambientEvents, reaction }: Props) {
  if (!worldState) return null;

  const topFuture = Object.entries(worldState.macroFutureWeights)
    .sort(([, a], [, b]) => b - a)[0];

  const isUrgent = timerMs !== null && timerMs < 30_000;

  return (
    <div className="hud">
      <div className="hud-top">
        {timerMs !== null && (
          <div className={`hud-timer ${isUrgent ? "hud-timer--urgent" : ""}`}>
            <div className="hud-timer-label">{timerLabel}</div>
            <div className="hud-timer-value">{formatTimer(timerMs)}</div>
          </div>
        )}
        <div className="hud-turn">ACT {Math.min(5, Math.floor(worldState.turnNumber / 2) + 1)}</div>
        {connectionState !== "connected" && (
          <div className="hud-connection hud-connection--disconnected">OFFLINE</div>
        )}
      </div>

      {statusText && (
        <div className={`hud-status ${isProcessing ? "hud-status--processing" : ""}`}>
          {statusText}
        </div>
      )}

      {/* Ambient event feed */}
      {ambientEvents.length > 0 && (
        <div className="hud-ambient-feed">
          {ambientEvents.map((event) => (
            <div key={event.id} className="hud-ambient-event">
              <span className="hud-ambient-char">{CHAR_LABELS[event.characterId] || event.characterId}</span>
              <span className="hud-ambient-text">{event.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Reaction indicator */}
      {reaction && (
        <div className="hud-reaction">
          <span className="hud-reaction-label">DETECTED</span>
          <span className="hud-reaction-value">{reaction.expression}</span>
        </div>
      )}

      <div className="hud-futures">
        {Object.entries(worldState.macroFutureWeights)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 4)
          .map(([key, value]) => (
            <div key={key} className="hud-future">
              <div className="hud-future-label">{FUTURE_LABELS[key]}</div>
              <div className="hud-future-bar">
                <div
                  className="hud-future-fill"
                  style={{
                    width: `${Math.round(value * 100)}%`,
                    backgroundColor: FUTURE_COLORS[key],
                  }}
                />
              </div>
            </div>
          ))}
      </div>

      {topFuture && (
        <div className="hud-dominant" style={{ color: FUTURE_COLORS[topFuture[0]] }}>
          → {FUTURE_LABELS[topFuture[0]]}
        </div>
      )}
    </div>
  );
}
