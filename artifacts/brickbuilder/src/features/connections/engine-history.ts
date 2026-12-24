import type { Affine, ImportedModel } from "../formats/types";
import type { Position3 } from "../editor/model";
import type { ConnectionTransform } from "./types";
import { activeConnections } from "./engine-contacts";
import { MAGNET_CAPTURE_STUDS, indexFor, previousConnections } from "./engine-spatial";

/** Remember verified contacts before an edit moves an imported instance. */
export function rememberExistingConnection(model: ImportedModel, id: string): void {
  const instance = indexFor(model).entries.get(id)?.instance;
  if (!instance) return;
  const contacts = activeConnections(model, id);
  if (!contacts.length) return;
  const entries = new Map(previousConnections.get(model) ?? []);
  entries.set(id, {
    reference: instance.reference,
    matrix: [...instance.matrix] as Affine,
    contacts: contacts.map(contact => ({ ...contact, state: "candidate" })),
    scene: new Map(model.instances.map(current => [current.id, {
      reference: current.reference,
      matrix: [...current.matrix] as Affine,
    }])),
  });
  previousConnections.set(model, entries);
}

/** Carry the small in-memory connection history across immutable model edits. */
export function carryPreviousConnections(from: ImportedModel, to: ImportedModel): void {
  const entries = previousConnections.get(from);
  if (entries) previousConnections.set(to, new Map([...entries].map(([id, previous]) => [id, {
    ...previous,
    validatedModel: undefined,
    restored: undefined,
  }])));
}

/** Fast guard for drag frames; full scene validation runs only near the old pose. */
export function hasPreviousConnectionNear(model: ImportedModel, id: string, desired: Position3): boolean {
  const instance = indexFor(model).entries.get(id)?.instance;
  const previous = previousConnections.get(model)?.get(id);
  if (!instance || !previous || instance.reference !== previous.reference) return false;
  return Math.hypot(
    desired.x - previous.matrix[3] / 20,
    desired.y + previous.matrix[7] / 20,
    desired.z - previous.matrix[11] / 20,
  ) <= MAGNET_CAPTURE_STUDS;
}

/** Restore a formerly verified contact when the user returns to its old pose. */
export function restoreExistingConnection(
  model: ImportedModel,
  id: string,
  desired: Position3,
): ConnectionTransform | null {
  if (!previousConnections.get(model)?.has(id)) rememberExistingConnection(model, id);
  const instance = indexFor(model).entries.get(id)?.instance;
  const previous = previousConnections.get(model)?.get(id);
  if (!instance || !previous || instance.reference !== previous.reference) return null;
  const originalPosition = {
    x: previous.matrix[3] / 20,
    y: -previous.matrix[7] / 20,
    z: previous.matrix[11] / 20,
  };
  if (Math.hypot(
    desired.x - originalPosition.x,
    desired.y - originalPosition.y,
    desired.z - originalPosition.z,
  ) > MAGNET_CAPTURE_STUDS) return null;
  if (previous.validatedModel === model) {
    return previous.restored ? {
      ...previous.restored,
      matrix: [...previous.restored.matrix] as Affine,
      contacts: previous.restored.contacts.map(contact => ({ ...contact })),
    } : null;
  }
  if (previous.scene.size !== model.instances.length || model.instances.some(current => {
    const old = previous.scene.get(current.id);
    return !old || old.reference !== current.reference ||
      (current.id !== id && !current.matrix.every((value, index) => value === old.matrix[index]));
  })) {
    previous.validatedModel = model;
    previous.restored = null;
    return null;
  }
  const restoredModel: ImportedModel = {
    ...model,
    instances: model.instances.map(current => current.id === id
      ? { ...current, matrix: [...previous.matrix] as Affine }
      : current),
  };
  const contacts = activeConnections(restoredModel, id).filter(candidate =>
    previous.contacts.some(previousContact =>
      candidate.targetId === previousContact.targetId &&
      candidate.targetConnectorId === previousContact.targetConnectorId &&
      candidate.movingConnectorId === previousContact.movingConnectorId));
  previous.validatedModel = model;
  previous.restored = contacts.length ? {
    matrix: [...previous.matrix] as Affine,
    contacts: contacts.map(contact => ({ ...contact, state: "candidate" })),
    status: "candidate",
  } : null;
  return previous.restored ? {
    ...previous.restored,
    matrix: [...previous.restored.matrix] as Affine,
    contacts: previous.restored.contacts.map(contact => ({ ...contact })),
  } : null;
}
