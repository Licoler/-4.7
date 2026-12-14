(function startTracker(global) {
  'use strict';

  const elements = {
    network: document.getElementById('network-status'),
    networkLabel: document.getElementById('network-label'),
    queueCount: document.getElementById('queue-count'),
    syncButton: document.getElementById('sync-button'),
    form: document.getElementById('task-form'),
    title: document.getElementById('task-title'),
    priority: document.getElementById('task-priority'),
    list: document.getElementById('task-list'),
    empty: document.getElementById('empty-state'),
    total: document.getElementById('task-total'),
    log: document.getElementById('sync-log'),
  };

  const priorityLabels = { low: 'Низкий', medium: 'Обычный', high: 'Высокий' };
  const logEntries = [];

  function log(message) {
    const now = new Date();
    logEntries.unshift({ message, time: now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false }) });
    logEntries.splice(12);
    renderLog();
  }

  function renderLog() {
    elements.log.replaceChildren();
    if (!logEntries.length) {
      const empty = document.createElement('li');
      empty.className = 'log-empty';
      empty.textContent = 'События синхронизации появятся здесь.';
      elements.log.append(empty);
      return;
    }
    for (const entry of logEntries) {
      const row = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = entry.time;
      const text = document.createElement('span');
      text.textContent = entry.message;
      row.append(time, text);
      elements.log.append(row);
    }
  }

  function updateNetworkStatus() {
    const online = global.navigator.onLine;
    elements.network.classList.toggle('online', online);
    elements.network.classList.toggle('offline', !online);
    elements.networkLabel.textContent = online ? 'Онлайн' : 'Офлайн';
  }

  async function refreshQueueCount() {
    const queue = await TaskDB.getOutbox();
    elements.queueCount.textContent = `В очереди на отправку: ${queue.length}`;
  }

  function renderTasks(tasks) {
    tasks.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    elements.list.replaceChildren();
    elements.empty.hidden = tasks.length > 0;
    elements.total.textContent = `${tasks.length} ${tasks.length === 1 ? 'задача' : tasks.length > 1 && tasks.length < 5 ? 'задачи' : 'задач'}`;
    for (const task of tasks) {
      const item = document.createElement('li');
      item.className = `task-item ${task.syncStatus === 'pending' ? 'pending' : ''}`;
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(task.done);
      checkbox.setAttribute('aria-label', `Отметить выполненной: ${task.title}`);
      checkbox.addEventListener('change', () => changeTask(task, checkbox.checked));

      const copy = document.createElement('div');
      copy.className = 'task-copy';
      const title = document.createElement('p');
      title.className = `task-title ${task.done ? 'done' : ''}`;
      title.textContent = task.title;
      const meta = document.createElement('div');
      meta.className = 'task-meta';
      const priority = document.createElement('span');
      priority.className = `priority ${task.priority}`;
      priority.textContent = priorityLabels[task.priority] || task.priority;
      meta.append(priority);
      copy.append(title, meta);

      const badge = document.createElement('span');
      badge.className = `sync-badge ${task.syncStatus === 'pending' ? 'pending' : ''}`;
      badge.textContent = task.syncStatus === 'pending' ? 'Ожидает отправки' : 'Синхронизировано';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'delete-button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Удалить задачу: ${task.title}`);
      remove.addEventListener('click', () => deleteTask(task));
      item.append(checkbox, copy, badge, remove);
      elements.list.append(item);
    }
  }

  async function refreshTasks() {
    renderTasks(await TaskDB.getAllTasks());
  }

  async function queueOperation(opId, label) {
    log(`${label} добавлена в очередь (#${opId}).`);
    await Promise.all([refreshTasks(), refreshQueueCount()]);
    if (global.navigator.onLine) void TaskSync.sync();
  }

  async function createTask(event) {
    event.preventDefault();
    const title = elements.title.value.trim();
    if (!title) return;
    const task = {
      id: global.crypto.randomUUID(),
      title,
      priority: elements.priority.value,
      done: false,
      updatedAt: new Date().toISOString(),
      syncStatus: 'pending',
    };
    try {
      const opId = await TaskDB.putTaskAndEnqueueOp(task, { type: 'CREATE', taskId: task.id, payload: { id: task.id, title: task.title, priority: task.priority, done: task.done, updatedAt: task.updatedAt } });
      await queueOperation(opId, 'Создание');
      elements.form.reset();
      elements.priority.value = 'medium';
      elements.title.focus();
    } catch (error) {
      log(`Не удалось сохранить задачу: ${error.message}`);
    }
  }

  async function changeTask(task, done) {
    const updated = { ...task, done, updatedAt: new Date().toISOString(), syncStatus: 'pending' };
    try {
      const opId = await TaskDB.putTaskAndEnqueueOp(updated, { type: 'UPDATE', taskId: task.id, payload: { done, updatedAt: updated.updatedAt } });
      await queueOperation(opId, 'Изменение');
    } catch (error) {
      log(`Не удалось сохранить изменение: ${error.message}`);
      await refreshTasks();
    }
  }

  async function deleteTask(task) {
    try {
      const opId = await TaskDB.deleteTaskAndEnqueueOp(task.id, { type: 'DELETE', taskId: task.id });
      await queueOperation(opId, 'Удаление');
    } catch (error) {
      log(`Не удалось удалить задачу: ${error.message}`);
    }
  }

  async function refreshFromServer() {
    try {
      const response = await fetch('/api/tasks', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const serverTasks = await response.json();
      await TaskDB.replaceAllSyncedTasks(serverTasks);
      await refreshTasks();
    } catch (error) {
      log(`Не удалось обновить данные с сервера: ${error.message}`);
    }
  }

  global.addEventListener('tracker:sync-log', (event) => log(event.detail.message));
  global.addEventListener('tracker:sync-change', () => { void Promise.all([refreshTasks(), refreshQueueCount()]); });
  global.addEventListener('online', () => {
    updateNetworkStatus();
    log('Сеть восстановлена.');
    void TaskSync.sync().then(refreshFromServer);
  });
  global.addEventListener('offline', updateNetworkStatus);
  elements.form.addEventListener('submit', createTask);
  elements.syncButton.addEventListener('click', async () => {
    elements.syncButton.disabled = true;
    try {
      const result = await TaskSync.sync({ retryBlocked: true });
      if (result.status === 'offline') log('Синхронизация недоступна: устройство офлайн.');
      await refreshFromServer();
    } finally {
      elements.syncButton.disabled = false;
    }
  });

  async function initialize() {
    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch((error) => log(`Service Worker недоступен: ${error.message}`));
      }
      await refreshTasks();
      updateNetworkStatus();
      await refreshQueueCount();
      if (navigator.onLine) {
        await TaskSync.sync();
        await refreshFromServer();
      }
    } catch (error) {
      log(`Не удалось запустить приложение: ${error.message}`);
    }
  }

  void initialize();
})(window);
