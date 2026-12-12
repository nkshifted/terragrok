// A world id's tail from a name someone typed: earth_closeup.slug. No three.js or DOM here.

/** 'Lake Como!' -> 'lake_como'. NFKD, drop what is not ASCII, lower case, runs of other characters to '_', first 40. */
export function slug(name) {
  const plain = String(name ?? '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase();
  return plain.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}
