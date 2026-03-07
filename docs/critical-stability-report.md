# Critical Stability Report: Spielberg Architecture

**Date:** 2026-03-07
**Scope:** Full architecture analysis -- code-breaking and instability-causing design flaws only
**Focus:** Issues that crash the app, leak memory unboundedly, corrupt state, or silently break functionality

---

## Executive Summary

**7 critical issues** found across the Node.js server and React frontend that will cause crashes, memory exhaustion, or data corruption in production. The most severe: the Gemini Live WebSocket silently swallows all errors (including valid JSON parse failures), the session store grows unboundedly, and the frontend has no reconnection logic -- a single network hiccup kills the session permanently.

---

## Issue 1: Gemini Live Silent Error Swallowing

**Severity:** CRITICAL -- breaks core functionality silently
**File:** `server/src/services/live-api.ts:164-166`

```typescript
} catch {
  // binary frame or parse error
}
```

**What breaks:** Every message from the Gemini WebSocket is wrapped in a try-catch that catches ALL exceptions and does NOTHING. This means:
- If Gemini sends a malformed JSON response, it's silently dropped
- If a valid message has an unexpected structure (`msg.serverContent.modelTurn.parts` is undefined), the TypeError is swallowed
- Audio chunks, text transcripts, and scene transitions can all be silently lost
- **You will never know it's happening** -- no logs, no errors, no user feedback

**The silent catch also hides real bugs.** Any future code change inside this handler that introduces a bug (null access, wrong property name) will be invisible.

**Fix:** Replace bare `catch` with targeted error handling:
```typescript
} catch (err) {
  if (err instanceof SyntaxError) {
    // Binary frame, expected -- Gemini sends raw audio as binary
    return;
  }
  console.error("[live] Message handling error:", err);
  this.emit({ type: "error", error: `Message parse error: ${err}` });
}
```

---

## Issue 2: Session Memory Leak -- Unbounded Growth

**Severity:** CRITICAL -- server will OOM over time
**File:** `server/src/services/session-manager.ts:20`

```typescript
const sessions = new Map<string, Session>();
```

Sessions are created (`createSession` at line 22) but **never deleted**. Each session holds:
- Full `WorldState` object
- Growing `history: PlaybackDecision[]` array (grows with every user action)
- References to scene data

Every browser tab that connects creates a session. Refresh = new session. The old one stays forever.

**Same pattern in generation-queue.ts:**
- `results` Map (line 11): Every completed generation job cached forever
- `listeners` Map (line 12): Event listeners accumulate, never removed except via `clearScene`
- `queue` array (line 8): Completed/failed jobs remain in the array (only filtered by status)

**Fix:** Add TTL-based cleanup:
```typescript
// In session-manager.ts
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
}, 60_000);
```

For generation-queue: prune `results` Map entries older than 10 minutes, and remove completed/failed jobs from the `queue` array in the `finally` block.

---

## Issue 3: Frontend Has Zero Reconnection Logic

**Severity:** CRITICAL -- any network blip permanently kills the game
**File:** `web/src/hooks/useEngine.ts:154-155`

```typescript
ws.onclose = () => setConnectionState("disconnected");
ws.onerror = () => setConnectionState("disconnected");
```

When the WebSocket closes (network interruption, server restart, mobile sleep/wake), the connection state changes to "disconnected" and **nothing else happens**. The user's game is dead. No retry, no reconnect, no notification to try again.

**Contrast with the old vanilla JS implementation** (`frontend/gemini-client.js:71-83`) which has exponential backoff reconnection. The React rewrite dropped this entirely.

**What breaks:**
- Mobile users switching apps lose their game
- Any momentary network glitch (WiFi switch, cellular handoff) is fatal
- Server deployments kill all active games with no recovery

**Fix:** Add reconnection with backoff in `useEngine.ts`:
```typescript
ws.onclose = (event) => {
  setConnectionState("disconnected");
  if (!intentionalCloseRef.current && reconnectAttemptsRef.current < 5) {
    const delay = Math.min(1000 * Math.pow(2, reconnectAttemptsRef.current), 16000);
    reconnectAttemptsRef.current++;
    setTimeout(() => connect(), delay);
  }
};
```

Note: reconnecting to Gemini Live will restart the AI session, so the conversation context is lost. But the scene/timer state can be preserved on the server side and re-sent.

---

## Issue 4: Frontend JSON.parse Crash on Malformed Messages

**Severity:** HIGH -- crashes the entire message handler
**File:** `web/src/hooks/useEngine.ts:68`

```typescript
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);  // NO try-catch!
```

If the server sends a non-JSON message (ping text, binary data, truncated message from a network issue), this throws a `SyntaxError` that:
1. Crashes the `onmessage` handler
2. All subsequent messages in that event loop tick are lost
3. No error shown to the user

The server sends `"pong"` as a raw string response to pings (see `server/src/index.ts:270-271`). If the client ping format changes or the server sends any non-JSON text, this crashes.

**Fix:**
```typescript
ws.onmessage = (event) => {
  let msg;
  try {
    msg = JSON.parse(event.data);
  } catch {
    return; // Non-JSON message (binary, ping, etc.)
  }
  // ... rest of handler
};
```

---

## Issue 5: Gemini Live `start_session` Overwrites Without Cleanup

**Severity:** HIGH -- orphans Gemini WebSocket connections
**File:** `server/src/index.ts:190-191`

```typescript
case "start_session": {
  const live = new GeminiLiveSession("street_impact");
  state.live = live;  // Overwrites previous session!
```

If the client sends `start_session` twice (bug, race condition, user clicks "start" again), the previous `GeminiLiveSession` is overwritten without calling `disconnect()`. The old Gemini WebSocket stays open, consuming API quota and leaking the connection.

The old session's event handler (line 193) still holds a closure reference to `ws` and `state`, so it can still call `send(ws, ...)` -- creating ghost messages from the abandoned session.

**Fix:**
```typescript
case "start_session": {
  if (state.live) {
    state.live.disconnect();
  }
  const live = new GeminiLiveSession("street_impact");
  state.live = live;
```

---

## Issue 6: Timer Interval Races After WebSocket Close

**Severity:** MEDIUM-HIGH -- causes errors and phantom behavior
**File:** `server/src/index.ts:140-151`

```typescript
function startTimer() {
  state.timerStart = Date.now();
  state.timerInterval = setInterval(() => {
    if (!state.timerStart || ws.readyState !== WebSocket.OPEN) return;
    // ...
    if (remaining <= 0 && state.timerInterval) {
      clearInterval(state.timerInterval);
      state.live?.sendText("The ambulance has arrived...");  // Sends to Gemini after close!
    }
  }, 1000);
}
```

The `readyState !== WebSocket.OPEN` guard on line 143 causes an early `return` but **doesn't clear the interval**. The interval keeps firing every second forever after the client disconnects, until the `cleanup()` function runs.

But worse: if the timer reaches 0 after the client disconnects but before cleanup runs, line 148 sends text to the Gemini session. This means:
- API calls to Gemini after the user has left
- Possible errors if Gemini session was already disconnected
- Wasted compute/quota

The `cleanup()` function (line 134-138) does clear the interval, but there's a window between `ws.close` event and `cleanup()` where the interval fires.

**Fix:** Clear the interval when WebSocket is not open instead of just returning:
```typescript
state.timerInterval = setInterval(() => {
  if (!state.timerStart || ws.readyState !== WebSocket.OPEN) {
    if (state.timerInterval) clearInterval(state.timerInterval);
    return;
  }
```

---

## Issue 7: CinematicPlayer Scene/Grid Race Condition

**Severity:** MEDIUM-HIGH -- shows wrong scene visuals
**File:** `web/src/components/CinematicPlayer.tsx:56-87`

Two competing `useEffect` hooks:

**Effect 1 (line 56):** Triggers on `sceneId` change. Clears frames, resets animation.
**Effect 2 (line 75):** Triggers on `gridUrl` change. Loads grid, splits into frames.

**Race scenario:**
1. Scene changes from A to B
2. Effect 1 fires: clears frames for scene A
3. `gridUrl` updates to scene B's grid (triggers effect 2)
4. But `gridUrl` for scene A was still loading -- its promise resolves
5. Effect 2's `cancelled` flag only works for the *current* gridUrl, not the previous one

The actual guard (`cancelled` flag at line 78) protects against stale loads within the same effect, but doesn't protect against:
- `gridUrl` being null initially, then arriving for the *old* scene after scene transition
- The `scene_preload` fallback (useEngine.ts:130-137) which updates `gridUrl` based on `sceneId` match but can arrive late

Additionally, the `setTimeout` on line 70 for the location card is not cleaned up. If the component unmounts or scene changes within 2.5 seconds, it calls `setShowLocationCard(false)` on stale state.

**Fix:** Use a scene-keyed cancellation token:
```typescript
useEffect(() => {
  if (!gridUrl) return;
  const currentScene = sceneId; // Capture current scene
  let cancelled = false;

  splitGridIntoFrames(gridUrl).then((newFrames) => {
    if (cancelled || sceneId !== currentScene) return; // Double check
    setFrames(newFrames);
  });

  return () => { cancelled = true; };
}, [gridUrl, sceneId, splitGridIntoFrames]);
```

For the location card timeout, store the timeout ID and clear it in the effect cleanup.

---

## Summary Table

| # | Issue | Severity | Impact | File |
|---|-------|----------|--------|------|
| 1 | Silent error swallowing in Gemini WS handler | CRITICAL | Lost messages, hidden bugs | live-api.ts:164 |
| 2 | Session/queue memory never freed | CRITICAL | Server OOM over hours/days | session-manager.ts:20, generation-queue.ts:11 |
| 3 | No WebSocket reconnection in frontend | CRITICAL | Any network blip kills the game | useEngine.ts:154 |
| 4 | Unguarded JSON.parse crashes message handler | HIGH | All messages lost after malformed input | useEngine.ts:68 |
| 5 | start_session overwrites without cleanup | HIGH | Orphaned Gemini connections, ghost messages | index.ts:190 |
| 6 | Timer interval races after WS close | MEDIUM-HIGH | Phantom API calls, wasted quota | index.ts:140 |
| 7 | Scene/grid loading race condition | MEDIUM-HIGH | Wrong scene displayed | CinematicPlayer.tsx:56-87 |

## Implementation Priority

1. **Issue 1** (silent catch) -- 5 min fix, highest ROI. You're flying blind without this.
2. **Issue 5** (start_session cleanup) -- 2 line fix, prevents connection leaks.
3. **Issue 4** (JSON.parse) -- 5 line fix, prevents frontend crashes.
4. **Issue 6** (timer cleanup) -- 3 line fix, prevents phantom behavior.
5. **Issue 3** (reconnection) -- 30 min, requires design decision on state recovery.
6. **Issue 2** (memory leak) -- 20 min, add TTL cleanup + queue pruning.
7. **Issue 7** (race condition) -- 15 min, needs careful effect dependency management.
