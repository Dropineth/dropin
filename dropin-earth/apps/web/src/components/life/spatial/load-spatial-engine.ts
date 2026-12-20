const importEngine = () => import('./spatial-engine.mjs');

// Webpack can discard a failed chunk request during language navigation.
// Only retry its import. Mounting, replay and user actions must never repeat.
export async function loadSpatialEngine(isCurrent: () => boolean, load = importEngine) {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'ChunkLoadError' || !isCurrent()) throw error;
    return load();
  }
}
