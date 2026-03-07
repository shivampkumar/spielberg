import { readFileSync } from "fs";
import { resolve } from "path";
import { generateImage } from "./gemini.js";
import { generationQueue } from "./generation-queue.js";
import { getScene, getTopBranches, getStoryGraph } from "./story-engine.js";
import { config } from "../config.js";
import type { WorldState, AssetRecord, AssetType } from "../../../shared/src/types.js";

const imagePromptTemplate = readFileSync(
  resolve(import.meta.dirname, "../../../data/prompts/image-generation.txt"),
  "utf-8",
);

const assetCache = new Map<string, AssetRecord>();

generationQueue.setHandler(async (job) => {
  if (job.assetType === "hero_image" || job.assetType === "reaction_image" || job.assetType === "ambient_image") {
    return generateImage(job.prompt);
  }
  // Video generation placeholder — would use Veo here
  return null;
});

function buildImagePrompt(sceneId: string): string {
  const scene = getScene(sceneId);
  if (!scene) return "";

  const graph = getStoryGraph();
  return imagePromptTemplate
    .replace("{{style_directive}}", graph.styleDirective)
    .replace("{{scene_image_prompt}}", scene.imagePrompt)
    .replace("{{camera_instruction}}", graph.cameraGrammar.split(".")[0])
    .replace("{{mood}}", scene.characters[0]?.mood || "atmospheric")
    .replace("{{transition_context}}", scene.ambientDescription);
}

export function getAsset(sceneId: string, type: AssetType): AssetRecord | null {
  return assetCache.get(`${sceneId}:${type}`) || null;
}

export function getSceneImage(sceneId: string): string | null {
  const asset = assetCache.get(`${sceneId}:hero_image`);
  if (asset?.status === "ready" && asset.url) return asset.url;

  const job = generationQueue.getResult(sceneId, "hero_image");
  if (job?.status === "completed" && job.result) {
    const record: AssetRecord = {
      id: job.id,
      sceneId,
      branchHash: sceneId,
      type: "hero_image",
      status: "ready",
      url: job.result,
      generatedAt: Date.now(),
      prompt: job.prompt,
      modelUsed: job.model,
    };
    assetCache.set(`${sceneId}:hero_image`, record);
    return job.result;
  }

  return null;
}

export function requestSceneAssets(sceneId: string, priority: number = 5): void {
  const prompt = buildImagePrompt(sceneId);
  if (!prompt) return;

  generationQueue.enqueue(
    sceneId,
    "hero_image",
    prompt,
    config.models.imageGen,
    priority,
  );
}

export function precomputeBranches(worldState: WorldState): void {
  const scene = getScene(worldState.currentSceneId);
  if (!scene) return;

  const branches = getTopBranches(scene, worldState, config.generation.branchWidth);

  branches.forEach((branchSceneId, index) => {
    const priority = 8 - index;
    requestSceneAssets(branchSceneId, priority);

    if (config.generation.precomputeDepth >= 2) {
      const branchScene = getScene(branchSceneId);
      if (branchScene) {
        const subBranches = getTopBranches(branchScene, worldState, 2);
        subBranches.forEach((subId) => {
          requestSceneAssets(subId, priority - 3);
        });
      }
    }
  });
}

export function getAssetStats() {
  return {
    cached: assetCache.size,
    queue: generationQueue.getStats(),
  };
}
