import { useState, useRef, useEffect } from "react";
import { useVoice } from "../hooks/useVoice";

interface Props {
  onSubmit: (text: string) => void;
  onVoiceSubmit: (audioBase64: string, mimeType: string) => void;
  disabled: boolean;
  isTerminal: boolean;
}

const PLACEHOLDER_ACTIONS = [
  "Open the door...",
  "Grab the gun and wait...",
  "Ask her what she wants...",
  "Look through the peephole...",
  "Pour another bourbon...",
  "Say nothing. Just stare...",
  "Check the window for an exit...",
  "Light a cigarette and think...",
];

export function ActionInput({ onSubmit, onVoiceSubmit, disabled, isTerminal }: Props) {
  const [text, setText] = useState("");
  const [placeholder, setPlaceholder] = useState(PLACEHOLDER_ACTIONS[0]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { isRecording, startRecording, stopRecording } = useVoice();

  useEffect(() => {
    const interval = setInterval(() => {
      setPlaceholder(
        PLACEHOLDER_ACTIONS[Math.floor(Math.random() * PLACEHOLDER_ACTIONS.length)],
      );
    }, 4000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!disabled && inputRef.current) {
      inputRef.current.focus();
    }
  }, [disabled]);

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSubmit(trimmed);
    setText("");
  };

  const handleVoiceToggle = async () => {
    if (isRecording) {
      const audioBase64 = await stopRecording();
      if (audioBase64) {
        onVoiceSubmit(audioBase64, "audio/webm");
      }
    } else {
      await startRecording();
    }
  };

  if (isTerminal) {
    return (
      <div className="action-input action-input--terminal">
        <div className="terminal-message">
          <span className="terminal-fin">FIN</span>
          <p>The story has reached its conclusion.</p>
          <button
            className="terminal-restart"
            onClick={() => window.location.reload()}
          >
            Play Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="action-input">
      <div className="action-input-container">
        <button
          onClick={handleVoiceToggle}
          disabled={disabled}
          className={`action-mic ${isRecording ? "action-mic--recording" : ""}`}
          title={isRecording ? "Stop recording" : "Hold to speak"}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            {isRecording ? (
              <rect x="6" y="6" width="12" height="12" rx="2" />
            ) : (
              <>
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </>
            )}
          </svg>
        </button>

        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
          rows={2}
          className="action-textarea"
        />
        <button
          onClick={handleSubmit}
          disabled={disabled || !text.trim()}
          className="action-submit"
        >
          {disabled ? (
            <span className="submit-loading" />
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M5 12h14M12 5l7 7-7 7" />
            </svg>
          )}
        </button>
      </div>
      <div className="action-hint">
        Press Enter to act, or use the mic to speak. Do anything — talk, move, fight, investigate...
      </div>
    </div>
  );
}
