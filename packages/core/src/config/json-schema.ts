// The schema of one layer file and its JSON Schema (design doc 8.9, CFG-1). A layer holds only what
// it changes, so every key is optional, `null` deletes, keyed lists take `{ add, remove, update }`
// and other lists take `{ append }` (design doc 8.5). The schema is derived from the resolved
// schema, so the two never drift; the full rules still run on the merged config (check).
import { z } from "zod";
import { listAddons } from "../addons/registry.js";
import { listKeyAt } from "./merge.js";
import { CONFIG_KINDS, ResolvedConfigSchema } from "./schema.js";

type Schema = z.ZodType;
/** The parts of zod's internal definition this walk reads. */
interface Def {
  type: string;
  innerType?: Schema;
  in?: Schema;
  getter?: () => Schema;
  shape?: Record<string, Schema>;
  catchall?: Schema;
  element?: Schema;
  keyType?: Schema;
  valueType?: Schema;
  options?: Schema[];
}

const defOf = (schema: Schema): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** Lazy schemas seen so far, so a recursive one (criteria children) maps to one recursive layer schema. */
const lazies = new Map<string, Schema>();

function layerOf(schema: Schema, path: readonly string[]): Schema {
  const def = defOf(schema);
  switch (def.type) {
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
      return layerOf(def.innerType!, path);
    case "pipe":
      return layerOf(def.in!, path);
    case "lazy": {
      const key = path.join(".").replace(/\.children\.\[\]/g, "");
      const seen = lazies.get(key);
      if (seen) return seen;
      const made: Schema = z.lazy(() => layerOf(def.getter!(), path));
      lazies.set(key, made);
      return made;
    }
    case "object": {
      const shape = Object.fromEntries(Object.entries(def.shape!).map(([k, v]) => [k, layerOf(v, [...path, k]).nullable().optional()]));
      const object = z.object(shape);
      return def.catchall && defOf(def.catchall).type !== "never" ? object.catchall(z.unknown()) : object.strict();
    }
    case "array": {
      const item = layerOf(def.element!, [...path, "[]"]);
      const list = z.array(item);
      if (listKeyAt(path)) {
        return z.union([list, z.strictObject({ add: list.optional(), remove: z.array(z.string()).optional(), update: list.optional() })]);
      }
      return z.union([list, z.strictObject({ append: list })]);
    }
    case "record":
      return z.record(def.keyType as z.ZodString, layerOf(def.valueType!, [...path, "*"]).nullable());
    case "union":
      return z.union(def.options!.map((o) => layerOf(o, path)) as [Schema, Schema, ...Schema[]]);
    default:
      return schema;
  }
}

/** `addons.<id>`: each add-on's options with `enabled`, all optional (design doc 9.3). */
function addonsLayer(): Schema {
  const entries = listAddons().map((a) => {
    const options = layerOf(a.options, ["addons", a.id]) as z.ZodObject;
    return [a.id, options.extend({ enabled: z.boolean().optional() }).nullable().optional()] as const;
  });
  return z.strictObject(Object.fromEntries(entries));
}

/** One config file as written (design doc 8.9): the header, then any section of the config, partially. */
export const layerSchema: Schema = (layerOf(ResolvedConfigSchema, []) as z.ZodObject).extend({
  schema: z.literal(2),
  kind: z.enum(CONFIG_KINDS),
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  version: z.number().int().min(1).optional(),
  addons: addonsLayer().nullable().optional(),
});

/** JSON Schema (2020-12) of one layer file, served as resource hackathon://schema/event (SPEC 12.1). */
export function configJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(layerSchema, { target: "draft-2020-12", unrepresentable: "any", io: "input" }) as Record<string, unknown>;
  return { $id: "hackathon://schema/event", title: "SimpleHackathon event.yaml (schema 2)", ...schema };
}
