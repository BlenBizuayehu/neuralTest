/**
 * Sample project for the browser demo: a small, read-only Python Flask API.
 *
 * Everything here is static data. Nothing in the demo reads or writes the
 * visitor's (or any server's) real filesystem.
 */

export const PROJECT_DIR = '/home/demo/task-api';
export const DEMO_USER = 'demo';

/** Directories that exist besides those implied by file paths. */
const EXTRA_DIRS = ['/', '/home', '/home/demo'];

/** File contents, keyed by absolute path. */
export const FILES = {
  '/home/demo/task-api/README.md': `# Task API

A tiny Flask service for managing to-do tasks.

## Run locally

    pip install -r requirements.txt
    flask --app app run

## Test

    pytest
`,
  '/home/demo/task-api/requirements.txt': `flask==3.0.3
python-dotenv==1.0.1
pytest==8.2.0
`,
  '/home/demo/task-api/app.py': `from flask import Flask, jsonify, request, abort

from config import Config
from models import TaskStore

app = Flask(__name__)
app.config.from_object(Config)
store = TaskStore()


@app.get("/health")
def health():
    return jsonify(status="ok")


@app.get("/tasks")
def list_tasks():
    return jsonify([task.to_dict() for task in store.all()])


@app.post("/tasks")
def create_task():
    payload = request.get_json(silent=True) or {}
    title = payload.get("title", "").strip()
    if not title:
        abort(400, description="title is required")
    # TODO: validate title length before saving
    task = store.add(title)
    return jsonify(task.to_dict()), 201


@app.patch("/tasks/<int:task_id>")
def complete_task(task_id):
    task = store.complete(task_id)
    if task is None:
        abort(404)
    return jsonify(task.to_dict())


if __name__ == "__main__":
    app.run(debug=app.config["DEBUG"])
`,
  '/home/demo/task-api/models.py': `from dataclasses import dataclass, asdict
from datetime import datetime, timezone


@dataclass
class Task:
    id: int
    title: str
    done: bool = False
    created_at: str = ""

    def to_dict(self):
        return asdict(self)


class TaskStore:
    """In-memory task storage. TODO: replace with SQLite."""

    def __init__(self):
        self._tasks = {}
        self._next_id = 1

    def all(self):
        return list(self._tasks.values())

    def add(self, title):
        task = Task(
            id=self._next_id,
            title=title,
            created_at=datetime.now(timezone.utc).isoformat(),
        )
        self._tasks[task.id] = task
        self._next_id += 1
        return task

    def complete(self, task_id):
        task = self._tasks.get(task_id)
        if task:
            task.done = True
        return task
`,
  '/home/demo/task-api/config.py': `import os

from dotenv import load_dotenv

load_dotenv()


class Config:
    DEBUG = os.getenv("FLASK_DEBUG", "0") == "1"
    SECRET_KEY = os.getenv("SECRET_KEY", "change-me")
`,
  '/home/demo/task-api/.env.example': `FLASK_DEBUG=1
SECRET_KEY=change-me
`,
  '/home/demo/task-api/.gitignore': `__pycache__/
.venv/
.env
`,
  '/home/demo/task-api/tests/conftest.py': `import pytest

from app import app as flask_app


@pytest.fixture
def client():
    flask_app.config["TESTING"] = True
    return flask_app.test_client()
`,
  '/home/demo/task-api/tests/test_app.py': `def test_health(client):
    assert client.get("/health").json == {"status": "ok"}


def test_create_task_requires_title(client):
    response = client.post("/tasks", json={})
    assert response.status_code == 400


def test_create_and_list_tasks(client):
    client.post("/tasks", json={"title": "Write docs"})
    titles = [task["title"] for task in client.get("/tasks").json]
    assert "Write docs" in titles
`,
  '/home/demo/task-api/docs/API.md': `# Endpoints

| Method | Path              | Description        |
|--------|-------------------|--------------------|
| GET    | /health           | Liveness check     |
| GET    | /tasks            | List tasks         |
| POST   | /tasks            | Create a task      |
| PATCH  | /tasks/<id>       | Mark task as done  |
`,
};

/** Fixed modification time shown by `ls -l` (simulated). */
export const FILE_MTIME = 'Dec 20 10:42';

/** Simulated git repository rooted at PROJECT_DIR. */
export const GIT = {
  root: PROJECT_DIR,
  branch: 'main',
  upstream: 'origin/main',
  modified: ['app.py', 'models.py'],
  untracked: ['docs/'],
  commits: [
    { hash: 'a41c9e2f7b3d8e10c5a2f9d4b6e1c3a7d8f02b19', author: 'Demo User <demo@example.com>', date: 'Fri Dec 20 10:12:44 2026 +0000', message: 'Add PATCH endpoint to complete tasks' },
    { hash: '9b2e7d1c4a6f3e8b0d5c2a9f7e4b1d6c3a8e5f20', author: 'Demo User <demo@example.com>', date: 'Thu Dec 19 16:40:03 2026 +0000', message: 'Add tests for task creation' },
    { hash: '7f3a1b9e5c2d8f4a6b0e3c7d1a9f5b2e8c4d6a31', author: 'Demo User <demo@example.com>', date: 'Thu Dec 19 11:05:27 2026 +0000', message: 'Load settings from .env via python-dotenv' },
    { hash: '5e8c2a7f1d4b9e3c6a0f8d2b5e1c7a4f9d3b6e42', author: 'Demo User <demo@example.com>', date: 'Wed Dec 18 15:22:10 2026 +0000', message: 'Add in-memory TaskStore' },
    { hash: '3c6f9a2e8d1b5c7f4a0e9d3b6c2a8f5e1d7b4c53', author: 'Demo User <demo@example.com>', date: 'Wed Dec 18 09:48:55 2026 +0000', message: 'Add health check endpoint' },
    { hash: '1a4d7b0e3c9f6a2d8b5e1c4f7a0d3b9e6c2f8a64', author: 'Demo User <demo@example.com>', date: 'Tue Dec 17 14:01:32 2026 +0000', message: 'Initial commit' },
  ],
};

export const VERSIONS = {
  python: 'Python 3.12.3',
  node: 'v20.16.0',
};

// ---------- Derived directory index ----------

function parentOf(path) {
  if (path === '/') return null;
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

/** Set of every directory path in the simulated filesystem. */
export const DIRECTORIES = (() => {
  const dirs = new Set(EXTRA_DIRS);
  for (const file of Object.keys(FILES)) {
    let dir = parentOf(file);
    while (dir) {
      dirs.add(dir);
      dir = parentOf(dir);
    }
  }
  return dirs;
})();

export function isDirectory(path) {
  return DIRECTORIES.has(path);
}

export function isFile(path) {
  return Object.prototype.hasOwnProperty.call(FILES, path);
}

/** Direct children of a directory: [{ name, path, type: 'dir' | 'file' }], sorted by name. */
export function listDirectory(dir) {
  const prefix = dir === '/' ? '/' : `${dir}/`;
  const children = new Map();
  for (const path of [...DIRECTORIES, ...Object.keys(FILES)]) {
    if (path === dir || !path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (!rest || rest.includes('/')) continue;
    children.set(rest, { name: rest, path, type: isDirectory(path) ? 'dir' : 'file' });
  }
  return [...children.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Project context for a directory, in the shape of the Rust `Context` struct
 * (src-tauri/src/models.rs). Like context.rs, only files directly in `cwd` count.
 */
export function getProjectContext(cwd) {
  const has = (name) => isFile(`${cwd === '/' ? '' : cwd}/${name}`);
  const hasRequirements = has('requirements.txt');
  return {
    project_type: hasRequirements ? 'Python' : null,
    has_package_json: false,
    has_cargo_toml: false,
    has_requirements_txt: hasRequirements,
    has_pipfile: false,
    has_pyproject_toml: false,
    has_manage_py: false,
    has_composer_json: false,
    has_dockerfile: false,
    has_docker_compose: false,
    has_makefile: false,
    has_pom_xml: false,
    npm_scripts: null,
    npm_scripts_detailed: null,
    cargo_binaries: null,
    makefile_targets: null,
    java_framework: null,
    cwd,
  };
}
