// Run by serialize.test.ts in a separate Node process:
//   node child-roundtrip.ts <in.ckpt> <out.ckpt>
// Deserializes a checkpoint into a fresh store, restores it into fresh memory, prints
// "<byteLength> <sha1 of memory>", and writes the checkpoint serialized again to <out.ckpt>.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { PagedCheckpointStore } from '../../src/checkpoint/index.ts';

const [input, output] = process.argv.slice(2);
if (input === undefined || output === undefined) throw new Error('usage: child-roundtrip.ts <in> <out>');
const store = new PagedCheckpointStore();
const id = store.deserialize(fs.readFileSync(input));
const mem = new Uint8Array(store.byteLength(id));
store.restore(id, mem, null);
fs.writeFileSync(output, store.serialize(id));
process.stdout.write(`${mem.length} ${createHash('sha1').update(mem).digest('hex')}\n`);
