const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'tasks.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PRIORITIES = new Set(['low', 'medium', 'high']);

app.use(express.json({ limit: '32kb' }));
app.use(express.static(PUBLIC_DIR));

let writeQueue = Promise.resolve();

async function ensureStorage() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(DATA_FILE);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.writeFile(DATA_FILE, '[]\n', { flag: 'wx' }).catch((writeError) => {
      if (writeError.code !== 'EEXIST') throw writeError;
    });
  }
}

async function readTasks() {
  await ensureStorage();
  const raw = await fs.readFile(DATA_FILE, 'utf8');
  const tasks = JSON.parse(raw);
  if (!Array.isArray(tasks)) throw new Error('Хранилище задач должно содержать массив.');
  return tasks;
}

function mutateTasks(mutator) {
  const operation = writeQueue.then(async () => {
    const tasks = await readTasks();
    const outcome = await mutator(tasks);
    if (outcome.write) {
      const temporaryFile = `${DATA_FILE}.${process.pid}.tmp`;
      await fs.writeFile(temporaryFile, `${JSON.stringify(outcome.tasks, null, 2)}\n`, 'utf8');
      await fs.rename(temporaryFile, DATA_FILE);
    }
    return outcome.result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateTask(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return 'Ожидается объект задачи.';
  if (!isNonEmptyString(task.id)) return 'Поле id должно быть непустой строкой.';
  if (!isNonEmptyString(task.title)) return 'Поле title должно быть непустой строкой.';
  if (!PRIORITIES.has(task.priority)) return 'Поле priority должно быть low, medium или high.';
  if (typeof task.done !== 'boolean') return 'Поле done должно быть логическим.';
  if (!isNonEmptyString(task.updatedAt) || Number.isNaN(Date.parse(task.updatedAt))) {
    return 'Поле updatedAt должно содержать корректную дату.';
  }
  return null;
}

app.get('/api/tasks', async (req, res, next) => {
  try {
    await writeQueue;
    res.json(await readTasks());
  } catch (error) {
    next(error);
  }
});

app.post('/api/tasks', async (req, res, next) => {
  try {
    const validationError = validateTask(req.body);
    if (validationError) return res.status(400).json({ error: validationError });

    const task = {
      id: req.body.id.trim(),
      title: req.body.title.trim(),
      priority: req.body.priority,
      done: req.body.done,
      updatedAt: req.body.updatedAt,
    };
    const result = await mutateTasks((tasks) => {
      const existing = tasks.find((item) => item.id === task.id);
      if (existing) return { result: { status: 200, task: existing }, write: false };
      return { result: { status: 201, task }, tasks: [...tasks, task], write: true };
    });
    return res.status(result.status).json(result.task);
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/tasks/:id', async (req, res, next) => {
  try {
    const allowed = new Set(['title', 'done', 'priority', 'updatedAt']);
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Ожидается объект с полями для обновления.' });
    }
    const keys = Object.keys(body);
    if (keys.length === 0 || keys.some((key) => !allowed.has(key))) {
      return res.status(400).json({ error: 'Переданы пустые или запрещённые поля.' });
    }
    if ('title' in body && !isNonEmptyString(body.title)) return res.status(400).json({ error: 'Поле title должно быть непустой строкой.' });
    if ('done' in body && typeof body.done !== 'boolean') return res.status(400).json({ error: 'Поле done должно быть логическим.' });
    if ('priority' in body && !PRIORITIES.has(body.priority)) return res.status(400).json({ error: 'Недопустимое значение priority.' });
    if ('updatedAt' in body && (!isNonEmptyString(body.updatedAt) || Number.isNaN(Date.parse(body.updatedAt)))) {
      return res.status(400).json({ error: 'Поле updatedAt должно содержать корректную дату.' });
    }

    const result = await mutateTasks((tasks) => {
      const index = tasks.findIndex((task) => task.id === req.params.id);
      if (index < 0) return { result: null, write: false };
      const updated = { ...tasks[index], ...body };
      if ('title' in body) updated.title = body.title.trim();
      const nextTasks = tasks.slice();
      nextTasks[index] = updated;
      return { result: updated, tasks: nextTasks, write: true };
    });
    if (!result) return res.status(404).json({ error: 'Задача не найдена.' });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/tasks/:id', async (req, res, next) => {
  try {
    await mutateTasks((tasks) => {
      const remaining = tasks.filter((task) => task.id !== req.params.id);
      return { tasks: remaining, write: remaining.length !== tasks.length };
    });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({ error: 'Некорректный JSON.' });
  }
  console.error('Ошибка API:', error);
  return res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

async function start() {
  await ensureStorage();
  app.listen(PORT, () => console.log(`Offline-first tracker: http://localhost:${PORT}`));
}

if (require.main === module) {
  start().catch((error) => {
    console.error('Не удалось запустить сервер:', error);
    process.exitCode = 1;
  });
}

module.exports = { app, start, DATA_FILE };
