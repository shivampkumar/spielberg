import type { GenerationJob, AssetType } from "../../../shared/src/types.js";
import { config } from "../config.js";
import { v4 as uuid } from "uuid";

type JobHandler = (job: GenerationJob) => Promise<string | null>;

class GenerationQueue {
  private queue: GenerationJob[] = [];
  private running = 0;
  private handler: JobHandler | null = null;
  private results = new Map<string, GenerationJob>();
  private listeners = new Map<string, ((job: GenerationJob) => void)[]>();
  private processing = false;

  setHandler(handler: JobHandler) {
    this.handler = handler;
  }

  enqueue(
    sceneId: string,
    assetType: AssetType,
    prompt: string,
    model: string,
    priority: number = 5,
  ): GenerationJob {
    const key = `${sceneId}:${assetType}`;

    const existing = this.queue.find(
      (j) => j.sceneId === sceneId && j.assetType === assetType && j.status === "queued",
    );
    if (existing) return existing;

    const cached = this.results.get(key);
    if (cached && cached.status === "completed") return cached;

    const job: GenerationJob = {
      id: uuid(),
      sceneId,
      assetType,
      priority,
      prompt,
      model,
      status: "queued",
      createdAt: Date.now(),
      deadline: Date.now() + config.generation.jobTimeoutMs,
      result: null,
      error: null,
    };

    this.queue.push(job);
    this.queue.sort((a, b) => b.priority - a.priority);
    this.scheduleNext();

    return job;
  }

  private async scheduleNext() {
    if (this.processing) return;
    this.processing = true;

    while (true) {
      if (!this.handler) break;
      if (this.running >= config.generation.maxConcurrentJobs) break;

      const job = this.queue.find((j) => j.status === "queued");
      if (!job) break;

      job.status = "running";
      this.running++;

      try {
        const result = await this.handler(job);
        job.status = "completed";
        job.result = result;
        console.log(`[queue] Completed: ${job.sceneId}/${job.assetType}`);
      } catch (err: any) {
        job.status = "failed";
        job.error = err?.message || "Unknown error";
        console.log(`[queue] Failed: ${job.sceneId}/${job.assetType} - ${job.error}`);
      } finally {
        this.running--;
        const key = `${job.sceneId}:${job.assetType}`;
        this.results.set(key, job);
        this.emit(job.sceneId, job);
      }

      if (config.generation.delayBetweenJobsMs > 0) {
        await new Promise((r) => setTimeout(r, config.generation.delayBetweenJobsMs));
      }
    }

    this.processing = false;
  }

  getResult(sceneId: string, assetType: AssetType): GenerationJob | null {
    return this.results.get(`${sceneId}:${assetType}`) || null;
  }

  onSceneReady(sceneId: string, callback: (job: GenerationJob) => void) {
    const existing = this.listeners.get(sceneId) || [];
    existing.push(callback);
    this.listeners.set(sceneId, existing);
  }

  private emit(sceneId: string, job: GenerationJob) {
    const cbs = this.listeners.get(sceneId) || [];
    for (const cb of cbs) cb(job);
  }

  getStats() {
    return {
      queued: this.queue.filter((j) => j.status === "queued").length,
      running: this.running,
      completed: [...this.results.values()].filter((j) => j.status === "completed").length,
      failed: [...this.results.values()].filter((j) => j.status === "failed").length,
    };
  }

  pruneOldResults(maxAgeMs: number = 10 * 60 * 1000) {
    const now = Date.now();
    let pruned = 0;
    for (const [key, job] of this.results) {
      if (now - job.createdAt > maxAgeMs) {
        this.results.delete(key);
        pruned++;
      }
    }
    if (pruned > 0) {
      console.log(`[queue] Pruned ${pruned} old results. Cached: ${this.results.size}`);
    }
  }

  clearScene(sceneId: string) {
    this.queue = this.queue.filter((j) => j.sceneId !== sceneId);
    this.listeners.delete(sceneId);
  }
}

export const generationQueue = new GenerationQueue();
