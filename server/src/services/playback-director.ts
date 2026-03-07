import { readFileSync } from "fs";
import { resolve } from "path";
import { generateNarration } from "./gemini.js";
import { getScene, getStoryGraph } from "./story-engine.js";
import { getSceneImage, requestSceneAssets } from "./asset-pipeline.js";
import { config } from "../config.js";
import type {
  PlaybackDecision,
  PlaybackTier,
  ClassifiedIntent,
  WorldState,
  SceneTransition,
} from "../../../shared/src/types.js";

const narrationTemplate = readFileSync(
  resolve(import.meta.dirname, "../../../data/prompts/scene-narration.txt"),
  "utf-8",
);

export async function buildPlaybackDecision(
  nextSceneId: string,
  transition: SceneTransition,
  intent: ClassifiedIntent,
  worldState: WorldState,
): Promise<PlaybackDecision> {
  const nextScene = getScene(nextSceneId);
  const currentScene = getScene(worldState.currentSceneId);
  const graph = getStoryGraph();

  if (!nextScene || !currentScene) {
    return fallbackDecision(nextSceneId, transition);
  }

  let imageUrl = getSceneImage(nextSceneId);
  let tier: PlaybackTier = "precomputed";

  if (!imageUrl) {
    requestSceneAssets(nextSceneId, 10);
    imageUrl = null;
    tier = "fallback_cutscene";
  }

  const narration = await buildNarration(
    currentScene,
    nextScene,
    intent,
    transition,
    graph.styleDirective,
  ).catch(() => intent.narrativeResponse);

  return {
    sceneId: nextSceneId,
    tier,
    assetId: null,
    imageUrl,
    narration,
    dialogue: nextScene.characters.filter((c) => c.dialogue),
    transition: transition.transitionStyle,
    durationMs: config.playback.defaultSceneDurationMs,
  };
}

async function buildNarration(
  current: ReturnType<typeof getScene> & {},
  next: ReturnType<typeof getScene> & {},
  intent: ClassifiedIntent,
  transition: SceneTransition,
  styleDirective: string,
): Promise<string> {
  const characters = next.characters
    .map((c) => `${c.characterId} (${c.mood}) — ${c.action}`)
    .join(", ");

  const prompt = narrationTemplate
    .replace("{{style_directive}}", styleDirective)
    .replace("{{scene_description}}", current.description)
    .replace("{{location}}", current.location)
    .replace("{{characters_present}}", characters)
    .replace("{{ambient_description}}", current.ambientDescription)
    .replace("{{intent}}", intent.primaryIntent)
    .replace("{{tone}}", intent.tone)
    .replace("{{emotion}}", intent.emotion)
    .replace("{{next_scene_description}}", next.description)
    .replace("{{transition_style}}", transition.transitionStyle);

  return generateNarration(prompt);
}

function fallbackDecision(
  sceneId: string,
  transition: SceneTransition,
): PlaybackDecision {
  const scene = getScene(sceneId);
  return {
    sceneId,
    tier: "fallback_cutscene",
    assetId: null,
    imageUrl: null,
    narration: scene?.description || "The scene shifts...",
    dialogue: scene?.characters.filter((c) => c.dialogue) || [],
    transition: transition.transitionStyle,
    durationMs: config.playback.defaultSceneDurationMs,
  };
}
