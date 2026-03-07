import { readFileSync } from "fs";
import { resolve } from "path";
import { classifyIntent } from "./gemini.js";
import type {
  ClassifiedIntent,
  SceneNode,
  WorldState,
  MicroIntent,
} from "../../../shared/src/types.js";

const promptTemplate = readFileSync(
  resolve(import.meta.dirname, "../../../data/prompts/classify-intent.txt"),
  "utf-8",
);

function formatCharacters(scene: SceneNode): string {
  return scene.characters
    .map((c) => `${c.characterId} (${c.mood}) — ${c.action}${c.dialogue ? ` saying: "${c.dialogue}"` : ""}`)
    .join("\n");
}

export async function classifyUserInput(
  userInput: string,
  scene: SceneNode,
  worldState: WorldState,
): Promise<ClassifiedIntent> {
  const prompt = promptTemplate
    .replace("{{scene_description}}", scene.description)
    .replace("{{characters_present}}", formatCharacters(scene))
    .replace("{{emotional_temperature}}", worldState.emotionalTemperature.toFixed(2))
    .replace("{{threat_level}}", worldState.threatLevel.toFixed(2))
    .replace("{{turn_number}}", worldState.turnNumber.toString())
    .replace("{{user_input}}", userInput)
    .replace("{{valid_intents}}", scene.validIntents.join(", "));

  const classified = await classifyIntent(prompt);

  if (!scene.validIntents.includes(classified.primaryIntent)) {
    classified.primaryIntent = findClosestIntent(
      classified.primaryIntent,
      scene.validIntents,
    );
  }

  return classified;
}

const INTENT_FAMILIES: Record<string, MicroIntent[]> = {
  action: ["advance", "attack", "evade", "use_object"],
  social: ["talk", "help", "flirt", "joke", "deceive"],
  observe: ["inspect", "investigate", "wait"],
  conflict: ["confront", "attack", "break_scene"],
  passive: ["wait", "surrender"],
};

function findClosestIntent(
  intent: MicroIntent,
  valid: MicroIntent[],
): MicroIntent {
  for (const family of Object.values(INTENT_FAMILIES)) {
    if (family.includes(intent)) {
      const match = valid.find((v) => family.includes(v));
      if (match) return match;
    }
  }
  return valid[0];
}
