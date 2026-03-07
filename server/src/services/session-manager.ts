import { v4 as uuid } from "uuid";
import type { WorldState, PlaybackDecision } from "../../../shared/src/types.js";
import {
  createInitialWorldState,
  getScene,
  resolveTransition,
  updateWorldState,
} from "./story-engine.js";
import { classifyUserInput } from "./intent-classifier.js";
import { precomputeBranches, requestSceneAssets, getSceneImage } from "./asset-pipeline.js";
import { buildPlaybackDecision } from "./playback-director.js";

interface Session {
  id: string;
  worldState: WorldState;
  history: PlaybackDecision[];
  createdAt: number;
}

const sessions = new Map<string, Session>();

export function createSession(storyId: string): Session {
  const sessionId = uuid();
  const worldState = createInitialWorldState(sessionId);

  const session: Session = {
    id: sessionId,
    worldState,
    history: [],
    createdAt: Date.now(),
  };

  sessions.set(sessionId, session);

  requestSceneAssets(worldState.currentSceneId, 10);
  precomputeBranches(worldState);

  return session;
}

export function getSession(sessionId: string): Session | null {
  return sessions.get(sessionId) || null;
}

export async function processUserAction(
  sessionId: string,
  text: string,
): Promise<{
  playback: PlaybackDecision;
  worldState: WorldState;
  isTerminal: boolean;
} | null> {
  const session = sessions.get(sessionId);
  if (!session) return null;

  const scene = getScene(session.worldState.currentSceneId);
  if (!scene) return null;

  if (scene.isTerminal) {
    return null;
  }

  const intent = await classifyUserInput(text, scene, session.worldState);

  const { nextSceneId, transition } = resolveTransition(
    scene,
    intent,
    session.worldState,
  );

  const newWorldState = updateWorldState(
    session.worldState,
    intent,
    nextSceneId,
  );

  const playback = await buildPlaybackDecision(
    nextSceneId,
    transition,
    intent,
    session.worldState,
  );

  session.worldState = newWorldState;
  session.history.push(playback);

  const nextScene = getScene(nextSceneId);
  if (nextScene && !nextScene.isTerminal) {
    precomputeBranches(newWorldState);
  }

  return {
    playback,
    worldState: newWorldState,
    isTerminal: nextScene?.isTerminal || false,
  };
}

export function getSessionScene(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return null;

  const scene = getScene(session.worldState.currentSceneId);
  const imageUrl = getSceneImage(session.worldState.currentSceneId);

  return {
    scene,
    imageUrl,
    worldState: session.worldState,
  };
}
