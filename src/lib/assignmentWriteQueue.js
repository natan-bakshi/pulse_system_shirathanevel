import { base44 } from '@/api/base44Client';
import { withLegacySupplierReplyRevisions } from '../../base44/shared/legacySupplierReplyRevisions.ts';

const running = new Map();

/**
 * Changes the suppliers of one service, one change at a time. All suppliers of
 * a service share a single saved row, so two quick changes built from the same
 * copy would undo each other: a removed supplier would come back.
 * Different services never wait for one another.
 * @param {string} eventServiceId
 * @param {(row: object) => object | null} buildPatch Receives the saved row; null means nothing to change.
 * @returns {Promise<object | null>} The row before the change, or null when nothing changed.
 */
export function changeAssignment(eventServiceId, buildPatch) {
  const write = async () => {
    const row = await base44.entities.EventService.get(eventServiceId);
    const patch = row && buildPatch(row);
    if (!patch) return null;
    await base44.entities.EventService.update(eventServiceId, withLegacySupplierReplyRevisions(row, patch));
    return row;
  };
  // A failed change is reported to its own caller and must not block the next one.
  const result = (running.get(eventServiceId) || Promise.resolve()).then(write);
  const settled = result.catch(() => {});
  running.set(eventServiceId, settled);
  settled.then(() => { if (running.get(eventServiceId) === settled) running.delete(eventServiceId); });
  return result;
}
