// ─── Intent Taxonomy ───────────────────────────────────────────────

export const MICRO_INTENTS = [
  "advance",
  "inspect",
  "talk",
  "help",
  "attack",
  "evade",
  "wait",
  "joke",
  "flirt",
  "use_object",
  "break_scene",
  "confront",
  "deceive",
  "surrender",
  "investigate",
] as const;

export type MicroIntent = (typeof MICRO_INTENTS)[number];

export const MACRO_FUTURES = [
  "pivot",
  "viral",
  "lawsuit",
  "spin",
  "honest",
  "failure",
] as const;

export type MacroFuture = (typeof MACRO_FUTURES)[number];

// ─── User Input ────────────────────────────────────────────────────

export interface UserEvent {
  id: string;
  sessionId: string;
  timestamp: number;
  rawInput: string;
  inputType: "text" | "voice" | "camera";
}

// ─── Classified Intent ─────────────────────────────────────────────

export interface ClassifiedIntent {
  primaryIntent: MicroIntent;
  secondaryIntent: MicroIntent | null;
  target: string | null;
  tone: "neutral" | "aggressive" | "friendly" | "fearful" | "seductive" | "humorous" | "desperate";
  emotion: "calm" | "angry" | "scared" | "excited" | "sad" | "amused" | "suspicious" | "determined";
  confidence: number;
  safetyFlags: string[];
  cinematicWeight: number;
  suggestedMacroFuture: MacroFuture;
  narrativeResponse: string;
}

// ─── World State ───────────────────────────────────────────────────

export interface RelationshipState {
  characterId: string;
  trust: number;       // -1 to 1
  tension: number;     // 0 to 1
  attraction: number;  // 0 to 1
  knownFacts: string[];
}

export interface WorldState {
  sessionId: string;
  currentSceneId: string;
  turnNumber: number;
  macroFutureWeights: Record<MacroFuture, number>;
  relationships: RelationshipState[];
  inventory: string[];
  discoveredClues: string[];
  threatLevel: number;  // 0 to 1
  emotionalTemperature: number; // -1 (dread) to 1 (elation)
  timeOfDay: string;
  flags: Record<string, boolean>;
}

// ─── Scene Graph ───────────────────────────────────────────────────

export interface SceneTransition {
  targetSceneId: string;
  requiredIntents: MicroIntent[];
  requiredMacroFuture?: MacroFuture;
  conditionFlags?: Record<string, boolean>;
  weight: number;
  transitionStyle: "cut" | "fade" | "dissolve" | "whip_pan" | "zoom";
}

export interface SceneCharacter {
  characterId: string;
  mood: string;
  action: string;
  dialogue?: string;
}

export interface SceneNode {
  id: string;
  location: string;
  dramaticGoal: string;
  description: string;
  imagePrompt: string;
  characters: SceneCharacter[];
  validIntents: MicroIntent[];
  transitions: SceneTransition[];
  ambientDescription: string;
  isTerminal: boolean;
  macroFutureAffinity: Partial<Record<MacroFuture, number>>;
}

// ─── Story Graph ───────────────────────────────────────────────────

export interface CharacterDefinition {
  id: string;
  name: string;
  appearance: string;
  personality: string;
  role: string;
  voiceStyle: string;
}

export interface StoryGraph {
  id: string;
  title: string;
  genre: string;
  styleDirective: string;
  colorPalette: string[];
  cameraGrammar: string;
  characters: CharacterDefinition[];
  startSceneId: string;
  scenes: Record<string, SceneNode>;
}

// ─── Asset System ──────────────────────────────────────────────────

export type AssetType = "hero_image" | "reaction_image" | "ambient_image" | "bridge_video" | "hero_video" | "fallback_cutscene";

export interface AssetRecord {
  id: string;
  sceneId: string;
  branchHash: string;
  type: AssetType;
  status: "pending" | "generating" | "ready" | "failed";
  url: string | null;
  generatedAt: number | null;
  prompt: string;
  modelUsed: string;
}

// ─── Generation Queue ──────────────────────────────────────────────

export interface GenerationJob {
  id: string;
  sceneId: string;
  assetType: AssetType;
  priority: number;
  prompt: string;
  model: string;
  status: "queued" | "running" | "completed" | "failed";
  createdAt: number;
  deadline: number;
  result: string | null;
  error: string | null;
}

// ─── Playback ──────────────────────────────────────────────────────

export type PlaybackTier = "precomputed" | "reaction_insert" | "fast_bridge" | "fallback_cutscene";

export interface PlaybackDecision {
  sceneId: string;
  tier: PlaybackTier;
  assetId: string | null;
  imageUrl: string | null;
  narration: string;
  dialogue: SceneCharacter[];
  transition: "cut" | "fade" | "dissolve" | "whip_pan" | "zoom";
  durationMs: number;
}

// ─── WebSocket Messages ────────────────────────────────────────────

export type ClientMessage =
  | { type: "user_action"; payload: { text: string } }
  | { type: "start_session"; payload: { storyId: string } }
  | { type: "audio_chunk"; payload: { audio: string } }
  | { type: "voice_input"; payload: { audio: string; mimeType: string } }
  | { type: "camera_frame"; payload: { image: string; mimeType: string } }
  | { type: "log"; payload: { level: "log" | "warn" | "error"; msg: string } }
  | { type: "ping" };

export type ServerMessage =
  | { type: "scene_update"; payload: PlaybackDecision & { worldState: Partial<WorldState> } }
  | { type: "scene_preload"; payload: { sceneId: string; imageUrl: string } }
  | { type: "narration"; payload: { text: string; character?: string } }
  | { type: "audio_response"; payload: { audio: string } }
  | { type: "transcript"; payload: { text: string } }
  | { type: "live_ready"; payload: {} }
  | { type: "scene_metadata"; payload: { sceneId: string; location: string; characters: Array<{ characterId: string; mood: string }>; gridUrl: string | null; cutsceneUrl: string | null; portraitUrls: Record<string, string> } }
  | { type: "voice_audio"; payload: { sceneId: string; characterId?: string; audio: string; mimeType: string } }
  | { type: "ambient_event"; payload: { characterId: string; text: string; voiceAudio?: string; mimeType?: string } }
  | { type: "timer_update"; payload: { remainingMs: number; label: string } }
  | { type: "reaction_detected"; payload: { expression: string; emotion: string; intensity: number } }
  | { type: "generation_status"; payload: { jobId: string; status: string; progress?: number } }
  | { type: "error"; payload: { message: string } }
  | { type: "turn_complete"; payload: {} }
  | { type: "interrupted"; payload: {} }
  | { type: "music_chunk"; payload: { audio: string; sampleRate: number; channels: number; sequence: number } }
  | { type: "session_started"; payload: { sessionId: string; worldState: WorldState; timerMs: number } }
  | { type: "intent_feedback"; payload: { intent: string; target?: string; macroFuture: string } }
  | { type: "world_state_update"; payload: { macroFutureWeights: Record<MacroFuture, number>; threatLevel: number; emotionalTemperature: number; turnNumber: number } }
  | { type: "speaker_update"; payload: { characterId: string } }
  | { type: "your_turn"; payload: {} }
  | { type: "pong" };
