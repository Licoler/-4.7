(function attachSync(global) {
  'use strict';

  let isSyncing = false;
  let syncPromise = null;

  function emit(type, detail) {
    global.dispatchEvent(new CustomEvent('tracker:sync-log', { detail: { type, message: detail, time: new Date() } }));
  }

  async function sendOperation(op) {
    const base = `/api/tasks/${encodeURIComponent(op.taskId)}`;
    if (op.type === 'CREATE') {
      return fetch('/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(op.payload) });
    }
    if (op.type === 'UPDATE') {
      return fetch(base, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(op.payload) });
    }
    if (op.type === 'DELETE') return fetch(base, { method: 'DELETE' });
    throw new Error(`Неизвестная операция ${op.type}.`);
  }

  async function markSyncedWhenCurrent(op) {
    if (op.type === 'DELETE') return;
    await TaskDB.markTaskSyncedIfNoPendingOps(op.taskId);
  }

  async function runSync(options = {}) {
    if (isSyncing) return syncPromise;
    if (!global.navigator.onLine) return { status: 'offline', sent: 0 };
    isSyncing = true;
    syncPromise = (async () => {
      let sent = 0;
      emit('start', 'Синхронизация запущена.');
      try {
        while (global.navigator.onLine) {
          const queue = await TaskDB.getOutbox();
          if (queue.length === 0) break;
          const op = queue[0];
          if (op.logicalError && !options.retryBlocked) {
            emit('logical-error', `Операция #${op.opId} ожидает ручного повтора: ${op.logicalError}`);
            return { status: 'blocked', sent };
          }
          const attempt = { ...op, retries: (op.retries || 0) + 1, lastAttemptAt: new Date().toISOString(), logicalError: null };
          await TaskDB.updateOp(attempt);
          let response;
          try {
            response = await sendOperation(op);
          } catch (error) {
            await TaskDB.updateOp(attempt);
            emit('network-error', `Сетевая ошибка при отправке операции #${op.opId}; очередь остановлена.`);
            return { status: 'network-error', sent, error };
          }

          if (response.status >= 500) {
            await TaskDB.updateOp(attempt);
            emit('network-error', `Сервер вернул ${response.status} для операции #${op.opId}; очередь остановлена.`);
            return { status: 'server-error', sent };
          }
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            const logicalError = body.error || `HTTP ${response.status}`;
            await TaskDB.updateOp({ ...attempt, logicalError });
            emit('logical-error', `Операция #${op.opId} отклонена: ${logicalError}`);
            return { status: 'logical-error', sent };
          }

          await TaskDB.removeOp(op.opId);
          await markSyncedWhenCurrent(op);
          sent += 1;
          emit('success', `Операция ${op.type} задачи отправлена.`);
          global.dispatchEvent(new CustomEvent('tracker:sync-change'));
        }
        emit('complete', sent ? `Синхронизация завершена. Отправлено операций: ${sent}.` : 'Синхронизация завершена: очередь пуста.');
        return { status: 'complete', sent };
      } finally {
        isSyncing = false;
        syncPromise = null;
        global.dispatchEvent(new CustomEvent('tracker:sync-change'));
      }
    })();
    return syncPromise;
  }

  global.TaskSync = {
    sync: (options) => runSync(options),
    get isSyncing() { return isSyncing; },
    emit,
  };
})(window);
