// Things placed on the Earth by latitude and longitude. They are stood on the ground again each frame, as
// the map under them may be switched, and the ground come or change.

/** `lat` and `lon` themselves, if they are numbers. */
function checkedPlace({ lat, lon }) {
  if (!Number.isFinite(lat)) throw new TypeError(`lat must be a finite number, not ${lat}`);
  if (!Number.isFinite(lon)) throw new TypeError(`lon must be a finite number, not ${lon}`);
  return { lat, lon };
}

/**
 * @param {object} options
 * @param {(lat: number, lon: number) => {x: number, z: number} | null} options.positionAt  where a place is
 *        on the map, or null if the map does not have it
 * @param {(x: number, z: number) => number} options.heightAt  the height that a thing there stands at
 * @param {(object: object) => void} options.add  puts a thing in the scene
 * @param {(object: object) => void} options.remove  takes it out
 */
export function createPlaced({ positionAt, heightAt, add, remove }) {
  const things = new Set();

  /** Stand a thing on the ground at its place, or hide it while the map does not have that place. */
  function settleOne({ object, at, lift }) {
    const p = positionAt(at.lat, at.lon);
    object.visible = p !== null;
    if (p) object.position.set(p.x, heightAt(p.x, p.z) + lift, p.z);
  }

  function takeAway(thing) {
    if (things.delete(thing)) remove(thing.object);
  }

  return {
    /** Put `object` (anything with a `position` and `visible`) at a place, `lift` units over the ground.
     *  Its `visible` is set here from then on: to hide it, hide what is in it, or remove it. */
    place(object, at, { lift = 0 } = {}) {
      const thing = { object, at: checkedPlace(at), lift };
      add(object);
      things.add(thing);
      settleOne(thing);
      return {
        object,
        /** Its new place, shown when things are next settled. */
        moveTo(to) {
          thing.at = checkedPlace(to);
        },
        remove() {
          takeAway(thing);
        },
      };
    },
    settle() {
      for (const thing of things) settleOne(thing);
    },
    /** Remove them all. */
    clear() {
      for (const thing of things) takeAway(thing);
    },
    get size() {
      return things.size;
    },
  };
}
