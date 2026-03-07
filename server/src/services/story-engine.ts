import { readFileSync } from "fs";
import { resolve } from "path";
import type {
  StoryGraph,
  SceneNode,
  WorldState,
  ClassifiedIntent,
  MacroFuture,
  SceneTransition,
  RelationshipState,
} from "../../../shared/src/types.js";

const worldBible = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/world-bible.json"), "utf-8"),
);

const storyData = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/story-graphs/waymo-incident.json"), "utf-8"),
);

const storyGraph: StoryGraph = {
  ...worldBible,
  startSceneId: storyData.startSceneId,
  scenes: storyData.scenes,
};

export function getStoryGraph(): StoryGraph {
  return storyGraph;
}

export function getCharacterVoiceId(characterId: string): string | null {
  const char = storyGraph.characters.find((c) => c.id === characterId);
  return (char as any)?.elevenLabsVoiceId || null;
}

export function getCharacterName(characterId: string): string {
  const char = storyGraph.characters.find((c) => c.id === characterId);
  return char?.name || characterId;
}

export function getSceneAmbientEvents(sceneId: string): Array<{ characterId: string; text: string; delayMs: number }> {
  const scene = storyGraph.scenes[sceneId];
  return (scene as any)?.ambientEvents || [];
}

export function getScene(sceneId: string): SceneNode | null {
  return storyGraph.scenes[sceneId] || null;
}

export function createInitialWorldState(sessionId: string): WorldState {
  const macroWeights: Record<MacroFuture, number> = {
    pivot: 1 / 6,
    viral: 1 / 6,
    lawsuit: 1 / 6,
    spin: 1 / 6,
    honest: 1 / 6,
    failure: 1 / 6,
  };

  const relationships: RelationshipState[] = storyGraph.characters
    .filter((c) => c.role !== "protagonist")
    .map((c) => ({
      characterId: c.id,
      trust: 0,
      tension: 0.3,
      attraction: 0,
      knownFacts: [],
    }));

  return {
    sessionId,
    currentSceneId: storyGraph.startSceneId,
    turnNumber: 0,
    macroFutureWeights: macroWeights,
    relationships,
    inventory: ["cracked phone", "pitch deck", "AirPods", "Patagonia vest"],
    discoveredClues: [],
    threatLevel: 0.5,
    emotionalTemperature: 0.3,
    timeOfDay: "2:47 PM",
    flags: {},
  };
}

export function resolveTransition(
  scene: SceneNode,
  intent: ClassifiedIntent,
  worldState: WorldState,
): { nextSceneId: string; transition: SceneTransition } {
  const scored = scene.transitions.map((t) => {
    let score = t.weight;

    if (t.requiredIntents.includes(intent.primaryIntent)) {
      score += 0.4;
    }
    if (intent.secondaryIntent && t.requiredIntents.includes(intent.secondaryIntent)) {
      score += 0.15;
    }

    if (t.requiredMacroFuture) {
      const futureWeight = worldState.macroFutureWeights[t.requiredMacroFuture] || 0;
      if (intent.suggestedMacroFuture === t.requiredMacroFuture) {
        score += 0.3;
      }
      score += futureWeight * 0.2;
    }

    if (t.conditionFlags) {
      const allMet = Object.entries(t.conditionFlags).every(
        ([k, v]) => worldState.flags[k] === v,
      );
      if (!allMet) score *= 0.1;
    }

    return { transition: t, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  return {
    nextSceneId: best.transition.targetSceneId,
    transition: best.transition,
  };
}

export function updateWorldState(
  state: WorldState,
  intent: ClassifiedIntent,
  nextSceneId: string,
): WorldState {
  const newState = structuredClone(state);
  newState.turnNumber += 1;
  newState.currentSceneId = nextSceneId;

  const futureBoost = 0.15;
  const decay = 0.05;
  const futures = Object.keys(newState.macroFutureWeights) as MacroFuture[];
  for (const f of futures) {
    if (f === intent.suggestedMacroFuture) {
      newState.macroFutureWeights[f] += futureBoost;
    } else {
      newState.macroFutureWeights[f] -= decay;
    }
    newState.macroFutureWeights[f] = Math.max(0.02, Math.min(1, newState.macroFutureWeights[f]));
  }

  const total = futures.reduce((s, f) => s + newState.macroFutureWeights[f], 0);
  for (const f of futures) {
    newState.macroFutureWeights[f] /= total;
  }

  const nextScene = getScene(nextSceneId);
  if (nextScene) {
    for (const char of nextScene.characters) {
      const rel = newState.relationships.find((r) => r.characterId === char.characterId);
      if (!rel) continue;

      switch (intent.tone) {
        case "friendly": rel.trust = Math.min(1, rel.trust + 0.1); break;
        case "aggressive": rel.trust = Math.max(-1, rel.trust - 0.15); rel.tension = Math.min(1, rel.tension + 0.2); break;
        case "seductive": rel.attraction = Math.min(1, rel.attraction + 0.15); break;
        case "fearful": rel.tension = Math.min(1, rel.tension + 0.1); break;
        case "humorous": rel.trust = Math.min(1, rel.trust + 0.05); rel.tension = Math.max(0, rel.tension - 0.1); break;
      }
    }
  }

  switch (intent.primaryIntent) {
    case "attack": case "confront":
      newState.threatLevel = Math.min(1, newState.threatLevel + 0.2);
      break;
    case "evade":
      newState.threatLevel = Math.max(0, newState.threatLevel - 0.05);
      break;
    case "help": case "talk":
      newState.threatLevel = Math.max(0, newState.threatLevel - 0.05);
      break;
  }

  switch (intent.emotion) {
    case "excited": case "amused":
      newState.emotionalTemperature = Math.min(1, newState.emotionalTemperature + 0.15);
      break;
    case "scared": case "angry":
      newState.emotionalTemperature = Math.max(-1, newState.emotionalTemperature - 0.1);
      break;
    case "sad":
      newState.emotionalTemperature = Math.max(-1, newState.emotionalTemperature - 0.2);
      break;
  }

  return newState;
}

export function getTopBranches(
  scene: SceneNode,
  worldState: WorldState,
  count: number = 5,
): string[] {
  const scored = scene.transitions.map((t) => {
    let score = t.weight;
    if (t.requiredMacroFuture) {
      score += worldState.macroFutureWeights[t.requiredMacroFuture] || 0;
    }
    return { sceneId: t.targetSceneId, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, count).map((s) => s.sceneId);
}
