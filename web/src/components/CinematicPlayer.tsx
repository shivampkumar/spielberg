import { useState, useEffect, useRef, useCallback } from "react";
import type { SceneUpdate } from "../hooks/useEngine";

const GRID_SIZE = 3;
const FRAME_COUNT = GRID_SIZE * GRID_SIZE;
const FRAME_RATE_MS = 180; // ~5.5fps — Spider-Verse held-frame feel

interface Props {
  scene: SceneUpdate | null;
  previousScene: SceneUpdate | null;
}

export function CinematicPlayer({ scene, previousScene }: Props) {
  const [frames, setFrames] = useState<string[]>([]);
  const [currentFrameIdx, setCurrentFrameIdx] = useState(0);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [prevFrames, setPrevFrames] = useState<string[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number | null>(null);
  const lastFrameTime = useRef(0);

  const splitGridIntoFrames = useCallback(
    async (dataUrl: string): Promise<string[]> => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = canvasRef.current || document.createElement("canvas");
          const fw = Math.floor(img.width / GRID_SIZE);
          const fh = Math.floor(img.height / GRID_SIZE);
          canvas.width = fw;
          canvas.height = fh;
          const ctx = canvas.getContext("2d")!;
          const result: string[] = [];

          for (let row = 0; row < GRID_SIZE; row++) {
            for (let col = 0; col < GRID_SIZE; col++) {
              ctx.clearRect(0, 0, fw, fh);
              ctx.drawImage(img, col * fw, row * fh, fw, fh, 0, 0, fw, fh);
              result.push(canvas.toDataURL("image/jpeg", 0.92));
            }
          }
          resolve(result);
        };
        img.onerror = () => resolve([dataUrl]);
        img.src = dataUrl;
      });
    },
    [],
  );

  // When scene image arrives, split it into frames
  useEffect(() => {
    if (!scene?.imageUrl) {
      setFrames([]);
      return;
    }

    let cancelled = false;
    splitGridIntoFrames(scene.imageUrl).then((newFrames) => {
      if (cancelled) return;

      if (frames.length > 0) {
        setPrevFrames(frames);
        setIsTransitioning(true);
        setTimeout(() => {
          setIsTransitioning(false);
          setPrevFrames([]);
        }, getTransitionDuration(scene.transition));
      }

      setFrames(newFrames);
      setCurrentFrameIdx(0);
    });

    return () => { cancelled = true; };
  }, [scene?.sceneId, scene?.imageUrl]);

  // Animate through frames at low fps
  useEffect(() => {
    if (frames.length <= 1) return;

    let running = true;
    const animate = (time: number) => {
      if (!running) return;

      if (time - lastFrameTime.current >= FRAME_RATE_MS) {
        lastFrameTime.current = time;
        setCurrentFrameIdx((prev) => {
          const next = prev + 1;
          // Loop: play forward then hold on last frame briefly, then restart
          if (next >= frames.length) return 0;
          return next;
        });
      }

      animRef.current = requestAnimationFrame(animate);
    };

    animRef.current = requestAnimationFrame(animate);
    return () => {
      running = false;
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [frames]);

  if (!scene) {
    return (
      <div className="cinema-player cinema-player--empty">
        <div className="cinema-vignette" />
        <div className="cinema-grain" />
      </div>
    );
  }

  const currentFrame = frames[currentFrameIdx] || null;
  const prevFrame = prevFrames.length > 0 ? prevFrames[Math.min(currentFrameIdx, prevFrames.length - 1)] : null;
  const transitionClass = isTransitioning ? `cinema-transition--${scene.transition}` : "";

  return (
    <div className="cinema-player">
      <canvas ref={canvasRef} style={{ display: "none" }} />

      {/* Previous scene frame (behind, for transitions) */}
      {prevFrame && isTransitioning && (
        <div className="cinema-frame cinema-frame--prev">
          <img src={prevFrame} alt="" />
        </div>
      )}

      {/* Current frame */}
      {currentFrame ? (
        <div className={`cinema-frame cinema-frame--current ${transitionClass}`}>
          <img src={currentFrame} alt="" />
        </div>
      ) : (
        <div className="cinema-frame cinema-frame--placeholder">
          <div className="cinema-placeholder-text">
            <div className="cinema-loading-pulse" />
            <span>Generating scene...</span>
          </div>
        </div>
      )}

      {/* Frame counter (subtle) */}
      {frames.length > 1 && (
        <div className="cinema-frame-counter">
          {currentFrameIdx + 1}/{frames.length}
        </div>
      )}

      <div className="cinema-vignette" />
      <div className="cinema-grain" />
      <div className="cinema-letterbox cinema-letterbox--top" />
      <div className="cinema-letterbox cinema-letterbox--bottom" />
    </div>
  );
}

function getTransitionDuration(transition: string): number {
  switch (transition) {
    case "cut": return 100;
    case "fade": return 1500;
    case "dissolve": return 2000;
    case "whip_pan": return 400;
    case "zoom": return 800;
    default: return 1000;
  }
}
