/**
 * Pre-generation script: generates all visual assets before runtime.
 *
 * - 17 scene 3x3 grids (1536x1536) via Nano Banana 2
 * - 35 character emotion portraits (512x512) via Nano Banana 2
 * - 17 Veo3 cutscene clips (optional, graceful fallback)
 *
 * Usage: npx tsx server/src/scripts/pregenerate.ts [--skip-video] [--only-scenes] [--only-portraits] [--only-video]
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import dotenv from "dotenv";

const ROOT = resolve(import.meta.dirname, "../../..");
dotenv.config({ path: resolve(ROOT, ".env") });

import { generateImage, generateVideo } from "../services/gemini.js";

const ASSETS_DIR = resolve(ROOT, "data/assets");

const storyData = JSON.parse(
  readFileSync(resolve(ROOT, "data/story-graphs/waymo-incident.json"), "utf-8"),
);
const worldBible = JSON.parse(
  readFileSync(resolve(ROOT, "data/world-bible.json"), "utf-8"),
);
const imagePromptTemplate = readFileSync(
  resolve(ROOT, "data/prompts/image-generation.txt"), "utf-8",
);
const portraitPromptTemplate = readFileSync(
  resolve(ROOT, "data/prompts/character-portrait.txt"), "utf-8",
);

interface ManifestEntry {
  sceneId?: string;
  characterId?: string;
  mood?: string;
  type: "grid" | "portrait" | "cutscene";
  path: string;
  available: boolean;
}

interface Manifest {
  generatedAt: string;
  entries: ManifestEntry[];
}

const args = process.argv.slice(2);
const skipVideo = args.includes("--skip-video");
const onlyScenes = args.includes("--only-scenes");
const onlyPortraits = args.includes("--only-portraits");
const onlyVideo = args.includes("--only-video");

function ensureDir(dir: string) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function progress(current: number, total: number, label: string) {
  const pct = Math.round((current / total) * 100);
  const bar = "█".repeat(Math.round(pct / 5)) + "░".repeat(20 - Math.round(pct / 5));
  process.stdout.write(`\r  [${bar}] ${pct}% ${label}`);
  if (current === total) process.stdout.write("\n");
}

// ─── Scene Grid Generation ─────────────────────────────────────────

function buildGridPrompt(sceneId: string): string {
  const scene = storyData.scenes[sceneId];
  if (!scene) return "";

  return imagePromptTemplate
    .replace("{{style_directive}}", worldBible.styleDirective)
    .replace("{{scene_image_prompt}}", scene.imagePrompt)
    .replace("{{camera_instruction}}", worldBible.cameraGrammar.split(".")[0])
    .replace("{{mood}}", scene.characters[0]?.mood || "atmospheric")
    .replace("{{transition_context}}", scene.ambientDescription);
}

async function generateSceneGrids(): Promise<ManifestEntry[]> {
  const sceneIds = Object.keys(storyData.scenes);
  const entries: ManifestEntry[] = [];

  console.log(`\n📐 Generating ${sceneIds.length} scene grids (3x3, 1536x1536)...\n`);

  for (let i = 0; i < sceneIds.length; i++) {
    const sceneId = sceneIds[i];
    const outDir = resolve(ASSETS_DIR, "scenes", sceneId);
    const outPath = resolve(outDir, "grid.jpg");
    ensureDir(outDir);

    progress(i, sceneIds.length, `${sceneId}`);

    if (existsSync(outPath)) {
      entries.push({ sceneId, type: "grid", path: `scenes/${sceneId}/grid.jpg`, available: true });
      continue;
    }

    const prompt = buildGridPrompt(sceneId);
    if (!prompt) {
      entries.push({ sceneId, type: "grid", path: `scenes/${sceneId}/grid.jpg`, available: false });
      continue;
    }

    try {
      const dataUrl = await generateImage(prompt);
      if (dataUrl) {
        const base64 = dataUrl.split(",")[1];
        const buffer = Buffer.from(base64, "base64");
        writeFileSync(outPath, buffer);
        entries.push({ sceneId, type: "grid", path: `scenes/${sceneId}/grid.jpg`, available: true });
      } else {
        entries.push({ sceneId, type: "grid", path: `scenes/${sceneId}/grid.jpg`, available: false });
      }
    } catch (err: any) {
      console.error(`\n  Error generating grid for ${sceneId}:`, err?.message);
      entries.push({ sceneId, type: "grid", path: `scenes/${sceneId}/grid.jpg`, available: false });
    }

    // Rate limit pause
    await sleep(3000);
  }

  progress(sceneIds.length, sceneIds.length, "done");
  return entries;
}

// ─── Character Portrait Generation ─────────────────────────────────

function getCharacterMoodPairs(): Array<{ characterId: string; mood: string }> {
  const pairs = new Set<string>();
  const result: Array<{ characterId: string; mood: string }> = [];

  for (const scene of Object.values(storyData.scenes) as any[]) {
    for (const char of scene.characters || []) {
      const key = `${char.characterId}:${char.mood}`;
      if (!pairs.has(key)) {
        pairs.add(key);
        result.push({ characterId: char.characterId, mood: char.mood });
      }
    }
  }

  return result;
}

function buildPortraitPrompt(characterId: string, mood: string): string {
  const char = worldBible.characters.find((c: any) => c.id === characterId);
  if (!char) return "";

  return portraitPromptTemplate
    .replace("{{character_name}}", char.name)
    .replace("{{character_appearance}}", char.appearance)
    .replace("{{mood}}", mood);
}

async function generateCharacterPortraits(): Promise<ManifestEntry[]> {
  const pairs = getCharacterMoodPairs();
  const entries: ManifestEntry[] = [];

  console.log(`\n🎭 Generating ${pairs.length} character portraits (512x512)...\n`);

  for (let i = 0; i < pairs.length; i++) {
    const { characterId, mood } = pairs[i];
    const outDir = resolve(ASSETS_DIR, "characters", characterId);
    const outPath = resolve(outDir, `${mood}.jpg`);
    ensureDir(outDir);

    progress(i, pairs.length, `${characterId}/${mood}`);

    if (existsSync(outPath)) {
      entries.push({ characterId, mood, type: "portrait", path: `characters/${characterId}/${mood}.jpg`, available: true });
      continue;
    }

    const prompt = buildPortraitPrompt(characterId, mood);
    if (!prompt) {
      entries.push({ characterId, mood, type: "portrait", path: `characters/${characterId}/${mood}.jpg`, available: false });
      continue;
    }

    try {
      const dataUrl = await generateImage(prompt);
      if (dataUrl) {
        const base64 = dataUrl.split(",")[1];
        const buffer = Buffer.from(base64, "base64");
        writeFileSync(outPath, buffer);
        entries.push({ characterId, mood, type: "portrait", path: `characters/${characterId}/${mood}.jpg`, available: true });
      } else {
        entries.push({ characterId, mood, type: "portrait", path: `characters/${characterId}/${mood}.jpg`, available: false });
      }
    } catch (err: any) {
      console.error(`\n  Error generating portrait for ${characterId}/${mood}:`, err?.message);
      entries.push({ characterId, mood, type: "portrait", path: `characters/${characterId}/${mood}.jpg`, available: false });
    }

    await sleep(3000);
  }

  progress(pairs.length, pairs.length, "done");
  return entries;
}

// ─── Veo3 Cutscene Generation ──────────────────────────────────────

function buildVideoPrompt(sceneId: string): string {
  const scene = storyData.scenes[sceneId];
  if (!scene) return "";

  return `A 3-second cinematic cutscene for a dark tech comedy. Animated illustration style, bold outlines, cel-shaded, stylized like Spider-Verse.

SCENE: ${scene.imagePrompt}
MOOD: ${scene.characters[0]?.mood || "atmospheric"}
AMBIENT: ${scene.ambientDescription}

Camera slowly moves. Characters breathe and shift subtly. California daylight. Animated film quality.`;
}

async function generateCutscenes(): Promise<ManifestEntry[]> {
  const sceneIds = Object.keys(storyData.scenes);
  const entries: ManifestEntry[] = [];

  console.log(`\n🎬 Generating ${sceneIds.length} Veo3 cutscenes...\n`);

  for (let i = 0; i < sceneIds.length; i++) {
    const sceneId = sceneIds[i];
    const outDir = resolve(ASSETS_DIR, "scenes", sceneId);
    const outPath = resolve(outDir, "cutscene.mp4");
    ensureDir(outDir);

    progress(i, sceneIds.length, `${sceneId}`);

    if (existsSync(outPath)) {
      entries.push({ sceneId, type: "cutscene", path: `scenes/${sceneId}/cutscene.mp4`, available: true });
      continue;
    }

    const prompt = buildVideoPrompt(sceneId);
    if (!prompt) {
      entries.push({ sceneId, type: "cutscene", path: `scenes/${sceneId}/cutscene.mp4`, available: false });
      continue;
    }

    try {
      const result = await generateVideo(prompt, outPath);
      entries.push({
        sceneId,
        type: "cutscene",
        path: `scenes/${sceneId}/cutscene.mp4`,
        available: result !== null,
      });
    } catch (err: any) {
      console.error(`\n  Error generating cutscene for ${sceneId}:`, err?.message);
      entries.push({ sceneId, type: "cutscene", path: `scenes/${sceneId}/cutscene.mp4`, available: false });
    }
  }

  progress(sceneIds.length, sceneIds.length, "done");
  return entries;
}

// ─── Main ──────────────────────────────────────────────────────────

async function main() {
  console.log("╔══════════════════════════════════════════╗");
  console.log("║  SPIELBERG — Pre-Generation Pipeline     ║");
  console.log("╚══════════════════════════════════════════╝");
  console.log(`\nAssets directory: ${ASSETS_DIR}`);
  ensureDir(ASSETS_DIR);

  const allEntries: ManifestEntry[] = [];
  const startTime = Date.now();

  if (!onlyPortraits && !onlyVideo) {
    const gridEntries = await generateSceneGrids();
    allEntries.push(...gridEntries);
    const gridsOk = gridEntries.filter((e) => e.available).length;
    console.log(`  ✓ ${gridsOk}/${gridEntries.length} scene grids generated`);
  }

  if (!onlyScenes && !onlyVideo) {
    const portraitEntries = await generateCharacterPortraits();
    allEntries.push(...portraitEntries);
    const portraitsOk = portraitEntries.filter((e) => e.available).length;
    console.log(`  ✓ ${portraitsOk}/${portraitEntries.length} character portraits generated`);
  }

  if (!skipVideo && !onlyScenes && !onlyPortraits) {
    const cutsceneEntries = await generateCutscenes();
    allEntries.push(...cutsceneEntries);
    const cutscenesOk = cutsceneEntries.filter((e) => e.available).length;
    console.log(`  ✓ ${cutscenesOk}/${cutsceneEntries.length} Veo3 cutscenes generated`);
  }

  // Merge with existing manifest if present
  const manifestPath = resolve(ASSETS_DIR, "manifest.json");
  let existing: ManifestEntry[] = [];
  if (existsSync(manifestPath)) {
    try {
      const prev: Manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
      existing = prev.entries;
    } catch { /* ignore */ }
  }

  // Merge: new entries override existing by type+sceneId+characterId+mood
  const merged = new Map<string, ManifestEntry>();
  for (const e of existing) {
    merged.set(`${e.type}:${e.sceneId || ""}:${e.characterId || ""}:${e.mood || ""}`, e);
  }
  for (const e of allEntries) {
    merged.set(`${e.type}:${e.sceneId || ""}:${e.characterId || ""}:${e.mood || ""}`, e);
  }

  const manifest: Manifest = {
    generatedAt: new Date().toISOString(),
    entries: Array.from(merged.values()),
  };

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const elapsed = Math.round((Date.now() - startTime) / 1000);
  const available = manifest.entries.filter((e) => e.available).length;

  console.log(`\n══════════════════════════════════════════`);
  console.log(`  Total assets: ${manifest.entries.length} (${available} available)`);
  console.log(`  Time: ${Math.floor(elapsed / 60)}m ${elapsed % 60}s`);
  console.log(`  Manifest: ${manifestPath}`);
  console.log(`══════════════════════════════════════════\n`);
}

main().catch((err) => {
  console.error("\nFatal error:", err);
  process.exit(1);
});
