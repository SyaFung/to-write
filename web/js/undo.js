// Global undo / redo stack for entry edits (topbar buttons + Ctrl+Z / Ctrl+Y).
import { emit } from "./context.js";

const undoStack = [];
const redoStack = [];
let busy = false;

export function recordAction({ key = null, undo, redo, windowMs = 1400 }) {
  const now = Date.now();
  if (key && undoStack.length) {
    const top = undoStack[undoStack.length - 1];
    if (top.key === key && now - top.time <= windowMs) {
      top.redo = redo;
      top.time = now;
      redoStack.length = 0;
      emit("undo-changed");
      return;
    }
  }
  undoStack.push({ key, undo, redo, time: now });
  if (undoStack.length > 120) undoStack.shift();
  redoStack.length = 0;
  emit("undo-changed");
}

export function canUndo() { return undoStack.length > 0; }
export function canRedo() { return redoStack.length > 0; }

export async function undo() {
  if (busy || !undoStack.length) return false;
  busy = true;
  const action = undoStack.pop();
  try {
    await action.undo();
    redoStack.push(action);
    return true;
  } catch (e) {
    undoStack.push(action);
    throw e;
  } finally {
    busy = false;
    emit("undo-changed");
  }
}

export async function redo() {
  if (busy || !redoStack.length) return false;
  busy = true;
  const action = redoStack.pop();
  try {
    await action.redo();
    undoStack.push(action);
    return true;
  } catch (e) {
    redoStack.push(action);
    throw e;
  } finally {
    busy = false;
    emit("undo-changed");
  }
}

export function clearUndo() {
  undoStack.length = 0;
  redoStack.length = 0;
  emit("undo-changed");
}
