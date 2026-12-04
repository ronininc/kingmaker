// The UI acknowledges heavy work immediately. A command-line job needs its result.
// Read one snapshot, then await the existing replayable feed; never poll or resubmit.
type Json = Record<string, any>;

function finish(turn: Json, task: Json, result: Json): Json {
  const spoken = String(result.spoken ?? '').trim();
  if (!spoken) throw new Error('BACKGROUND_TASK_EMPTY_RESULT');
  return {
    ...turn,
    solomonResponse: spoken,
    dispatchExecuted: result.executed === true,
    dispatchArtifactId: result.artifactId ?? null,
    awaitingSlotId: result.awaitingSlotId ?? null,
    confirmationRequired: result.awaitingConfirmation === true,
    backgroundWorkPending: false,
    backgroundTask: { ...turn.backgroundTask, ...task },
    backgroundTaskDelivered: true,
  };
}

export async function awaitBackgroundTurn(
  base: string, turn: Json, timeoutMs: number, fetchImpl: typeof fetch = fetch,
): Promise<Json> {
  const taskId = turn.backgroundTask?.id;
  if (!taskId) return turn;
  const conversationId = turn.conversationId;
  if (typeof conversationId !== 'string' || !conversationId) throw new Error('BACKGROUND_CONVERSATION_REQUIRED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const snapshot = await fetchImpl(`${base}/api/tasks/${encodeURIComponent(taskId)}`, { signal: controller.signal });
    if (!snapshot.ok) throw new Error(`BACKGROUND_TASK_READ_FAILED (${snapshot.status})`);
    const task = (await snapshot.json() as Json)?.data?.task;
    if (task?.id !== taskId || task?.conversationId !== conversationId) throw new Error('BACKGROUND_TASK_IDENTITY_MISMATCH');
    if (task.status === 'failed') throw new Error(task.error || 'BACKGROUND_TASK_FAILED');
    if (task.status === 'done') return finish(turn, task, task.result ?? {});
    if (task.status !== 'running' && task.status !== 'queued') throw new Error('BACKGROUND_TASK_INVALID_STATUS');

    const feed = await fetchImpl(`${base}/api/conversation/feed/${encodeURIComponent(conversationId)}`, {
      headers: { Accept: 'text/event-stream' }, signal: controller.signal,
    });
    if (!feed.ok || !feed.body || !feed.headers.get('content-type')?.startsWith('text/event-stream')) {
      throw new Error(`BACKGROUND_FEED_UNAVAILABLE (${feed.status})`);
    }
    reader = feed.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('BACKGROUND_FEED_CLOSED_BEFORE_RESULT');
      buffer += decoder.decode(chunk.value, { stream: true });
      // Bound a malformed stream on the 8GB reference box.
      if (buffer.length > 2_000_000) throw new Error('BACKGROUND_FEED_FRAME_TOO_LARGE');
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue; // keep-alive comments
        let event: Json;
        try { event = JSON.parse(data); } catch { throw new Error('BACKGROUND_FEED_INVALID_JSON'); }
        const meta = event.meta;
        if (event.conversationId !== conversationId || meta?.backgroundTask?.id !== taskId
          || meta?.backgroundTaskDelivered !== true) continue;
        if (event.phase === 'failed' || meta.backgroundTask.status === 'failed') {
          throw new Error(meta.error || 'BACKGROUND_TASK_FAILED');
        }
        if (meta.backgroundTask.status !== 'done') continue;
        return finish(turn, meta.backgroundTask, {
          spoken: meta.answer, executed: meta.dispatchExecuted, artifactId: meta.artifactId,
          awaitingSlotId: meta.awaitingSlotId, awaitingConfirmation: meta.awaitingConfirmation,
        });
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('BACKGROUND_TASK_WAIT_TIMEOUT');
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await reader?.cancel().catch(() => undefined);
  }
}
