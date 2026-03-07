import { useState, useEffect, useRef, useCallback } from "react";

const GRID_SIZE = 3;
const FRAME_RATE_MS = 400;

interface Props {
  gridUrl: string | null;
  cutsceneUrl: string | null;
  sceneId: string;
  location: string;
}

export function CinematicPlayer({ gridUrl, cutsceneUrl, sceneId, location }: Props) {
  const [frames, setFrames] = useState<string[]>([]);
  const [currentFrameIdx, setCurrentFrameIdx] = useState(0);
  const [animationDone, setAnimationDone] = useState(false);
  const [showCutscene, setShowCutscene] = useState(false);
  const [showLocationCard, setShowLocationCard] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const animRef = useRef<number | null>(null);
  const lastFrameTime = useRef(0);

  const prevGridUrl = useRef<string | null>(null);
  const prevCutsceneUrl = useRef<string | null>(null);
  const prevSceneId = useRef<string | null>(null);

  const splitGridIntoFrames = useCallback(
    async (url: string): Promise<string[]> => {
      return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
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
        img.onerror = () => resolve([url]);
        img.src = url;
      });
    },
    [],
  );

  // Play cutscene when cutsceneUrl appears or changes
  useEffect(() => {
    if (!cutsceneUrl || cutsceneUrl === prevCutsceneUrl.current) return;
    prevCutsceneUrl.current = cutsceneUrl;
    console.log(`[cinema] Playing cutscene: ${cutsceneUrl}`);
    setShowCutscene(true);
    setShowLocationCard(false);
  }, [cutsceneUrl]);

  // Show location card on scene change (only if no cutscene)
  useEffect(() => {
    if (sceneId === prevSceneId.current) return;
    prevSceneId.current = sceneId;

    setFrames([]);
    setCurrentFrameIdx(0);
    setAnimationDone(false);

    if (!cutsceneUrl && location) {
      console.log(`[cinema] Location card: ${location}`);
      setShowLocationCard(true);
      setTimeout(() => setShowLocationCard(false), 2500);
    }
  }, [sceneId, cutsceneUrl, location]);

  // Load grid and split into frames when gridUrl appears or changes
  useEffect(() => {
    if (!gridUrl || gridUrl === prevGridUrl.current) return;
    prevGridUrl.current = gridUrl;

    console.log(`[cinema] Loading grid: ${gridUrl}`);
    let cancelled = false;
    splitGridIntoFrames(gridUrl).then((newFrames) => {
      if (cancelled) return;
      console.log(`[cinema] Grid → ${newFrames.length} frames`);
      setFrames(newFrames);
      setCurrentFrameIdx(0);
      setAnimationDone(false);
      lastFrameTime.current = performance.now();
    });

    return () => { cancelled = true; };
  }, [gridUrl, splitGridIntoFrames]);

  // Animate: play frames 1→9 once, then hold on frame 9
  useEffect(() => {
    if (frames.length <= 1 || animationDone) return;

    let running = true;
    const animate = (time: number) => {
      if (!running) return;

      if (time - lastFrameTime.current >= FRAME_RATE_MS) {
        lastFrameTime.current = time;
        setCurrentFrameIdx((prev) => {
          const next = prev + 1;
          if (next >= frames.length) {
            setAnimationDone(true);
            return prev;
          }
          return next;
        });
      }

      if (!animationDone) {
        animRef.current = requestAnimationFrame(animate);
      }
    };

    animRef.current = requestAnimationFrame(animate);
    return () => {
      running = false;
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [frames, animationDone]);

  const handleVideoEnd = useCallback(() => {
    console.log(`[cinema] Cutscene ended → holding final frame`);
    // Cutscene already provided the cinematic intro — skip to final composed frame
    setCurrentFrameIdx(frames.length > 0 ? frames.length - 1 : 0);
    setAnimationDone(true);
    setShowCutscene(false);
  }, [frames.length]);

  const handleVideoError = useCallback((e: React.SyntheticEvent<HTMLVideoElement>) => {
    console.error(`[cinema] Cutscene ERROR:`, (e.target as HTMLVideoElement).error);
    setShowCutscene(false);
  }, []);

  const currentFrame = frames[currentFrameIdx] || null;

  return (
    <div className="cinema-player">
      <canvas ref={canvasRef} style={{ display: "none" }} />

      {showCutscene && cutsceneUrl && (
        <div className="cinema-cutscene">
          <video
            ref={videoRef}
            src={cutsceneUrl}
            autoPlay
            muted={false}
            playsInline
            onEnded={handleVideoEnd}
            onError={handleVideoError}
            className="cinema-cutscene-video"
          />
        </div>
      )}

      {showLocationCard && location && (
        <div className="cinema-location-card">
          <span className="cinema-location-text">{location}</span>
        </div>
      )}

      {currentFrame && !showCutscene ? (
        <div className={`cinema-frame cinema-frame--current ${animationDone ? "cinema-frame--held" : ""}`}>
          <img src={currentFrame} alt="" />
        </div>
      ) : !showCutscene ? (
        <div className="cinema-frame cinema-frame--placeholder">
          <div className="cinema-placeholder-inner">
            <div className="cinema-placeholder-scanlines" />
            <div className="cinema-placeholder-label">
              <span className="cinema-placeholder-icon">◈</span>
              <span className="cinema-placeholder-text">GENERATING SCENE</span>
              <span className="cinema-placeholder-dots">
                <span>.</span><span>.</span><span>.</span>
              </span>
            </div>
            <div className="cinema-placeholder-location">{location}</div>
          </div>
        </div>
      ) : null}

      <div className="cinema-vignette" />
      <div className="cinema-grain" />
    </div>
  );
}
