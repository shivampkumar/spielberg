import { useState, useEffect } from "react";
import type { SceneUpdate } from "../hooks/useEngine";

interface Props {
  scene: SceneUpdate | null;
}

export function SceneOverlay({ scene }: Props) {
  const [visibleText, setVisibleText] = useState("");
  const [dialogueIndex, setDialogueIndex] = useState(0);
  const [isRevealing, setIsRevealing] = useState(false);

  useEffect(() => {
    if (!scene) return;

    setVisibleText("");
    setDialogueIndex(0);
    setIsRevealing(true);

    const text = scene.narration;
    let i = 0;
    const interval = setInterval(() => {
      if (i < text.length) {
        setVisibleText(text.slice(0, i + 1));
        i++;
      } else {
        clearInterval(interval);
        setIsRevealing(false);
      }
    }, 25);

    return () => clearInterval(interval);
  }, [scene?.sceneId, scene?.narration]);

  useEffect(() => {
    if (!scene || isRevealing || !scene.dialogue.length) return;

    const timer = setTimeout(() => {
      if (dialogueIndex < scene.dialogue.length) {
        setDialogueIndex((i) => i + 1);
      }
    }, 800);

    return () => clearTimeout(timer);
  }, [isRevealing, dialogueIndex, scene?.sceneId]);

  if (!scene) return null;

  const visibleDialogue = scene.dialogue.slice(0, dialogueIndex);

  return (
    <div className="scene-overlay">
      <div className="scene-narration">
        <p className="narration-text">
          {visibleText}
          {isRevealing && <span className="narration-cursor">|</span>}
        </p>
      </div>

      {visibleDialogue.length > 0 && (
        <div className="scene-dialogue">
          {visibleDialogue.map((char, i) => (
            <div key={i} className="dialogue-line dialogue-line--appear">
              <span className="dialogue-character">{char.characterId}</span>
              <span className="dialogue-text">"{char.dialogue}"</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
