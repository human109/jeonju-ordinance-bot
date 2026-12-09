import fs from 'fs/promises';
import path from 'path';

/**
 * Load the state from state.json
 * @param {string} filePath
 * @returns {Promise<Object|null>} returns state object, or null if the file doesn't exist (initial run signal)
 */
export async function loadState(filePath = 'state.json') {
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(data);
  } catch (error) {
    if (error.code === 'ENOENT') {
      // File does not exist, which indicates initial run
      return null;
    }
    console.error(`Error loading state from ${filePath}:`, error);
    throw error;
  }
}

/**
 * Save the state to state.json
 * @param {Object} state
 * @param {string} filePath
 */
export async function saveState(state, filePath = 'state.json') {
  try {
    const dir = path.dirname(filePath);
    if (dir && dir !== '.') {
      await fs.mkdir(dir, { recursive: true });
    }
    
    // Write atomically (write to temp file first, then rename) to prevent corruption
    const tempPath = `${filePath}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(state, null, 2), 'utf-8');
    await fs.rename(tempPath, filePath);
  } catch (error) {
    console.error(`Error saving state to ${filePath}:`, error);
    throw error;
  }
}
