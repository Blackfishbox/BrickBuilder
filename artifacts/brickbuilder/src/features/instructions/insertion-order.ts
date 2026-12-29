import { Vector3 } from "three";
import type { Index } from "../connections/engine-spatial";
import type { Contact } from "../connections/types";

interface Motion { axis: Vector3; oneWay: boolean }

interface Shaft {
  id: string;
  axis: Vector3;
  receivers: string[];
  axle: boolean;
  collar: boolean;
  closedLow: boolean;
  closedHigh: boolean;
}

/** Positions are the actual engagement centers in studs, not part origins.
 * A receiver can be offset from its origin or attached to several shafts. */
export function insertionOrder(index: Index | undefined, contacts: Contact[]) {
  const tracks = new Map<string, { shaft: Shaft; positions: Map<string, number> }>();
  const directions = new Map<string, Map<string, Motion[]>>();
  function record(id: string, other: string, motion: Motion) {
    const links = directions.get(id) ?? new Map<string, Motion[]>();
    directions.set(id, links);
    const axes = links.get(other) ?? [];
    if (!axes.some(existing => existing.oneWay === motion.oneWay && existing.axis.dot(motion.axis) > 0.999)) {
      axes.push(motion);
    }
    links.set(other, axes);
  }
  for (const c of contacts) {
    if (c.family !== "cylinder" || c.state !== "verified") continue;
    const source = index?.entries.get(c.movingId)?.connectors.find(k => k.id === c.movingConnectorId);
    if (!source) continue;
    // A capped stud can only be withdrawn towards its base. Opposing studs
    // can trap a part even if their axes are parallel. Through bores allow both signs.
    const { frame, caps } = source;
    const axis = new Vector3(frame[1], -frame[5], frame[9]).normalize();
    const oneWay = caps === "A" || caps === "B" || caps === "one";
    const reverse = caps === "B" || (caps === "one" && source.gender === "F");
    const retreat = reverse ? axis.clone().negate() : axis;
    record(c.movingId, c.targetId, { axis: retreat, oneWay });
    record(c.targetId, c.movingId, { axis: retreat.clone().negate(), oneWay });
    // Occupancy filtering can leave only the bore-to-axle contact. Normalize
    // both orientations before collecting physical stations by occurrence.
    const forward = source.gender === "M";
    const shaftId = forward ? c.movingId : c.targetId;
    const receiver = forward ? c.targetId : c.movingId;
    const male = forward ? source : index?.entries.get(shaftId)?.connectors.find(k => k.id === c.targetConnectorId);
    if (!male || male.gender !== "M" || male.length < 12 ||
      !(male.slide || male.sections.some(s => s.shape === "A"))) continue;
    const key = JSON.stringify([shaftId, male.id]);
    let track = tracks.get(key);
    if (!track) {
      const shaft: Shaft = {
        id: shaftId, axis: new Vector3(male.frame[1], -male.frame[5], male.frame[9]).normalize(), receivers: [],
        axle: male.sections.some(section => section.shape === "A"),
        // A raised central collar cannot pass through the narrower bore.
        collar: male.sections.some((section, i, sections) => i > 0 && i < sections.length - 1 &&
          section.shape === "R" && section.radius > 6.5 && sections[i - 1].radius < section.radius &&
          sections[i + 1].radius < section.radius),
        closedLow: male.caps === "B" || male.caps === "two",
        closedHigh: male.caps === "A" || male.caps === "one" || male.caps === "two",
      };
      track = { shaft, positions: new Map() };
      tracks.set(key, track);
    }
    track.positions.set(receiver, new Vector3(...c.position).dot(track.shaft.axis));
  }

  const membership = new Map<string, Shaft[]>();
  for (const { shaft, positions } of tracks.values()) {
    if (!shaft.axle && (positions.size < 2 || (positions.size === 2 && !shaft.collar && !shaft.closedHigh && !shaft.closedLow))) continue;
    shaft.receivers = [...positions.keys()].sort((a, b) => positions.get(a)! - positions.get(b)!);
    for (const id of [shaft.id, ...shaft.receivers]) {
      const list = membership.get(id) ?? [];
      list.push(shaft);
      membership.set(id, list);
    }
  }

  // Build the most constrained shaft as a subassembly before fixing both of
  // its bearings to the frame. Start at a stop, otherwise near the middle.
  function seed(component: readonly { id: string }[]) {
    let main: Shaft | undefined;
    for (const { id } of component) for (const shaft of membership.get(id) ?? []) {
      if (id === shaft.id && (!main || shaft.receivers.length > main.receivers.length)) main = shaft;
    }
    if (!main) return;
    const last = main.receivers.length - 1;
    return main.receivers[main.closedHigh ? last : main.closedLow ? 0 : Math.floor(last / 2)];
  }

  // Occupied stations must always form a contiguous interval. Enforce it even
  // before inserting the shaft so that a loose spacer cannot be stranded.
  function accessible(id: string, placed: Set<string>) {
    return membership.get(id)?.every(shaft => {
      const stations = shaft.receivers;
      if (shaft.axle) {
        if (id === shaft.id) return stations.every(other => placed.has(other));
        if (placed.has(shaft.id)) return false;
      }
      const first = stations[0], last = stations.at(-1);
      const bothEndsPlaced = !!first && !!last && placed.has(first) && placed.has(last);
      const missingInterior = stations.slice(1, -1).some(other => !placed.has(other));
      if (bothEndsPlaced && missingInterior) return false;
      if (id === shaft.id) return !shaft.collar || stations.filter(other => placed.has(other)).length <= 1;
      if (shaft.collar && !placed.has(shaft.id) && shaft.receivers.some(other => placed.has(other))) return false;
      const i = stations.indexOf(id);
      const low = stations.findIndex(other => placed.has(other));
      if (low < 0) return (!shaft.closedHigh || i === stations.length - 1) && (!shaft.closedLow || i === 0);
      return (i === low - 1 && !shaft.closedLow) ||
        (i > low && placed.has(stations[i - 1]) && !shaft.closedHigh);
    }) ?? true;
  }

  function constrained(id: string, placed: Set<string>, extra?: string) {
    // Two different insertion axes cannot be engaged by one straight push.
    let motion: Motion | undefined;
    for (const [other, axes] of directions.get(id) ?? []) if (placed.has(other) || other === extra) {
      for (const next of axes) {
        if (motion) {
          const dot = motion.axis.dot(next.axis);
          if (Math.abs(dot) < 0.999 || (motion.oneWay && next.oneWay && dot < 0)) return true;
        }
        if (!motion || next.oneWay) motion = next;
      }
    }
    return false;
  }

  // Follow one-way connections through the whole stack. Closing the far
  // end traps every intervening plate, not only the last missing one.
  const beyond = new Map<string, Map<string, Set<string>>>();
  function closesPath(id: string, placed: Set<string>) {
    for (const [other, motions] of directions.get(id) ?? []) {
      if (placed.has(other)) continue;
      if (constrained(other, placed, id) && !constrained(other, placed)) return true;
      const paths = beyond.get(id) ?? new Map<string, Set<string>>();
      beyond.set(id, paths);
      let ends = paths.get(other);
      if (!ends) {
        ends = new Set<string>();
        for (const { axis, oneWay } of motions) {
          if (!oneWay) continue;
          const queue = [other];
          for (let i = 0; i < queue.length && i < 128; i++) {
            for (const [next, links] of directions.get(queue[i]) ?? []) {
              if (next === id || ends.has(next) || !links.some(m => m.oneWay && axis.dot(m.axis) > 0.999)) continue;
              queue.push(next);
              ends.add(next);
            }
          }
        }
        paths.set(other, ends);
      }
      for (const end of ends) if (placed.has(end)) return true;
    }
    return false;
  }

  function priority(id: string, placed: Set<string>) {
    let rank = 0;
    for (const shaft of membership.get(id) ?? []) {
      if (id === shaft.id || placed.has(shaft.id)) {
        const middle = (shaft.receivers.length - 1) / 2;
        const distance = id === shaft.id ? 0 : Math.abs(shaft.receivers.indexOf(id) - middle);
        rank = Math.max(rank, shaft.receivers.length - distance / shaft.receivers.length);
      } else if (shaft.receivers.some(other => placed.has(other))) rank = Math.max(rank, 1);
    }
    return rank;
  }
  // Loose spacers and gears are aligned in the same operation as threading
  // the axle. Do not create an unsupported intermediate step for each spacer.
  function axleBatch(id: string, placed: ReadonlySet<string>) {
    const receivers = new Set<string>();
    for (const shaft of membership.get(id) ?? []) {
      if (shaft.id !== id || !shaft.axle) continue;
      const stations = shaft.receivers;
      const occupied = stations.findIndex(other => placed.has(other));
      const center = occupied >= 0 ? occupied : shaft.closedHigh ? stations.length - 1 :
        shaft.closedLow ? 0 : Math.floor((stations.length - 1) / 2);
      // Expand outward from the existing bearing, never close the opposite
      // end before aligning the intervening gears and spacers.
      for (let delta = 0; delta < stations.length; delta++) {
        for (const i of [center - delta, center + delta]) {
          if (i >= 0 && i < stations.length && !placed.has(stations[i])) receivers.add(stations[i]);
        }
      }
    }
    return [...receivers];
  }
  function axleDirections(id: string) {
    const shafts = membership.get(id)?.filter(s => s.axle && s.id === id);
    if (!shafts?.length) return;
    const axis = shafts[0].axis;
    return [axis, axis.clone().negate()].filter(direction => shafts.every(shaft => {
      const dot = shaft.axis.dot(direction);
      return Math.abs(dot) > 0.999 && !(dot > 0 ? shaft.closedLow : shaft.closedHigh);
    }));
  }
  return { axleBatch, axleDirections, seed, accessible, constrained, closesPath, priority, tracksFor: (id: string) => membership.get(id) ?? [], mechanical: (id: string) => membership.has(id) };
}

/** Try disassembly in reverse when the forward search boxed in a later part.
 * Keep the threaded subsequence intact and never detach a whole branch by
 * pulling out its only support. Only adopt a strictly better sequence. */
export function repairInsertionOrder(
  batches: string[][], neighbours: Map<string, Set<string>>, plan: ReturnType<typeof insertionOrder>,
) {
  const ids = batches.flat();
  function blocked(order: string[]) {
    const placed = new Set<string>();
    let count = 0;
    for (const id of order) {
      if (plan.constrained(id, placed)) count++;
      placed.add(id);
    }
    return count;
  }
  const original = blocked(ids);
  if (!original) return batches;
  const remaining = new Set(ids);
  const reverse: string[] = [];
  // Bound speculative work on large assemblies. The forward plan remains
  // available if this pass cannot establish a better connected build.
  let budget = 2_000_000;
  // Preserve at least one earlier attachment per occurrence. This also
  // leaves a usable forward prefix when disassembly reaches a rigid cycle.
  const position = new Map(ids.map((id, i) => [id, i]));
  function separates(id: string) {
    for (const other of neighbours.get(id)!) {
      if (!remaining.has(other) || position.get(other)! < position.get(id)!) continue;
      if (![...neighbours.get(other)!].some(link => link !== id && remaining.has(link) &&
        position.get(link)! < position.get(other)!)) return true;
    }
    return false;
  }
  const firstOrdinary = ids.findIndex(id => !plan.mechanical(id));
  const fixed = Math.max(1, firstOrdinary);
  const pending = ids.slice(fixed).reverse();
  while (pending.length) {
    const held = new Set<Shaft>();
    let fallback = -1, chosen = -1;
    for (let i = 0; i < pending.length; i++) {
      if (--budget < 0) return batches;
      const id = pending[i];

      const tracks = plan.tracksFor(id);
      const heldShaft = tracks.some(shaft => held.has(shaft));
      for (const shaft of tracks) held.add(shaft);
      if (heldShaft) continue;
      const locked = plan.constrained(id, remaining);
      if ((locked && fallback >= 0) || separates(id)) continue;
      if (!locked) { chosen = i; break; }
      fallback = i;
    }
    if (chosen < 0) chosen = fallback;
    if (chosen < 0) break;
    const [id] = pending.splice(chosen, 1);
    remaining.delete(id);
    reverse.push(id);
  }
  const order = ids.slice(0, fixed).concat(pending.reverse(), reverse.reverse());
  if (blocked(order) >= original) return batches;
  const group = new Map(batches.flatMap((batch, i) => batch.map(id => [id, i] as const)));
  const result: string[][] = [];
  for (const id of order) {
    const last = result.at(-1);
    if (last && group.get(last[0]) === group.get(id)) last.push(id);
    else result.push([id]);
  }
  return result;
}
