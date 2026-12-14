(function attachDatabase(global) {
  'use strict';

  const DB_NAME = 'offline-tracker-db';
  const DB_VERSION = 1;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) return reject(new Error('Браузер не поддерживает IndexedDB.'));
      const request = global.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('tasks')) db.createObjectStore('tasks', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'opId', autoIncrement: true });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('Не удалось открыть IndexedDB.'));
      request.onblocked = () => reject(new Error('Открытие IndexedDB заблокировано другой вкладкой.'));
    });
  }

  async function withTransaction(stores, mode, run) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      let result;
      let settled = false;
      let tx;
      try {
        tx = db.transaction(stores, mode);
        run(tx, (value) => { result = value; });
      } catch (error) {
        db.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => { settled = true; db.close(); resolve(result); };
      tx.onabort = () => {
        if (!settled) { settled = true; const error = tx.error || new Error('Транзакция IndexedDB отменена.'); db.close(); reject(error); }
      };
      tx.onerror = () => {
        if (!settled && tx.error) { settled = true; db.close(); reject(tx.error); }
      };
    });
  }

  function getAllTasks() {
    return withTransaction('tasks', 'readonly', (tx, setResult) => {
      const request = tx.objectStore('tasks').getAll();
      request.onsuccess = () => setResult(request.result);
    });
  }

  function putTask(task) {
    return withTransaction('tasks', 'readwrite', (tx) => tx.objectStore('tasks').put(task));
  }

  function deleteTaskLocal(id) {
    return withTransaction('tasks', 'readwrite', (tx) => tx.objectStore('tasks').delete(id));
  }

  function putTaskAndEnqueueOp(task, op) {
    return withTransaction(['tasks', 'outbox'], 'readwrite', (tx, setResult) => {
      tx.objectStore('tasks').put(task);
      const request = tx.objectStore('outbox').add({ retries: 0, lastAttemptAt: null, ...op });
      request.onsuccess = () => setResult(request.result);
    });
  }

  function deleteTaskAndEnqueueOp(id, op) {
    return withTransaction(['tasks', 'outbox'], 'readwrite', (tx, setResult) => {
      tx.objectStore('tasks').delete(id);
      const request = tx.objectStore('outbox').add({ retries: 0, lastAttemptAt: null, ...op });
      request.onsuccess = () => setResult(request.result);
    });
  }

  function markTaskSyncedIfNoPendingOps(taskId) {
    return withTransaction(['tasks', 'outbox'], 'readwrite', (tx) => {
      const tasks = tx.objectStore('tasks');
      const outbox = tx.objectStore('outbox');
      const taskRequest = tasks.get(taskId);
      const queueRequest = outbox.getAll();
      let taskLoaded = false;
      let queueLoaded = false;
      let task;
      let queue;
      function finishIfReady() {
        if (!taskLoaded || !queueLoaded) return;
        if (task && !queue.some((item) => item.taskId === taskId)) tasks.put({ ...task, syncStatus: 'synced' });
      }
      taskRequest.onsuccess = () => { task = taskRequest.result; taskLoaded = true; finishIfReady(); };
      queueRequest.onsuccess = () => { queue = queueRequest.result; queueLoaded = true; finishIfReady(); };
    });
  }

  function replaceAllSyncedTasks(serverTasks) {
    return withTransaction('tasks', 'readwrite', (tx) => {
      const store = tx.objectStore('tasks');
      const request = store.getAll();
      request.onsuccess = () => {
        const pendingIds = new Set(request.result.filter((task) => task.syncStatus === 'pending').map((task) => task.id));
        for (const task of request.result) if (!pendingIds.has(task.id)) store.delete(task.id);
        for (const serverTask of serverTasks) {
          if (pendingIds.has(serverTask.id)) continue;
          store.put({ ...serverTask, syncStatus: 'synced' });
        }
      };
    });
  }

  function enqueueOp(op) {
    return withTransaction('outbox', 'readwrite', (tx, setResult) => {
      const request = tx.objectStore('outbox').add({ retries: 0, lastAttemptAt: null, ...op });
      request.onsuccess = () => setResult(request.result);
    });
  }

  function getOutbox() {
    return withTransaction('outbox', 'readonly', (tx, setResult) => {
      const request = tx.objectStore('outbox').getAll();
      request.onsuccess = () => setResult(request.result.sort((a, b) => a.opId - b.opId));
    });
  }

  function removeOp(opId) {
    return withTransaction('outbox', 'readwrite', (tx) => tx.objectStore('outbox').delete(opId));
  }

  function updateOp(op) {
    return withTransaction('outbox', 'readwrite', (tx) => tx.objectStore('outbox').put(op));
  }

  global.TaskDB = { DB_NAME, DB_VERSION, getAllTasks, putTask, deleteTaskLocal, putTaskAndEnqueueOp, deleteTaskAndEnqueueOp, markTaskSyncedIfNoPendingOps, replaceAllSyncedTasks, enqueueOp, getOutbox, removeOp, updateOp };
})(window);
