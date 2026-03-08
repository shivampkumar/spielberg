import { useState, useEffect, useRef, useCallback } from "react";

interface Props {
  gridUrl: string | null;
  cutsceneUrl: string | null;
  sceneId: string;
  location: string;
}

export function CinematicPlayer({ gridUrl, cutsceneUrl, sceneId, location }: Props) {
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [prevBgUrl, setPrevBgUrl] = useState<string | null>(null);
  const [showCutscene, setShowCutscene] = useState(false);
  const [showLocationCard, setShowLocationCard] = useState(false);

  const prevCutsceneUrl = useRef<string | null>(null);
  const prevSceneId = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Play cutscene on new cutscene URL
  useEffect(() => {
    if (!cutsceneUrl || cutsceneUrl === prevCutsceneUrl.current) return;
    prevCutsceneUrl.current = cutsceneUrl;
    console.log(`[cinema] Playing cutscene: ${cutsceneUrl}`);
    setShowCutscene(true);
    setShowLocationCard(false);
  }, [cutsceneUrl]);

  // Scene change: cross-fade background
  useEffect(() => {
    if (sceneId === prevSceneId.current) return;
    prevSceneId.current = sceneId;

    if (!cutsceneUrl && location) {
      console.log(`[cinema] Location card: ${location}`);
      setShowLocationCard(true);
      setTimeout(() => setShowLocationCard(false), 2500);
    }
  }, [sceneId, cutsceneUrl, location]);

  // Cross-fade when grid URL changes
  useEffect(() => {
    if (!gridUrl) return;
    if (gridUrl === bgUrl) return;
    console.log(`[cinema] Background: ${gridUrl}`);
    setPrevBgUrl(bgUrl);
    setBgUrl(gridUrl);
    const timer = setTimeout(() => setPrevBgUrl(null), 900);
    return () => clearTimeout(timer);
  }, [gridUrl, bgUrl]);

  const handleVideoEnd = useCallback(() => {
    console.log(`[cinema] Cutscene ended`);
    setShowCutscene(false);
  }, []);

  const handleVideoError = useCallback(() => {
    setShowCutscene(false);
  }, []);

  return (
    <div className="vn-scene">
      {/* Previous background (fading out) */}
      {prevBgUrl && (
        <img src={prevBgUrl} alt="" className="vn-bg vn-bg--out" />
      )}

      {/* Current background */}
      {bgUrl && !showCutscene && (
        <img src={bgUrl} alt="" className="vn-bg vn-bg--active" />
      )}

      {/* Cutscene video */}
      {showCutscene && cutsceneUrl && (
        <div className="vn-cutscene">
          <video
            ref={videoRef}
            src={cutsceneUrl}
            autoPlay
            muted={false}
            playsInline
            onEnded={handleVideoEnd}
            onError={handleVideoError}
            className="vn-cutscene-video"
          />
        </div>
      )}

      {/* Location card */}
      {showLocationCard && location && (
        <div className="vn-location-card">
          <span className="vn-location-text">{location}</span>
        </div>
      )}

      {/* Placeholder when no background yet */}
      {!bgUrl && !showCutscene && (
        <div className="vn-placeholder">
          <span className="vn-placeholder-text">LOADING SCENE...</span>
        </div>
      )}

      {/* Overlays */}
      <div className="vn-vignette" />
    </div>
  );
}
